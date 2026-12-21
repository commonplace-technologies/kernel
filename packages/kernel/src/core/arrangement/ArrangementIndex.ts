/**
 * Plan 080 A3: the index an `Arrangement2D` keeps beside its maps, so
 * the weld, T-junction and crossing scans read the items near a point or
 * segment instead of every item, and a stroke's fragments are read off a
 * map instead of a scan over all fragments.
 *
 * - a grid over vertex positions and one over fragment boxes
 *   ({@link IdGrid}; a curved fragment is filed under its curve's hull
 *   box, {@link curvedFragmentBox});
 * - segment id → ids of the fragments it owns.
 *
 * Every read returns live items in id order, the order the arrangement's
 * `Map`s iterate in, so the caller's exact tests see the items a full
 * scan would, in the same order. `Arrangement2D.index.test.ts` checks the
 * indexed arrangement is the unindexed one.
 *
 * @internal
 */
import { curveBBox, type Curve2D } from './Curve2D';
import { RESOLUTION_REL } from '../math/tolerances/basis';
import { GRID_MIN_ITEMS, IdGrid, type GridBox } from './IdGrid';

/** @internal */
export function spanBox(a: { x: number; y: number }, b: { x: number; y: number }): GridBox {
    return { minX: Math.min(a.x, b.x), minY: Math.min(a.y, b.y), maxX: Math.max(a.x, b.x), maxY: Math.max(a.y, b.y) };
}

/**
 * The box a curved fragment is filed under: its curve's box (an arc's
 * extremes, a Bézier's control hull, which holds the curve by the convex
 * hull property), widened by {@link RESOLUTION_REL} of its size and place so that no
 * rounding of a point evaluated on the curve falls outside it. Every
 * reader widens its query by the weld, so a fragment the grid leaves out
 * is one a full scan's exact test would reject. Filed everywhere before
 * (always a candidate), every insert into a plane of N curves projected
 * onto all N, and adopting a long connected wire was cubic in its length.
 * @internal
 */
export function curvedFragmentBox(c: Curve2D): GridBox {
    const b = curveBBox(c);
    const pad = RESOLUTION_REL * Math.max(b.maxX - b.minX, b.maxY - b.minY, Math.abs(b.minX), Math.abs(b.maxX), Math.abs(b.minY), Math.abs(b.maxY));
    return { minX: b.minX - pad, minY: b.minY - pad, maxX: b.maxX + pad, maxY: b.maxY + pad };
}

/**
 * Rebuild once the items reach {@link GRID_MIN_ITEMS}, when their count
 * has doubled since the last build, or when dead entries pile up.
 */
function needsRebuild(g: IdGrid, live: number): boolean {
    return live >= GRID_MIN_ITEMS
        && (!g.active || live >= 2 * g.builtFor || g.entryCount > 4 * Math.max(live, g.builtFor));
}

/** The live items of `map` whose ids `g` offers for `box`, in id order; every item while `g` is not built. */
function liveNear<T>(g: IdGrid, map: ReadonlyMap<number, T>, box: GridBox): T[] {
    if (!g.active) return [...map.values()];
    const out: T[] = [];
    for (const id of g.candidates(box)) {
        const item = map.get(id);
        if (item) out.push(item);
    }
    return out;
}

/** @internal */
export class ArrangementIndex {
    private readonly vertexGrid = new IdGrid();
    private readonly fragmentGrid = new IdGrid();
    private readonly owned = new Map<number, Set<number>>();

    /** (Re)build either grid when it is due (see {@link needsRebuild}). */
    refresh<V extends { id: number; x: number; y: number }, F extends { id: number }>(
        vertices: ReadonlyMap<number, V>,
        fragments: ReadonlyMap<number, F>,
        boxOf: (f: F) => GridBox,
        extent: GridBox,
    ): void {
        if (needsRebuild(this.vertexGrid, vertices.size)) {
            this.vertexGrid.rebuild([...vertices.values()].map((v) => [v.id, spanBox(v, v)] as const), extent, vertices.size);
        }
        if (needsRebuild(this.fragmentGrid, fragments.size)) {
            this.fragmentGrid.rebuild([...fragments.values()].map((f) => [f.id, boxOf(f)] as const), extent, fragments.size);
        }
    }

    addVertex(v: { id: number; x: number; y: number }): void {
        this.vertexGrid.add(v.id, spanBox(v, v));
    }

    /** File a new fragment under `box` and under each of its owners. */
    addFragment(id: number, box: GridBox, owners: Iterable<number>): void {
        this.fragmentGrid.add(id, box);
        for (const seg of owners) this.noteOwner(seg, id);
    }

    /** Forget a deleted fragment's owners (its grid entry dies lazily). */
    dropFragment(id: number, owners: Iterable<number>): void {
        for (const seg of owners) this.owned.get(seg)?.delete(id);
    }

    noteOwner(seg: number, fragId: number): void {
        let set = this.owned.get(seg);
        if (!set) this.owned.set(seg, (set = new Set()));
        set.add(fragId);
    }

    dropSegment(seg: number): void {
        this.owned.delete(seg);
    }

    /** Ids of the fragments `seg` was recorded as owning, ascending (dead ones included). */
    ownedIds(seg: number): number[] {
        return [...(this.owned.get(seg) ?? [])].sort((p, q) => p - q);
    }

    verticesNear<V>(vertices: ReadonlyMap<number, V>, box: GridBox): V[] {
        return liveNear(this.vertexGrid, vertices, box);
    }

    fragmentsNear<F>(fragments: ReadonlyMap<number, F>, box: GridBox): F[] {
        return liveNear(this.fragmentGrid, fragments, box);
    }
}
