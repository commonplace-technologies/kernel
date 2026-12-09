/**
 * The last resort of `projectToSurface`: every cell of the coarse grid
 * that could hold a nearer foot than the one found, searched from its
 * middle, nearest first.
 *
 * The grid's nearest nodes pick the basin for almost every point, but not
 * where many nodes are one point or a node's basin is not its own: at a
 * pole (a side of the domain collapsed to a point, a whole row of nodes
 * equally near) Gauss–Newton from a node on another meridian stops at the
 * pole, where `S_u = 0` lets it move only along that meridian
 * (mixed-surfaces, the sphere: points on the surface read 0.073 off).
 *
 * Each cell carries a box holding its surface: the box of its corners,
 * edge middles and middle, grown by the most any of those middles sags
 * from the chord or bilinear point beside it. Its distance from the point
 * is a lower bound on any foot in the cell (to that sampling), so a cell
 * whose box lies farther than the foot already found cannot hold a nearer
 * one, and the search stops at the first such cell. It runs only where
 * the grid's nodes left the foot off the surface, and costs a few box
 * tests then.
 * @module
 */
import type { Vector3 } from './linear';
import type { SurfaceEval } from './CurveSurfaceSolve';
import { refineProjection } from './SurfaceProjectionRefine';
import { hypot3 } from './hypot';

type Foot = { u: number; v: number; dist: number };
type Node = { u: number; v: number; p: Vector3 };

/** A cell of the coarse grid: its domain rectangle, its middle, and the box holding its surface. */
interface Cell {
    ua: number; ub: number; va: number; vb: number;
    uc: number; vc: number;
    lo: [number, number, number]; hi: [number, number, number];
}

/** Each evaluator's cells, read once, when a projection first needs them. */
const CELLS = new WeakMap<SurfaceEval, Cell[]>();

function cellsOf(surf: SurfaceEval, grid: readonly Node[], n: number): Cell[] {
    let cells = CELLS.get(surf);
    if (cells) return cells;
    cells = [];
    const at = (i: number, j: number) => grid[i * (n + 1) + j];
    // Edge middles, shared by the two cells either side: along v (`i` fixed) and along u (`j` fixed).
    const midV: Vector3[][] = [], midU: Vector3[][] = [];
    for (let i = 0; i <= n; i++) {
        midV.push([]);
        for (let j = 0; j < n; j++) midV[i].push(surf.point(at(i, j).u, (at(i, j).v + at(i, j + 1).v) / 2).clone());
    }
    for (let i = 0; i < n; i++) {
        midU.push([]);
        for (let j = 0; j <= n; j++) midU[i].push(surf.point((at(i, j).u + at(i + 1, j).u) / 2, at(i, j).v).clone());
    }
    for (let i = 0; i < n; i++) {
        for (let j = 0; j < n; j++) {
            const a = at(i, j).p, b = at(i + 1, j).p, c = at(i, j + 1).p, d = at(i + 1, j + 1).p;
            const ua = at(i, j).u, ub = at(i + 1, j).u, va = at(i, j).v, vb = at(i, j + 1).v;
            const uc = (ua + ub) / 2, vc = (va + vb) / 2;
            const m = surf.point(uc, vc);
            const e = [midU[i][j], midU[i][j + 1], midV[i][j], midV[i + 1][j]];
            // How far each middle sags from the chord (or bilinear point) beside it.
            const sag = (q: Vector3, x: Vector3, y: Vector3) => hypot3(q.x - (x.x + y.x) / 2, q.y - (x.y + y.y) / 2, q.z - (x.z + y.z) / 2);
            let grow = Math.max(sag(e[0], a, b), sag(e[1], c, d), sag(e[2], a, c), sag(e[3], b, d));
            grow = Math.max(grow, hypot3(
                m.x - (a.x + b.x + c.x + d.x) / 4, m.y - (a.y + b.y + c.y + d.y) / 4, m.z - (a.z + b.z + c.z + d.z) / 4));
            const lo: [number, number, number] = [Infinity, Infinity, Infinity], hi: [number, number, number] = [-Infinity, -Infinity, -Infinity];
            for (const q of [a, b, c, d, m, ...e]) {
                lo[0] = Math.min(lo[0], q.x); lo[1] = Math.min(lo[1], q.y); lo[2] = Math.min(lo[2], q.z);
                hi[0] = Math.max(hi[0], q.x); hi[1] = Math.max(hi[1], q.y); hi[2] = Math.max(hi[2], q.z);
            }
            for (let k = 0; k < 3; k++) { lo[k] -= grow; hi[k] += grow; }
            cells.push({ ua, ub, va, vb, uc, vc, lo, hi });
        }
    }
    CELLS.set(surf, cells);
    return cells;
}

