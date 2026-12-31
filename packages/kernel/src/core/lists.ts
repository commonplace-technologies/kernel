/**
 * List operations that take a list of any length. `out.push(...items)`
 * and `Math.max(...values)` pass each element as an argument, and an
 * engine takes only so many (past about 120,000 the call throws
 * `RangeError`), so a long list from a file or a model would fail. These
 * loop instead and give the same answers. The `spread-calls` ratchet
 * (`scripts/kernel/ratchets/spread-calls.mjs`) counts the spreads left.
 * @internal
 */

/**
 * Append every element of `items` to `out`, as `out.push(...items)`
 * does; returns `out`'s new length.
 * @internal
 */
export function pushAll<T>(out: T[], items: Iterable<T>): number {
    for (const x of items) out.push(x);
    return out.length;
}

/**
 * The largest of `values`, as `Math.max(...values)` gives it: `-Infinity`
 * for none, `NaN` when one is `NaN`.
 * @internal
 */
export function maxOf(values: Iterable<number>): number {
    let m = -Infinity;
    for (const v of values) {
        if (Number.isNaN(v)) return NaN;
        if (v > m || (v === 0 && m === 0 && Object.is(m, -0))) m = v;
    }
    return m;
}

/**
 * The smallest of `values`, as `Math.min(...values)` gives it: `Infinity`
 * for none, `NaN` when one is `NaN`.
 * @internal
 */
export function minOf(values: Iterable<number>): number {
    let m = Infinity;
    for (const v of values) {
        if (Number.isNaN(v)) return NaN;
        if (v < m || (v === 0 && m === 0 && Object.is(v, -0))) m = v;
    }
    return m;
}

/**
 * Replace `deleteCount` elements of `out` from `start` with `items`, as
 * `out.splice(start, deleteCount, ...items)` does; returns the removed
 * elements.
 * @internal
 */
export function spliceAll<T>(out: T[], start: number, deleteCount: number, items: readonly T[]): T[] {
    const tail = out.slice(start + deleteCount);
    const removed = out.slice(start, start + deleteCount);
    out.length = start;
    for (const x of items) out.push(x);
    for (const x of tail) out.push(x);
    return removed;
}
