/**
 * The 2D side of {@link ./CoplanarResolve.ts}: one shared plane's fragments
 * projected to 2D, the positive-area overlap test between two of them, and
 * a uniform grid over their bounding boxes so a fragment is tested only
 * against the fragments whose boxes reach its own.
 *
 * The resolver used to test every fragment of one side against every
 * fragment of the other (and against every stray fragment), projecting
 * both again for each pair: quadratic in the fragments on a plane, which
 * on a part whose cap is cut into thousands of triangles (NIST FTC 09) was
 * 6 % of the NIST suite. The answers are unchanged: a pair whose boxes are
 * apart cannot overlap, so skipping it skips a test that said no, and the
 * candidates come back in the caller's order, so every loop over them
 * visits the same fragments in the same order as the loop over all of
 * them, less the ones that would have been passed over.
 *
 * @internal
 */
import type { Vector3 } from '../math/linear';
import type { BspPolygon } from './BspTree';
import { TOLERANCES } from '../math/KernelTolerances';
import { FLOAT64_EPSILON, PARAM_RESOLUTION } from '../math/tolerances/basis';
import { orient2dXY } from '../math/ExactPredicates';
import { BOOLEAN_BAND_COORDINATE_REL } from '../math/tolerances/halfEdge';
import { hypot2 } from '../math/hypot';

/**
 * Which coordinate the dominant-axis 2D projection drops.
 * @internal
 */
export type DropAxis = 'x' | 'y' | 'z';

/**
 * A 2D point in the dominant-axis projection plane.
 * @internal
 */
export interface P2 {
    x: number;
    y: number;
}

/**
 * Project a 3D point to 2D by dropping the dominant axis.
 * @internal
 */
export function project(v: Vector3, drop: DropAxis): P2 {
    switch (drop) {
        case 'x':
            return { x: v.y, y: v.z };
        case 'y':
            return { x: v.x, y: v.z };
        case 'z':
            return { x: v.x, y: v.y };
    }
}

/** A fragment's projected corners and their bounding box. */
interface Projected {
    readonly pts: readonly P2[];
    readonly minX: number;
    readonly minY: number;
    readonly maxX: number;
    readonly maxY: number;
}

/** At or below this many fragments a grid costs more than a scan of the boxes. */
const GRID_MIN_FRAGMENTS = 16;
/** Cells per axis at most (a long thin plane still gets a bounded grid). */
const GRID_MAX_CELLS_PER_AXIS = 1024;
/** A fragment whose box covers more cells than this is kept in a list every query reads. */
const GRID_MAX_CELLS_PER_FRAGMENT = 64;

/**
 * One shared plane's projection: each fragment projected once, however
 * many fragments it is tested against.
 * @internal
 */
export class PlaneProjection {
    private readonly cache = new Map<BspPolygon, Projected>();
    readonly drop: DropAxis;

    constructor(drop: DropAxis) {
        this.drop = drop;
    }

    /** The fragment's projected corners and bounding box. */
    projected(poly: BspPolygon): Projected {
        let p = this.cache.get(poly);
        if (p === undefined) {
            const pts = poly.vertices.map((v) => project(v, this.drop));
            let minX = Infinity;
            let minY = Infinity;
            let maxX = -Infinity;
            let maxY = -Infinity;
            for (const q of pts) {
                if (q.x < minX) minX = q.x;
                if (q.x > maxX) maxX = q.x;
                if (q.y < minY) minY = q.y;
                if (q.y > maxY) maxY = q.y;
            }
            p = { pts, minX, minY, maxX, maxY };
            this.cache.set(poly, p);
        }
        return p;
    }

    /**
     * Positive-area 2D overlap test between two coplanar fragments
     * (triangles in the supported family).
     *
     * A strict triangle-triangle separating-axis test: the two triangles
     * overlap iff NO edge-normal of either triangle separates them with a
     * positive gap. Shared-edge / shared-vertex contact (the measure-zero,
     * edge-adjacent case) leaves a zero gap on a separating axis and
     * therefore reports **no overlap** — exactly.
     *
     * Fragments with more than 3 vertices (defensive; the gateway emits
     * triangles) fan-triangulate and overlap iff any sub-triangle pair
     * overlaps.
     *
     * Boxes apart answer no before the test: two triangles whose boxes are
     * apart are disjoint, so some edge normal of one of them separates them
     * (a triangle the test does not call degenerate has no edge it skips),
     * and the test would find it.
     */
    overlap(a: BspPolygon, b: BspPolygon): boolean {
        const A = this.projected(a);
        const B = this.projected(b);
        if (A.maxX < B.minX || B.maxX < A.minX || A.maxY < B.minY || B.maxY < A.minY) return false;
        const pa = A.pts;
        const pb = B.pts;
        for (let i = 1; i + 1 < pa.length; i++) {
            const ta: [P2, P2, P2] = [pa[0], pa[i], pa[i + 1]];
            for (let j = 1; j + 1 < pb.length; j++) {
                const tb: [P2, P2, P2] = [pb[0], pb[j], pb[j + 1]];
                if (trianglesOverlap2D(ta, tb)) return true;
            }
        }
        return false;
    }

