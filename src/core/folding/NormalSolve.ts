/**
 * The least-norm solve both fold solvers take each step: `(J Jᵀ + μI) y = b`
 * for a sparse `J`, some of its columns left out. Solved directly, by a
 * Cholesky factor of `J Jᵀ + μI` held in an envelope (each row stored
 * from its first nonzero to the diagonal) after a reverse Cuthill–McKee
 * ordering of the rows (George and Liu, "Computer Solution of Large
 * Sparse Positive Definite Systems", 1981, ch. 4).
 *
 * Why not conjugate gradients, as Tachi does: near a flat state the rows
 * that turn a vertex out of the sheet's plane vanish, so the system's
 * condition is about `1/μ`, and CG does not reach the accuracy Newton
 * needs in any useful number of iterations. Its inexact answers left
 * Newton wandering round the closure tolerance instead of converging, and
 * drives stalled as `locked` where the mechanism moves. The factor is
 * exact to rounding at any condition, and costs about as much as a few
 * dozen CG iterations on a sheet's rows: the rows of a sheet are a planar
 * graph's, whose envelope under this ordering stays narrow.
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
    /** Entries grouped by column: `colStart[c]..colStart[c+1]` index `colEntry`. */
    private readonly colStart: Int32Array;
    /** Each entry's index into the values array, by column. */
    private readonly colEntry: Int32Array;
    /** Each entry's row, in the factor's order, by column. */
    private readonly colRow: Int32Array;
    /** Row `i` of the factor's order is row `perm[i]` of `J`. */
    private readonly perm: Int32Array;
    /** Row `i` (factor order) holds columns `first[i]..i`. */
    private readonly first: Int32Array;
    /** Where row `i`'s envelope starts in {@link factor}; its diagonal is at `start[i] + i - first[i]`. */
    private readonly start: Int32Array;
    private readonly factor: Float64Array;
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
        this.colStart = new Int32Array(columns + 1);
        for (let e = 0; e < count; e++) this.colStart[entryCol[e] + 1]++;
        for (let c = 0; c < columns; c++) this.colStart[c + 1] += this.colStart[c];
        this.colEntry = new Int32Array(count);
        const fill = this.colStart.slice(0, columns);
        for (let e = 0; e < count; e++) this.colEntry[fill[entryCol[e]]++] = e;

        // The rows' graph: two rows meet where a column has entries in both.
        const neighbors: Set<number>[] = Array.from({ length: rows }, () => new Set<number>());
        for (let c = 0; c < columns; c++) {
            for (let a = this.colStart[c]; a < this.colStart[c + 1]; a++) {
                const ra = entryRow[this.colEntry[a]];
                for (let b = a + 1; b < this.colStart[c + 1]; b++) {
                    const rb = entryRow[this.colEntry[b]];
                    if (ra === rb) continue;
                    neighbors[ra].add(rb);
                    neighbors[rb].add(ra);
                }
            }
        }
        this.perm = reverseCuthillMcKee(neighbors);
        const position = new Int32Array(rows);
        for (let i = 0; i < rows; i++) position[this.perm[i]] = i;
        this.colRow = new Int32Array(count);
        for (let k = 0; k < count; k++) this.colRow[k] = position[entryRow[this.colEntry[k]]];

        this.first = new Int32Array(rows);
        for (let i = 0; i < rows; i++) {
            let f = i;
            for (const j of neighbors[this.perm[i]]) f = Math.min(f, position[j]);
            this.first[i] = f;
        }
        this.start = new Int32Array(rows + 1);
        for (let i = 0; i < rows; i++) this.start[i + 1] = this.start[i] + (i - this.first[i] + 1);
        this.factor = new Float64Array(this.start[rows]);
        this.work = new Float64Array(rows);
    }

    /**
     * Solve `(J Jᵀ + μI) y = b`, `J`'s entries `values` (in the
     * constructor's order), leaving out every column `c` with `skip[c]`.
     */
    solve(values: Float64Array, skip: Uint8Array | null, mu: number, b: Float64Array): Float64Array {
        const n = this.rows;
        const { first, start, factor: l, colStart, colEntry, colRow } = this;
        l.fill(0);
        // Assemble the lower triangle of J Jᵀ in the factor's order.
        for (let c = 0; c + 1 < colStart.length; c++) {
            if (skip?.[c]) continue;
            const end = colStart[c + 1];
            for (let a = colStart[c]; a < end; a++) {
                const va = values[colEntry[a]];
                if (va === 0) continue;
                const ra = colRow[a];
                for (let q = colStart[c]; q < end; q++) {
                    const rb = colRow[q];
                    if (rb > ra) continue;
                    l[start[ra] + rb - first[ra]] += va * values[colEntry[q]];
                }
            }
        }
        for (let i = 0; i < n; i++) l[start[i] + i - first[i]] += mu;
        // Envelope Cholesky, row by row: L Lᵀ = J Jᵀ + μI.
        for (let i = 0; i < n; i++) {
            const fi = first[i];
            const si = start[i] - fi;
            for (let j = fi; j < i; j++) {
                const sj = start[j] - first[j];
                let s = l[si + j];
                for (let k = Math.max(fi, first[j]); k < j; k++) s -= l[si + k] * l[sj + k];
                l[si + j] = s / l[sj + j];
            }
            let d = l[si + i];
            for (let k = fi; k < i; k++) d -= l[si + k] * l[si + k];
            // μ keeps the matrix positive; rounding past it on a row that
            // vanishes is still that row's μ.
            l[si + i] = Math.sqrt(d > mu ? d : mu > 0 ? mu : 1);
        }
        // L z = P b, then Lᵀ w = z, y = Pᵀ w.
        const w = this.work;
        for (let i = 0; i < n; i++) {
            const si = start[i] - first[i];
            let s = b[this.perm[i]];
            for (let k = first[i]; k < i; k++) s -= l[si + k] * w[k];
            w[i] = s / l[si + i];
        }
        for (let i = n - 1; i >= 0; i--) {
            const si = start[i] - first[i];
            const v = (w[i] /= l[si + i]);
            for (let k = first[i]; k < i; k++) w[k] -= l[si + k] * v;
        }
        const y = new Float64Array(n);
        for (let i = 0; i < n; i++) y[this.perm[i]] = w[i];
        return y;
    }
}

/**
 * The reverse Cuthill–McKee order of a graph's nodes: breadth first from
 * a node of least degree in each component, neighbors by rising degree,
 * then reversed. `order[i]` is the node placed `i`-th.
 */
function reverseCuthillMcKee(neighbors: readonly Set<number>[]): Int32Array {
    const n = neighbors.length;
    const degree = Int32Array.from(neighbors, (s) => s.size);
    const byDegree = Array.from({ length: n }, (_, i) => i).sort((a, b) => degree[a] - degree[b] || a - b);
    const seen = new Uint8Array(n);
    const order = new Int32Array(n);
    let tail = 0;
    for (const root of byDegree) {
        if (seen[root]) continue;
        seen[root] = 1;
        let head = tail;
        order[tail++] = root;
        while (head < tail) {
            const v = order[head++];
            const next = [...neighbors[v]].filter((u) => !seen[u]).sort((a, b) => degree[a] - degree[b] || a - b);
            for (const u of next) {
                seen[u] = 1;
                order[tail++] = u;
            }
        }
    }
    return order.reverse();
}
