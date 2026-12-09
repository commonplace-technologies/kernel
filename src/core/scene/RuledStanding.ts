/**
 * The faces around a set of corners, and what an in-place Offset of those
 * corners must leave standing in the ruled ones among them.
 */
import { Vector3 } from '../math/linear';
import { developabilityCertificate, isPaperCertificate } from '../analysis/DevelopabilityCertificate';
import { type Face, type HalfEdge, type HalfEdgeMesh, type Vertex } from '../half-edge/HalfEdgeMesh';
import { collectVertexFans, facesAroundEdge, isRingCorruption } from '../half-edge/RadialRingCore';
import { TOLERANCES } from '../math/KernelTolerances';
import { toleranceContext } from '../ToleranceContext';

/**
 * Every face incident to any of `vertices` (a bounded vertex-rotation walk).
 * @internal
 */
export function facesAround(vertices: readonly Vertex[]): Set<Face> {
    const faces = new Set<Face>();
    for (const v of vertices) {
        if (!v.halfEdge) continue;
        // ADR-110 phase 2: every fan at `v`, every face on each edge. A
        // ring that does not close adds nothing.
        let fans: HalfEdge[][];
        try {
            fans = collectVertexFans(v, 10_000, 'offset.facesAround');
        } catch (e) {
            if (isRingCorruption(e)) continue;
            throw e;
        }
        for (const fan of fans) for (const h of fan) for (const f of facesAroundEdge(h)) faces.add(f);
    }
    return faces;
}

/**
 * What an in-place move of a face's corners must not change in the ruled
 * faces around them, which the validator does not hold to a plane: a
 * paper one (a faceted sweep's strip, a loft's side) is paper only for
 * where its corners stand, so the move may twist it off paper; and a
 * curved one with holes keeps them where they were while its surface
 * moves out from under them. A curved edge at a moved corner must not
 * turn round: a corner slid past the far end of a curved wall's edge
 * folds the faces on that edge over themselves (the validator reads a
 * loop of arcs that crosses itself as one that does not). Taken before
 * the face moves; `broken` says, after, whether the move did any of
 * these; `offPaper`, only whether a paper one is paper no longer (what a
 * carve, which may cut and re-wire the faces around, must still keep).
 * `null` when there is nothing to check.
 * @internal
 */
export function ruledStandingAround(mesh: HalfEdgeMesh, vertices: readonly Vertex[]): { broken(): boolean; offPaper(): boolean } | null {
    const paper: string[] = [];
    const holed: { id: string; corners: Vector3[] }[] = [];
    for (const f of facesAround(vertices)) {
        if (f.surface.kind !== 'ruled') continue;
        if (isPaperCertificate(developabilityCertificate(mesh, f))) paper.push(f.id);
        if (f.innerLoops.length > 0 && !mesh.isFaceOuterLoopPlanar(f, TOLERANCES.facePlanarity)) {
            holed.push({ id: f.id, corners: mesh.getFaceVertices(f, 'outer').map((v) => v.position.clone()) });
        }
    }
    const moved = new Set(vertices.map((v) => v.id));
    const curved = new Map<string, Vector3>();
    for (const f of facesAround(vertices)) {
        for (const h of mesh.getFaceHalfEdges(f)) {
            const start = h.twin?.vertex;
            if (h.curve.type === 'line' || !start || curved.has(h.id) || curved.has(h.twin!.id)) continue;
            if (!moved.has(h.vertex.id) && !moved.has(start.id)) continue;
            const chord = h.vertex.position.clone().sub(start.position);
            // A closed edge (a whole circle) has no chord to turn round.
            if (chord.length() > toleranceContext.linear) curved.set(h.id, chord);
        }
    }
    if (paper.length === 0 && holed.length === 0 && curved.size === 0) return null;
    const offPaper = (): boolean => paper.some((id) => {
        const f = mesh.faces.get(id);
        return !!f && !isPaperCertificate(developabilityCertificate(mesh, f));
    });
    return {
        offPaper,
        broken: () => [...curved].some(([id, chord]) => {
            const h = mesh.halfEdges.get(id);
            const start = h?.twin?.vertex;
            return !!h && !!start && h.vertex.position.clone().sub(start.position).dot(chord) <= 0;
        }) || offPaper() || holed.some(({ id, corners }) => {
            const f = mesh.faces.get(id);
            if (!f) return false;
            const now = mesh.getFaceVertices(f, 'outer');
            return now.length !== corners.length || now.some((v, i) => !v.position.equals(corners[i]));
        }),
    };
}