    /** A grid over `polys`, for {@link FragmentGrid.candidates}. */
    grid(polys: readonly BspPolygon[]): FragmentGrid {
        return new FragmentGrid(polys.map((p) => this.projected(p)), (p) => this.projected(p));
    }
}

/**
 * A uniform grid over a list of fragments' boxes. {@link candidates} gives,
 * in ascending order, the index of every fragment whose box reaches the
 * query fragment's box widened by a hair: a superset of the fragments that
 * can overlap it or any piece clipped from it.
 * @internal
 */
export class FragmentGrid {
    private readonly cells: (number[] | undefined)[] = [];
    private readonly wide: number[] = [];
    private readonly minX: number = 0;
    private readonly minY: number = 0;
    private readonly cell: number = 1;
    private readonly nx: number = 0;
    private readonly ny: number = 0;
    private readonly stamp: Int32Array;
    private query = 0;
    private readonly boxes: readonly Projected[];
    private readonly projectedOf: (p: BspPolygon) => Projected;

    constructor(boxes: readonly Projected[], projectedOf: (p: BspPolygon) => Projected) {
        this.boxes = boxes;
        this.projectedOf = projectedOf;
        const n = boxes.length;
        this.stamp = new Int32Array(n);
        if (n <= GRID_MIN_FRAGMENTS) return;
        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        for (const b of boxes) {
            if (b.minX < minX) minX = b.minX;
            if (b.minY < minY) minY = b.minY;
            if (b.maxX > maxX) maxX = b.maxX;
            if (b.maxY > maxY) maxY = b.maxY;
        }
        const w = maxX - minX;
        const h = maxY - minY;
        const span = Math.max(w, h);
        if (!(span > 0) || !Number.isFinite(span)) return;
        const cell = Math.max(Math.sqrt((w * h) / n), span / GRID_MAX_CELLS_PER_AXIS);
        this.minX = minX;
        this.minY = minY;
        this.cell = cell;
        this.nx = Math.min(GRID_MAX_CELLS_PER_AXIS, Math.floor(w / cell) + 1);
        this.ny = Math.min(GRID_MAX_CELLS_PER_AXIS, Math.floor(h / cell) + 1);
        for (let i = 0; i < n; i++) {
            const b = boxes[i];
            const x0 = this.ix(b.minX);
            const x1 = this.ix(b.maxX);
            const y0 = this.iy(b.minY);
            const y1 = this.iy(b.maxY);
            if ((x1 - x0 + 1) * (y1 - y0 + 1) > GRID_MAX_CELLS_PER_FRAGMENT) {
                this.wide.push(i);
                continue;
            }
            for (let y = y0; y <= y1; y++) {
                for (let x = x0; x <= x1; x++) {
                    const k = y * this.nx + x;
                    const c = this.cells[k];
                    if (c) c.push(i);
                    else this.cells[k] = [i];
                }
            }
        }
    }

    private ix(x: number): number {
        const i = Math.floor((x - this.minX) / this.cell);
        return i < 0 ? 0 : i >= this.nx ? this.nx - 1 : i;
    }

    private iy(y: number): number {
        const i = Math.floor((y - this.minY) / this.cell);
        return i < 0 ? 0 : i >= this.ny ? this.ny - 1 : i;
    }

    /** Indices, ascending, of the fragments whose boxes reach `poly`'s widened box. */
    candidates(poly: BspPolygon): number[] {
        const q = this.projectedOf(poly);
        // Pieces clipped from `poly` lie in its box up to rounding; widen by more than that.
        const pad = (Math.max(q.maxX - q.minX, q.maxY - q.minY) + Math.abs(q.minX) + Math.abs(q.minY)) * PARAM_RESOLUTION
            + TOLERANCES.zeroVectorLength;
        const minX = q.minX - pad;
        const minY = q.minY - pad;
        const maxX = q.maxX + pad;
        const maxY = q.maxY + pad;
        const reaches = (i: number): boolean => {
            const b = this.boxes[i];
            return !(b.maxX < minX || maxX < b.minX || b.maxY < minY || maxY < b.minY);
        };
        const out: number[] = [];
        if (this.nx === 0) {
            for (let i = 0; i < this.boxes.length; i++) if (reaches(i)) out.push(i);
            return out;
        }
        const stamp = ++this.query;
        const take = (i: number) => {
            if (this.stamp[i] === stamp) return;
            this.stamp[i] = stamp;
            if (reaches(i)) out.push(i);
        };
        for (const i of this.wide) take(i);
        const x0 = this.ix(minX);
        const x1 = this.ix(maxX);
        const y0 = this.iy(minY);
        const y1 = this.iy(maxY);
        for (let y = y0; y <= y1; y++) {
            for (let x = x0; x <= x1; x++) {
                const c = this.cells[y * this.nx + x];
                if (c) for (const i of c) take(i);
            }
        }
        return out.sort((a, b) => a - b);
    }
}

