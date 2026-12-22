/**
 * The least-norm solve the kernel's fold solvers (rigid, freeform and
 * flexible) take each step: `(J Jᵀ + μI) y = b` for a sparse `J`, some of
 * its columns left out. Solved directly, by a sparse Cholesky factor of
 * `J Jᵀ + μI` after an approximate minimum degree ordering of the rows
 * ({@link approximateMinimumDegree}). The ordering and the factor's
 * pattern are found once, from `J`'s pattern; each solve assembles,
 * factors and substitutes.
 *
 * The factor is supernodal and left-looking (Ng and Peyton, "Block Sparse
 * Cholesky Algorithms on Advanced Uniprocessor Computers", SIAM Journal
 * on Scientific Computing 14(5), 1993). Neighboring columns with the same
 * pattern below them (the three rows of a ball joint, and most of a
 * network's last separator) are one supernode, kept as one dense block
 * with one list of its rows, so nearly all the work is dot products of
 * numbers that lie side by side. The elimination tree (Liu, "The Role of
 * Elimination Trees in Sparse Factorization", SIAM Journal on Matrix
 * Analysis and Applications 11(1), 1990), taken in postorder, brings such
 * columns together without changing the fill.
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
 * multiply-adds to factor; an exact minimum degree leaves 17,400 numbers
 * and about a quarter of the work.
 *
 * Why not factor the other side, `JᵀJ + μI`, where that is the smaller:
 * the step `Jᵀ y` is the same by the push-through identity
 * (Sherman–Morrison–Woodbury), but `μ` is all that holds the motions the
 * rows leave free, so rounding there comes back over `μ`: the step is off
 * by `1e-4` of itself, across those motions, in a chain or a grid, and
 * `y = (b − Jx) / μ` by as much. Nor do that factor's pivots say which
 * rows repeat others.
 *
 * Pure arithmetic on typed arrays.
 *
 * @module
 */
import { approximateMinimumDegree } from './MinimumDegree';

/**
 * A sparse `J` whose pattern is fixed (its values change per solve), and
 * its factor's storage.
 * @internal
 */
export class SparseNormalSolver {
    readonly rows: number;
    /** Row `i` of the factor's order is row `perm[i]` of `J`. */
    private readonly perm: Int32Array;
    /**
     * Supernode `s` is the factor's columns `nodeStart[s]..nodeStart[s + 1]`.
     * Its rows are `nodeRow[nodeRowStart[s]..nodeRowStart[s + 1]]`, rising,
     * its own columns first; its block, in {@link factor} from
     * `blockStart[s]`, holds them one after another, a number per column.
     */
    private readonly nodeStart: Int32Array;
    private readonly nodeRowStart: Int32Array;
    private readonly nodeRow: Int32Array;
    private readonly blockStart: Int32Array;
    /** The supernode of each of the factor's columns. */
    private readonly nodeOf: Int32Array;
    private readonly factor: Float64Array;
    /** The last solve's `μ`, and each row's `J Jᵀ` diagonal and pivot (before its square root), in the factor's order. */
    private mu = 0;
    private readonly gram: Float64Array;
    private readonly pivot: Float64Array;
    /**
     * `J` by column, each column's entries by rising row of the factor's
     * order: which value each is (`entry`), its row (`entryAt`) and its
     * column (`entryColumn`). The last solve's values, so ordered, are in
     * `entryValue`, 0 in a column left out.
     */
    private readonly columnStart: Int32Array;
    private readonly entry: Int32Array;
    private readonly entryAt: Int32Array;
    private readonly entryColumn: Int32Array;
    private readonly entryValue: Float64Array;
    /** The same entries by row of the factor's order: `rowEntry[rowStart[i]..rowStart[i + 1]]` index `entry`. */
    private readonly rowStart: Int32Array;
    private readonly rowEntry: Int32Array;
    private readonly work: Float64Array;
    /** Where each of the factor's rows stands in the block being factored: `place[i] + j` is column `j` of row `i`. */
    private readonly place: Int32Array;
    /** While factoring: the finished supernodes that update each one next, as lists, and the first of each one's rows not yet reached. */
    private readonly waiting: Int32Array;
    private readonly nextWaiting: Int32Array;
    private readonly reached: Int32Array;

