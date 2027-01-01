/**
 * The geometry a view drawing (`ViewDrawing.ts`) stands on: the camera
 * basis, a uniform grid of projected triangles that answers "which
 * surface is in front here", and the pole of inaccessibility of a region
 * (where a label sits).
 * @internal
 */
import type { PagePoint } from './PageCurves';
import { Arrangement2D, interiorPoint, type Cell } from '../arrangement/Arrangement2D';
import { hypot2, hypot3 } from '../math/hypot';
import { RESOLUTION_REL } from '../math/tolerances/basis';
import type { Point3 } from '../half-edge/KernelQuery';

/**
 * The old name of {@link Point3} here.
 * @internal
 */
export type ViewVec = Point3;

const dot = (a: Point3, b: Point3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Point3, b: Point3): Point3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: Point3): Point3 => {
    const l = hypot3(a[0], a[1], a[2]) || 1;
    return [a[0] / l, a[1] / l, a[2] / l];
};

/**
 * The camera's right, up and forward axes for a view direction (the way
 * the camera looks), keeping Z up on the page where it can; looking
 * straight up or down, Y is up. The same basis as the kernel MCP server's
 * pictures, so a named view there draws the same here.
 * @internal
 */
export function viewBasis(direction: Point3): { right: Point3; up: Point3; forward: Point3 } {
    const forward = unit(direction);
    const worldUp: Point3 = Math.abs(forward[2]) > 0.999 ? [0, 1, 0] : [0, 0, 1];
    const right = unit(cross(forward, worldUp));
    const up = cross(right, forward);
    return { right, up, forward };
}

export { dot as viewDot };

/**
 * Projected triangles with a depth at each corner, in a uniform grid over
 * their page boxes: the front surface at a page point is found by testing
 * the triangles of one grid cell (point location by barycentric
 * coordinates, depth by linear interpolation).
 * @internal
 */
export class FrontGrid {
    private readonly cells: number[][];
    private readonly nx: number;
    private readonly ny: number;
    private readonly x0: number;
    private readonly y0: number;
    private readonly size: number;
    private readonly xy: Float64Array;
    private readonly depth: Float64Array;

