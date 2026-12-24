/**
 * A STEP `OFFSET_SURFACE` of a B-spline surface (`stepBrep.ts`): the
 * points `S + d·N` (`N` the base's unit normal `S_u × S_v`) held as a
 * cubic B-spline fitted within a tolerance on the base's own knots, on the base's own `(u, v)`,
 * so the face's curves on the base serve it unchanged. An offset of a
 * B-spline is not a B-spline (ADR-114 D4): the fit is the surface as
 * near as it is asked to be, the edges' distance from it measured as any
 * edge's is.
 */
import type { ImportNurbsSurface, Vec3 } from '../ImportIR';
import { bsplineBasisAt, MAX_IMPORT_DEGREE, nurbsDomain, nurbsSurfacePoint } from '../importNurbs';
import { StepUnsupported, vec, type StepGeometry } from './stepGeometry';
import type { StepEntity } from '../../StepFile';
import { NURBS_DIFFERENCE_STEP, STEP_INVERT_DIFF_REL, STEP_OFFSET_AIM_REFINES, STEP_OFFSET_REFINES, STEP_OFFSET_SAMPLES_PER_PIECE } from '../../../math/tolerances/io';
import { UNIT_ZERO } from '../../../math/tolerances/basis';
import { hypot3 } from '../../../math/hypot';
import { say, sentences } from '../../../messages/say';

/**
 * The unit normal `S_u × S_v` of `s` at `(u, v)`, by differences inside its
 * domain; where it vanishes (a pole) the normal a hair in from it. A pole's
 * controls may agree only to the file's last digit: a difference no longer
 * than the points' rounding has no direction, and counts as none.
 * @internal
 */
export function nurbsUnitNormal(s: ImportNurbsSurface, u: number, v: number): Vec3 {
    const [u0, u1, v0, v1] = nurbsDomain(s);
    for (let k = 0; k < 4; k++) {
        // Toward the middle at each try, so a pole's normal is the limit of its neighbors'; beside a pole the
        // differences are short, so they are taken over a longer step.
        const step = k === 0 ? STEP_INVERT_DIFF_REL : NURBS_DIFFERENCE_STEP, hu = step * (u1 - u0), hv = step * (v1 - v0);
        const pull = k * NURBS_DIFFERENCE_STEP * (u1 - u0), pullV = k * NURBS_DIFFERENCE_STEP * (v1 - v0);
        const uu = u + (u < (u0 + u1) / 2 ? pull : -pull), vv = v + (v < (v0 + v1) / 2 ? pullV : -pullV);
        const ua = Math.max(u0, uu - hu), ub = Math.min(u1, uu + hu), va = Math.max(v0, vv - hv), vb = Math.min(v1, vv + hv);
        const P = nurbsSurfacePoint(s, ub, vv);
        const du = vec.sub(P, nurbsSurfacePoint(s, ua, vv)), dv = vec.sub(nurbsSurfacePoint(s, uu, vb), nurbsSurfacePoint(s, uu, va));
        if (Math.min(Math.hypot(...du), Math.hypot(...dv)) <= UNIT_ZERO * Math.hypot(...P)) continue;
        const Su = vec.mul(du, 1 / (ub - ua)), Sv = vec.mul(dv, 1 / (vb - va));
        const n = vec.cross(Su, Sv), l = Math.hypot(...n);
        if (l > UNIT_ZERO * Math.hypot(...Su) * Math.hypot(...Sv)) return vec.mul(n, 1 / l);
    }
    throw new Error('a surface whose normal vanishes about a point');
}

/**
 * How many `OFFSET_SURFACE`s may stand on one another before the reader
 * refuses the face: a writer stacks one or two, a cycle of references
 * stacks without end.
 * @internal
 */
export const MAX_OFFSET_NESTING = 8;

/**
 * The base surface of `offset`, an `OFFSET_SURFACE` standing `depth` offsets
 * deep; refused past {@link MAX_OFFSET_NESTING}.
 * @internal
 */
export function offsetBase(g: StepGeometry, offset: StepEntity, depth: number): StepEntity {
    if (depth >= MAX_OFFSET_NESTING) throw new StepUnsupported(offset.type, sentences(say('step-why.offsets-nested', { depth: MAX_OFFSET_NESTING })));
    return g.entity(offset.args[1], 'surface');
}

/**
 * The most controls an offset's fit may have in one direction
 * ({@link offsetNurbs}): its least squares solve a dense system of this
 * size, and it samples six times as many points each way. A count, not a
 * length.
 * @internal
 */
