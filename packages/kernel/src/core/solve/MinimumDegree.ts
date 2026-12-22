/**
 * The order in which a sparse Cholesky factor of `J Jᵀ` eliminates its
 * rows: approximate minimum degree (Amestoy, Davis and Duff, "An
 * Approximate Minimum Degree Ordering Algorithm", SIAM Journal on Matrix
 * Analysis and Applications 17(4), 1996), written from the paper.
 *
 * Eliminating a row joins the rows it meets to each other. The quotient
 * graph keeps that clique as one element, a list of its rows, rather
 * than as edges, so the graph never outgrows the pattern it began as.
 * Each column of `J` is a clique of `J Jᵀ` already (every two rows with
 * an entry in it meet), so the columns are the first elements (the
 * generalized element model of Speelpenning, 1978) and `J Jᵀ` is never
 * formed. A row's list then holds elements only, where the paper's holds
 * the edges not yet eliminated too.
 *
 * What the paper adds to minimum degree, all here: a bound on each
 * degree, found by one pass over the rows about the pivot, in place of
 * the degree itself; elements absorbed by one that covers them; rows
 * that no longer differ (one supervariable), found by hashing and
 * eliminated as one; and rows that meet only the pivot's own neighbors
 * eliminated with it (mass elimination).
 *
 * Pure arithmetic on typed arrays: the same pattern gives the same order.
 *
 * @module
 */

/** A row with entries in more than this many times `√columns` of the columns is dense: it meets nearly every other, and goes last. */
const DENSE_ROW = 10;
/** Nor is a row with this few entries ever dense. */
const DENSE_ROW_LEAST = 16;

/**
 * An order of the rows of a pattern under which the Cholesky factor of
 * `J Jᵀ` stays sparse: `order[k]` is the `k`-th row to eliminate. Column
 * `c` of `J` has entries in rows `columnRow[columnStart[c]..columnStart[c + 1]]`;
 * a row may repeat within a column.
 * @internal
 */
