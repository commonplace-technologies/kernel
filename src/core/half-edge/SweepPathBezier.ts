/**
 * ADR-029 — a Bézier path edge read by length, for the faceted sweep under
 * an explicit station count (`Sweep.ts`, `pathArclengthAt`): the sweep
 * places its stations by length along the path, and a Bézier is not
 * uniform-speed in its parameter. The length is summed over a dense
 * polyline of the curve and inverted on it; each station still lies on
 * the curve itself.
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { HalfEdge } from './HalfEdgeMesh';
import { isBezierKind, type EdgeCurve } from './EdgeCurve';
import { railDerivative, railPoint, type RailCurveValue } from '../math/RailPairEval';

/** Chords a Bézier's length is summed over. */
const LENGTH_CHORDS = 512;

/** Per curve: the cumulative length at each of the chords' ends. */
const tables = new WeakMap<object, number[]>();

function table(c: RailCurveValue): number[] {
    let t = tables.get(c);
    if (t) return t;
    t = [0];
    let prev = railPoint(c, 0);
    for (let k = 1; k <= LENGTH_CHORDS; k++) {
        const q = railPoint(c, k / LENGTH_CHORDS);
        t.push(t[k - 1] + q.distanceTo(prev));
        prev = q;
    }
    tables.set(c, t);
    return t;
}

/**
 * A Bézier path edge's length, or `null` for another kind.
 * @internal
 */
export function bezierPathLength(he: HalfEdge): number | null {
    if (!isBezierKind(he.curve)) return null;
    const t = table(he.curve as RailCurveValue);
    return t[t.length - 1];
}

/**
 * The point a fraction `f` of a Bézier path edge's length from its origin
 * (walked as the half-edge runs), on the curve; `null` for another kind.
 * @internal
 */
export function bezierPathPointAt(he: HalfEdge, f: number): Vector3 | null {
    if (!isBezierKind(he.curve)) return null;
    const c = he.curve as RailCurveValue;
    const origin = he.twin ? he.twin.vertex.position : he.vertex.position;
    const forward = railPoint(c, 0).distanceToSquared(origin) <= railPoint(c, 1).distanceToSquared(origin);
    const t = table(c);
    const L = (forward ? f : 1 - f) * t[t.length - 1];
    let lo = 0, hi = t.length - 1;
    while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (t[mid] < L) lo = mid; else hi = mid;
    }
    const span = t[hi] - t[lo];
    const u = (lo + (span > 0 ? (L - t[lo]) / span : 0)) / LENGTH_CHORDS;
    return railPoint(c, Math.max(0, Math.min(1, u)));
}

/** Points a Bézier's curvature is read at. */
const CURVATURE_SAMPLES = 256;

/**
 * The smallest radius of curvature of a Bézier edge (by samples, the ends
 * included), `Infinity` for another kind or a straight one: where a swept
 * profile reaching further than it folds its strips.
 * @internal
 */
export function bezierMinRadiusOfCurvature(c: EdgeCurve): number {
    if (!isBezierKind(c)) return Infinity;
    const r = c as RailCurveValue;
    let best = Infinity;
    const h = 1 / (4 * CURVATURE_SAMPLES);
    for (let k = 0; k <= CURVATURE_SAMPLES; k++) {
        const t = Math.min(1 - h, Math.max(h, k / CURVATURE_SAMPLES));
        const d1 = railDerivative(r, t);
        const d2 = railDerivative(r, t + h).sub(railDerivative(r, t - h)).divideScalar(2 * h);
        const speed = d1.length();
        const bend = d1.cross(d2).length();
        if (bend > 0 && speed > 0) best = Math.min(best, (speed * speed * speed) / bend);
    }
    return best;
}