    /**
     * `entryRow[e]`, `entryCol[e]`: where the `e`-th value of `J` stands.
     * Values passed to {@link solve} are in this order. A row and column
     * may repeat: such entries add.
     */
    constructor(rows: number, columns: number, entryRow: Int32Array, entryCol: Int32Array) {
        this.rows = rows;
        const count = entryRow.length;
        this.columnStart = startsOf(entryCol, columns);
        const rowOf = new Int32Array(count);
        const fill = this.columnStart.slice();
        for (let e = 0; e < count; e++) rowOf[fill[entryCol[e]]++] = entryRow[e];
        const pattern = factorPattern(rows, columns, this.columnStart, rowOf);
        this.perm = pattern.order;
        const position = new Int32Array(rows);
        for (let i = 0; i < rows; i++) position[this.perm[i]] = i;

        // J's entries by row of the factor's order, then by column: each
        // column then takes its entries by rising row.
        const at = Int32Array.from(entryRow, (r) => position[r]);
        this.rowStart = startsOf(at, rows);
        const byRow = new Int32Array(count);
        const rowFill = this.rowStart.slice();
        for (let e = 0; e < count; e++) byRow[rowFill[at[e]]++] = e;
        this.entry = new Int32Array(count);
        this.entryAt = new Int32Array(count);
        this.entryColumn = new Int32Array(count);
        this.entryValue = new Float64Array(count);
        this.rowEntry = new Int32Array(count);
        fill.set(this.columnStart);
        for (let k = 0; k < count; k++) {
            const e = byRow[k];
            const q = fill[entryCol[e]]++;
            this.entry[q] = e;
            this.entryAt[q] = at[e];
            this.entryColumn[q] = entryCol[e];
            this.rowEntry[k] = q;
        }

        this.nodeStart = pattern.nodeStart;
        this.nodeRowStart = pattern.nodeRowStart;
        this.nodeRow = pattern.nodeRow;
        const nodes = this.nodeStart.length - 1;
        this.nodeOf = new Int32Array(rows);
        this.blockStart = new Int32Array(nodes + 1);
        for (let s = 0; s < nodes; s++) {
            this.nodeOf.fill(s, this.nodeStart[s], this.nodeStart[s + 1]);
            const width = this.nodeStart[s + 1] - this.nodeStart[s];
            this.blockStart[s + 1] = this.blockStart[s] + width * (this.nodeRowStart[s + 1] - this.nodeRowStart[s]);
        }
        this.factor = new Float64Array(this.blockStart[nodes]);
        this.gram = new Float64Array(rows);
        this.pivot = new Float64Array(rows);
        this.work = new Float64Array(rows);
        this.place = new Int32Array(rows);
        this.waiting = new Int32Array(nodes);
        this.nextWaiting = new Int32Array(nodes);
        this.reached = new Int32Array(nodes);
    }

    /**
     * Solve `(J Jᵀ + μI) y = b`, `J`'s entries `values` (in the
     * constructor's order), leaving out every column `c` with `skip[c]`.
     */
    solve(values: Float64Array, skip: Uint8Array | null, mu: number, b: Float64Array): Float64Array {
        const { nodeStart, nodeRowStart, nodeRow, blockStart, nodeOf, factor: l, entry, entryColumn, entryValue, place, waiting, nextWaiting, reached } = this;
        const nodes = nodeStart.length - 1;
        this.mu = mu;
        l.fill(0);
        for (let q = 0; q < entry.length; q++) entryValue[q] = values[entry[q]];
        if (skip) for (let q = 0; q < entry.length; q++) if (skip[entryColumn[q]]) entryValue[q] = 0;
        // Each finished supernode waits in the list of the next one it
        // updates: the one that holds its first row not yet reached.
        waiting.fill(-1);
        for (let s = 0; s < nodes; s++) {
            const first = nodeStart[s];
            const end = nodeStart[s + 1];
            const width = end - first;
            const rowsFrom = nodeRowStart[s];
            const height = nodeRowStart[s + 1] - rowsFrom;
            const block = blockStart[s];
            for (let i = 0; i < height; i++) place[nodeRow[rowsFrom + i]] = block + i * width - first;
            this.assemble(first, end);
            for (let d = waiting[s], after = -1; d !== -1; d = after) {
                after = nextWaiting[d];
                const to = this.update(d, reached[d], end);
                reached[d] = to;
                if (to < nodeRowStart[d + 1]) {
                    const next = nodeOf[nodeRow[to]];
                    nextWaiting[d] = waiting[next];
                    waiting[next] = d;
                }
            }
            this.finish(first, width, height, block);
            if (height > width) {
                reached[s] = rowsFrom + width;
                const next = nodeOf[nodeRow[reached[s]]];
                nextWaiting[s] = waiting[next];
                waiting[next] = s;
            }
        }
        return this.substitute(b);
    }

