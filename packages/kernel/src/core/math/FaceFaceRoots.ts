/**
 * Small numeric helpers of the face × face solver
 * (`FaceFaceIntersection.ts`): a dense linear solve, the sign changes of
 * a function along a track, and the Levenberg–Marquardt step's normal
 * equations solved in scratch.
 * @internal
 */
import { Vector3 } from './linear';

/**
 * `M·x = r` by Gaussian elimination with partial pivoting; `null` when singular.
 * @internal
 */
export function solveLinear(M: number[][], r: number[]): number[] | null {
    const n = r.length;
    if (n > MAX_SMALL) return solveLinearRows(M, r);
    // The rows in one scratch block, `w` numbers each: the same steps in
    // the same order as {@link solveLinearRows}, so the same bits, without
    // a row array per row and per solve (the march's Newton solves are
    // most of a face × face intersection).
    const w = n + 1, a = AUG;
    for (let i = 0; i < n; i++) {
        const row = M[i];
        for (let j = 0; j < n; j++) a[i * w + j] = row[j];
        a[i * w + n] = r[i];
    }
    const x = new Array<number>(n).fill(0);
    return solveAugmentedInto(n, x) ? x : null;
}

/**
 * The augmented system in the scratch block's first `n` rows of `n + 1`
 * numbers solved into `x` (`false` when singular or not finite):
 * {@link solveLinear}'s elimination and back substitution, the same steps
 * in the same order. A caller that fills the block itself solves with no
 * array at all.
 * @internal
 */
export function solveAugmentedInto(n: number, x: { [i: number]: number }): boolean {
    const w = n + 1, a = AUG;
    for (let c = 0; c < n; c++) {
        let p = c;
        for (let i = c + 1; i < n; i++) if (Math.abs(a[i * w + c]) > Math.abs(a[p * w + c])) p = i;
        const pivot = a[p * w + c];
        if (!(Math.abs(pivot) > 0) || !Number.isFinite(pivot)) return false;
        if (p !== c) {
            for (let j = 0; j <= n; j++) {
                const t = a[c * w + j];
                a[c * w + j] = a[p * w + j];
                a[p * w + j] = t;
            }
        }
        for (let i = c + 1; i < n; i++) {
            const f = a[i * w + c] / a[c * w + c];
            for (let j = c; j <= n; j++) a[i * w + j] -= f * a[c * w + j];
        }
    }
    for (let i = n - 1; i >= 0; i--) {
        let s = a[i * w + n];
        for (let j = i + 1; j < n; j++) s -= a[i * w + j] * x[j];
        x[i] = s / a[i * w + i];
    }
    for (let i = 0; i < n; i++) if (!Number.isFinite(x[i])) return false;
    return true;
}

/** The largest system {@link solveLinear} solves in its scratch block. */
const MAX_SMALL = 4;
const AUG = new Float64Array(MAX_SMALL * (MAX_SMALL + 1));

/** {@link solveLinear} on row arrays, for a system past the scratch block. */
function solveLinearRows(M: number[][], r: number[]): number[] | null {
    const n = r.length;
    const a = M.map((row, i) => [...row, r[i]]);
    for (let c = 0; c < n; c++) {
        let p = c;
        for (let i = c + 1; i < n; i++) if (Math.abs(a[i][c]) > Math.abs(a[p][c])) p = i;
        if (!(Math.abs(a[p][c]) > 0) || !Number.isFinite(a[p][c])) return null;
        [a[c], a[p]] = [a[p], a[c]];
        for (let i = c + 1; i < n; i++) {
            const f = a[i][c] / a[c][c];
            for (let j = c; j <= n; j++) a[i][j] -= f * a[c][j];
        }
    }
    const x = new Array<number>(n).fill(0);
    for (let i = n - 1; i >= 0; i--) {
        let s = a[i][n];
        for (let j = i + 1; j < n; j++) s -= a[i][j] * x[j];
        x[i] = s / a[i][i];
    }
    return x.every(Number.isFinite) ? x : null;
}

interface V3 { readonly x: number; readonly y: number; readonly z: number }

/** The coordinates {@link newtonStep} moves: all four, or all but the one held. */
const ALL: readonly number[] = [0, 1, 2, 3];
const FREE: readonly (readonly number[])[] = [0, 1, 2, 3].map((fix) => ALL.filter((i) => i !== fix));

