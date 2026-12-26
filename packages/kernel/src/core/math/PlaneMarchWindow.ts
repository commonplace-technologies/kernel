/**
 * ADR-108 K3.1 — the window of a curved face's surface a plane's section
 * is marched in, near the flat face it is wanted for
 * (`PlaneFaceIntersection.solveMarch`).
 * @internal
 */
import type { Box3, SurfaceEval, SurfNode } from './CurveSurfaceSolve';

/**
 * The part of a surface whose subdivision boxes meet `within` (grown by
 * `tol`), as the surface read over that part of its domain, when it is at
 * most {@link WINDOW_MAX_SHARE} of the domain; `null` otherwise, and for a
 * closed band. A section outside the box lies off the face it is wanted
 * for and is cut away after, so it need not be marched: a large curved
 * face met by thousands of small flat ones (a push beside facets, ABC
 * 00062180) was marched whole for each. `fine` is the finest march's
 * steps across the domain: the window is grown by one of them. `inside`
 * (the face's own region window, `MarchWindow.ts`) bounds it further;
 * `null` where the two do not overlap.
 *
 * Only inside {@link withMarchWindows} (the commit imprint, which cuts the
 * faces an operation changed against many faces each): elsewhere a section
 * is marched over the whole surface. The window is a property of the
 * operation, so the same operation on the same model gives the same edges.
 * @internal
 */
export function marchWindow(surf: SurfaceEval, within: Box3, tol: number, fine: number, inside: SurfaceEval = surf): SurfaceEval | null {
    if (surf.closedU || windowing === 0) return null;
    const du = surf.u1 - surf.u0, dv = surf.v1 - surf.v0;
    const meets = (b: Box3) => [0, 1, 2].every((k) => b.lo[k] <= within.hi[k] + tol && b.hi[k] >= within.lo[k] - tol);
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    const stack: [SurfNode, number][] = surf.nodes().map((n) => [n, 0]);
    for (let seen = 0; stack.length > 0; seen++) {
        if (seen > WINDOW_NODES) return null;
        const [n, depth] = stack.pop()!;
        if (!meets(n.box)) continue;
        if (depth < WINDOW_DEPTH && (n.u1 - n.u0) * fine > du && (n.v1 - n.v0) * fine > dv) {
            for (const c of n.split()) stack.push([c, depth + 1]);
            continue;
        }
        u0 = Math.min(u0, n.u0); u1 = Math.max(u1, n.u1); v0 = Math.min(v0, n.v0); v1 = Math.max(v1, n.v1);
    }
    // Nothing of the surface comes near the box: no section is wanted, but the march over a sliver still says so.
    if (!(u1 >= u0 && v1 >= v0)) { u0 = u1 = surf.u0; v0 = v1 = surf.v0; }
    // Grown by a cell of the finest march over the whole domain, so a section crossing the box's edge is followed past it.
    u0 = Math.max(surf.u0, u0 - du / fine); u1 = Math.min(surf.u1, u1 + du / fine);
    v0 = Math.max(surf.v0, v0 - dv / fine); v1 = Math.min(surf.v1, v1 + dv / fine);
    if ((u1 - u0) * (v1 - v0) > WINDOW_MAX_SHARE * du * dv) return null;
    u0 = Math.max(u0, inside.u0); u1 = Math.min(u1, inside.u1); v0 = Math.max(v0, inside.v0); v1 = Math.min(v1, inside.v1);
    if (!(u1 >= u0 && v1 >= v0)) return null;
    // The surface itself, read over the window: its evaluators are unchanged.
    return Object.assign(Object.create(surf) as SurfaceEval, { u0, u1, v0, v1 });
}

/** A window ({@link marchWindow}) is used only when it is at most this share of the domain. */
const WINDOW_MAX_SHARE = 0.25;
/** How deep a window's search splits the surface's subdivision, and how many nodes it reads before giving up. */
const WINDOW_DEPTH = 8;
const WINDOW_NODES = 4096;

/** How many {@link withMarchWindows} calls are running. */
let windowing = 0;

/**
 * Run `fn` with a section's march narrowed to the flat face's box
 * ({@link marchWindow}). Outside it, every section is marched over the
 * whole surface: a solids' imprint's edges made of a windowed section,
 * cut short at the window's edge, cost more to cross (a revolved ring
 * pushed three times, a fuzz hunt guard: 39 s whole, 51 s windowed).
 * @internal
 */
export function withMarchWindows<T>(fn: () => T): T {
    windowing++;
    try {
        return fn();
    } finally {
        windowing--;
    }
}

/**
 * Cells per side of one piece of a surface of many pieces that the finest
 * march reaches before it stops trying to certify: at 128 per side a thread
 * face of 470 pieces gets under 6 cells a piece, and its sections' branches
 * join (ABC 00062180's box subtract).
 */
const MARCH_CELLS_PER_PIECE = 16;

/**
 * The marching grids for `surf` over `over` (a window of it, or all of
 * it): `[cells along u, cells along v]` for each of `base`, doubled on
 * until a piece of it gets {@link MARCH_CELLS_PER_PIECE} cells a side.
 * A side holding more pieces than the first level has cells is marched
 * at that level times the power of two that gives every piece a cell: a
 * thread's flank is one row of 321 pieces along its turns, and a square
 * grid of 32 cells a side stepped over most turns a plane crossed, and two
 * such levels agreed (ABC 00068663). A surface of no more pieces a side
 * than the first level's cells is marched on square grids, as before.
 * @internal
 */
export function marchGrids(surf: SurfaceEval, base: readonly number[], over: SurfaceEval = surf): Array<[number, number]> {
    const nodes = surf.nodes();
    const { u, v } = piecesAcross(nodes, over);
    const times = (pieces: number) => { let k = 1; while (base[0] * k < pieces) k *= 2; return k; };
    const ku = times(u), kv = times(v);
    const levels = [...base];
    const want = MARCH_CELLS_PER_PIECE * Math.sqrt(nodes.length) / Math.max(ku, kv);
    while (levels[levels.length - 1] < want) levels.push(2 * levels[levels.length - 1]);
    return levels.map((n) => [n * ku, n * kv]);
}

/**
 * How many pieces of `nodes` the window `over` holds along `u` and along
 * `v`: the distinct starts of the pieces it meets, at least one each way.
 * @internal
 */
export function piecesAcross(nodes: readonly SurfNode[], over: SurfaceEval): { u: number; v: number } {
    const inU = nodes.filter((n) => n.u1 > over.u0 && n.u0 < over.u1 && n.v1 > over.v0 && n.v0 < over.v1);
    return { u: Math.max(1, new Set(inU.map((n) => n.u0)).size), v: Math.max(1, new Set(inU.map((n) => n.v0)).size) };
}

