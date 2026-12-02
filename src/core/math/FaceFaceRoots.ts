/**
 * Small numeric helpers of the face × face solver
 * (`FaceFaceIntersection.ts`): a dense linear solve, and the sign changes
 * of a function along a track.
 * @internal
 */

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
    for (let c = 0; c < n; c++) {
        let p = c;
        for (let i = c + 1; i < n; i++) if (Math.abs(a[i * w + c]) > Math.abs(a[p * w + c])) p = i;
        const pivot = a[p * w + c];
        if (!(Math.abs(pivot) > 0) || !Number.isFinite(pivot)) return null;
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
    const x = new Array<number>(n).fill(0);
    for (let i = n - 1; i >= 0; i--) {
        let s = a[i * w + n];
        for (let j = i + 1; j < n; j++) s -= a[i * w + j] * x[j];
        x[i] = s / a[i * w + i];
    }
    for (let i = 0; i < n; i++) if (!Number.isFinite(x[i])) return null;
    return x;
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
 * @internal
 */
export function signChanges(
    h: (s: number) => number, s0: number, s1: number, keep?: (lo: number, hi: number) => boolean,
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
    let prev = run(16);
    for (let n = 32; n <= 256; n *= 2) {
        const cur = run(n);
        if (cur.length === prev.length) return narrowedOnly(cur);
        prev = cur;
    }
    return narrowedOnly(prev);
}