    /** Add the lower triangle of `J Jᵀ + μI` in the factor's columns `first..end` to their block. */
    private assemble(first: number, end: number): void {
        const { factor: l, columnStart, entryAt, entryColumn, entryValue, rowStart, rowEntry, place, gram, mu } = this;
        for (let j = first; j < end; j++) {
            for (let k = rowStart[j]; k < rowStart[j + 1]; k++) {
                let q = rowEntry[k];
                const v = entryValue[q];
                if (v === 0) continue;
                const c = entryColumn[q];
                // An entry may repeat: start at the first of this row's.
                while (q > columnStart[c] && entryAt[q - 1] === j) q--;
                for (const stop = columnStart[c + 1]; q < stop; q++) l[place[entryAt[q]] + j] += v * entryValue[q];
            }
            const diagonal = place[j] + j;
            gram[j] = l[diagonal];
            l[diagonal] += mu;
        }
    }

    /**
     * Take supernode `d`'s part from the block of the supernode at hand,
     * whose columns end at `end`: `d`'s rows from `from` on, times those
     * of them that are its columns. Returns the first of `d`'s rows past
     * them. Rows are taken two by two, four sums at a time, for a
     * processor adds to several sums at once but not to one.
     */
    private update(d: number, from: number, end: number): number {
        const { nodeStart, nodeRowStart, nodeRow, factor: l, place } = this;
        const across = nodeStart[d + 1] - nodeStart[d];
        const stop = nodeRowStart[d + 1];
        let to = from;
        while (to < stop && nodeRow[to] < end) to++;
        const base = this.blockStart[d] - nodeRowStart[d] * across;
        let j = from;
        for (; j + 1 < to; j += 2) {
            const c0 = nodeRow[j];
            const c1 = nodeRow[j + 1];
            const b0 = base + j * across;
            const b1 = b0 + across;
            let i = j;
            // The first pair of rows has a number above the diagonal: it
            // is written and never read.
            for (; i + 1 < stop; i += 2) {
                const a0 = base + i * across;
                const a1 = a0 + across;
                let s00 = 0, s01 = 0, s10 = 0, s11 = 0;
                for (let k = 0; k < across; k++) {
                    const u0 = l[a0 + k], u1 = l[a1 + k], v0 = l[b0 + k], v1 = l[b1 + k];
                    s00 += u0 * v0;
                    s01 += u0 * v1;
                    s10 += u1 * v0;
                    s11 += u1 * v1;
                }
                const p0 = place[nodeRow[i]];
                const p1 = place[nodeRow[i + 1]];
                l[p0 + c0] -= s00;
                l[p0 + c1] -= s01;
                l[p1 + c0] -= s10;
                l[p1 + c1] -= s11;
            }
            if (i < stop) {
                const a = base + i * across;
                let s0 = 0, s1 = 0;
                for (let k = 0; k < across; k++) {
                    s0 += l[a + k] * l[b0 + k];
                    s1 += l[a + k] * l[b1 + k];
                }
                const p = place[nodeRow[i]];
                l[p + c0] -= s0;
                l[p + c1] -= s1;
            }
        }
        if (j < to) {
            const c = nodeRow[j];
            const b = base + j * across;
            for (let i = j; i < stop; i++) {
                const a = base + i * across;
                let sum = 0;
                for (let k = 0; k < across; k++) sum += l[a + k] * l[b + k];
                l[place[nodeRow[i]] + c] -= sum;
            }
        }
        return to;
    }