/**
 * One Newton step of the face × face march (`FaceFaceIntersection.ts`):
 * `F = S_A − S_B = 0` in the Jacobian's columns `S_u, S_v, −S_s, −S_t`,
 * with `T·(S_A − P0) = 0` or coordinate `fix` held. The step on the
 * coordinates `idx` moves (`null` when singular). Read component by
 * component: the same values as the vectors, with no vector cloned.
 * @internal
 */
export function newtonStep(
    e: { PA: V3; PB: V3; su: V3; sv: V3; ss: V3; st: V3 },
    constraint: { T: V3; P0: V3 } | { fix: number },
): { step: number[] | null; idx: readonly number[] } {
    const { PA, PB, su, sv, ss, st } = e;
    // The system in scratch rows (`solveLinear` copies them before it
    // works): the same numbers as columns `S_u, S_v, −S_s, −S_t` read row
    // by row, with no array per column, row and step.
    const c = COLS;
    c[0] = su.x; c[1] = su.y; c[2] = su.z; c[3] = sv.x; c[4] = sv.y; c[5] = sv.z;
    c[6] = -ss.x; c[7] = -ss.y; c[8] = -ss.z; c[9] = -st.x; c[10] = -st.y; c[11] = -st.z;
    if ('fix' in constraint) {
        const fix = constraint.fix;
        const idx = FREE[fix] ?? ALL.filter((i) => i !== fix);
        const M = M3, F = F3;
        for (let r = 0; r < 3; r++) for (let k = 0; k < 3; k++) M[r][k] = c[idx[k] * 3 + r];
        F[0] = PA.x - PB.x; F[1] = PA.y - PB.y; F[2] = PA.z - PB.z;
        return { step: solveLinear(M, F), idx };
    }
    const M = M4, F = F4;
    for (let r = 0; r < 3; r++) for (let k = 0; k < 4; k++) M[r][k] = c[k * 3 + r];
    const T = constraint.T, P0 = constraint.P0;
    M[3][0] = T.x * su.x + T.y * su.y + T.z * su.z; M[3][1] = T.x * sv.x + T.y * sv.y + T.z * sv.z; M[3][2] = 0; M[3][3] = 0;
    F[0] = PA.x - PB.x; F[1] = PA.y - PB.y; F[2] = PA.z - PB.z;
    F[3] = T.x * (PA.x - P0.x) + T.y * (PA.y - P0.y) + T.z * (PA.z - P0.z);
    return { step: solveLinear(M, F), idx: ALL };
}
const COLS = new Float64Array(12);
const M3 = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], F3 = [0, 0, 0];
const M4 = [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]], F4 = [0, 0, 0, 0];

/**
 * Sign changes of `h` on `[s0, s1]`, at two agreeing sample resolutions,
 * each bisected to rounding. A change narrowed at one resolution is kept for
 * the next: a finer bracket that holds a pair already narrowed, with the
 * same classes at its ends, has its change there. Bisection, not a faster
 * root finder: each read of `h` is a point of the track (often a Newton
 * solve onto both surfaces), memoized by parameter, and the dyadic points
 * bisection reads are shared by every boundary piece and both regions read
 * on the same track; measured, interpolated reads missed that memo and
 * doubled a self-crossing Revolve's time.
 *
 * `keep(lo, hi)`: whether a change sampled between `lo` and `hi` is wanted;
 * one it rejects is not bisected and not returned (it still counts when two
 * resolutions are compared).
 *
 * `touch(s)`: whether the point at `s` is within tolerance of the zero set.
 * Given, a dip the samples step over is searched too (`grazes`).
 * @internal
 */
