/**
 * Plan 114 writer gap 4: a `surface-trim` edge (offset 0) on a `uv-line` or
 * a `uv-arc`, written as the exact curve it is wherever one exists, instead
 * of a fitted cubic.
 *
 * - A ruling (`u` constant) is a straight line, on any host.
 * - A constant-`v` line on a right cylinder or cone (`circularRailPair`) is
 *   a circle: its center and radius are the rails' at `v`, its angles the
 *   rails' at the line's `u` range.
 * - On a host whose rails are single Bézier spans (polynomial or rational,
 *   the kernel's `u` their own parameter), `S(uv(σ))` is a rational
 *   polynomial in a parameter `σ` of the chart curve: linear for a
 *   `uv-line`, the rational quadratic of a circle for a `uv-arc` (one piece
 *   per quarter turn). Its degree is `q·(degU + 1)` (`q` the chart curve's
 *   degree, `degU` the surface's in `u` over the common denominator); its
 *   denominator `D = W^(degU + 1)·wA(u)·wB(u)`, `W` the chart curve's own.
 *   Numerator and denominator are interpolated in the Bernstein basis from
 *   `degree + 1` samples of `S·D` and `D`, which a polynomial of that
 *   degree is, exactly.
 *
 * Every result is checked against the host's own `S(u, v)` at many
 * parameters; a miss past `RESOLUTION_REL` of the size returns `null` and
 * the caller fits, as before. A conic host's `u` is its angle fraction, not
 * a rational parameter, so a sloped line or an arc on it stays fitted
 * (plan 114 (a)).
 */
import { Vector3 } from '@commonplace-technologies/kernel/step-support';
import type { ArcCurve, SurfaceTrim } from '@commonplace-technologies/kernel/step-support';
import type { CircularRailPair } from '@commonplace-technologies/kernel/step-support';
import { railPairPoint, type RailPairValue } from '@commonplace-technologies/kernel/step-support';
import { FLOAT64_EPSILON, PARAM_RESOLUTION, RESOLUTION_REL, UNIT_ZERO } from '@commonplace-technologies/kernel/step-support';
import { curveNurbs, evalNurbs, type Nurbs } from './StepNurbs';
import { libm } from '@commonplace-technologies/kernel/step-support';

/**
 * The exact form of a trim's chart curve on its host, in the host's local
 * frame: a straight line, a circle, or a rational B-spline, each running
 * from the chart curve's start (`uv(0)`) to its end. `null` when there is
 * none, or when it does not check.
 * @internal
 */
export type ExactTrim = { kind: 'line'; a: Vector3; b: Vector3 } | { kind: 'circle'; arc: ArcCurve } | { kind: 'nurbs'; nurbs: Nurbs };

type Chart = SurfaceTrim['uvCurve'];

/** Chart coordinates this close are one (the chart is the unit square). */
const CHART_LEVEL = 64 * FLOAT64_EPSILON;

/** The chart curve's `(u, v)` at its own parameter `t` (angle-linear for an arc). */
function chartAt(c: Chart, t: number): [number, number] | null {
    if (c.type === 'uv-line') return [c.start[0] + t * (c.end[0] - c.start[0]), c.start[1] + t * (c.end[1] - c.start[1])];
    if (c.type === 'uv-arc') {
        const a = c.startAngle + t * c.sweepAngle;
        return [c.center[0] + c.radius * libm.cos(a), c.center[1] + c.radius * libm.sin(a)];
    }
    return null;
}

const binom = (n: number, k: number): number => {
    let r = 1;
    for (let i = 1; i <= k; i++) r = (r * (n - k + i)) / i;
    return r;
};
const bernstein = (n: number, k: number, t: number): number => binom(n, k) * t ** k * (1 - t) ** (n - k);

/** Solve `M x = b` for each column of `b` (Gaussian elimination, partial pivoting). */
function solve(m: number[][], rhs: number[][]): number[][] | null {
    const n = m.length;
    const a = m.map((row, i) => [...row, ...rhs[i]]);
    const w = a[0].length;
    for (let c = 0; c < n; c++) {
        let p = c;
        for (let r = c + 1; r < n; r++) if (Math.abs(a[r][c]) > Math.abs(a[p][c])) p = r;
        if (!(Math.abs(a[p][c]) > 0)) return null;
        [a[c], a[p]] = [a[p], a[c]];
        for (let r = 0; r < n; r++) {
            if (r === c) continue;
            const f = a[r][c] / a[c][c];
            if (f !== 0) for (let k = c; k < w; k++) a[r][k] -= f * a[c][k];
        }
    }
    return a.map((row, i) => row.slice(n).map((x) => x / row[i]));
}