/** Is `q` inside the box? */
function inBox(c: Cell, q: Vector3): boolean {
    return q.x >= c.lo[0] && q.x <= c.hi[0] && q.y >= c.lo[1] && q.y <= c.hi[1] && q.z >= c.lo[2] && q.z <= c.hi[2];
}

/** The squared distance from `p` to the box. */
function boxDistanceSq(c: Cell, p: Vector3): number {
    const dx = Math.max(c.lo[0] - p.x, 0, p.x - c.hi[0]);
    const dy = Math.max(c.lo[1] - p.y, 0, p.y - c.hi[1]);
    const dz = Math.max(c.lo[2] - p.z, 0, p.z - c.hi[2]);
    return dx * dx + dy * dy + dz * dz;
}

/**
 * A cell is searched only for a foot at least this fraction nearer than
 * the one found: the box is a loose bound on a cell beside the foot, and
 * a point off the surface by more than a cell's size has many such boxes
 * within its distance (NIST CTC 02: 1.7 searches per call at 0, 0.026 at
 * this). Every wrong basin measured was off by more than 2× (the pole
 * 0.073 for 0; ABC 00060751 8.4e-6 for 7.2e-8, 00063008 2e-5 for 0).
 */
const NEARER_BY = 0.25;

/** A cell's middle within this many cell widths of the foot is beside it. */
const BESIDE = 1.5;

/**
 * `foot`, or a nearer one from the middle of a cell of the `n × n` coarse
 * grid (`grid`, its nodes in reading order) whose box lies within
 * `(1 − NEARER_BY)` of `foot`'s distance from `p`, nearest box first.
 *
 * A foot inside the domain is a stationary point of the distance, and the
 * cells around it (beside it in the domain, or whose box holds its point)
 * are its own basin: those are not searched. A foot on a side of the
 * domain is where the misses are (a pole; a clamp the search was held at),
 * and every cell is.
 * @internal
 */
export function searchCells(surf: SurfaceEval, p: Vector3, foot: Foot, grid: readonly Node[], n: number): Foot {
    const cells = cellsOf(surf, grid, n);
    const keep = 1 - NEARER_BY;
    const near: Array<{ c: Cell; d: number }> = [];
    for (const c of cells) {
        const d = boxDistanceSq(c, p);
        if (d < (keep * foot.dist) ** 2) near.push({ c, d });
    }
    if (near.length === 0) return foot;
    near.sort((x, y) => x.d - y.d);
    const interior = (surf.closedU || (foot.u > surf.u0 && foot.u < surf.u1)) && foot.v > surf.v0 && foot.v < surf.v1;
    const cw = (surf.u1 - surf.u0) / n, ch = (surf.v1 - surf.v0) / n, period = surf.u1 - surf.u0;
    const fp = interior ? surf.point(foot.u, foot.v) : null;
    let out = foot;
    for (const { c, d } of near) {
        if (d >= (keep * out.dist) ** 2) break;
        if (fp) {
            let du = Math.abs(c.uc - foot.u);
            if (surf.closedU) { du %= period; du = Math.min(du, period - du); }
            if ((du < BESIDE * cw && Math.abs(c.vc - foot.v) < BESIDE * ch) || inBox(c, fp)) continue;
        }
        const r = refineProjection(surf, p, c.uc, c.vc);
        if (r.dist < out.dist) out = r;
    }
    return out;
}