export function signChanges(
    h: (s: number) => number, s0: number, s1: number, keep?: (lo: number, hi: number) => boolean, touch?: (s: number) => boolean,
): number[] {
    const narrowed: Array<{ lo: number; hi: number; from: boolean }> = [];
    const run = (n: number): number[] => {
        const out: number[] = [];
        let prevS = s0, prevH = h(s0), prev = prevH > 0;
        for (let i = 1; i <= n; i++) {
            const s = s0 + ((s1 - s0) * i) / n;
            const hs = h(s), c = hs > 0;
            if (c !== prev && keep && !keep(prevS, s)) {
                // Counted (the resolutions agree on every change), not narrowed.
                out.push(NaN);
            } else if (c !== prev) {
                let r = narrowed.find((k) => k.from === prev && prevS <= k.lo && k.hi <= s);
                if (!r) {
                    let lo = prevS, hi = s;
                    for (let k = 0; k < 200; k++) {
                        const m = (lo + hi) / 2;
                        if (m <= lo || m >= hi) break;
                        if ((h(m) > 0) === prev) lo = m; else hi = m;
                    }
                    r = { lo, hi, from: prev };
                    narrowed.push(r);
                }
                out.push((r.lo + r.hi) / 2);
            }
            prev = c; prevS = s; prevH = hs;
        }
        return out;
    };
    const narrowedOnly = (cuts: number[]): number[] => (keep ? cuts.filter((c) => !Number.isNaN(c)) : cuts);
    let prev = run(16), n = 16;
    for (let m = 32; m <= 256; m *= 2) {
        const cur = run(m);
        if (cur.length === prev.length) { prev = cur; n = m; break; }
        prev = cur; n = m;
    }
    if (!touch) return narrowedOnly(prev);
    return [...narrowedOnly(prev), ...grazes(h, s0, s1, n, touch, keep)].sort((a, b) => a - b);
}

/**
 * The crossings of a dip the samples step over: where three samples have
 * an extremum on one side and the parabola through them reaches the other,
 * the extremum is found by golden-section search, and a dip past zero
 * that `touch` does not call a touch is two crossings, bisected either
 * side (a section grazing inside a face's edge for a few thousandths of
 * its length: fuzz hunt fb9ff3ce53).
 */
function grazes(
    h: (s: number) => number, s0: number, s1: number, n: number, touch: (s: number) => boolean, keep?: (lo: number, hi: number) => boolean,
): number[] {
    const out: number[] = [];
    const at = (i: number) => s0 + ((s1 - s0) * i) / n;
    const bisect = (lo: number, hi: number, from: boolean): number => {
        for (let k = 0; k < 200; k++) {
            const m = (lo + hi) / 2;
            if (m <= lo || m >= hi) break;
            if ((h(m) > 0) === from) lo = m; else hi = m;
        }
        return (lo + hi) / 2;
    };
    // The extremum on [lo, hi] by golden-section search: a dip past zero there that is no touch is two crossings.
    const dip = (lo: number, hi: number, side: boolean): void => {
        const sg = side ? 1 : -1, [l0, h0] = [lo, hi];
        const g = (Math.sqrt(5) - 1) / 2;
        let x1 = hi - g * (hi - lo), x2 = lo + g * (hi - lo), f1 = sg * h(x1), f2 = sg * h(x2);
        for (let k = 0; k < 60 && x2 > x1; k++) {
            if (f1 < f2) { hi = x2; x2 = x1; f2 = f1; x1 = hi - g * (hi - lo); f1 = sg * h(x1); }
            else { lo = x1; x1 = x2; f1 = f2; x2 = lo + g * (hi - lo); f2 = sg * h(x2); }
        }
        const xm = f1 < f2 ? x1 : x2;
        const hm = h(xm);
        if (hm === 0 || (hm > 0) === side || touch(xm)) return;
        if (keep && !keep(l0, h0)) return;
        out.push(bisect(l0, xm, side), bisect(xm, h0, !side));
    };
    for (let i = 1; i < n; i++) {
        const a = h(at(i - 1)), b = h(at(i)), c = h(at(i + 1));
        const side = b > 0;
        if ((a > 0) !== side || (c > 0) !== side) continue;
        const sg = side ? 1 : -1;
        if (!(sg * b < sg * a && sg * b <= sg * c)) continue;
        const curv = a + c - 2 * b;
        if (sg * curv <= 0) continue;
        const vertex = b - ((c - a) * (c - a)) / (8 * curv);
        if (sg * vertex > 0.25 * sg * b) continue;
        dip(at(i - 1), at(i + 1), side);
    }
    // At an end of the span, nearer zero than the sample beside it, the dip may lie between the two (fuzz hunt
    // d51db0e2ea: a cone's section by a cylinder's end cap, 4.3e-5 inside its rim over a ninth of the first step).
    for (const [e, f] of [[0, 1], [n, n - 1]] as const) {
        const a = h(at(e)), b = h(at(f));
        if (n > 1 && (a > 0) === (b > 0) && Math.abs(a) < Math.abs(b)) dip(Math.min(at(e), at(f)), Math.max(at(e), at(f)), a > 0);
    }
    return out;
}