/** A single-span rail as a Bézier: its degree and its weight function (1 when polynomial). */
function bezierRail(n: Nurbs | null): { degree: number; rational: boolean; w: (u: number) => number } | null {
    if (!n || n.conic || n.knots.length !== 2 * (n.degree + 1)) return null;
    const k0 = n.knots[0], k1 = n.knots[n.knots.length - 1];
    if (k0 !== 0 || k1 !== 1) return null;
    const ws = n.weights;
    if (!ws || ws.every((x) => x === ws[0])) return { degree: n.degree, rational: false, w: () => 1 };
    return { degree: n.degree, rational: true, w: (u) => ws.reduce((s, wk, k) => s + wk * bernstein(n.degree, k, u), 0) };
}

/**
 * One piece of the chart curve, `σ ∈ [0, 1] → (u, v)` with its own
 * denominator `W(σ)` and degree `q`.
 */
interface Piece { q: number; uv: (s: number) => [number, number]; W: (s: number) => number }

/** The chart curve as rational pieces: one line, or quarter turns of an arc. */
function pieces(c: Chart): Piece[] | null {
    if (c.type === 'uv-line') {
        return [{ q: 1, uv: (s) => chartAt(c, s)!, W: () => 1 }];
    }
    if (c.type !== 'uv-arc' || !(c.radius > 0)) return null;
    const n = Math.max(1, Math.ceil(Math.abs(c.sweepAngle) / (Math.PI / 2) - PARAM_RESOLUTION));
    const out: Piece[] = [];
    for (let i = 0; i < n; i++) {
        const a0 = c.startAngle + (i / n) * c.sweepAngle;
        const th = c.sweepAngle / n;
        const at = (a: number): [number, number] => [c.center[0] + c.radius * libm.cos(a), c.center[1] + c.radius * libm.sin(a)];
        const p0 = at(a0), p2 = at(a0 + th);
        const wm = libm.cos(th / 2);
        const am = a0 + th / 2;
        const p1: [number, number] = [c.center[0] + (c.radius / wm) * libm.cos(am), c.center[1] + (c.radius / wm) * libm.sin(am)];
        const W = (s: number) => (1 - s) * (1 - s) + 2 * wm * s * (1 - s) + s * s;
        out.push({
            q: 2,
            W,
            uv: (s) => {
                const b0 = (1 - s) * (1 - s), b1 = 2 * wm * s * (1 - s), b2 = s * s, d = b0 + b1 + b2;
                return [(b0 * p0[0] + b1 * p1[0] + b2 * p2[0]) / d, (b0 * p0[1] + b1 * p1[1] + b2 * p2[1]) / d];
            },
        });
    }
    return out;
}

/** `S(uv(σ))` over one piece as a rational Bézier of degree `d`, by interpolation. */
function pieceBezier(pair: RailPairValue, p: Piece, d: number, D: (s: number) => number): { controls: Vector3[]; weights: number[] } | null {
    const rows: number[][] = [], rhs: number[][] = [];
    for (let j = 0; j <= d; j++) {
        const s = j / d;
        rows.push(Array.from({ length: d + 1 }, (_, k) => bernstein(d, k, s)));
        const [u, v] = p.uv(s);
        const w = D(s);
        const x = railPairPoint(pair, u, v);
        rhs.push([x.x * w, x.y * w, x.z * w, w]);
    }
    const sol = solve(rows, rhs);
    if (!sol || sol.some((r) => !(r[3] > 0))) return null;
    return { controls: sol.map((r) => new Vector3(r[0] / r[3], r[1] / r[3], r[2] / r[3])), weights: sol.map((r) => r[3]) };
}

/** `size` of the host, for the check's tolerance: its rails' extent. */
function hostSize(pair: RailPairValue): number {
    const pts = [0, 0.5, 1].flatMap((u) => [railPairPoint(pair, u, 0), railPairPoint(pair, u, 1)]);
    let s = 0;
    for (const a of pts) for (const b of pts) s = Math.max(s, a.distanceTo(b));
    return s || 1;
}

/**
 * The exact curve of `trim` on the host whose rails are `pair` (in the
 * kernel's pairing), or `null`. `circular` is the host as a cylinder or
 * cone when it is one.
 * @internal
 */