export const MAX_OFFSET_CONTROLS = 1024;

/**
 * `base` offset by `d` along its unit normal, as a cubic B-spline on
 * `base`'s domain within `tol`: least squares on knots at the base's own
 * (as many times as keep the base's smoothness there), each piece cut in
 * half where its fit is off, at most {@link STEP_OFFSET_REFINES} times.
 * An offset of an extrusion (its base straight one way, the normal the
 * same all along each line; `stepBrep` passes an `aim` only for one) is
 * then refined on toward `aim` across its curved direction alone, at most
 * {@link STEP_OFFSET_AIM_REFINES} times more: a thin wall's volume moves with the fit's mean distance,
 * which a fit only within `tol` leaves at a part in 10⁵ (ABC 74306).
 * A straight direction along which the offset stays straight (a
 * developable's rulings, where the normal does not turn) is never cut.
 * `error` is the worst distance seen between the samples.
 * @internal
 */
export function offsetNurbs(base: ImportNurbsSurface, d: number, tol: number, aim = tol): { surface: ImportNurbsSurface; error: number } {
    // The base's degree is checked before it is fitted: the fit's cost grows with it.
    const deg = Math.max(base.degreeU, base.degreeV);
    if (deg > MAX_IMPORT_DEGREE) throw new StepUnsupported('OFFSET_SURFACE', sentences(say('step-why.surface-degree-above', { degree: deg, max: MAX_IMPORT_DEGREE })));
    const [u0, u1, v0, v1] = nurbsDomain(base);
    const at = (u: number, v: number): Vec3 => vec.add(nurbsSurfacePoint(base, u, v), vec.mul(nurbsUnitNormal(base, u, v), d));
    // The base's breaks and their multiplicity, raised to a cubic's: a knot keeps the base's continuity there.
    const breaks = (k: readonly number[], deg: number, lo: number, hi: number): [number, number][] => {
        const out: [number, number][] = [];
        for (const t of k) {
            if (!(t > lo && t < hi)) continue;
            const last = out[out.length - 1];
            if (last && last[0] === t) last[1]++; else out.push([t, 1]);
        }
        return out.map(([t, m]) => [t, Math.min(3, m + 3 - deg)]);
    };
    let bu = breaks(base.knotsU, base.degreeU, u0, u1), bv = breaks(base.knotsV, base.degreeV, v0, v1);
    // An extrusion's straight direction: its fit there is exact, so only the other is refined toward `aim`.
    const straightU = base.degreeU === 1 && base.countU === 2, straightV = base.degreeV === 1 && base.countV === 2;
    const sweep = straightU !== straightV && aim < tol;
    // A straight direction along which the offset is straight too (a developable's rulings, where
    // the normal does not turn): its one cubic piece is the line, so it is never cut, and every
    // cut goes to the curved direction.
    const keepU = straightU && offsetStraight(at, [v0, v1], [u0, u1], true, aim);
    const keepV = straightV && offsetStraight(at, [u0, u1], [v0, v1], false, aim);
    let surface: ImportNurbsSurface | null = null, error = Infinity, toAim = false;
    for (let pass = 0, extra = 0; ; pass++) {
        const ku = knotVector(u0, u1, bu), kv = knotVector(v0, v1, bv);
        // A fit past the budget is not tried: its normal equations are dense, so its cost grows as the cube of
        // its controls. The first is refused; a finer one is not made, and the fit already made stands.
        if (ku.length - 4 > MAX_OFFSET_CONTROLS || kv.length - 4 > MAX_OFFSET_CONTROLS) {
            if (!surface) throw new StepUnsupported('OFFSET_SURFACE', sentences(say('step-why.fit-too-many-controls', { max: MAX_OFFSET_CONTROLS })));
            break;
        }
        const su = samplesOf(u0, u1, bu), sv = samplesOf(v0, v1, bv);
        const grid = su.map((u) => sv.map((v) => at(u, v)));
        const nU = ku.length - 4, nV = kv.length - 4;
        // Along v for each row of samples, then along u for each column of those.
        const rowsV = leastSquares(kv, nV, sv, grid);
        const columns = Array.from({ length: nV }, (_, j) => rowsV.map((r) => r[j]));
        // cols[j][i]: control (i, j).
        const cols = leastSquares(ku, nU, su, columns);
        const controls: Vec3[] = [];
        for (let i = 0; i < nU; i++) for (let j = 0; j < nV; j++) controls.push(cols[j][i]);
        const fit: ImportNurbsSurface = { degreeU: 3, degreeV: 3, countU: nU, countV: nV, controls, weights: controls.map(() => 1), knotsU: ku, knotsV: kv };
        // The fit checked halfway between its samples.
        const mid = (s: number[]) => s.slice(1).map((t, i) => (t + s[i]) / 2);
        const seen: { e: number; u: number; v: number }[] = [];
        let worst = 0;
        for (const u of mid(su)) for (const v of mid(sv)) {
            const e = Math.hypot(...vec.sub(nurbsSurfacePoint(fit, u, v), at(u, v)));
            seen.push({ e, u, v });
            worst = Math.max(worst, e);
        }
        if (!toAim) {
            surface = fit; error = worst;
            if (error <= tol) {
                if (!sweep || error <= aim) break;
                toAim = true;
            } else if (pass >= STEP_OFFSET_REFINES) break;
        } else {
            // Past `tol`, a finer fit is kept only where it is nearer.
            if (!(worst < error)) break;
            surface = fit; error = worst;
            if (error <= aim || ++extra >= STEP_OFFSET_AIM_REFINES) break;
        }
        // The pieces it is off in, cut in half (toward `aim`, a sweep's curved direction only).
        const target = toAim ? aim : tol;
        const badU = new Set<number>(), badV = new Set<number>();
        for (const x of seen) if (x.e > target) { badU.add(pieceOf(x.u, bu)); badV.add(pieceOf(x.v, bv)); }
        if (!keepU && (!toAim || !straightU)) bu = refine(u0, u1, bu, badU);
        if (!keepV && (!toAim || !straightV)) bv = refine(v0, v1, bv, badV);
    }
    return { surface: surface!, error };
}

