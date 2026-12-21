/**
 * Boxes by a uniform grid over their union: for a point, the boxes that
 * may hold it, ascending, a superset the caller still tests (each box in
 * every cell it meets). For a test over many boxes asked of many points,
 * where a scan of every box per point was the cost (ABC 00060821: the
 * seam test read each sample of every edge against 3,569 cutter faces).
 * @internal
 */
import type { Vector3 } from './linear';
import * as libm from './fdlibm';

/**
 * A box as `lo` and `hi` corners.
 * @internal
 */
export interface GridBox { lo: readonly number[]; hi: readonly number[] }

/** Boxes before a grid pays. */
const GRID_MIN_BOXES = 32;

/**
 * `boxes[i]` padded by `pad(i)`, indexed. Without a usable grid (few
 * boxes, an empty or non-finite union), every index.
 * @internal
 */
export function boxGrid(boxes: readonly GridBox[], pad: (i: number) => number): (p: Vector3) => readonly number[] {
    const all = boxes.map((_, i) => i);
    if (boxes.length < GRID_MIN_BOXES) return () => all;
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < boxes.length; i++) {
        const d = pad(i);
        for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], boxes[i].lo[k] - d); hi[k] = Math.max(hi[k], boxes[i].hi[k] + d); }
    }
    if (![...lo, ...hi].every(Number.isFinite)) return () => all;
    const n = Math.max(1, Math.round(libm.cbrt(boxes.length)));
    const size = [0, 1, 2].map((k) => (hi[k] - lo[k]) / n);
    const at = (x: number, k: number) => size[k] > 0 ? Math.min(n - 1, Math.max(0, Math.floor((x - lo[k]) / size[k]))) : 0;
    const cells: number[][] = Array.from({ length: n * n * n }, () => []);
    for (let i = 0; i < boxes.length; i++) {
        const d = pad(i), b = boxes[i];
        const i0 = at(b.lo[0] - d, 0), i1 = at(b.hi[0] + d, 0);
        const j0 = at(b.lo[1] - d, 1), j1 = at(b.hi[1] + d, 1);
        const k0 = at(b.lo[2] - d, 2), k1 = at(b.hi[2] + d, 2);
        for (let x = i0; x <= i1; x++) for (let y = j0; y <= j1; y++) for (let z = k0; z <= k1; z++) cells[(x * n + y) * n + z].push(i);
    }
    const none: number[] = [];
    return (p) => {
        if (!(p.x >= lo[0] && p.x <= hi[0] && p.y >= lo[1] && p.y <= hi[1] && p.z >= lo[2] && p.z <= hi[2])) {
            // Outside every padded box, or not a number: no box holds it
            // (a NaN point fails every box test the caller makes too).
            return p.x === p.x && p.y === p.y && p.z === p.z ? none : all;
        }
        return cells[(at(p.x, 0) * n + at(p.y, 1)) * n + at(p.z, 2)];
    };
}
