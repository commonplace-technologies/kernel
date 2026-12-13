/**
 * The commit imprint's face bounds (`CommitImprint.ts`) and the faces whose
 * bounds may meet a box. Pairing a drawn wire or face with the faces it
 * may cross took every face's bounds afresh on each commit, so drawing in
 * a model of N faces was linear per stroke. The bounds are kept between
 * commits in a journaled grid (`JournaledFaceGrid.ts`: never wrong, only
 * slower; `null` when the caller must scan every face), and the caller
 * still tests each candidate with {@link meet} and {@link padFor}, in the
 * order of `mesh.faces`, so it finds the pairs its full scan found, in
 * that order.
 *
 * **What is kept.** A face's bounds, grown by the part of the pad that
 * comes from its own size: the pad two boxes meet within is at most the
 * query's pad (the weld band or its own share) plus that share, so every
 * face whose bounds meet the query within the pad is a candidate. Bounds
 * read off a host face (a `host-patch`) or the face model (a kind the
 * bounding sphere cannot bound) read more than the face's own loops and
 * surface: those faces are returned on every query and bounded live.
 * @internal
 */
import type { Box3 } from '../math/CurveSurfaceSolve';
import { faceModel } from '../math/CurveSurfaceIntersection';
import { cachedFaceModel } from '../math/FaceModelCache';
import { TOLERANCES } from '../math/KernelTolerances';
import { FLOAT64_EPSILON } from '../math/tolerances/basis';
import type { Face, HalfEdgeMesh } from './HalfEdgeMesh';
import { computeFaceBoundingSphere, type FaceBoundingSphere } from './FaceBounds';
import { activeWeldTolerance } from './Cutter';
import { journaledFaceGrid } from './JournaledFaceGrid';

/**
 * A box round the face: its bounding sphere (`FaceBounds`, which bounds
 * curved boundary edges and the kinds that bulge past them), boxed. No
 * face model is built for a face the subject is nowhere near.
 * @internal
 */
export function faceBounds(mesh: HalfEdgeMesh, f: Face): Box3 | null {
    const s = sphereOf(mesh, f);
    if (!s) {
        // Unbounded by the sphere (a kind it cannot bound): the face model's box.
        const m = cachedFaceModel(f, { faces: mesh.faces }, faceModel);
        return typeof m === 'string' ? null : m.bounds;
    }
    const r = Math.sqrt(s.maxRsq);
    return { lo: [s.cx - r, s.cy - r, s.cz - r], hi: [s.cx + r, s.cy + r, s.cz + r] };
}

function sphereOf(mesh: HalfEdgeMesh, f: Face): FaceBoundingSphere | null {
    const s: FaceBoundingSphere = { cx: 0, cy: 0, cz: 0, maxRsq: 0 };
    computeFaceBoundingSphere(f, mesh.getFaceVertices(f), s);
    const r = Math.sqrt(s.maxRsq);
    return Number.isFinite(r) && Number.isFinite(s.cx + s.cy + s.cz) ? s : null;
}

/**
 * Whether `a` and `b` meet within `pad`.
 * @internal
 */
export function meet(a: Box3, b: Box3, pad: number): boolean {
    for (let i = 0; i < 3; i++) {
        if (a.lo[i] > b.hi[i] + pad || b.lo[i] > a.hi[i] + pad) return false;
    }
    return true;
}

function boxScale(b: Box3): number {
    return Math.hypot(b.hi[0] - b.lo[0], b.hi[1] - b.lo[1], b.hi[2] - b.lo[2]); // eslint-disable-line no-restricted-syntax -- Box3 holds tuples, not vectors
}

/**
 * A pad on the bounds test: the weld band, and a sliver of the operand's size.
 * @internal
 */
export function padFor(...boxes: Box3[]): number {
    const s = Math.max(...boxes.map(boxScale).filter(Number.isFinite), 0);
    return Math.max(activeWeldTolerance(), TOLERANCES.railSurfaceIncidenceRel * s);
}

/**
 * Rounding room on the kept and queried boxes (~2e-10 relative): the
 * caller's own test adds the pad to one side; this grid splits it.
 */
const SLACK = (1 << 20) * FLOAT64_EPSILON;

function grown(b: Box3, by: number): Float64Array {
    const m = Math.max(1, ...b.lo.map(Math.abs), ...b.hi.map(Math.abs));
    const d = by + SLACK * (m + by);
    return new Float64Array([b.lo[0] - d, b.lo[1] - d, b.lo[2] - d, b.hi[0] + d, b.hi[1] + d, b.hi[2] + d]);
}

const GRID = journaledFaceGrid((f, mesh) => {
    if (f.surface?.kind === 'host-patch') return null;
    const s = sphereOf(mesh, f);
    if (!s) return null;
    const r = Math.sqrt(s.maxRsq);
    const b: Box3 = { lo: [s.cx - r, s.cy - r, s.cz - r], hi: [s.cx + r, s.cy + r, s.cz + r] };
    const share = boxScale(b);
    return grown(b, Number.isFinite(share) ? TOLERANCES.railSurfaceIncidenceRel * share : Infinity);
});

/**
 * The faces whose bounds may meet `box` within {@link padFor}, in the order
 * of `mesh.faces` (module note), or `null` when the caller must test every
 * face.
 * @internal
 */
export function facesNear(mesh: HalfEdgeMesh, box: Box3): Face[] | null {
    return GRID.near(mesh, grown(box, padFor(box)));
}
