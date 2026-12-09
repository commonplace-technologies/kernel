/**
 * ADR-026 4c-8 — the outline of a disc drill's cutter as smooth curves.
 *
 * The drill is the prism over the disc's ring projected along the drill
 * axis onto a plane square to it. Built from the ring's render samples it
 * is a polygon prism, and the tunnel it cuts comes back as flat facets.
 * Here the projected ring is a closed run of a few Bezier segments (each a
 * least-squares fit of the exact ring with its ends on it), so the prism's
 * walls are smooth ruled faces meeting along their straight seams and the
 * Boolean's re-fit carries the tunnel as a curved wall. The projected ring
 * of a developed circle is not a conic (on a cylinder it is
 * `R·sin(r·cos t / R)` across), so the fit is an approximation: its degree
 * is raised until the outline is within {@link OUTLINE_REL} of the disc's
 * radius of the exact projected ring. Few segments, because every wall the
 * Boolean meets is tessellated on its own: a cutter of 64 cubic walls took
 * ten times as long as one of four.
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { BezierGeneralJSON } from './EdgeCurve';
import { APPROXIMATION_REL } from '../math/tolerances/basis';
import { solveLinear } from '../math/FaceFaceRoots';

/** How close the outline keeps to the exact projected ring, relative to the disc's radius. */
const OUTLINE_REL = APPROXIMATION_REL;
/** Segments of the outline (a quarter turn each: the fit converges fast on so smooth a curve). */
const SEGMENTS = 4;
/** The degrees tried, lowest first. */
const DEGREES = [5, 7, 9, 11, 13];
/** Exact points per segment the fit is made to, and checked against. */
const FIT_SAMPLES = 64;

/**
 * A closed smooth outline: `corners[i]` to `corners[(i + 1) % n]` along
 * `curves[i]`.
 * @internal
 */
export interface SmoothOutline {
    corners: Vector3[];
    curves: BezierGeneralJSON[];
    /** The largest distance measured from the exact projected ring. */
    error: number;
}

function binomials(n: number): number[] {
    const out = [1];
    for (let i = 1; i <= n; i++) out.push((out[i - 1] * (n - i + 1)) / i);
    return out;
}

/** The Bernstein basis of degree `n` at `s`. */
function bernstein(n: number, s: number, binom: readonly number[]): number[] {
    return binom.map((c, i) => c * s ** i * (1 - s) ** (n - i));
}

/**
 * The degree-`n` Bezier with ends `pts[0]` and `pts[last]` nearest the
 * points `pts` (at `s = k / last`) in least squares: its controls, or
 * `null` when the fit is singular.
 */
function fitSegment(pts: readonly Vector3[], n: number): Vector3[] | null {
    const binom = binomials(n);
    const m = pts.length - 1;
    const p0 = pts[0], pn = pts[m];
    const rows = pts.map((_, k) => bernstein(n, k / m, binom));
    // Normal equations for the inner controls 1..n−1.
    const size = n - 1;
    const M = Array.from({ length: size }, () => new Array<number>(size).fill(0));
    const rhs = [0, 1, 2].map(() => new Array<number>(size).fill(0));
    for (let k = 0; k <= m; k++) {
        const b = rows[k];
        const res = [0, 1, 2].map((c) => pts[k].getComponent(c) - b[0] * p0.getComponent(c) - b[n] * pn.getComponent(c));
        for (let i = 0; i < size; i++) {
            for (let j = 0; j < size; j++) M[i][j] += b[i + 1] * b[j + 1];
            for (let c = 0; c < 3; c++) rhs[c][i] += b[i + 1] * res[c];
        }
    }
    const sol = rhs.map((r) => solveLinear(M.map((row) => row.slice()), r));
    if (sol.some((x) => !x)) return null;
    const inner = Array.from({ length: size }, (_, i) => new Vector3(sol[0]![i], sol[1]![i], sol[2]![i]));
    return [p0.clone(), ...inner, pn.clone()];
}

function evalBezier(controls: readonly Vector3[], s: number, binom: readonly number[]): Vector3 {
    const b = bernstein(controls.length - 1, s, binom);
    const out = new Vector3();
    for (let i = 0; i < controls.length; i++) out.addScaledVector(controls[i], b[i]);
    return out;
}