    /**
     * @param xy page `x, y` per corner, three corners a triangle
     * @param depth depth per corner (larger is farther)
     * @param count triangles
     */
    constructor(xy: Float64Array, depth: Float64Array, count: number) {
        this.xy = xy;
        this.depth = depth;
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity, area = 0;
        for (let t = 0; t < count; t++) {
            for (let k = 0; k < 3; k++) {
                const x = xy[6 * t + 2 * k], y = xy[6 * t + 2 * k + 1];
                if (x < minX) minX = x;
                if (x > maxX) maxX = x;
                if (y < minY) minY = y;
                if (y > maxY) maxY = y;
            }
            area += Math.abs(this.area2(t)) / 2;
        }
        const w = Math.max(maxX - minX, 0), h = Math.max(maxY - minY, 0);
        // About two triangles' worth of area to a cell, and no more than 512 a side.
        const side = Math.max(Math.sqrt((2 * area) / Math.max(count, 1)), Math.max(w, h) / 512, RESOLUTION_REL * (w + h + 1));
        this.size = side;
        this.x0 = minX;
        this.y0 = minY;
        this.nx = Math.max(1, Math.ceil(w / side) + 1);
        this.ny = Math.max(1, Math.ceil(h / side) + 1);
        this.cells = Array.from({ length: this.nx * this.ny }, () => []);
        for (let t = 0; t < count; t++) {
            if (Math.abs(this.area2(t)) === 0) continue;
            let tx0 = Infinity, ty0 = Infinity, tx1 = -Infinity, ty1 = -Infinity;
            for (let k = 0; k < 3; k++) {
                const x = xy[6 * t + 2 * k], y = xy[6 * t + 2 * k + 1];
                tx0 = Math.min(tx0, x); tx1 = Math.max(tx1, x); ty0 = Math.min(ty0, y); ty1 = Math.max(ty1, y);
            }
            const [i0, j0] = this.cellOf(tx0, ty0), [i1, j1] = this.cellOf(tx1, ty1);
            for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) this.cells[j * this.nx + i].push(t);
        }
    }

    private area2(t: number): number {
        const p = this.xy, o = 6 * t;
        return (p[o + 2] - p[o]) * (p[o + 5] - p[o + 1]) - (p[o + 3] - p[o + 1]) * (p[o + 4] - p[o]);
    }

    private cellOf(x: number, y: number): [number, number] {
        const i = Math.min(this.nx - 1, Math.max(0, Math.floor((x - this.x0) / this.size)));
        const j = Math.min(this.ny - 1, Math.max(0, Math.floor((y - this.y0) / this.size)));
        return [i, j];
    }

    /**
     * The nearest triangle covering page point `(x, y)` (its edges
     * included), and its depth there; `skip` leaves triangles out (a line's
     * own faces never hide it). `null` where nothing covers the point.
     */
    front(x: number, y: number, skip?: (t: number) => boolean): { tri: number; depth: number; w: [number, number, number] } | null {
        if (x < this.x0 - this.size || y < this.y0 - this.size) return null;
        if (x > this.x0 + this.nx * this.size + this.size || y > this.y0 + this.ny * this.size + this.size) return null;
        const [i, j] = this.cellOf(x, y);
        let best: { tri: number; depth: number; w: [number, number, number] } | null = null;
        const p = this.xy;
        for (const t of this.cells[j * this.nx + i]) {
            if (skip?.(t)) continue;
            const o = 6 * t;
            const a2 = this.area2(t);
            const w0 = ((p[o + 2] - x) * (p[o + 5] - y) - (p[o + 3] - y) * (p[o + 4] - x)) / a2;
            const w1 = ((p[o + 4] - x) * (p[o + 1] - y) - (p[o + 5] - y) * (p[o] - x)) / a2;
            const w2 = 1 - w0 - w1;
            // A point on an edge counts: a hair of the barycentric unit, never a length.
            const slack = -RESOLUTION_REL;
            if (w0 < slack || w1 < slack || w2 < slack) continue;
            const d = w0 * this.depth[3 * t] + w1 * this.depth[3 * t + 1] + w2 * this.depth[3 * t + 2];
            if (!best || d < best.depth || (d === best.depth && t < best.tri)) best = { tri: t, depth: d, w: [w0, w1, w2] };
        }
        return best;
    }
}

/** Signed distance from `p` to the rings' boundary: positive inside (even-odd), negative outside. */
function ringsDistance(p: PagePoint, rings: readonly (readonly PagePoint[])[]): number {
    let inside = false;
    let best = Infinity;
    for (const ring of rings) {
        for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
            const a = ring[i], b = ring[j];
            if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
            const dx = b[0] - a[0], dy = b[1] - a[1];
            const l2 = dx * dx + dy * dy;
            const s = l2 > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2)) : 0;
            best = Math.min(best, hypot2(p[0] - (a[0] + s * dx), p[1] - (a[1] + s * dy)));
        }
    }
    return inside ? best : -best;
}

/** The most cells the pole search starts from along a region's longer side. */
const START_SIDE = 16;

/**
 * The pole of inaccessibility of a region (outer ring and holes, even-odd):
 * the inside point farthest from its boundary, and that distance. Found by
 * Agafonkin's polylabel search (2016): square cells over the region,
 * refined best-first, a cell dropped once no point in it can beat the best
 * found by more than `precision`.
 * @internal
 */
