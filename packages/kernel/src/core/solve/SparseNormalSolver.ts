/**
 * The least-norm solve the kernel's fold solvers (rigid, freeform and
 * flexible) take each step: `(J Jᵀ + μI) y = b` for a sparse `J`, some of
 * its columns left out. Solved directly, by a
 * sparse Cholesky factor of `J Jᵀ + μI` after a minimum degree ordering
 * of the rows (George and Liu, "Computer Solution of Large Sparse
 * Positive Definite Systems", 1981, ch. 5; "The Evolution of the Minimum
 * Degree Ordering Algorithm", SIAM Review 31, 1989). The ordering and the
 * factor's pattern are found once, from `J`'s pattern; each solve
 * assembles, factors (left-looking, column by column) and substitutes.
 *
 * Why not conjugate gradients, as Tachi does: near a flat state the rows
 * that turn a vertex out of the sheet's plane vanish, so the system's
 * condition is about `1/μ`, and CG does not reach the accuracy Newton
 * needs in any useful number of iterations. Its inexact answers left
 * Newton wandering round the closure tolerance instead of converging, and
 * drives stalled as `locked` where the mechanism moves. The factor is
 * exact to rounding at any condition.
 *
 * Why minimum degree, not a band: a sheet's rows are a planar graph's,
 * and a reverse Cuthill–McKee envelope of a crumpled 538-facet sheet
 * (720 rows) holds 39,600 numbers and takes about 1.2 million
 * multiply-adds to factor; minimum degree leaves 17,400 numbers and
 * about a quarter of the work.
 *
 * Pure arithmetic on typed arrays.
 *
 * @module
 */

/**
 * A sparse `J` whose pattern is fixed (its values change per solve), and
 * its factor's storage.
 * @internal
 */
export class SparseNormalSolver {
    readonly rows: number;
    /** Row `i` of the factor's order is row `perm[i]` of `J`. */
    private readonly perm: Int32Array;
    /** The factor's columns below the diagonal: rows `rowIndex[colStart[j]..colStart[j+1]]`, rising. */
    private readonly colStart: Int32Array;
    private readonly rowIndex: Int32Array;
    /** Each row's entries left of the diagonal, as indices into {@link lower}, by rising column. */
    private readonly rowStart: Int32Array;
    private readonly rowEntry: Int32Array;
    /** The column of each of {@link rowEntry}'s entries. */
    private readonly rowColumn: Int32Array;
    private readonly lower: Float64Array;
    private readonly diagonal: Float64Array;
    /** The last solve's `μ`, and each row's `J Jᵀ` diagonal and pivot (before its square root), in the factor's order. */
    private mu = 0;
    private readonly gram: Float64Array;
    private readonly pivot: Float64Array;
    /**
     * How `J Jᵀ` is assembled: for each column of `J` (`pairStart`), the
     * products of two of its values (`pairA`, `pairB`, indices into the
     * values) and where each adds (`pairTarget`: an index into
     * {@link lower}, or `-1 - i` for diagonal `i`).
     */
    private readonly pairStart: Int32Array;
    private readonly pairA: Int32Array;
    private readonly pairB: Int32Array;
    private readonly pairTarget: Int32Array;
    private readonly work: Float64Array;

