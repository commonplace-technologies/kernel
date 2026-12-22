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
 * Only a surface marched more than {@link WINDOW_AFTER} times (`key`, one
 * object per surface) is windowed: a windowed section is cut short at the
 * window's edge, and the edges a solids' imprint makes of it cost more to
 * cross than the whole section's (a revolved ring pushed three times, a
 * fuzz hunt guard: 39 s whole, 51 s windowed). A surface marched that
 * often is the one met by many flat faces, where the window pays.
 * @internal
 */
export function marchWindow(surf: SurfaceEval, within: Box3, tol: number, fine: number, inside: SurfaceEval = surf, key: object = surf): SurfaceEval | null {
    const marched = (MARCHED.get(key) ?? 0) + 1;
    MARCHED.set(key, marched);
    if (surf.closedU || marched <= WINDOW_AFTER) return null;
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

/** How many sections of a surface are marched whole before the rest are windowed ({@link marchWindow}). */
const WINDOW_AFTER = 32;
/** Each surface's count of sections marched ({@link marchWindow}), by its `key`. */
const MARCHED = new WeakMap<object, number>();
