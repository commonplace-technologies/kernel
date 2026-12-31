/**
 * A point's foot on a surface: the coarse grid picks the basin (or a seed
 * does), damped Gauss–Newton refines it (`SurfaceProjectionRefine`).
 * Moved out of `CurveSurfaceSolve` (which re-exports it) for its size.
 * @module
 */
import { checkWork } from '../WorkLimits';
import { Box3, type Vector3 } from './linear';
import type { SurfaceEval } from './CurveSurfaceSolve';
import { TOLERANCES } from './KernelTolerances';
import { PARAM_RESOLUTION } from './tolerances/basis';
import { seamTwins } from './CoarseSeamTwins';
import { refineProjection } from './SurfaceProjectionRefine';
import { searchCells } from './SurfaceProjectionCells';

/**
 * The closest point of the surface's domain to `p`: a coarse grid picks
 * the basin (or `seed` does), damped Gauss–Newton refines it. On a closed
 * band `u` is returned unwrapped near the seed when one is given.
 * @internal
 */
export function projectToSurface(
    surf: SurfaceEval,
    p: Vector3,
    seed?: { u: number; v: number },
): { u: number; v: number; dist: number } {
    checkWork();
    if (seed) {
        // A seed is kept when it lands on the surface. Where the surface is
        // singular (a tangent developable's edge of regression, `S_u ∥ S_v`),
        // Gauss–Newton from a seed can only move across that edge, not along
        // it, and stops at the seed: then the coarse grid picks the basin.
        const r = refineProjection(surf, p, seed.u, seed.v);
        if (r.dist <= TOLERANCES.curveSurfaceAgreementRel * surfaceExtent(surf)) return r;
        // The seed is often the coarse grid's own best node (a face's
        // domain seed reads the same grid): that start's refinement is `r`.
        const c = projectFromCoarseGrid(surf, p, seed, r);
        return c.dist < r.dist ? c : r;
    }
    return projectFromCoarseGrid(surf, p);
}

/**
 * Each evaluator's {@link surfaceExtent}, read once: an evaluator is a
 * fixed surface (its `scale` is read once, when it is made, the same way).
 */
const EXTENT = new WeakMap<SurfaceEval, number>();

/** The size of the surface: the largest distance among a 3 × 3 sample. */
function surfaceExtent(surf: SurfaceEval): number {
    let e = EXTENT.get(surf);
    if (e === undefined) { e = readSurfaceExtent(surf); EXTENT.set(surf, e); }
    return e;
}

function readSurfaceExtent(surf: SurfaceEval): number {
    const pts: Vector3[] = [];
    for (let i = 0; i <= 2; i++) {
        for (let j = 0; j <= 2; j++) {
            pts.push(surf.point(surf.u0 + ((surf.u1 - surf.u0) * i) / 2, surf.v0 + ((surf.v1 - surf.v0) * j) / 2));
        }
    }
    let e = 0;
    for (let i = 0; i < pts.length; i++) for (let j = i + 1; j < pts.length; j++) e = Math.max(e, pts[i].distanceTo(pts[j]));
    return e;
}

/**
 * Each evaluator's coarse grid, read once (`u`, `v`, point, in reading
 * order): an evaluator is a fixed surface, and a face's trim pieces are
 * projected onto it at every step of a containment search.
 */
/** The coarse grid's cells along each parameter: `(COARSE_N + 1)²` nodes. */
const COARSE_N = 16;

const COARSE = new WeakMap<SurfaceEval, Array<{ u: number; v: number; p: Vector3 }>>();

function coarseGrid(surf: SurfaceEval): Array<{ u: number; v: number; p: Vector3 }> {
    let grid = COARSE.get(surf);
    if (grid) return grid;
    grid = [];
    const n = COARSE_N;
    for (let i = 0; i <= n; i++) {
        for (let j = 0; j <= n; j++) {
            const u = surf.u0 + ((surf.u1 - surf.u0) * i) / n, v = surf.v0 + ((surf.v1 - surf.v0) * j) / n;
            grid.push({ u, v, p: surf.point(u, v).clone() });
        }
    }
    COARSE.set(surf, grid);
    return grid;
}

/** The coarse grid's node nearest `p` (the first of equals, in reading order). */
function coarseBest(surf: SurfaceEval, p: Vector3): { u: number; v: number; p: Vector3 } {
    return coarseNearest(surf, p, 1)[0] ?? { u: surf.u0, v: surf.v0, p };
}

