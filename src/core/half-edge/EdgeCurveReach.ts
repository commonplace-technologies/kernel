/**
 * Is a point too far from a half-edge's curve to be on it? Read off the
 * curve's hull box (`paddedCurveBox`), kept per half-edge while its curve
 * and ends are the ones it was read with.
 *
 * `onEdgeInterior` (Imprint.ts) asked every loop edge of a face for the
 * nearest point of its curve, 145 curve evaluations a freeform edge, for
 * every point it placed; on ABC 00060821's carve that was a face's
 * thousands of edges per point. A point farther from the box than the
 * tolerance is farther from every point of the curve: the answer is the
 * same, with no evaluation.
 * @internal
 */
import type { HalfEdge } from './HalfEdgeMesh';
import { paddedCurveBox } from './FaceBounds';
import type { Vector3 } from '../math/linear';
import { FLOAT64_EPSILON } from '../math/tolerances/basis';

interface Kept { curve: HalfEdge['curve']; ax: number; ay: number; az: number; bx: number; by: number; bz: number; box: Float64Array | null }
const KEPT = new WeakMap<HalfEdge, Kept>();

/** Relative slack for rounding in the curve's evaluated points against its box. */
const BOX_ROUNDING = 256 * FLOAT64_EPSILON;

function boxOf(he: HalfEdge): Float64Array | null {
    const a = he.twin!.vertex.position, b = he.vertex.position;
    const k = KEPT.get(he);
    if (k && k.curve === he.curve && k.ax === a.x && k.ay === a.y && k.az === a.z && k.bx === b.x && k.by === b.y && k.bz === b.z) return k.box;
    const box = paddedCurveBox(he, 0);
    KEPT.set(he, { curve: he.curve, ax: a.x, ay: a.y, az: a.z, bx: b.x, by: b.y, bz: b.z, box });
    return box;
}

/**
 * Is `p` farther than `tol` from every point of `he`'s curve, by its box? `false` when the curve has no box.
 * @internal
 */
export function clearOfCurveBox(he: HalfEdge, p: Vector3, tol: number): boolean {
    const box = boxOf(he);
    if (!box) return false;
    let d2 = 0, scale = 0;
    for (let i = 0; i < 3; i++) {
        const lo = box[i], hi = box[i + 3], x = i === 0 ? p.x : i === 1 ? p.y : p.z;
        scale = Math.max(scale, Math.abs(lo), Math.abs(hi));
        const g = x < lo ? lo - x : x > hi ? x - hi : 0;
        d2 += g * g;
    }
    const reach = tol + BOX_ROUNDING * scale;
    return d2 > reach * reach;
}