    /** Factor a supernode's block in place, every earlier supernode's part taken from it. */
    private finish(first: number, width: number, height: number, block: number): void {
        const { factor: l, pivot, mu } = this;
        for (let i = 0; i < height; i++) {
            const a = block + i * width;
            const last = i < width ? i : width;
            for (let j = 0; j < last; j++) {
                const b = block + j * width;
                let sum = l[a + j];
                for (let k = 0; k < j; k++) sum -= l[a + k] * l[b + k];
                l[a + j] = sum / l[b + j];
            }
            if (i >= width) continue;
            let d = l[a + i];
            for (let k = 0; k < i; k++) d -= l[a + k] * l[a + k];
            pivot[first + i] = d;
            // μ keeps the matrix positive; rounding past it on a row that
            // vanishes is still that row's μ.
            l[a + i] = Math.sqrt(d > mu ? d : mu > 0 ? mu : 1);
        }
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
        const { nodeStart, nodeRowStart, nodeRow, blockStart, factor: l, work: w } = this;
        const nodes = nodeStart.length - 1;
        for (let i = 0; i < n; i++) w[i] = b[this.perm[i]];
        for (let s = 0; s < nodes; s++) {
            const first = nodeStart[s];
            const width = nodeStart[s + 1] - first;
            let a = blockStart[s];
            for (let q = nodeRowStart[s], i = 0; q < nodeRowStart[s + 1]; q++, i++, a += width) {
                let sum = 0;
                const last = i < width ? i : width;
                for (let k = 0; k < last; k++) sum += l[a + k] * w[first + k];
                if (i < width) w[first + i] = (w[first + i] - sum) / l[a + i];
                else w[nodeRow[q]] -= sum;
            }
        }
        for (let s = nodes - 1; s >= 0; s--) {
            const first = nodeStart[s];
            const width = nodeStart[s + 1] - first;
            let a = blockStart[s + 1] - width;
            for (let i = nodeRowStart[s + 1] - nodeRowStart[s] - 1; i >= 0; i--, a -= width) {
                if (i < width) w[first + i] /= l[a + i];
                const v = w[i < width ? first + i : nodeRow[nodeRowStart[s] + i]];
                const last = i < width ? i : width;
                for (let k = 0; k < last; k++) w[first + k] -= l[a + k] * v;
            }
        }
        const y = new Float64Array(n);
        for (let i = 0; i < n; i++) y[this.perm[i]] = w[i];
        return y;
    }
}

/**
 * The most columns in a supernode. A wider one is split: its factor in
 * place is a plain loop, and its update of the rest four sums at a time.
 */
const WIDEST = 24;

/** Where each of `count` groups starts when items of the groups `of` are laid out group by group, and where the last ends. */
function startsOf(of: Int32Array, count: number): Int32Array {
    const start = new Int32Array(count + 1);
    for (let k = 0; k < of.length; k++) start[of[k] + 1]++;
    for (let g = 0; g < count; g++) start[g + 1] += start[g];
    return start;
}

/**
 * The order in which the rows of `J` are eliminated and the pattern of
 * the factor it gives, by supernode ({@link SparseNormalSolver}), from
 * `J`'s pattern by column.
 */