/** The coarse grid's `k` nodes nearest `p`, nearest first (the first of equals, in reading order). */
function coarseNearest(surf: SurfaceEval, p: Vector3, k: number): Array<{ u: number; v: number; p: Vector3 }> {
    const grid = coarseGrid(surf);
    const idx: number[] = [], dist: number[] = [];
    for (let i = 0; i < grid.length; i++) {
        const d = grid[i].p.distanceToSquared(p);
        if (idx.length === k && d >= dist[k - 1]) continue;
        let j = Math.min(idx.length, k - 1);
        while (j > 0 && dist[j - 1] > d) { idx[j] = idx[j - 1]; dist[j] = dist[j - 1]; j--; }
        idx[j] = i; dist[j] = d;
    }
    return idx.map((i) => grid[i]);
}

/**
 * Further grid nodes refined when the nearest one's foot is off the
 * surface: where the grid is far coarser than the face (an imported patch
 * whose domain runs far past its trim), the nearest node can sit in the
 * basin of a fold a little way off, and a node beside it in the right one
 * (ABC 00068270: a fillet's rim read 3.3e-4 off its own patch, 1e-7 from
 * the next node). Eight, not four: on a surface whose waves
 * are under two grid cells long, the four nearest nodes can all lie in
 * other crests' basins, and the cell search's boxes, grown from a middle
 * sample, then hold too little of the crest to send it there (a wave of
 * 0.1 on the unit square read 0.027 off). The loop stops at the first node
 * that lands, so only a point the nearest nodes miss pays for the others.
 */
const FALLBACK_NODES = 8;

/**
 * {@link projectToSurface} seeded at the coarse grid's node nearest `p`,
 * the same answer, with the grid scanned once: a caller that seeds from
 * the same 17 × 17 grid (a face's domain coordinates of a point) read it
 * twice whenever the seed's foot was off the surface.
 * @internal
 */
export function projectFromCoarseSeed(surf: SurfaceEval, p: Vector3): { u: number; v: number; dist: number } {
    const best = coarseBest(surf, p);
    const r = refineProjection(surf, p, best.u, best.v);
    if (r.dist <= TOLERANCES.curveSurfaceAgreementRel * surfaceExtent(surf)) return r;
    const c = projectFromCoarseGrid(surf, p, best, r, best);
    return c.dist < r.dist ? c : r;
}

/**
 * A foot held on a side of the domain, off the surface, searched again
 * from the opposite side at the same other parameter. A face that folds
 * back on itself across a narrow strip (ABC 00062647: a strip 2.5e-4 wide
 * whose cross-section loops out 1.3e-3 and back) puts its two sides next
 * to each other in space but a whole domain apart: every grid node near a
 * point of one side can lie in the other side's basin, whose foot is the
 * clamp at that side, the strip's width off. Only for a foot already
 * farther than the agreement tolerance, and on a side the clamp holds.
 */
function acrossFold(surf: SurfaceEval, p: Vector3, foot: { u: number; v: number; dist: number }): { u: number; v: number; dist: number } {
    let out = foot;
    const starts: Array<{ u: number; v: number }> = [];
    if (!surf.closedU && (foot.u === surf.u0 || foot.u === surf.u1)) starts.push({ u: foot.u === surf.u0 ? surf.u1 : surf.u0, v: foot.v });
    if (foot.v === surf.v0 || foot.v === surf.v1) starts.push({ u: foot.u, v: foot.v === surf.v0 ? surf.v1 : surf.v0 });
    for (const st of starts) {
        const r = refineProjection(surf, p, st.u, st.v);
        if (r.dist < out.dist) out = r;
    }
    return out;
}

function projectFromCoarseGrid(
    surf: SurfaceEval, p: Vector3,
    known?: { u: number; v: number }, knownFoot?: { u: number; v: number; dist: number },
    nearest?: { u: number; v: number; p: Vector3 },
): { u: number; v: number; dist: number } {
    const starts: Array<{ u: number; v: number }> = [];
    const grid = coarseGrid(surf);
    const best = nearest ?? coarseBest(surf, p);
    starts.push(best);
    if (surf.closedU && (best.u === surf.u0 || best.u === surf.u1)) {
        starts.push({ u: best.u === surf.u0 ? surf.u1 : surf.u0, v: best.v });
    } else starts.push(...seamTwins(surf, grid, best));
    let out = { u: starts[0].u, v: starts[0].v, dist: Infinity };
    const refine = (st: { u: number; v: number }) => {
        // Refinement is deterministic in its start: a start already refined is not read again.
        const r = known && knownFoot && Object.is(st.u, known.u) && Object.is(st.v, known.v)
            ? knownFoot : refineProjection(surf, p, st.u, st.v);
        if (r.dist < out.dist) out = r;
    };
    for (const st of starts) refine(st);
    if (out.dist > TOLERANCES.curveSurfaceAgreementRel * surfaceExtent(surf)) {
        for (const st of coarseNearest(surf, p, FALLBACK_NODES)) {
            if (starts.includes(st)) continue;
            refine(st);
            if (out.dist <= TOLERANCES.curveSurfaceAgreementRel * surfaceExtent(surf)) break;
        }
        if (out.dist > TOLERANCES.curveSurfaceAgreementRel * surfaceExtent(surf)) out = acrossFold(surf, p, out);
        if (out.dist > TOLERANCES.curveSurfaceAgreementRel * surfaceExtent(surf)) out = searchCells(surf, p, out, grid, COARSE_N);
        if (out.dist > TOLERANCES.curveSurfaceAgreementRel * surfaceExtent(surf)) out = fromTurnGrid(surf, p, out);
    }
    return out;
}

