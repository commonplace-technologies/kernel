import { Vector3 } from '../math/linear';
import { TOLERANCES } from '../math/KernelTolerances';
import type { FaceSurface } from './FaceSurface';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { sampleHalfEdgeUniform } from './EdgeTessellation';
import { newellNormal } from './ShortCurvedLoop';
import { walkLoopOrNull } from './DegeneracyErrors';
import { fitRailToSamples, railIsPoint, railPoint, type RailCurveValue } from '../math/RailPairSurface';

/*
 * ADR-028 R4 slice 2 — the pole faces of an exact Revolve (cone tips and
 * flat disc sectors), kept apart from `RevolveExact.ts` so the command
 * seam, which re-derives them on every command, does not put the Revolve
 * builders on first paint.
 */

/** The pole form of a face: its one curved side and the apex across from it. */
function poleForm(_mesh: HalfEdgeMesh, face: Face): { rim: HalfEdge; apex: Vertex } | null {
    if (face.innerLoops.length > 0 || !face.outerLoop) return null;
    // Runs over every face at the command seam: a broken loop elsewhere
    // (a document saved with one) is not a pole face, not a refusal.
    const hes = walkLoopOrNull(face.outerLoop);
    if (!hes || hes.length !== 3) return null;
    const curved = hes.filter((h) => h.curve.type !== 'line');
    if (curved.length !== 1 || !curved[0].twin) return null;
    const rim = curved[0];
    return { rim, apex: rim.next!.vertex };
}

/** Samples a pole face's rim is fitted through (as `RailPairOfFace` fits a wall's rails). */
const POLE_RIM_SAMPLES = 17;

/**
 * ADR-028 R4 slice 2 — the surface of a pole face: a three-sided face
 * whose one curved side (the rim) lies across from a vertex every other
 * side runs straight to (the apex). It is the cone of lines from the apex
 * to the rim, `S(u, v) = (1 − v)·R(u) + v·apex`: a `trimmed-rail` face
 * whose rail B is the apex, one point, and whose rail A is the rim walked
 * the way the face's loop walks it, so the loop is counter-clockwise in
 * `(u, v)` (the apex corner stands for the side `v = 1`). A rim in the
 * apex's plane gives a flat sector: `planar`. `null` for a face that is
 * not of this form, or a rim the by-value form cannot carry.
 *
 * Everything in it is read off the face's boundary, so it is re-derived,
 * not carried, when the boundary moves ({@link reconcilePoleFaces}).
 * @internal
 */
export function poleFaceSurface(mesh: HalfEdgeMesh, face: Face): FaceSurface | null {
    const form = poleForm(mesh, face);
    if (!form) return null;
    const { rim, apex } = form;
    const samples = sampleHalfEdgeUniform(rim, POLE_RIM_SAMPLES, mesh);
    const origin = rim.twin!.vertex.position;
    let extent = 0;
    for (const p of samples) extent = Math.max(extent, p.distanceTo(apex.position), p.distanceTo(origin));
    if (!(extent > 0)) return null;
    // Flat: every rim sample in the plane of the face, its normal by
    // Newell's method over the apex and the rim. Three points of it (the
    // apex, the rim's start and middle) may lie on one line: a rim that
    // runs from beside the apex, round, and back past it (fuzz hunt
    // fedbaee906), which left a flat face a cone.
    const n = newellNormal([apex.position, ...samples]);
    const band = TOLERANCES.derivedFollowRel * extent;
    if (n.lengthSq() > 0) {
        n.normalize();
        if (samples.every((p) => Math.abs(n.dot(new Vector3().subVectors(p, apex.position))) <= band)) return { kind: 'planar' };
    }
    // The rim's ends are its vertices, which an imported file places only as
    // near its circle as the file's digits go (NIST STC 07: 2.5e-12 m off a
    // 3 mm drill point's rim, 7e-10 of its extent): fitted within the band
    // the face is judged flat by, which `poleSurfaceHolds` also allows.
    const railA = fitRailToSamples(rim.curve, samples, band);
    if (!railA) return null;
    const p = apex.position;
    return {
        kind: 'trimmed-rail',
        sourceKind: 'ruled',
        rails: { railA, railB: { type: 'segment', a: p.clone(), b: p.clone() } },
    };
}