/**
 * The Levenberg–Marquardt step's Jacobian and normal matrix for the face ×
 * face march (`FaceFaceIntersection.ts` `lmSolve`): `J` (3 × 4, row-major)
 * has the columns `S_u, S_v, −S_s, −S_t`, a held coordinate's column zero,
 * and `JJ = J·Jᵀ` (3 × 3), each sum taken from 0 in column order.
 * @internal
 */
export function lmNormals(su: V3, sv: V3, ss: V3, st: V3, held: readonly boolean[], J: Float64Array, JJ: Float64Array): void {
    for (let r = 0; r < 3; r++) {
        const c = r === 0 ? 'x' : r === 1 ? 'y' : 'z';
        J[r * 4] = held[0] ? 0 : su[c];
        J[r * 4 + 1] = held[1] ? 0 : sv[c];
        J[r * 4 + 2] = held[2] ? 0 : -ss[c];
        J[r * 4 + 3] = held[3] ? 0 : -st[c];
    }
    for (let r = 0; r < 3; r++) {
        for (let s = 0; s < 3; s++) {
            let acc = 0;
            for (let k = 0; k < 4; k++) acc = acc + J[r * 4 + k] * J[s * 4 + k];
            JJ[r * 3 + s] = acc;
        }
    }
}

/**
 * The damped step `dx = Jᵀ·y`, `(JJ + μ·I)·y = F`, into `dx`; `false`
 * where the system is singular. The same steps as `solveLinear` on the
 * damped rows.
 * @internal
 */
export function lmDirectionInto(J: Float64Array, JJ: Float64Array, mu: number, f0: number, f1: number, f2: number, y: Float64Array, dx: Float64Array): boolean {
    const a = AUG;
    for (let i = 0; i < 3; i++) {
        for (let j = 0; j < 3; j++) a[i * 4 + j] = JJ[i * 3 + j] + (i === j ? mu : 0);
        a[i * 4 + 3] = i === 0 ? f0 : i === 1 ? f1 : f2;
    }
    if (!solveAugmentedInto(3, y)) return false;
    for (let c = 0; c < 4; c++) dx[c] = J[c] * y[0] + J[4 + c] * y[1] + J[8 + c] * y[2];
    return true;
}

/**
 * Both surfaces' points and partials at one point of the march (`S_A`, `S_B`, `S_u`, `S_v`, `S_s`, `S_t`).
 * @internal
 */
export interface LmEv { PA: Vector3; PB: Vector3; su: Vector3; sv: Vector3; ss: Vector3; st: Vector3 }

/**
 * A fresh {@link LmEv}.
 * @internal
 */
export const evInto = (): LmEv => ({ PA: new Vector3(), PB: new Vector3(), su: new Vector3(), sv: new Vector3(), ss: new Vector3(), st: new Vector3() });

/**
 * What one Levenberg–Marquardt solve reads into: two readings, `J`, `JJ`, `y` and `dx`.
 * @internal
 */
export interface LmScratch { evs: LmEv[]; J: Float64Array; JJ: Float64Array; y: Float64Array; dx: Float64Array }

let lmFree: LmScratch | null = null;

/**
 * Scratch for one solve: the kept one when free, else a new one (a solve
 * nested inside a surface read while the kept one is out). Give it back
 * with {@link lmScratchGive}.
 * @internal
 */
export function lmScratchTake(): LmScratch {
    const sc = lmFree ?? { evs: [evInto(), evInto()], J: new Float64Array(12), JJ: new Float64Array(9), y: new Float64Array(3), dx: new Float64Array(4) };
    lmFree = null;
    return sc;
}

/**
 * Keep `sc` for the next solve.
 * @internal
 */
export function lmScratchGive(sc: LmScratch): void {
    lmFree = sc;
}