export function approximateMinimumDegree(rows: number, columns: number, columnStart: Int32Array, columnRow: Int32Array): Int32Array {
    // The elements: the columns of J, then one for each pivot. Element e
    // lists its rows at pool[elementStart[e]..+elementLength[e]]. An
    // element is made of those it absorbs, so what is live never outgrows
    // the first lists; the other half of the pool is room to write in.
    const capacity = columnStart[columns];
    const pool = new Int32Array(2 * capacity);
    const elementStart = new Int32Array(columns + rows);
    const elementLength = new Int32Array(columns + rows);
    /** An element's live rows, each counted with its weight; 0 once absorbed. */
    const elementSize = new Int32Array(columns + rows);
    /** Marks of rows, by whatever pass last stamped them. */
    const mark = new Int32Array(rows).fill(-1);
    const rowLength = new Int32Array(rows);
    let used = 0;
    for (let c = 0; c < columns; c++) {
        elementStart[c] = used;
        for (let k = columnStart[c]; k < columnStart[c + 1]; k++) {
            const i = columnRow[k];
            if (mark[i] === c) continue;
            mark[i] = c;
            pool[used++] = i;
            rowLength[i]++;
        }
        elementLength[c] = used - elementStart[c];
    }
    // The rows' lists of elements, by rising element. A list never grows:
    // a pivot's element takes the place of one it absorbed.
    const rowStart = new Int32Array(rows + 1);
    for (let i = 0; i < rows; i++) rowStart[i + 1] = rowStart[i] + rowLength[i];
    const rowElement = new Int32Array(rowStart[rows]);
    rowLength.fill(0);
    for (let c = 0; c < columns; c++) {
        for (let k = elementStart[c]; k < elementStart[c] + elementLength[c]; k++) {
            const i = pool[k];
            rowElement[rowStart[i] + rowLength[i]++] = c;
        }
    }

    // Dense rows leave the graph: each would be scanned at nearly every
    // pivot, only to be eliminated among the last anyway.
    /** How many rows a row stands for: itself and those merged into it; 0 once merged or eliminated. */
    const weight = new Int32Array(rows).fill(1);
    const dense: number[] = [];
    const most = Math.max(DENSE_ROW_LEAST, DENSE_ROW * Math.sqrt(columns));
    for (let i = 0; i < rows; i++) {
        if (rowLength[i] <= most) continue;
        weight[i] = 0;
        dense.push(i);
    }
    dense.sort((a, b) => rowLength[a] - rowLength[b] || a - b);
    const total = rows - dense.length;

    for (let c = 0; c < columns; c++) {
        let to = elementStart[c];
        for (let k = to, end = to + elementLength[c]; k < end; k++) if (weight[pool[k]] > 0) pool[to++] = pool[k];
        elementSize[c] = elementLength[c] = to - elementStart[c];
    }
    absorbNested(columns, pool, elementStart, elementLength, elementSize, rowStart, rowLength, rowElement);
    for (let i = 0; i < rows; i++) {
        let to = rowStart[i];
        for (let k = to, end = to + rowLength[i]; k < end; k++) if (elementSize[rowElement[k]] > 0) rowElement[to++] = rowElement[k];
        rowLength[i] = to - rowStart[i];
    }

    /** The bound on how many rows a row meets, those it stands for left out. */
    const degree = new Int32Array(rows);
    // Rows merged into one, as a list from the row that stands for them.
    const mergedNext = new Int32Array(rows).fill(-1);
    const mergedLast = Int32Array.from({ length: rows }, (_, i) => i);
    // Rows by hash of their element lists, while duplicates are sought.
    const hashHead = new Int32Array(rows).fill(-1);
    const hashNext = new Int32Array(rows);
    const hash = new Int32Array(rows);
    const elementMark = new Int32Array(columns + rows).fill(-1);
    let stamp = 0;
    /** Merge the rows of `list[from..to]` whose element lists are the same, into the first of each kind. */
    const merge = (list: Int32Array, from: number, to: number) => {
        for (let k = to - 1; k >= from; k--) {
            const i = list[k];
            if (weight[i] <= 0) continue;
            let h = rowLength[i];
            for (let q = rowStart[i]; q < rowStart[i] + rowLength[i]; q++) h = (h + rowElement[q]) | 0;
            hash[i] = h = (h >>> 0) % rows;
            hashNext[i] = hashHead[h];
            hashHead[h] = i;
        }
        for (let k = from; k < to; k++) {
            if (weight[list[k]] <= 0) continue;
            const h = hash[list[k]];
            let i = hashHead[h];
            hashHead[h] = -1;
            for (; i !== -1; i = hashNext[i]) {
                if (hashNext[i] === -1) break;
                stamp++;
                for (let q = rowStart[i]; q < rowStart[i] + rowLength[i]; q++) elementMark[rowElement[q]] = stamp;
                for (let before = i, j = hashNext[i]; j !== -1; j = hashNext[j]) {
                    let same = rowLength[j] === rowLength[i];
                    for (let q = rowStart[j]; same && q < rowStart[j] + rowLength[j]; q++) same = elementMark[rowElement[q]] === stamp;
                    if (!same) {
                        before = j;
                        continue;
                    }
                    hashNext[before] = hashNext[j];
                    weight[i] += weight[j];
                    degree[i] -= weight[j];
                    weight[j] = 0;
                    mergedNext[mergedLast[i]] = j;
                    mergedLast[i] = mergedLast[j];
                }
            }
        }
    };

    merge(Int32Array.from({ length: rows }, (_, i) => i), 0, rows);
    // The first degrees are exact.
    mark.fill(-1);
    for (let i = 0; i < rows; i++) {
        if (weight[i] === 0) continue;
        mark[i] = i;
        let d = 0;
        for (let q = rowStart[i]; q < rowStart[i] + rowLength[i]; q++) {
            const e = rowElement[q];
            for (let k = elementStart[e]; k < elementStart[e] + elementLength[e]; k++) {
                const j = pool[k];
                if (mark[j] === i) continue;
                mark[j] = i;
                d += weight[j];
            }
        }
        degree[i] = d;
    }

    // Rows by degree, in doubly linked lists.
    const head = new Int32Array(rows).fill(-1);
    const next = new Int32Array(rows).fill(-1);
    const previous = new Int32Array(rows).fill(-1);
    let low = rows;
    const put = (i: number) => {
        const d = degree[i];
        const first = head[d];
        next[i] = first;
        previous[i] = -1;
        if (first !== -1) previous[first] = i;
        head[d] = i;
        if (d < low) low = d;
    };
    const take = (i: number) => {
        if (previous[i] !== -1) next[previous[i]] = next[i];
        else head[degree[i]] = next[i];
        if (next[i] !== -1) previous[next[i]] = previous[i];
    };
    for (let i = rows - 1; i >= 0; i--) if (weight[i] > 0) put(i);

    const order = new Int32Array(rows);
    let ordered = 0;
    const eliminate = (i: number) => {
        for (let j = i; j !== -1; j = mergedNext[j]) order[ordered++] = j;
        weight[i] = 0;
    };
    /** How many of an element's rows lie outside the pivot's, over the pivot's `base` (doubles, for the bases outgrow 32 bits). */
    const outside = new Float64Array(columns + rows).fill(-1);
    let base = 0;
    mark.fill(-1);
    let made = columns;
    while (ordered < total) {
        while (head[low] === -1) low++;
        const pivot = head[low];
        take(pivot);
        const p = made++;
        // The pivot's element: the rows of every element it is in, which it absorbs.
        let room = 0;
        for (let q = rowStart[pivot]; q < rowStart[pivot] + rowLength[pivot]; q++) room += elementLength[rowElement[q]];
        if (used + room > pool.length) {
            used = 0;
            for (let e = 0; e < p; e++) {
                if (elementSize[e] === 0) continue;
                const from = elementStart[e];
                elementStart[e] = used;
                for (let k = from; k < from + elementLength[e]; k++) if (weight[pool[k]] > 0) pool[used++] = pool[k];
                elementLength[e] = used - elementStart[e];
            }
        }
        const start = used;
        mark[pivot] = p;
        let size = 0;
        for (let q = rowStart[pivot]; q < rowStart[pivot] + rowLength[pivot]; q++) {
            const e = rowElement[q];
            for (let k = elementStart[e]; k < elementStart[e] + elementLength[e]; k++) {
                const i = pool[k];
                if (weight[i] === 0 || mark[i] === p) continue;
                mark[i] = p;
                pool[used++] = i;
                size += weight[i];
                take(i);
            }
            elementSize[e] = 0;
        }
        eliminate(pivot);
        // How much of each other element lies outside the pivot's.
        for (let k = start; k < used; k++) {
            const i = pool[k];
            for (let q = rowStart[i]; q < rowStart[i] + rowLength[i]; q++) {
                const e = rowElement[q];
                if (elementSize[e] === 0) continue;
                if (outside[e] < base) outside[e] = base + elementSize[e];
                outside[e] -= weight[i];
            }
        }
        // Each row's new list and degree; one with nothing outside goes now.
        const met = size;
        for (let k = start; k < used; k++) {
            const i = pool[k];
            let to = rowStart[i];
            let d = 0;
            for (let q = rowStart[i]; q < rowStart[i] + rowLength[i]; q++) {
                const e = rowElement[q];
                if (elementSize[e] === 0) continue;
                const o = outside[e] - base;
                if (o === 0) {
                    // The pivot's element covers it (aggressive absorption).
                    elementSize[e] = 0;
                    continue;
                }
                d += o;
                rowElement[to++] = e;
            }
            if (d === 0) {
                size -= weight[i];
                eliminate(i);
                continue;
            }
            rowElement[to++] = p;
            rowLength[i] = to - rowStart[i];
            degree[i] = Math.min(degree[i], d) + met - weight[i];
        }
        base += rows + 1;
        merge(pool, start, used);
        // The rows left, back by degree, no more than the rows that are left to meet.
        let to = start;
        for (let k = start; k < used; k++) {
            const i = pool[k];
            if (weight[i] === 0) continue;
            pool[to++] = i;
            // The rows eliminated with the pivot are met no more.
            degree[i] = Math.min(degree[i] - (met - size), total - ordered - weight[i]);
            put(i);
        }
        used = to;
        elementStart[p] = start;
        elementLength[p] = used - start;
        elementSize[p] = size;
    }
    for (const i of dense) order[ordered++] = i;
    return order;
}