export function poleOfInaccessibility(rings: readonly (readonly PagePoint[])[], precision: number): { at: PagePoint; clearance: number } {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const ring of rings) {
        for (const [x, y] of ring) {
            minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y);
        }
    }
    const w = maxX - minX, h = maxY - minY;
    // Square cells the region's shorter side across, but no more than START_SIDE of them along
    // its longer side: a sliver would otherwise start from millions. Any cell size bounds
    // correctly (the distance is 1-Lipschitz), so this only changes where the search starts.
    const first = Math.max(Math.min(w, h), Math.max(w, h) / START_SIDE);
    type Probe = { x: number; y: number; half: number; d: number; max: number };
    const probe = (x: number, y: number, half: number): Probe => {
        const d = ringsDistance([x, y], rings);
        return { x, y, half, d, max: d + half * Math.SQRT2 };
    };
    // Start from the centroid of the outer ring, as polylabel does.
    let best = probe(minX + w / 2, minY + h / 2, 0);
    const outer = rings[0] ?? [];
    let cx = 0, cy = 0, a = 0;
    for (let i = 0, j = outer.length - 1; i < outer.length; j = i++) {
        const f = outer[i][0] * outer[j][1] - outer[j][0] * outer[i][1];
        cx += (outer[i][0] + outer[j][0]) * f; cy += (outer[i][1] + outer[j][1]) * f; a += 3 * f;
    }
    if (a !== 0) {
        const c = probe(cx / a, cy / a, 0);
        if (c.d > best.d) best = c;
    }
    if (!(first > 0)) return { at: [best.x, best.y], clearance: Math.max(best.d, 0) };
    const queue: Probe[] = [];
    const half = first / 2;
    for (let x = minX; x < maxX; x += first) for (let y = minY; y < maxY; y += first) queue.push(probe(x + half, y + half, half));
    let budget = 4000;
    while (queue.length && budget-- > 0) {
        // The cell with the most potential next (a linear scan: the queue stays small).
        let k = 0;
        for (let i = 1; i < queue.length; i++) if (queue[i].max > queue[k].max) k = i;
        const c = queue[k];
        queue[k] = queue[queue.length - 1];
        queue.pop();
        if (c.d > best.d) best = c;
        if (c.max - best.d <= precision) continue;
        const q = c.half / 2;
        queue.push(probe(c.x - q, c.y - q, q), probe(c.x + q, c.y - q, q), probe(c.x - q, c.y + q, q), probe(c.x + q, c.y + q, q));
    }
    return { at: [best.x, best.y], clearance: Math.max(best.d, 0) };
}

/**
 * A body's placement: a 4 × 4 affine matrix, column-major (as a STEP
 * placement's `matrix`), or none. Points move by it, directions by its
 * linear part, normals by that part's inverse transpose.
 * @internal
 */
export class Placement {
    private readonly m: readonly number[] | null;
    /** The linear part's inverse, row-major. */
    private readonly inv: readonly number[] | null;

    constructor(matrix?: ArrayLike<number>) {
        const given = matrix ? Array.from(matrix) : null;
        const ok = !!given && given.length === 16 && given.every(Number.isFinite);
        this.m = ok ? given : null;
        this.inv = null;
        if (this.m) {
            const m = this.m;
            // The linear part, row-major: a_rc = m[c·4 + r].
            const a = [m[0], m[4], m[8], m[1], m[5], m[9], m[2], m[6], m[10]];
            const det = a[0] * (a[4] * a[8] - a[5] * a[7]) - a[1] * (a[3] * a[8] - a[5] * a[6]) + a[2] * (a[3] * a[7] - a[4] * a[6]);
            if (det !== 0) {
                this.inv = [
                    (a[4] * a[8] - a[5] * a[7]) / det, (a[2] * a[7] - a[1] * a[8]) / det, (a[1] * a[5] - a[2] * a[4]) / det,
                    (a[5] * a[6] - a[3] * a[8]) / det, (a[0] * a[8] - a[2] * a[6]) / det, (a[2] * a[3] - a[0] * a[5]) / det,
                    (a[3] * a[7] - a[4] * a[6]) / det, (a[1] * a[6] - a[0] * a[7]) / det, (a[0] * a[4] - a[1] * a[3]) / det,
                ];
            }
        }
    }