/** Is a pole face's surface still the one its boundary gives? */
function poleSurfaceHolds(mesh: HalfEdgeMesh, face: Face, rim: HalfEdge, apex: Vertex): boolean {
    const s = face.surface;
    if (s.kind !== 'trimmed-rail') return false;
    // The point rail is the apex; the other is the rim, walked with the
    // loop when the apex is rail B and against it when it is rail A (a
    // face turned the other way round, `v → 1 − v`).
    let r: RailCurveValue;
    let forward: boolean;
    if (railIsPoint(s.rails.railB)) { r = s.rails.railA; forward = true; }
    else if (railIsPoint(s.rails.railA)) { r = s.rails.railB; forward = false; }
    else return false;
    const point = forward ? s.rails.railB : s.rails.railA;
    if (point.type !== 'segment' || !point.a.equals(apex.position)) return false;
    const [a, m, b] = sampleHalfEdgeUniform(rim, 3, mesh);
    const ends = forward ? [a, b] : [b, a];
    const tol = Math.max(TOLERANCES.derivedLookupFloor, TOLERANCES.derivedFollowRel * Math.max(a.distanceTo(apex.position), b.distanceTo(apex.position)));
    return railPoint(r, 0).distanceTo(ends[0]) <= tol
        && railPoint(r, 1).distanceTo(ends[1]) <= tol
        && railPoint(r, 0.5).distanceTo(m) <= tol;
}

/**
 * ADR-028 R4 slice 2 — re-derive every pole face (a `trimmed-rail` whose
 * one rail is a point) whose surface no longer is the one its boundary
 * gives: its rim was re-fitted, its apex moved, or its loop was turned
 * round; and every flat sector (a `planar` face of the pole form) whose
 * rim or apex left its plane. The surface is a derivation of the boundary
 * ({@link poleFaceSurface}), so it follows the boundary; a rim made
 * straight leaves a flat triangle. Runs at the command seam after the
 * curve pass. Returns the faces changed; O(F), nothing for a mesh without
 * one.
 * @internal
 */
export function reconcilePoleFaces(mesh: HalfEdgeMesh): Face[] {
    const changed: Face[] = [];
    for (const face of mesh.faces.values()) {
        const s = face.surface;
        if (s.kind === 'planar') {
            // A flat sector (a pole face whose rim lay in its apex's
            // plane) whose rim or apex moved off that plane is a cone now.
            const form = face.innerLoops.length === 0 ? poleForm(mesh, face) : null;
            const next = form ? poleFaceSurface(mesh, face) : null;
            if (!next || next.kind === 'planar') continue;
            face.surface = next;
            mesh.reindexFace(face);
            changed.push(face);
            continue;
        }
        if (s.kind !== 'trimmed-rail' || !(railIsPoint(s.rails.railA) || railIsPoint(s.rails.railB))) continue;
        const form = poleForm(mesh, face);
        if (form && poleSurfaceHolds(mesh, face, form.rim, form.apex)) continue;
        // A rim made straight (the curve pass demoted it) leaves a flat
        // triangle; any other change of outline is not a pole face's.
        const flatTriangle = !form && face.innerLoops.length === 0
            && mesh.getFaceHalfEdges(face, 'outer').every((h, _, all) => all.length === 3 && h.curve.type === 'line');
        const next: FaceSurface | null = form ? poleFaceSurface(mesh, face) : flatTriangle ? { kind: 'planar' } : null;
        if (!next) continue;
        face.surface = next;
        mesh.reindexFace(face);
        changed.push(face);
    }
    return changed;
}