/**
 * Strict separating-axis overlap test for two 2D triangles: do their
 * interiors meet deeper than the rounding of their coordinates? Edge- or
 * vertex-only contact, or contact within that rounding, is not overlap.
 *
 * In the plane the axes to try are the six edge normals. An edge separates
 * when no vertex of the other triangle lies inside its line, on the
 * triangle's side, by more than the slack. That is a sign of `orient2d`
 * against the slack: the floating cross
 * product decides where it is clear of the slack by more than its own
 * rounding, the exact sign where it is not. Two fragments sharing an
 * edge's stored corners read an exact zero there, whatever the
 * coordinates. The slack is ADR-133 D6's coordinate floor
 * (`BOOLEAN_BAND_COORDINATE_REL` × the largest coordinate): points that
 * differ by their coordinates' rounding touch. It used to project on a
 * normalized axis with an absolute 1e-12 slack, which coordinates near
 * 1e6 out-rounded, so fragments sharing an edge overlapped. The Boolean's
 * whole band is too wide here: an overlap a band across is a real one
 * (NIST FTC 09's push lost a coincident strip and refused).
 */
function trianglesOverlap2D(t1: readonly P2[], t2: readonly P2[]): boolean {
    let reach = 0;
    for (const p of t1) reach = Math.max(reach, Math.abs(p.x), Math.abs(p.y));
    for (const p of t2) reach = Math.max(reach, Math.abs(p.x), Math.abs(p.y));
    const band = BOOLEAN_BAND_COORDINATE_REL * reach;
    return !hasSeparatingEdge(t1, t2, band) && !hasSeparatingEdge(t2, t1, band);
}

/** Rounding of a 2D cross product of coordinate differences, relative to its terms. */
const CROSS_ROUNDING_REL = 16 * FLOAT64_EPSILON;

/**
 * Is `q` on the `side` (`+1` left, `−1` right) of the line `a → b` by more
 * than `band`? The floating cross product where it is clear of the band by
 * more than its rounding; the exact `orient2d` sign where the band is
 * narrower than that rounding.
 * @internal
 */
export function insideBeyondBand(a: P2, b: P2, q: P2, side: number, band: number): boolean {
    const ux = b.x - a.x, uy = b.y - a.y;
    const wx = q.x - a.x, wy = q.y - a.y;
    const l = ux * wy, r = uy * wx;
    const m = side * (l - r);
    const err = CROSS_ROUNDING_REL * (Math.abs(l) + Math.abs(r));
    const reach = band * hypot2(ux, uy);
    if (Math.abs(m - reach) > err) return m > reach;
    // Within the rounding of the band's edge: the band decides where it is
    // wider than the rounding, the exact sign where it is not.
    if (reach > err) return m > reach;
    return side * orient2dXY(a.x, a.y, b.x, b.y, q.x, q.y) > 0;
}

/**
 * Does any edge of `tri` separate `tri` from `other`: no vertex of
 * `other` inside the edge's line by more than `band`? A triangle no deeper
 * than the band (a sliver, or three points on a line) separates from
 * everything.
 */
function hasSeparatingEdge(tri: readonly P2[], other: readonly P2[], band: number): boolean {
    for (let i = 0; i < 3; i++) {
        const a = tri[i];
        const b = tri[(i + 1) % 3];
        const c = tri[(i + 2) % 3];
        const s = orient2dXY(a.x, a.y, b.x, b.y, c.x, c.y);
        if (s === 0) return true;
        const side = s > 0 ? 1 : -1;
        if (!insideBeyondBand(a, b, c, side, band)) return true;
        if (!other.some((q) => insideBeyondBand(a, b, q, side, band))) return true;
    }
    return false;
}

/**
 * The points with every one within `band` of an earlier one left out,
 * in their order. A grid of `band`-wide cells only finds the neighbors:
 * the distance decides, so a cell boundary never splits two copies of one
 * point (this was a key of the coordinates
 * rounded to the band).
 * @internal
 */
export function withinBandOnce<T extends { p2: P2 }>(points: readonly T[], band: number): T[] {
    const cells = new Map<string, T[]>();
    const cell = (x: number) => Math.floor(x / band);
    const out: T[] = [];
    const band2 = band * band;
    for (const pt of points) {
        const cx = cell(pt.p2.x), cy = cell(pt.p2.y);
        let near = false;
        for (let dx = -1; dx <= 1 && !near; dx++) {
            for (let dy = -1; dy <= 1 && !near; dy++) {
                for (const q of cells.get(`${cx + dx}|${cy + dy}`) ?? []) {
                    const ex = q.p2.x - pt.p2.x, ey = q.p2.y - pt.p2.y;
                    if (ex * ex + ey * ey <= band2) { near = true; break; }
                }
            }
        }
        if (near) continue;
        out.push(pt);
        const k = `${cx}|${cy}`;
        const c = cells.get(k);
        if (c) c.push(pt); else cells.set(k, [pt]);
    }
    return out;
}
