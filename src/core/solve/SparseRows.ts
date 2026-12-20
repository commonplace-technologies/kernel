/**
 * Least-norm steps over a system written as sparse rows: each row is one
 * constraint, its nonzero partial derivatives by variable. Two steps:
 *
 * - {@link projectRows}: a wished-for change less its part across the
 *   constraints (its projection onto the null space of the Jacobian `J`),
 *   the first-order motion that keeps them. Read as a derivative, this is
 *   the implicit function theorem's tangent.
 * - {@link newtonStepRows}: one Newton-Raphson step of least norm,
 *   `x ← x − Jᵀ (J Jᵀ + μI)⁻¹ r`, towards every constraint at zero.
 *
 * Both solve `(J Jᵀ + μI) y = …` directly ({@link SparseNormalSolver}),
 * reusing its ordering while the rows keep their pattern
 * ({@link RowPatternCache}).
 *
 * @module
 */
import { UNIT_ZERO } from '../math/tolerances/basis';
import { RANK_FLOOR } from '../math/tolerances/folding';
import { SparseNormalSolver } from './SparseNormalSolver';

/**
 * One constraint's linearization: `d[k]` is its partial derivative by
 * variable `at[k]`.
 * @internal
 */
export interface SparseRow {
    readonly at: number[];
    readonly d: number[];
}

/**
 * A {@link SparseNormalSolver} and the pattern it was built on. Start
 * with `{}`; {@link solveRows} fills it.
 * @internal
 */
export interface RowPatternCache {
    entryRow?: Int32Array;
    entryCol?: Int32Array;
    columns?: number;
    solver?: SparseNormalSolver;
}

/**
 * Solve `(J Jᵀ + μ I) y = b` over the sparse rows of `J`, directly
 * ({@link SparseNormalSolver}). `μ`, {@link UNIT_ZERO} of the largest
 * row's square, keeps a row that vanishes (a vertex laid flat, where
 * developability is second order) from making the system singular. The
 * solver (its row ordering and envelope) is reused from `cache` while the
 * rows keep the same pattern; only the values are factored again.
 * @internal
 */
export function solveRows(rows: readonly SparseRow[], b: readonly number[], n: number, cache: RowPatternCache): Float64Array {
    let count = 0;
    for (const row of rows) count += row.at.length;
    const entryRow = new Int32Array(count);
    const entryCol = new Int32Array(count);
    const values = new Float64Array(count);
    let e = 0;
    rows.forEach((row, i) => {
        row.at.forEach((c, k) => {
            entryRow[e] = i;
            entryCol[e] = c;
            values[e++] = row.d[k];
        });
    });
    return solveEntries(entryRow, entryCol, values, rows.length, Float64Array.from(b), n, cache);
}

/**
 * {@link solveRows} over `J` given as entries: `values[e]` at row
 * `entryRow[e]`, column `entryCol[e]`, the entries grouped by row in
 * rising row order. A caller that keeps the pattern across solves
 * passes the same `entryRow` and `entryCol` arrays, and the pattern is
 * not compared again.
 * @internal
 */
export function solveEntries(
    entryRow: Int32Array,
    entryCol: Int32Array,
    values: Float64Array,
    rows: number,
    b: Float64Array,
    n: number,
    cache: RowPatternCache,
): Float64Array {
    let largest = 0;
    let sq = 0;
    for (let e = 0; e < values.length; e++) {
        if (e > 0 && entryRow[e] !== entryRow[e - 1]) {
            largest = Math.max(largest, sq);
            sq = 0;
        }
        sq += values[e] * values[e];
    }
    largest = Math.max(largest, sq);
    const same =
        cache.solver !== undefined &&
        cache.columns === n &&
        cache.solver.rows === rows &&
        ((cache.entryRow === entryRow && cache.entryCol === entryCol) || (sameArray(cache.entryRow!, entryRow) && sameArray(cache.entryCol!, entryCol)));
    if (!same) {
        cache.solver = new SparseNormalSolver(rows, n, entryRow, entryCol);
        cache.entryRow = entryRow;
        cache.entryCol = entryCol;
        cache.columns = n;
    }
    return cache.solver!.solve(values, null, UNIT_ZERO * largest, b);
}

/**
 * The rows (by index) that depend on others, over `n` variables: `J`'s
 * rank is the row count less theirs. Read off the sparse factor
 * ({@link SparseNormalSolver.dependentRows}), reusing `cache`'s ordering.
 * @internal
 */
export function dependentRows(rows: readonly SparseRow[], n: number, cache: RowPatternCache): number[] {
    if (rows.length === 0) return [];
    solveRows(rows, new Array<number>(rows.length).fill(0), n, cache);
    return cache.solver!.dependentRows(RANK_FLOOR);
}

/**
 * `g` less its part across the constraints `rows` (over `g.length`
 * variables): `g − Jᵀ (J Jᵀ + μI)⁻¹ J g`.
 * @internal
 */
export function projectRows(rows: readonly SparseRow[], g: Float64Array, cache: RowPatternCache): Float64Array {
    const jg = rows.map((row) => row.at.reduce((s, c, i) => s + row.d[i] * g[c], 0));
    const y = solveRows(rows, jg, g.length, cache);
    const out = Float64Array.from(g);
    rows.forEach((row, i) => row.at.forEach((c, k) => { out[c] -= row.d[k] * y[i]; }));
    return out;
}

/**
 * One least-norm Newton-Raphson step on `x` in place, towards residuals
 * `r` (one per row) at zero: `x ← x − Jᵀ (J Jᵀ + μI)⁻¹ r`.
 * @internal
 */
export function newtonStepRows(rows: readonly SparseRow[], r: readonly number[], x: Float64Array, cache: RowPatternCache): void {
    const y = solveRows(rows, r, x.length, cache);
    rows.forEach((row, i) => row.at.forEach((c, j) => { x[c] -= row.d[j] * y[i]; }));
}

function sameArray(a: Int32Array, b: Int32Array): boolean {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
}
