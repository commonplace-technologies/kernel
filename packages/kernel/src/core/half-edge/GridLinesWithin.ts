/**
 * The render cells of a small piece of a large grid surface, counted over
 * the piece rather than over the whole surface (`TrimmedPatch.renderGridLines`).
 *
 * The render cap (`MAX_RENDER_CELLS` squared cells) was on the cells of the
 * whole unit domain, so a face that covers a small part of its surface got
 * a small part of the cap, however fine a chord it asked for: a sliver
 * three ten-thousandths thick at the bottom of a torus tube, a few
 * hundredths of the patch each way, kept cells whose flat triangles stood
 * 4e-6 off the surface at every chord budget, and its triangles enclosed
 * 1.3% less than the solid (fuzz hunt bucket d51db0e2ea). Read over the
 * face's own `(u, v)` box, the cap is on the cells that fall inside the
 * face, and only the lines that cross the box are made.
 * @internal
 */
import { gridCellCounts, type GridSurfaceValue } from '../math/GridSurface';
import type { UvPoint } from '../math/RuledStripTrim';

/** A face's extent in its surface's unit domain, each way.
 * @internal
 */
export interface UvBox {
    readonly u: readonly [number, number];
    readonly v: readonly [number, number];
}

/** The most a face's box narrows the cells, each way: a box narrower than this is read as this wide. */
const MAX_ZOOM = 64;

/** The box around `rings` (unit `(u, v)`); `null` when there are none.
 * @internal
 */
export function uvBoxOf(rings: readonly (readonly UvPoint[])[] | null): UvBox | null {
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (const ring of rings ?? []) {
        for (const [u, v] of ring) {
            if (u < u0) u0 = u; if (u > u1) u1 = u;
            if (v < v0) v0 = v; if (v > v1) v1 = v;
        }
    }
    return u0 <= u1 && v0 <= v1 ? { u: [u0, u1], v: [v0, v1] } : null;
}

/**
 * `gridCellCounts` (cells over the unit domain) with the cap read over
 * `box`: about `hi²` cells inside it, and no more than `max(hi, hi²/lo)`
 * lines across it each way. The counts of the whole domain when `box`
 * is `null` or covers it.
 * @internal
 */
export function gridCountsWithin(
    g: GridSurfaceValue, deviation: number, lo: number, hi: number,
    shape: { cells?: boolean; aspect?: number }, box: UvBox | null,
): [number, number] {
    if (!box || !shape.cells) return gridCellCounts(g, deviation, lo, hi, shape);
    const bu = Math.min(1, Math.max(box.u[1] - box.u[0], 1 / MAX_ZOOM));
    const bv = Math.min(1, Math.max(box.v[1] - box.v[0], 1 / MAX_ZOOM));
    if (bu * bv >= 1) return gridCellCounts(g, deviation, lo, hi, shape);
    const [nu, nv] = gridCellCounts(g, deviation, lo, hi / Math.sqrt(bu * bv), shape);
    const top = Math.max(hi, Math.floor((hi * hi) / lo));
    return [Math.max(lo, Math.min(nu, Math.floor(top / bu))), Math.max(lo, Math.min(nv, Math.floor(top / bv)))];
}

/**
 * The even lines `k / cells` of the unit domain that meet `span` (one
 * either side of it), with `0` and `1`: `evenGrid(cells)` where the span
 * is the whole domain.
 * @internal
 */
export function evenGridWithin(cells: number, span?: readonly [number, number]): number[] {
    const first = span ? Math.max(1, Math.floor(span[0] * cells)) : 1;
    const last = span ? Math.min(cells - 1, Math.ceil(span[1] * cells)) : cells - 1;
    const out = [0];
    for (let k = first; k <= last; k++) out.push(k / cells);
    out.push(1);
    return out;
}