/** How far the surface may turn across one cell of {@link turnGrid}: a sixteenth of a turn. */
const CELL_TURN = Math.PI / 8;
/** Samples along each side and middle line of the domain that read how far the surface turns. */
const TURN_SAMPLES = 256;
/** The most cells {@link turnGrid} has along either parameter. */
const TURN_GRID_MAX = 1024;

const TURNS = new WeakMap<SurfaceEval, TurnGrid | null>();

/**
 * The nodes of {@link turnGrid}, and the sides of its cells in blocks of
 * neighbors: a side joins nodes `ends[2k]` and `ends[2k + 1]`; block `b`
 * holds sides `from[b]` to `from[b + 1]`, inside the box at `boxes[6b]`
 * (its low corner, then its high one).
 */
interface TurnGrid {
    grid: Array<{ u: number; v: number; p: Vector3 }>;
    ends: Uint32Array;
    from: Uint32Array;
    boxes: Float64Array;
}

/** Nodes along each side of a block of {@link TurnGrid}. */
const TURN_BLOCK = 4;

/** The sides of a grid's cells, `row` nodes to a row, in blocks with their boxes. */
function sidesInBlocks(grid: TurnGrid['grid'], row: number): TurnGrid {
    const rows = grid.length / row;
    const ends: number[] = [], from = [0], boxes: number[] = [];
    for (let i0 = 0; i0 < rows; i0 += TURN_BLOCK) {
        for (let j0 = 0; j0 < row; j0 += TURN_BLOCK) {
            const box = new Box3(), first = ends.length;
            for (let i = i0; i < Math.min(rows, i0 + TURN_BLOCK); i++) {
                for (let j = j0; j < Math.min(row, j0 + TURN_BLOCK); j++) {
                    const a = i * row + j;
                    if (j + 1 < row) ends.push(a, a + 1);
                    if (i + 1 < rows) ends.push(a, a + row);
                }
            }
            if (ends.length === first) continue;
            for (let k = first; k < ends.length; k++) box.expandByPoint(grid[ends[k]].p);
            from.push(ends.length / 2);
            boxes.push(box.min.x, box.min.y, box.min.z, box.max.x, box.max.y, box.max.z);
        }
    }
    return { grid, ends: Uint32Array.from(ends), from: Uint32Array.from(from), boxes: Float64Array.from(boxes) };
}

/**
 * A grid whose cells each turn through at most {@link CELL_TURN} along
 * either parameter, or `null` where the coarse grid's already do. How far
 * the surface turns along a parameter is read on three lines across the
 * other (its two sides and its middle), the angles between successive
 * chords summed.
 * @internal
 */
export function turnGrid(surf: SurfaceEval): Array<{ u: number; v: number; p: Vector3 }> | null {
    const known = TURNS.get(surf);
    if (known !== undefined) return known?.grid ?? null;
    // A chord no longer than the coordinates' resolution has no direction:
    // a ball's side at its pole is one point, and the rounding of its
    // samples read as a turn of hundreds of radians (a 1,025-row grid
    // kept per surface, gigabytes over the golf ball's 62 cuts).
    const still = PARAM_RESOLUTION * surf.scale;
    const turn = (along: (t: number) => Vector3): number => {
        let sum = 0, prev: Vector3 | null = null, a = along(0);
        for (let k = 1; k <= TURN_SAMPLES; k++) {
            const b = along(k / TURN_SAMPLES), d = b.clone().sub(a);
            if (d.length() > still) { if (prev) sum += prev.angleTo(d); prev = d; a = b; }
        }
        return sum;
    };
    const du = surf.u1 - surf.u0, dv = surf.v1 - surf.v0;
    let tu = 0, tv = 0;
    for (const f of [0, 0.5, 1]) {
        tu = Math.max(tu, turn((t) => surf.point(surf.u0 + du * t, surf.v0 + dv * f).clone()));
        tv = Math.max(tv, turn((t) => surf.point(surf.u0 + du * f, surf.v0 + dv * t).clone()));
    }
    const nu = Math.min(TURN_GRID_MAX, Math.max(COARSE_N, Math.ceil(tu / CELL_TURN)));
    const nv = Math.min(TURN_GRID_MAX, Math.max(COARSE_N, Math.ceil(tv / CELL_TURN)));
    if (nu === COARSE_N && nv === COARSE_N) { TURNS.set(surf, null); return null; }
    const grid: Array<{ u: number; v: number; p: Vector3 }> = [];
    for (let i = 0; i <= nu; i++) {
        for (let j = 0; j <= nv; j++) {
            const u = surf.u0 + (du * i) / nu, v = surf.v0 + (dv * j) / nv;
            grid.push({ u, v, p: surf.point(u, v).clone() });
        }
    }
    TURNS.set(surf, sidesInBlocks(grid, nv + 1));
    return grid;
}