    point(x: number, y: number, z: number): Point3 {
        const m = this.m;
        if (!m) return [x, y, z];
        return [m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14]];
    }

    vector(v: Point3): Point3 {
        const m = this.m;
        if (!m) return v;
        return [m[0] * v[0] + m[4] * v[1] + m[8] * v[2], m[1] * v[0] + m[5] * v[1] + m[9] * v[2], m[2] * v[0] + m[6] * v[1] + m[10] * v[2]];
    }

    /** A normal moved: by the inverse transpose of the linear part. */
    normal(v: Point3): Point3 {
        const i = this.inv;
        if (!this.m || !i) return v;
        return [i[0] * v[0] + i[3] * v[1] + i[6] * v[2], i[1] * v[0] + i[4] * v[1] + i[7] * v[2], i[2] * v[0] + i[5] * v[1] + i[8] * v[2]];
    }

    /** A world direction in the body's own frame (unit length). */
    local(v: Point3): Point3 {
        const i = this.inv;
        if (!this.m || !i) return v;
        return unit([i[0] * v[0] + i[1] * v[1] + i[2] * v[2], i[3] * v[0] + i[4] * v[1] + i[5] * v[2], i[6] * v[0] + i[7] * v[1] + i[8] * v[2]]);
    }
}

/**
 * A point strictly inside a cell: the arrangement's own (the ear lemma),
 * else, where that finds none (a long run of nearly collinear corners),
 * the cell's pole of inaccessibility.
 */
function insidePoint(cell: Cell): { x: number; y: number } | null {
    const p = interiorPoint(cell);
    if (p) return p;
    const ring = (pts: readonly { x: number; y: number }[]) => pts.map((q) => [q.x, q.y] as PagePoint);
    const rings = [ring(cell.outer), ...cell.holes.map(ring)];
    const extent = Math.sqrt(Math.abs(cell.area));
    const pole = poleOfInaccessibility(rings, extent / 100);
    return pole.clearance > 0 ? { x: pole.at[0], y: pole.at[1] } : null;
}

/**
 * The key of the surface in front at a page point (its face, or face and shade step), or `null` for none.
 * @internal
 */
export type KeyAt = (x: number, y: number) => { key: string; tri: number; step: number } | null;

/**
 * The regions of constant `key` (the key of each cell's front triangle):
 * the lines between cells of different keys go into a second
 * arrangement, whose cells are then the regions. Each comes back with its
 * rings (outer, then holes), area and a front triangle.
 * @internal
 */
export function dissolve(
    arr: Arrangement2D, fragments: ReturnType<Arrangement2D['allFragments']>, structure: ReturnType<Arrangement2D['structure']>, keyAt: KeyAt,
): { tri: number; step: number; rings: PagePoint[][]; area: number }[] {
    const cellKey = structure.cells.map((c) => {
        const p = insidePoint(c.cell);
        return p ? keyAt(p.x, p.y)?.key ?? null : null;
    });
    // Each dart's cell: the cell whose outer or hole cycle it runs in (none: the outside).
    const cellOfCycle = new Map<number, number>();
    structure.cells.forEach((c, i) => {
        cellOfCycle.set(c.outerCycle, i);
        for (const h of c.holeCycles) cellOfCycle.set(h, i);
    });
    const dartKey = new Map<string, string | null>();
    structure.cycles.forEach((cycle, ci) => {
        const cell = cellOfCycle.get(ci);
        for (const d of cycle) dartKey.set(`${d.frag}:${d.forward ? 1 : 0}`, cell === undefined ? null : cellKey[cell]);
    });
    const second = new Arrangement2D();
    for (const f of fragments) {
        if ((dartKey.get(`${f.id}:1`) ?? null) === (dartKey.get(`${f.id}:0`) ?? null)) continue;
        second.insertSegment(arr.vertexPosition(f.a)!, arr.vertexPosition(f.b)!);
    }
    const out: { tri: number; step: number; rings: PagePoint[][]; area: number }[] = [];
    const ring = (pts: readonly { x: number; y: number }[]) => pts.map((q) => [q.x, q.y] as PagePoint);
    for (const cell of second.cells()) {
        const p = insidePoint(cell);
        const hit = p ? keyAt(p.x, p.y) : null;
        if (!hit) continue;
        out.push({ tri: hit.tri, step: hit.step, rings: [ring(cell.outer), ...cell.holes.map(ring)], area: cell.area });
    }
    return out;
}
