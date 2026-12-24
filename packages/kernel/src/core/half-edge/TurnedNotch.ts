/**
 * After a Move: a notch that a line across its mouth closed off, dragged
 * so it now runs the outline's way, is face again, and the line divides
 * the face.
 *
 * A straight line drawn across the notch of a flat face (ADR-108 K9 row 2,
 * `HoleBridge.ts`) cuts the outline into two cycles that share the line:
 * the counter-clockwise one stays the outline, the clockwise one (the
 * notch, outside the face) becomes an inner loop. The notch shares the
 * line's two ends with the outline. A Move of a corner of the face can
 * swing the notch through the line without any edge crossing another (the
 * notch's inner corner dragged past the line, or a line end dragged past
 * the notch's inner corner): the notch then runs counter-clockwise, so the
 * part the line closes off is now inside the outline the face had before
 * the line was drawn. The face kept it as a hole wound like the outline,
 * which the validator reports, and the Move was refused.
 *
 * Here such a face is re-read from its region ({@link rebuildFaceRegion}
 * with `rewind`): each loop is an outline or a hole by its own winding, so
 * the turned notch becomes a face of its own and the line divides the two,
 * as the same line drawn across that face would. The face as a point set
 * is the outline less its other holes, as before the line was drawn.
 *
 * Flat faces only, `planar` or a flat `ruled` quad (a line across the notch
 * of a pentagon leaves a four-sided outline, which is ruled: hunt bucket
 * 5c60bc4c5d); only holes that share a vertex with the outline (a hole
 * standing alone that turns has crossed an edge, which the Move refuses).
 *
 * @internal
 */
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { flatFaceNormal, rebuildFaceRegion } from './FaceRegion';
import { signedLoopArea } from './FaceRegionLoop';
import { collectVertexFans } from './RadialRingCore';

function loopOf(mesh: HalfEdgeMesh, root: HalfEdge): HalfEdge[] {
    const bound = mesh.loopWalkBound();
    const out: HalfEdge[] = [];
    let h: HalfEdge | null = root;
    for (let k = 0; h && k <= bound; k++) {
        out.push(h);
        h = h.next;
        if (h === root) return out;
    }
    return [];
}

/** Does a hole of `face` that shares a vertex with its outline run the outline's way? */
function hasTurnedNotch(mesh: HalfEdgeMesh, face: Face): boolean {
    if (face.innerLoops.length === 0 || !face.outerLoop) return false;
    const normal = flatFaceNormal(mesh, face); // null unless planar, or ruled and flat
    if (!normal) return false;
    const outer = loopOf(mesh, face.outerLoop);
    if (outer.length === 0) return false;
    const area = signedLoopArea(mesh, face, normal);
    const outerArea = area(outer);
    if (!(outerArea > 0)) return false;
    const outlineVertices = new Set(outer.map((h) => h.vertex));
    for (const root of face.innerLoops) {
        const loop = loopOf(mesh, root);
        if (loop.length === 0 || !loop.some((h) => outlineVertices.has(h.vertex))) continue;
        if (area(loop) > 0) return true;
    }
    return false;
}

/**
 * Divide every flat face around `vertexIds` whose line-closed notch now
 * runs the outline's way (see the module comment). Returns the faces made.
 * @internal
 */
export function divideTurnedNotches(mesh: HalfEdgeMesh, vertexIds: Iterable<string>): Face[] {
    const faces = new Set<Face>();
    for (const id of vertexIds) {
        const v = mesh.vertices.get(id);
        if (!v?.halfEdge) continue;
        for (const fan of collectVertexFans(v, mesh.loopWalkBound(), 'divideTurnedNotches')) {
            for (const h of fan) {
                if (h.face) faces.add(h.face);
                if (h.twin?.face) faces.add(h.twin.face);
            }
        }
    }
    const made: Face[] = [];
    for (const face of faces) {
        if (!mesh.faces.has(face.id) || !hasTurnedNotch(mesh, face)) continue;
        const r = rebuildFaceRegion(mesh, face, { rewind: true });
        made.push(...r.faces.slice(1));
    }
    return made;
}