/**
 * The last search, on a surface that turns far more than the coarse grid
 * follows (a thread's flank, one patch winding many turns, ABC 00066670):
 * every coarse node near a point can lie on another turn, a pitch away, and
 * the cells' boxes, grown from a middle sample, hold too little of a cell
 * that spans half a turn. The sides of {@link turnGrid}'s cells nearest `p`
 * are refined, nearest first, each from its own point nearest `p`, until
 * one lands.
 *
 * The sides, not the nodes: a cell bounds how far the surface turns, not
 * how long it is, so a cell a sixteenth of a turn long can be several
 * pitches long, and the nodes nearest a point then lie on the turns beside
 * its own. On a flank winding 28 turns (ABC 00068663), 47 of 200 points on
 * it found no foot from the 8 nearest nodes, and some needed 31. A point
 * off the surface never lands, and pays for every start: at 64 nodes that
 * was most of a thread's import and cuts.
 */
function fromTurnGrid(surf: SurfaceEval, p: Vector3, foot: { u: number; v: number; dist: number }): { u: number; v: number; dist: number } {
    if (!turnGrid(surf)) return foot;
    let out = foot;
    for (const s of nearestSides(TURNS.get(surf)!, p)) {
        const r = refineProjection(surf, p, s.u, s.v);
        if (r.dist < out.dist) out = r;
        if (out.dist <= TOLERANCES.curveSurfaceAgreementRel * surfaceExtent(surf)) break;
    }
    return out;
}

/**
 * The point nearest `p` on each of the {@link FALLBACK_NODES} sides nearest
 * it, nearest first. The block nearest `p` is read first, and a block whose
 * box is farther than the last side kept is passed over.
 */
function nearestSides({ grid, ends, from, boxes }: TurnGrid, p: Vector3): { u: number; v: number; d: number }[] {
    const seeds: { u: number; v: number; d: number }[] = [];
    const boxDistance = (b: number): number => {
        const o = 6 * b;
        const x = Math.max(boxes[o] - p.x, 0, p.x - boxes[o + 3]);
        const y = Math.max(boxes[o + 1] - p.y, 0, p.y - boxes[o + 4]);
        const z = Math.max(boxes[o + 2] - p.z, 0, p.z - boxes[o + 5]);
        return x * x + y * y + z * z;
    };
    const readBlock = (b: number): void => {
        for (let k = from[b]; k < from[b + 1]; k++) {
            const a = grid[ends[2 * k]], c = grid[ends[2 * k + 1]];
            const ex = c.p.x - a.p.x, ey = c.p.y - a.p.y, ez = c.p.z - a.p.z;
            const px = p.x - a.p.x, py = p.y - a.p.y, pz = p.z - a.p.z;
            const e2 = ex * ex + ey * ey + ez * ez;
            const t = e2 > 0 ? Math.min(1, Math.max(0, (px * ex + py * ey + pz * ez) / e2)) : 0;
            const dx = px - t * ex, dy = py - t * ey, dz = pz - t * ez, d = dx * dx + dy * dy + dz * dz;
            if (seeds.length === FALLBACK_NODES && d >= seeds[FALLBACK_NODES - 1].d) continue;
            let j = Math.min(seeds.length, FALLBACK_NODES - 1);
            while (j > 0 && seeds[j - 1].d > d) { seeds[j] = seeds[j - 1]; j--; }
            seeds[j] = { u: a.u + t * (c.u - a.u), v: a.v + t * (c.v - a.v), d };
        }
    };
    const blocks = from.length - 1;
    let first = 0, least = Infinity;
    for (let b = 0; b < blocks; b++) {
        const d = boxDistance(b);
        if (d < least) { least = d; first = b; }
    }
    readBlock(first);
    for (let b = 0; b < blocks; b++) {
        if (b === first || (seeds.length === FALLBACK_NODES && boxDistance(b) >= seeds[FALLBACK_NODES - 1].d)) continue;
        readBlock(b);
    }
    return seeds;
}