function factorPattern(
    rows: number,
    columns: number,
    columnStart: Int32Array,
    columnRow: Int32Array,
): { order: Int32Array; nodeStart: Int32Array; nodeRowStart: Int32Array; nodeRow: Int32Array } {
    const degreeOrder = approximateMinimumDegree(rows, columns, columnStart, columnRow);
    const position = new Int32Array(rows);
    for (let i = 0; i < rows; i++) position[degreeOrder[i]] = i;
    // Each column of J is a clique, first met by the first of its rows eliminated.
    const firstOf = new Int32Array(columns).fill(rows);
    for (let c = 0; c < columns; c++) {
        for (let k = columnStart[c]; k < columnStart[c + 1]; k++) firstOf[c] = Math.min(firstOf[c], position[columnRow[k]]);
    }
    const cliqueStart = startsOf(firstOf, rows + 1);
    const clique = new Int32Array(columns);
    const at = cliqueStart.slice();
    for (let c = 0; c < columns; c++) clique[at[firstOf[c]]++] = c;

    // Column j of the factor meets the rows of the cliques first met at j,
    // and those its children in the elimination tree meet. Its parent is
    // the first of them.
    const parent = new Int32Array(rows).fill(rows);
    const child = new Int32Array(rows + 1).fill(-1);
    const sibling = new Int32Array(rows).fill(-1);
    const start = new Int32Array(rows + 1);
    let below = new Int32Array(4 * columnRow.length + rows);
    const mark = new Int32Array(rows).fill(-1);
    for (let j = 0; j < rows; j++) {
        let used = start[j];
        if (used + rows > below.length) {
            const larger = new Int32Array(2 * below.length + rows);
            larger.set(below);
            below = larger;
        }
        mark[j] = j;
        const meet = (i: number) => {
            if (mark[i] === j) return;
            mark[i] = j;
            below[used++] = i;
            if (i < parent[j]) parent[j] = i;
        };
        for (let q = cliqueStart[j]; q < cliqueStart[j + 1]; q++) {
            const c = clique[q];
            for (let k = columnStart[c]; k < columnStart[c + 1]; k++) meet(position[columnRow[k]]);
        }
        for (let c = child[j]; c !== -1; c = sibling[c]) for (let k = start[c]; k < start[c + 1]; k++) meet(below[k]);
        start[j + 1] = used;
        // The children of one parent, the one that meets the most rows first in the list.
        const p = parent[j];
        const size = used - start[j];
        const most = child[p];
        if (most !== -1 && start[most + 1] - start[most] > size) {
            sibling[j] = sibling[most];
            sibling[most] = j;
        } else {
            sibling[j] = most;
            child[p] = j;
        }
    }

    // Postorder, written from its end: a parent, then its children, the
    // first in the list right before it, where it may join its supernode.
    const postorder = new Int32Array(rows);
    const stack = new Int32Array(rows + 1);
    let top = 0;
    const push = (p: number) => {
        // The first in the list is pushed last, and so taken next.
        const from = top;
        for (let c = child[p]; c !== -1; c = sibling[c]) stack[top++] = c;
        stack.subarray(from, top).reverse();
    };
    push(rows);
    for (let k = rows - 1; k >= 0; k--) {
        const j = stack[--top];
        postorder[k] = j;
        push(j);
    }
    const post = new Int32Array(rows);
    for (let k = 0; k < rows; k++) post[postorder[k]] = k;

    // A column joins the one before when that one is its child and meets
    // the same rows besides.
    const sizeOf = (k: number) => start[postorder[k] + 1] - start[postorder[k]];
    const joins = (k: number, from: number) => k - from < WIDEST && parent[postorder[k - 1]] === postorder[k] && sizeOf(k - 1) === sizeOf(k) + 1;
    const nodeStart: number[] = [];
    let total = 0;
    for (let k = 0; k < rows; k++) {
        if (k > 0 && joins(k, nodeStart[nodeStart.length - 1])) continue;
        nodeStart.push(k);
        total += sizeOf(k) + 1;
    }
    const nodes = nodeStart.length;
    nodeStart.push(rows);
    const nodeRowStart = new Int32Array(nodes + 1);
    const nodeRow = new Int32Array(total);
    for (let s = 0; s < nodes; s++) {
        const j = postorder[nodeStart[s]];
        let q = nodeRowStart[s];
        nodeRow[q++] = nodeStart[s];
        for (let k = start[j]; k < start[j + 1]; k++) nodeRow[q++] = post[below[k]];
        nodeRowStart[s + 1] = q;
        nodeRow.subarray(nodeRowStart[s], q).sort();
    }
    return { order: postorder.map((j) => degreeOrder[j]), nodeStart: Int32Array.from(nodeStart), nodeRowStart, nodeRow };
}
