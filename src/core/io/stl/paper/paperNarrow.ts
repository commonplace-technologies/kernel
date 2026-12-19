/**
 * Whether a flat piece is narrower than the gap: no point of it lies more
 * than half the gap from its own edge. Such a piece stands for less than
 * the fit already lets the sheet miss the mesh by, so the paper fit leaves
 * it off the sheet.
 * @internal
 */
import { hypot2 } from '@commonplace-technologies/kernel/step-support';
import type { V2 } from './paperMesh';

/** How many sample steps make one gap: the piece is sampled on a grid of `gap / NARROW_STEPS`. */
const NARROW_STEPS = 8;

/** Distance from p to segment ab. */
function toSegment(p: V2, a: V2, b: V2): number {
    const dx = b[0] - a[0], dy = b[1] - a[1], l = dx * dx + dy * dy;
    const t = l > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l)) : 0;
    return hypot2(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}

/** Even-odd over every loop: inside an outline and outside its holes. */
function inside(p: V2, loops: V2[][]): boolean {
    let c = false;
    for (const l of loops) for (let i = 0, j = l.length - 1; i < l.length; j = i++) {
        const a = l[i], b = l[j];
        if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) c = !c;
    }
    return c;
}

/**
 * Whether every point of a flat piece (its loops, the largest first; holes
 * and further outlines after it) lies within `gap / 2` of its edge, sampled
 * on a grid of `gap / 8`. A piece whose largest loop has fewer than three
 * corners (a sliver with no area) has no width at all, and is.
 * @internal
 */
export function narrowerThan(loops: V2[][], gap: number): boolean {
    if (!(gap > 0) || !loops.length) return false;
    if (loops[0].length < 3) return true;
    const half = gap / 2, step = gap / NARROW_STEPS;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const l of loops) for (const [x, y] of l) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
    if (Math.min(x1 - x0, y1 - y0) <= gap) return true;
    for (let y = y0 + step / 2; y < y1; y += step) for (let x = x0 + step / 2; x < x1; x += step) {
        const p: V2 = [x, y];
        if (!inside(p, loops)) continue;
        let d = Infinity;
        for (const l of loops) for (let i = 0; i < l.length && d > half; i++) d = Math.min(d, toSegment(p, l[i], l[(i + 1) % l.length]));
        if (d > half) return false;
    }
    return true;
}
