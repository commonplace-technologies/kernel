/**
 * Which face ends on top where a fold to a whole state stacks panels:
 * the `layers` a caller asks for, as the order the creases are folded in
 * (`FoldSequence.CreaseOrder`). Of two panels folded down onto one
 * another, the one folded first is under; so a face asked to be under
 * another has the crease that carries it folded before the crease that
 * carries the other. `'random'` folds in an order drawn from a seed, the
 * same seed the same order.
 *
 * @module
 */
import type { FoldSheet } from './FoldSheet';
import type { CreaseOrder } from './FoldSequence';

/**
 * One face asked to end over another (face ids of the sheet).
 * @internal
 */
export interface FoldLayerPair {
    readonly over: string;
    readonly under: string;
}

/**
 * The crease order `layers` asks for on `sheet`: of the creases on the
 * shortest path of panels from a pair's `under` to its `over`
 * (breadth-first), the one next to `over` waits for the one next to
 * `under`, so `under` comes down first and `over` onto it. Which panel
 * holds still does not matter: the order is the panels' own. A pair of
 * panels joined by one crease asks nothing of the order. `seed` draws
 * `'random'`'s order (Mulberry32, Tommy Ettinger's 32-bit generator).
 * @internal
 */
export function creaseOrderOf(sheet: FoldSheet, layers: 'random' | readonly FoldLayerPair[], seed = 0): CreaseOrder {
    if (layers === 'random') return { after: new Map(), random: mulberry32(seed) };
    const after = new Map<number, number[]>();
    for (const { over, under } of layers) {
        const path = creasePath(sheet, sheet.panelIds.indexOf(under), sheet.panelIds.indexOf(over));
        if (path.length < 2) continue;
        const first = path[0], last = path[path.length - 1];
        if (first === last) continue;
        after.set(last, [...(after.get(last) ?? []), first]);
    }
    return { after };
}

/** The creases on a shortest path of panels from panel `from` to panel `to` (breadth-first), in order. */
function creasePath(sheet: FoldSheet, from: number, to: number): number[] {
    if (from < 0 || to < 0 || from === to) return [];
    const via = new Int32Array(sheet.panelIds.length).fill(-1);
    const seen = new Uint8Array(sheet.panelIds.length);
    seen[from] = 1;
    for (let queue = [from]; queue.length && !seen[to];) {
        const next: number[] = [];
        for (const p of queue) {
            sheet.creases.forEach((c, i) => {
                const other = c.out === p ? c.in : c.in === p ? c.out : -1;
                if (other < 0 || seen[other]) return;
                seen[other] = 1;
                via[other] = i;
                next.push(other);
            });
        }
        queue = next;
    }
    const path: number[] = [];
    for (let p = to; p !== from && via[p] >= 0;) {
        const c = sheet.creases[via[p]];
        path.unshift(via[p]);
        p = c.out === p ? c.in : c.out;
    }
    return path;
}

/** Mulberry32: a 32-bit seeded generator of numbers in [0, 1). */
function mulberry32(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}
