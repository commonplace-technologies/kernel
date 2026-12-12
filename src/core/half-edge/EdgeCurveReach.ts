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
 *
 * The same box tells a local read near a box or along a ray
 * (`LocalReach.ts`) which curved edges cannot reach it
 * ({@link curveBoxMissesBox}, {@link curveBoxMissesRay}).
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

/**
 * The numbers an arc's or an ellipse's box is read from, with its ends:
 * a curve record can be written in place, which the change journal does
 * not see (ADR-120 P2), so a kept box is checked against all of them.
 */
function conicNumbers(he: HalfEdge): number[] | null {
    const c = he.curve;
    const a = he.twin!.vertex.position, b = he.vertex.position;
    if (c.type === 'arc') {
        return [a.x, a.y, a.z, b.x, b.y, b.z, c.center.x, c.center.y, c.center.z, c.normal.x, c.normal.y, c.normal.z,
            c.refAxis.x, c.refAxis.y, c.refAxis.z, c.radius, c.startAngle, c.sweepAngle];
    }
    if (c.type === 'ellipse') {
        return [a.x, a.y, a.z, b.x, b.y, b.z, c.center.x, c.center.y, c.center.z, c.axisU.x, c.axisU.y, c.axisU.z,
            c.axisV.x, c.axisV.y, c.axisV.z, c.startAngle, c.sweepAngle];
    }
    return null;
}

interface KeptConic { readonly curve: HalfEdge['curve']; readonly numbers: readonly number[]; readonly box: Float64Array | null }
const KEPT_CONIC = new WeakMap<HalfEdge, KeptConic>();

/**
 * `he`'s hull box ({@link paddedCurveBox}) as its curve is now: an arc's
 * or ellipse's (whose box costs trigonometry) kept while every number it
 * was read from is the same, any other read afresh.
 */
function currentBoxOf(he: HalfEdge): Float64Array | null {
    const numbers = conicNumbers(he);
    if (!numbers) return paddedCurveBox(he, 0);
    const k = KEPT_CONIC.get(he);
    if (k && k.curve === he.curve && k.numbers.length === numbers.length && k.numbers.every((x, i) => x === numbers[i])) return k.box;
    const box = paddedCurveBox(he, 0);
    KEPT_CONIC.set(he, { curve: he.curve, numbers, box });
    return box;
}

/** The slack {@link clearOfCurveBox} allows for rounding, for a box's largest coordinate. */
function roundingAt(box: Float64Array): number {
    let scale = 0;
    for (let i = 0; i < 6; i++) scale = Math.max(scale, Math.abs(box[i]));
    return BOX_ROUNDING * scale;
}

/**
 * Does `he`'s curve lie wholly outside the box `[min, max]`, by its hull
 * box as the curve is now? `false` when the curve has no box (it may then
 * be anywhere).
 * @internal
 */
export function curveBoxMissesBox(he: HalfEdge, min: Vector3, max: Vector3): boolean {
    const box = currentBoxOf(he);
    if (!box) return false;
    const r = roundingAt(box);
    return box[0] - r > max.x || box[3] + r < min.x
        || box[1] - r > max.y || box[4] + r < min.y
        || box[2] - r > max.z || box[5] + r < min.z;
}

/**
 * Does `he`'s curve stay farther than `reach` from the ray from `origin`
 * along `dir` (t ≥ 0), by its hull box as the curve is now (the
 * Kay–Kajiya slab test against the box grown by `reach`)? `false` when the
 * curve has no box.
 * @internal
 */
export function curveBoxMissesRay(he: HalfEdge, origin: Vector3, dir: Vector3, reach: number): boolean {
    const box = currentBoxOf(he);
    if (!box) return false;
    const pad = reach + roundingAt(box);
    let t0 = 0, t1 = Infinity;
    for (let i = 0; i < 3; i++) {
        const o = i === 0 ? origin.x : i === 1 ? origin.y : origin.z;
        const d = i === 0 ? dir.x : i === 1 ? dir.y : dir.z;
        const lo = box[i] - pad, hi = box[i + 3] + pad;
        if (d === 0) {
            if (o < lo || o > hi) return true;
            continue;
        }
        let u = (lo - o) / d, v = (hi - o) / d;
        if (u > v) [u, v] = [v, u];
        t0 = Math.max(t0, u);
        t1 = Math.min(t1, v);
        if (t0 > t1) return true;
    }
    return false;
}