/**
 * The outline of the closed curve `at(t)`, `t ∈ [0, 1)` periodic, within
 * `OUTLINE_REL · radius` of it, or `null` when no degree tried is.
 * @internal
 */
export function smoothClosedOutline(at: (ts: readonly number[]) => Vector3[], radius: number): SmoothOutline | null {
    const tol = OUTLINE_REL * radius;
    const ts = Array.from({ length: SEGMENTS * FIT_SAMPLES }, (_, k) => k / (SEGMENTS * FIT_SAMPLES));
    const pts = at(ts);
    // Each segment's exact points, both ends included; and the midpoints between them, to check.
    const seg = (k: number) => Array.from({ length: FIT_SAMPLES + 1 }, (_, i) => pts[(k * FIT_SAMPLES + i) % pts.length]);
    const mids = at(ts.map((t) => t + 0.5 / (SEGMENTS * FIT_SAMPLES)));
    for (const n of DEGREES) {
        const binom = binomials(n);
        const curves: BezierGeneralJSON[] = [];
        let error = 0;
        for (let k = 0; k < SEGMENTS && error <= tol; k++) {
            const controls = fitSegment(seg(k), n);
            if (!controls) { error = Infinity; break; }
            curves.push({ type: 'bezier-general', controls: controls.map((p) => [p.x, p.y, p.z]) });
            for (let i = 0; i < FIT_SAMPLES; i++) {
                error = Math.max(error, evalBezier(controls, (i + 0.5) / FIT_SAMPLES, binom).distanceTo(mids[k * FIT_SAMPLES + i]));
            }
        }
        if (error <= tol) {
            return { corners: Array.from({ length: SEGMENTS }, (_, k) => pts[k * FIT_SAMPLES].clone()), curves, error };
        }
    }
    return null;
}

/**
 * The outline of a closed run of open stretches (a piece of a circle's
 * boundary: corners where the stretches meet), `stretches[i].at(t)`,
 * `t ∈ [0, 1]`, from corner `i` to corner `i + 1`, cut into
 * `stretches[i].segments` curves; within `OUTLINE_REL · radius` of it, or
 * `null` when no degree tried is. The corners are the stretches' exact
 * ends, so the cutter's seams run through them.
 * @internal
 */
export function smoothPiecewiseOutline(
    stretches: ReadonlyArray<{ at: (ts: readonly number[]) => Vector3[]; segments: number }>,
    radius: number,
): SmoothOutline | null {
    const tol = OUTLINE_REL * radius;
    const runs: Array<{ pts: Vector3[]; mids: Vector3[] }> = [];
    for (const s of stretches) {
        for (let k = 0; k < s.segments; k++) {
            const ts = Array.from({ length: FIT_SAMPLES + 1 }, (_, i) => (k + i / FIT_SAMPLES) / s.segments);
            runs.push({ pts: s.at(ts), mids: s.at(ts.slice(0, -1).map((t) => t + 0.5 / (FIT_SAMPLES * s.segments))) });
        }
    }
    // Each run ends where the next begins: two stretches meet at a corner
    // only to their own solves' rounding, and the cutter's corner is one point.
    runs.forEach((run, k) => { run.pts[run.pts.length - 1] = runs[(k + 1) % runs.length].pts[0]; });
    for (const n of DEGREES) {
        const binom = binomials(n);
        const curves: BezierGeneralJSON[] = [];
        let error = 0;
        for (const run of runs) {
            const controls = fitSegment(run.pts, n);
            if (!controls) { error = Infinity; break; }
            curves.push({ type: 'bezier-general', controls: controls.map((p) => [p.x, p.y, p.z]) });
            for (let i = 0; i < FIT_SAMPLES; i++) {
                error = Math.max(error, evalBezier(controls, (i + 0.5) / FIT_SAMPLES, binom).distanceTo(run.mids[i]));
            }
            if (error > tol) break;
        }
        if (error <= tol) return { corners: runs.map((r) => r.pts[0].clone()), curves, error };
    }
    return null;
}