    /**
     * `entryRow[e]`, `entryCol[e]`: where the `e`-th value of `J` stands.
     * Values passed to {@link solve} are in this order. A row and column
     * may repeat: such entries add.
     */
    constructor(rows: number, columns: number, entryRow: Int32Array, entryCol: Int32Array) {
        this.rows = rows;
        const count = entryRow.length;
        // Group the entries by column.
        const byColStart = new Int32Array(columns + 1);
        for (let e = 0; e < count; e++) byColStart[entryCol[e] + 1]++;
        for (let c = 0; c < columns; c++) byColStart[c + 1] += byColStart[c];
        const byCol = new Int32Array(count);
        const fill = byColStart.slice(0, columns);
        for (let e = 0; e < count; e++) byCol[fill[entryCol[e]]++] = e;

        // The rows' graph: two rows meet where a column has entries in both.
        const neighbors: Set<number>[] = Array.from({ length: rows }, () => new Set<number>());
        for (let c = 0; c < columns; c++) {
            for (let a = byColStart[c]; a < byColStart[c + 1]; a++) {
                const ra = entryRow[byCol[a]];
                for (let b = a + 1; b < byColStart[c + 1]; b++) {
                    const rb = entryRow[byCol[b]];
                    if (ra === rb) continue;
                    neighbors[ra].add(rb);
                    neighbors[rb].add(ra);
                }
            }
        }
        // The order, and each pivot's column of the factor: the rows it
        // meets when it is eliminated.
        const { order, below } = minimumDegree(neighbors);
        this.perm = order;
        const position = new Int32Array(rows);
        for (let i = 0; i < rows; i++) position[order[i]] = i;
        this.colStart = new Int32Array(rows + 1);
        for (let j = 0; j < rows; j++) this.colStart[j + 1] = this.colStart[j] + below[j].length;
        this.rowIndex = new Int32Array(this.colStart[rows]);
        const rowCount = new Int32Array(rows + 1);
        for (let j = 0; j < rows; j++) {
            const col = Int32Array.from(below[j], (r) => position[r]).sort();
            this.rowIndex.set(col, this.colStart[j]);
            for (const i of col) rowCount[i + 1]++;
        }
        // The same entries by row, for the left-looking factor.
        this.rowStart = new Int32Array(rows + 1);
        for (let i = 0; i < rows; i++) this.rowStart[i + 1] = this.rowStart[i] + rowCount[i + 1];
        this.rowEntry = new Int32Array(this.colStart[rows]);
        this.rowColumn = new Int32Array(this.colStart[rows]);
        const at = this.rowStart.slice(0, rows);
        const where = new Map<number, number>();
        for (let j = 0; j < rows; j++) {
            for (let p = this.colStart[j]; p < this.colStart[j + 1]; p++) {
                const i = this.rowIndex[p];
                this.rowEntry[at[i]] = p;
                this.rowColumn[at[i]++] = j;
                where.set(i * rows + j, p);
            }
        }
        this.lower = new Float64Array(this.colStart[rows]);
        this.diagonal = new Float64Array(rows);
        this.gram = new Float64Array(rows);
        this.pivot = new Float64Array(rows);
        this.work = new Float64Array(rows);

        // Where each product of two values in one column of J adds.
        const pairA: number[] = [], pairB: number[] = [], pairTarget: number[] = [];
        this.pairStart = new Int32Array(columns + 1);
        for (let c = 0; c < columns; c++) {
            const lo = byColStart[c], hi = byColStart[c + 1];
            for (let a = lo; a < hi; a++) {
                const ra = position[entryRow[byCol[a]]];
                for (let b = lo; b < hi; b++) {
                    const rb = position[entryRow[byCol[b]]];
                    if (rb > ra) continue;
                    pairA.push(byCol[a]);
                    pairB.push(byCol[b]);
                    pairTarget.push(rb === ra ? -1 - ra : where.get(ra * rows + rb)!);
                }
            }
            this.pairStart[c + 1] = pairA.length;
        }
        this.pairA = Int32Array.from(pairA);
        this.pairB = Int32Array.from(pairB);
        this.pairTarget = Int32Array.from(pairTarget);
    }

    /**
     * Solve `(J Jᵀ + μI) y = b`, `J`'s entries `values` (in the
     * constructor's order), leaving out every column `c` with `skip[c]`.
     */
    solve(values: Float64Array, skip: Uint8Array | null, mu: number, b: Float64Array): Float64Array {
        const n = this.rows;
        const { colStart, rowIndex, rowStart, rowEntry, rowColumn, lower: l, diagonal: diag, work: w } = this;
        const { pairStart, pairA, pairB, pairTarget } = this;
        l.fill(0);
        diag.fill(mu);
        // Assemble the lower triangle of J Jᵀ + μI in the factor's order.
        for (let c = 0; c + 1 < pairStart.length; c++) {
            if (skip?.[c]) continue;
            for (let k = pairStart[c]; k < pairStart[c + 1]; k++) {
                const va = values[pairA[k]];
                if (va === 0) continue;
                const t = pairTarget[k];
                if (t < 0) diag[-1 - t] += va * values[pairB[k]];
                else l[t] += va * values[pairB[k]];
            }
        }
        this.mu = mu;
        for (let j = 0; j < n; j++) this.gram[j] = diag[j] - mu;
        // Left-looking Cholesky, column by column: L Lᵀ = J Jᵀ + μI.
        for (let j = 0; j < n; j++) {
            const end = colStart[j + 1];
            for (let p = colStart[j]; p < end; p++) w[rowIndex[p]] = l[p];
            let d = diag[j];
            // Each earlier column with an entry in row j updates this one.
            for (let q = rowStart[j]; q < rowStart[j + 1]; q++) {
                const at = rowEntry[q];
                const ljk = l[at];
                d -= ljk * ljk;
                const stop = colStart[rowColumn[q] + 1];
                for (let p = at + 1; p < stop; p++) w[rowIndex[p]] -= l[p] * ljk;
            }
            this.pivot[j] = d;
            // μ keeps the matrix positive; rounding past it on a row that
            // vanishes is still that row's μ.
            const djj = Math.sqrt(d > mu ? d : mu > 0 ? mu : 1);
            diag[j] = djj;
            for (let p = colStart[j]; p < end; p++) {
                const i = rowIndex[p];
                l[p] = w[i] / djj;
                w[i] = 0;
            }
        }
        return this.substitute(b);
    }

