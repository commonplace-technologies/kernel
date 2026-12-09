/**
 * ADR-108 Layer 4 — an open ruled face whose rulings cross, cut along
 * rulings into pieces that each cross nothing of their own.
 *
 * A skin whose rails pair up so that two rulings far apart meet inside
 * the face (`SelfCrossing.rulingMeetings`) is one face passing through
 * itself: two sheets of it cross along a curve, and a face cannot be cut
 * against itself (the imprint locates a curve on the face by the point in
 * space, and there the face is at that point twice). Cut along a ruling
 * between each pair of rulings that meet, the face is pieces of the same
 * surface (`RulingCut.cutAlongRuling`, each piece a ruled quad again),
 * and where the pieces cross is two faces crossing, which the open-sheet
 * cut resolves as before (ADR-108 D8: each sheet keeps its own copy of
 * the curve).
 *
 * Left as it is (the crossing reported, as before): rulings that meet
 * near one another (the surface singular inside the face: a crossing
 * that ends at a pinch point, a fold along its edge of regression, every
 * ruling through one point; see {@link MIN_GAP}), more cuts than
 * {@link MAX_CUTS}, or pieces that would still cross themselves, which is
 * checked before anything is cut.
 * @internal
 */
import type { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { cutAlongRuling, nearestParamOnHalfEdge, planRulingCut } from './RulingCut';
import { faceModel } from '../math/CurveSurfaceIntersection';
import { cachedFaceModel } from '../math/FaceModelCache';
import { TOLERANCES } from '../math/KernelTolerances';

/** Most rulings one face is cut along. */
const MAX_CUTS = 8;
/**
 * Least the parameters of two rulings that meet may differ. Closer, the
 * pairs that meet run to the diagonal (`u1 = u2`): the crossing ends at a
 * pinch point inside the face, or the face folds along its edge of
 * regression, a point or curve where the surface itself is singular,
 * which no cut along a ruling takes apart. The scan sees pairs down to
 * about three of its 48 rulings apart, so such a face always shows a pair
 * under this.
 */
const MIN_GAP = 1 / 8;

/** `SelfCrossing.rulingMeetings`, passed in (that module calls this one). */
type Meetings = (mesh: HalfEdgeMesh, f: Face, tol: number, first?: boolean, range?: readonly [number, number]) => Array<{ u1: number; u2: number }>;

/** The rulings (parameters, in order) that put each meeting pair on two sides, or `null`. */
function cutsFor(meetings: ReadonlyArray<{ u1: number; u2: number }>): number[] | null {
    const cuts: number[] = [];
    for (const m of [...meetings].sort((x, y) => x.u2 - y.u2)) {
        if (m.u2 - m.u1 < MIN_GAP) return null;
        const margin = (m.u2 - m.u1) / 4;
        if (cuts.some((c) => c > m.u1 + margin && c < m.u2 - margin)) continue;
        cuts.push((m.u1 + m.u2) / 2);
        if (cuts.length > MAX_CUTS) return null;
    }
    return cuts.sort((a, b) => a - b);
}

/**
 * Cut `face` (an open sheet's ruled face whose rulings meet) along
 * rulings so no piece's rulings meet: its pieces, or `null` with nothing
 * changed. `tol` is the meeting test's.
 * @internal
 */
export function cutRulingCrossings(mesh: HalfEdgeMesh, face: Face, tol: number, rulingMeetings: Meetings): Face[] | null {
    const meetings = rulingMeetings(mesh, face, tol);
    if (meetings.length === 0) return null;
    const cuts = cutsFor(meetings);
    if (!cuts || cuts.length === 0) return null;
    // Every piece checked on the surface before anything is cut.
    const bounds = [0, ...cuts, 1];
    for (let i = 0; i + 1 < bounds.length; i++) {
        if (rulingMeetings(mesh, face, tol, true, [bounds[i], bounds[i + 1]]).length > 0) return null;
    }
    const m = cachedFaceModel(face, { faces: mesh.faces }, faceModel);
    if (typeof m === 'string' || !m.rails) return null;
    const points = cuts.map((u) => m.rails!.a(u));
    const before = new Set(mesh.faces.keys());
    let pieces: Face[] = [face];
    for (const p of points) {
        const at = railThrough(mesh, pieces, p, tol);
        if (!at) break;
        const steps = planRulingCut(mesh, at.twin!, p);
        if (!steps || steps.length !== 1 || !pieces.includes(steps[0].wall)) break;
        cutAlongRuling(mesh, at.twin!, p, steps);
        pieces = [...mesh.faces.values()].filter((f) => f === face || !before.has(f.id));
    }
    return pieces.length > 1 ? pieces : null;
}

/** The loop half-edge of one of `pieces` whose interior passes through `p`. */
function railThrough(mesh: HalfEdgeMesh, pieces: readonly Face[], p: Vector3, tol: number): HalfEdge | null {
    const inset = TOLERANCES.curveSplitParamInset;
    for (const f of pieces) {
        for (const h of mesh.getFaceHalfEdges(f, 'outer')) {
            if (!h.twin || h.twin.face) continue;
            const { t, distance } = nearestParamOnHalfEdge(h, p);
            if (distance <= tol && t > inset && t < 1 - inset) return h;
        }
    }
    return null;
}