/**
 * Absorb each first element whose rows another holds too (`elementSize`
 * 0): of the six columns of a body, those that touch the same rows say
 * one thing, and a sum over all six would count each row they share six
 * times.
 */
function absorbNested(
    columns: number,
    pool: Int32Array,
    elementStart: Int32Array,
    elementLength: Int32Array,
    elementSize: Int32Array,
    rowStart: Int32Array,
    rowLength: Int32Array,
    rowElement: Int32Array,
): void {
    /** How many of the element's first rows each other element holds, while it holds them all. */
    const held = new Int32Array(columns);
    for (let e = 0; e < columns; e++) {
        const from = elementStart[e];
        const length = elementLength[e];
        if (length === 0) continue;
        // Any element that covers this one is in the list of its row with the fewest.
        let fewest = pool[from];
        for (let k = from + 1; k < from + length; k++) if (rowLength[pool[k]] < rowLength[fewest]) fewest = pool[k];
        for (let q = rowStart[fewest]; q < rowStart[fewest] + rowLength[fewest]; q++) held[rowElement[q]] = 1;
        let left = rowLength[fewest];
        let seen = 1;
        for (let k = from; k < from + length && left > 1; k++) {
            const i = pool[k];
            if (i === fewest) continue;
            left = 0;
            for (let q = rowStart[i]; q < rowStart[i] + rowLength[i]; q++) {
                if (held[rowElement[q]] !== seen) continue;
                held[rowElement[q]]++;
                left++;
            }
            seen++;
        }
        for (let q = rowStart[fewest]; q < rowStart[fewest] + rowLength[fewest]; q++) {
            const f = rowElement[q];
            // Of two that hold the same rows the earlier stays.
            if (left > 1 && held[f] === length && elementSize[f] > 0 && f !== e && (elementLength[f] > length || f < e)) elementSize[e] = 0;
            held[f] = 0;
        }
    }
}