/**
 * Whether the offset `at` is a straight line along one direction, over
 * `along`, at every sample across it (`across`, sampled as a fit is): its
 * middle on the chord of its ends within `tol`. `alongU` says which
 * parameter `along` is.
 */
function offsetStraight(at: (u: number, v: number) => Vec3, across: [number, number], along: [number, number], alongU: boolean, tol: number): boolean {
    const n = 4 * STEP_OFFSET_SAMPLES_PER_PIECE;
    for (let i = 0; i <= n; i++) {
        const c = across[0] + ((across[1] - across[0]) * i) / n;
        const p = (t: number) => (alongU ? at(t, c) : at(c, t));
        const a = p(along[0]), b = p(along[1]);
        for (const s of [0.25, 0.5, 0.75]) {
            const m = p(along[0] + (along[1] - along[0]) * s);
            if (Math.hypot(...vec.sub(m, vec.add(vec.mul(a, 1 - s), vec.mul(b, s)))) > tol) return false;
        }
    }
    return true;
}

/** A clamped cubic knot vector on [lo, hi] with `breaks` (value, multiplicity) inside. */
function knotVector(lo: number, hi: number, breaks: [number, number][]): number[] {
    return [lo, lo, lo, lo, ...breaks.flatMap(([t, m]) => Array.from({ length: m }, () => t)), hi, hi, hi, hi];
}

/** Sample parameters: {@link STEP_OFFSET_SAMPLES_PER_PIECE} a piece between the breaks, ends included. */
function samplesOf(lo: number, hi: number, breaks: [number, number][]): number[] {
    const ends = [lo, ...breaks.map(([t]) => t), hi], out: number[] = [lo];
    for (let i = 0; i + 1 < ends.length; i++) for (let k = 1; k <= STEP_OFFSET_SAMPLES_PER_PIECE; k++) out.push(ends[i] + ((ends[i + 1] - ends[i]) * k) / STEP_OFFSET_SAMPLES_PER_PIECE);
    return out;
}

/** The piece (between breaks) `t` lies in. */
function pieceOf(t: number, breaks: [number, number][]): number {
    let k = 0;
    while (k < breaks.length && t > breaks[k][0]) k++;
    return k;
}

/** The breaks with each piece in `bad` cut at its middle (a simple knot). */
function refine(lo: number, hi: number, breaks: [number, number][], bad: Set<number>): [number, number][] {
    const ends = [lo, ...breaks.map(([t]) => t), hi], out: [number, number][] = [];
    for (let i = 0; i + 1 < ends.length; i++) {
        if (bad.has(i)) out.push([(ends[i] + ends[i + 1]) / 2, 1]);
        if (i < breaks.length) out.push(breaks[i]);
    }
    return out;
}