    /**
     * The rows of `J` (by index) the last {@link solve} found dependent on
     * rows factored before them. A Cholesky pivot of `J Jᵀ` is the squared
     * distance of its row from the span of the rows before it, so a row
     * whose pivot (less `μ`) is at most `floor` times its own squared
     * length lies in that span, to `√floor` relative. The count is `J`'s
     * rank deficiency, read off the factor with no dense copy (the
     * full-rank test of Light and Gossard, "Modification of geometric
     * models through variational geometry", Computer-Aided Design 14(4),
     * 1982). A row of zeros is dependent.
     */
    dependentRows(floor: number): number[] {
        const out: number[] = [];
        for (let j = 0; j < this.rows; j++) {
            if (this.pivot[j] - this.mu <= floor * this.gram[j]) out.push(this.perm[j]);
        }
        return out.sort((a, b) => a - b);
    }

    /**
     * Solve the system the last {@link solve} factored, for another right
     * side `b`: substitution only, no new factor.
     */
    resolve(b: Float64Array): Float64Array {
        return this.substitute(b);
    }

    /** `L z = P b`, then `Lᵀ x = z`, `y = Pᵀ x`, on the factor in place. */
    private substitute(b: Float64Array): Float64Array {
        const n = this.rows;
        const { colStart, rowIndex, lower: l, diagonal: diag, work: w } = this;
        for (let i = 0; i < n; i++) w[i] = b[this.perm[i]];
        for (let j = 0; j < n; j++) {
            const v = (w[j] /= diag[j]);
            for (let p = colStart[j]; p < colStart[j + 1]; p++) w[rowIndex[p]] -= l[p] * v;
        }
        for (let j = n - 1; j >= 0; j--) {
            let s = w[j];
            for (let p = colStart[j]; p < colStart[j + 1]; p++) s -= l[p] * w[rowIndex[p]];
            w[j] = s / diag[j];
        }
        const y = new Float64Array(n);
        for (let i = 0; i < n; i++) y[this.perm[i]] = w[i];
        w.fill(0);
        return y;
    }
}

/**
 * A minimum degree order of a graph's nodes (`neighbors` is not changed):
 * eliminate a node of least degree in the graph left, ties to the lowest
 * index, and join its neighbors to each other. `below[i]` is the nodes
 * the `i`-th eliminated still met: its column of the factor.
 */
function minimumDegree(neighbors: readonly Set<number>[]): { order: Int32Array; below: number[][] } {
    const n = neighbors.length;
    const graph = neighbors.map((s) => new Set(s));
    const gone = new Uint8Array(n);
    const order = new Int32Array(n);
    const below: number[][] = [];
    // Nodes by degree; a node may sit in a stale bucket, checked when taken.
    const buckets: number[][] = [];
    const put = (v: number) => { (buckets[graph[v].size] ??= []).push(v); };
    for (let v = n - 1; v >= 0; v--) put(v);
    let low = 0;
    for (let i = 0; i < n; i++) {
        let v = -1;
        for (;;) {
            const bucket = buckets[low];
            if (!bucket || bucket.length === 0) { low++; continue; }
            // Lowest index among the bucket's live, current entries.
            let best = -1, at = -1;
            for (let k = 0; k < bucket.length; k++) {
                const u = bucket[k];
                if (gone[u] || graph[u].size !== low) continue;
                if (best < 0 || u < best) { best = u; at = k; }
            }
            if (best < 0) { bucket.length = 0; low++; continue; }
            bucket.splice(at, 1);
            v = best;
            break;
        }
        gone[v] = 1;
        order[i] = v;
        const meet = [...graph[v]];
        below.push(meet);
        for (const a of meet) {
            const g = graph[a];
            g.delete(v);
            for (const b of meet) if (b !== a) g.add(b);
        }
        for (const a of meet) {
            put(a);
            if (graph[a].size < low) low = graph[a].size;
        }
    }
    return { order, below };
}