export function exactTrimCurve(trim: SurfaceTrim, pair: RailPairValue, circular: CircularRailPair | null): ExactTrim | null {
    if (trim.offset !== undefined && trim.offset !== 0) return null;
    const c = trim.uvCurve;
    if (c.type !== 'uv-line' && c.type !== 'uv-arc') return null;
    const tol = RESOLUTION_REL * hostSize(pair);
    const S = (t: number) => { const uv = chartAt(c, t)!; return railPairPoint(pair, uv[0], uv[1]); };
    const checks = (at: (t: number) => Vector3, n = 32): boolean => {
        for (let i = 0; i <= n; i++) if (at(i / n).distanceTo(S(i / n)) > tol) return false;
        return true;
    };
    // A chart coordinate that a cut left a few ulps apart is constant: the checks below hold it to the host.
    const level = (a: number, b: number) => Math.abs(a - b) <= CHART_LEVEL;
    if (c.type === 'uv-line' && level(c.start[0], c.end[0])) {
        // A ruling: straight on every rail pair.
        const a = S(0), b = S(1);
        return checks((t) => a.clone().lerp(b, t)) ? { kind: 'line', a, b } : null;
    }
    if (c.type === 'uv-line' && level(c.start[1], c.end[1]) && circular) {
        const m = circular, v = (c.start[1] + c.end[1]) / 2;
        const n = new Vector3(m.nx, m.ny, m.nz), e = new Vector3(m.ex, m.ey, m.ez);
        const arc: ArcCurve = {
            type: 'arc',
            center: new Vector3(m.ox, m.oy, m.oz).addScaledVector(n, m.zA + v * (m.zB - m.zA)),
            normal: n,
            radius: m.rA + v * (m.rB - m.rA),
            startAngle: m.a0 + c.start[0] * m.w,
            sweepAngle: (c.end[0] - c.start[0]) * m.w,
            refAxis: e,
        };
        if (!(arc.radius > 0)) return null;
        const f = n.clone().cross(e);
        const at = (t: number) => {
            const a = arc.startAngle + t * arc.sweepAngle;
            return arc.center.clone().addScaledVector(e, arc.radius * libm.cos(a)).addScaledVector(f, arc.radius * libm.sin(a));
        };
        return checks(at) ? { kind: 'circle', arc } : null;
    }
    // A host of single Bézier spans, the kernel's u their parameter.
    const ra = bezierRail(curveNurbs(pair.railA)), rb = bezierRail(curveNurbs(pair.railB));
    if (!ra || !rb) return null;
    const degU = Math.max(ra.degree + (rb.rational ? rb.degree : 0), rb.degree + (ra.rational ? ra.degree : 0));
    const ps = pieces(c);
    if (!ps) return null;
    const d = ps[0].q * (degU + 1);
    const controls: Vector3[] = [], weights: number[] = [], knots: number[] = Array(d + 1).fill(0);
    for (let i = 0; i < ps.length; i++) {
        const p = ps[i];
        const D = (s: number) => { const [u] = p.uv(s); return p.W(s) ** (degU + 1) * ra.w(u) * rb.w(u); };
        const b = pieceBezier(pair, p, d, D);
        if (!b) return null;
        // Pieces join at their shared end: a knot of multiplicity d.
        const from = i === 0 ? 0 : 1;
        controls.push(...b.controls.slice(from));
        weights.push(...b.weights.slice(from));
        if (i > 0) knots.push(...Array(d).fill(i / ps.length));
    }
    knots.push(...Array(d + 1).fill(1));
    const rational = weights.some((w) => Math.abs(w - weights[0]) > UNIT_ZERO * Math.abs(weights[0]));
    const nurbs: Nurbs = { degree: d, knots, controls, weights: rational ? weights : null };
    // The piece parameter is not the chart's own (an arc's is not angle-linear): check by angle.
    const at = c.type === 'uv-line' ? (t: number) => evalNurbs(nurbs, t) : null;
    if (at) return checks(at) ? { kind: 'nurbs', nurbs } : null;
    // An arc: each sample of the chart lies on the curve at the piece parameter of its angle.
    if (c.type !== 'uv-arc') return null;
    const arc = c;
    const n = ps.length;
    const sweepPer = arc.sweepAngle / n;
    for (let j = 0; j <= 32; j++) {
        const t = j / 32;
        const i = Math.min(n - 1, Math.floor(t * n));
        const sigma = sigmaAtAngle((t * n - i) * Math.abs(sweepPer), Math.abs(sweepPer));
        if (evalNurbs(nurbs, (i + sigma) / n).distanceTo(S(t)) > tol) return null;
    }
    return { kind: 'nurbs', nurbs };
}

/**
 * The parameter `σ` at which the rational quadratic of a circular arc of
 * sweep `th` (middle weight `cos(th/2)`) reaches angle `phi` from its
 * start: monotone in `σ`, found by bisection on the unit arc.
 */
function sigmaAtAngle(phi: number, th: number): number {
    if (!(th > 0)) return 0;
    const wm = libm.cos(th / 2);
    const p1 = [1, libm.tan(th / 2)], p2 = [libm.cos(th), libm.sin(th)];
    const angle = (s: number) => {
        const b0 = (1 - s) * (1 - s), b1 = 2 * wm * s * (1 - s), b2 = s * s;
        return libm.atan2(b1 * p1[1] + b2 * p2[1], b0 + b1 * p1[0] + b2 * p2[0]);
    };
    let lo = 0, hi = 1;
    for (let k = 0; k < 60; k++) {
        const mid = (lo + hi) / 2;
        if (angle(mid) < phi) lo = mid; else hi = mid;
    }
    return (lo + hi) / 2;
}