/**
 * For each list of points (one at each parameter `ts`), the `n` controls
 * of the cubic B-spline on `knots` nearest them in least squares.
 */
function leastSquares(knots: number[], n: number, ts: number[], lists: Vec3[][]): Vec3[][] {
    const M = Array.from({ length: n }, () => new Array<number>(n).fill(0));
    const rows = ts.map((t) => bsplineBasisAt(knots, n, 3, t));
    for (const { first, N } of rows) for (let a = 0; a < N.length; a++) for (let b = 0; b < N.length; b++) M[first + a][first + b] += N[a] * N[b];
    const L = cholesky(M);
    return lists.map((pts) => {
        const rhs: Vec3[] = Array.from({ length: n }, () => [0, 0, 0]);
        rows.forEach(({ first, N }, s) => { for (let a = 0; a < N.length; a++) for (let c = 0; c < 3; c++) rhs[first + a][c] += N[a] * pts[s][c]; });
        return solveCholesky(L, rhs);
    });
}

/** The lower factor of a symmetric positive-definite matrix. */
function cholesky(M: number[][]): number[][] {
    const n = M.length, L = Array.from({ length: n }, () => new Array<number>(n).fill(0));
    for (let i = 0; i < n; i++) for (let j = 0; j <= i; j++) {
        let s = M[i][j];
        for (let k = 0; k < j; k++) s -= L[i][k] * L[j][k];
        L[i][j] = i === j ? Math.sqrt(Math.max(s, 0)) : s / L[j][j];
    }
    return L;
}

/** `x` with `L·Lᵀ·x = b`, three right-hand sides at once. */
function solveCholesky(L: number[][], b: Vec3[]): Vec3[] {
    const n = L.length, y: Vec3[] = [];
    for (let i = 0; i < n; i++) {
        const r: Vec3 = [b[i][0], b[i][1], b[i][2]];
        for (let k = 0; k < i; k++) for (let c = 0; c < 3; c++) r[c] -= L[i][k] * y[k][c];
        y.push([r[0] / L[i][i], r[1] / L[i][i], r[2] / L[i][i]]);
    }
    const x: Vec3[] = new Array(n);
    for (let i = n - 1; i >= 0; i--) {
        const r: Vec3 = [y[i][0], y[i][1], y[i][2]];
        for (let k = i + 1; k < n; k++) for (let c = 0; c < 3; c++) r[c] -= L[k][i] * x[k][c];
        x[i] = [r[0] / L[i][i], r[1] / L[i][i], r[2] / L[i][i]];
    }
    return x;
}

/**
 * The diagonal of a surface's control net's box: its size, for a
 * tolerance relative to it.
 * @internal
 */
export function netSize(s: ImportNurbsSurface): number {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const p of s.controls) for (let a = 0; a < 3; a++) { lo[a] = Math.min(lo[a], p[a]); hi[a] = Math.max(hi[a], p[a]); }
    return hypot3(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
}

/**
 * {@link offsetNurbs}, kept per `owner` (a file's read) by the offset's
 * entity and the base's numbers: a body whose strict read stops is read
 * again, a face at a time and then whole, and fitting each offset face
 * again was most of the read of a part with many (ABC 0007 72172). The
 * fit depends on nothing else, so a kept one is the one a new fit would
 * give; each caller gets its own copy of the surface.
 * @internal
 */
export function keptOffsetNurbs(owner: object, entity: number, base: ImportNurbsSurface, d: number, tol: number, aim: number): { surface: ImportNurbsSurface; error: number } {
    let kept = OFFSET_FITS.get(owner);
    if (!kept) OFFSET_FITS.set(owner, (kept = new Map()));
    const key = [entity, d, tol, aim, base.degreeU, base.degreeV, base.countU, base.countV, base.knotsU.join(), base.knotsV.join(), base.controls.map((c) => c.join()).join(';'), base.weights.join()].join('|');
    let fit = kept.get(key);
    if (!fit) kept.set(key, (fit = offsetNurbs(base, d, tol, aim)));
    const s = fit.surface;
    return { surface: { ...s, controls: s.controls.map((c) => [c[0], c[1], c[2]] as Vec3), weights: [...s.weights], knotsU: [...s.knotsU], knotsV: [...s.knotsV] }, error: fit.error };
}
const OFFSET_FITS = new WeakMap<object, Map<string, { surface: ImportNurbsSurface; error: number }>>();

