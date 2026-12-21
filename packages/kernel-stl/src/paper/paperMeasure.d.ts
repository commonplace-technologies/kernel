import { type V3 } from '../stlMath';
import { type Developable } from './paperSurface';
/**
 * The measure's margin, as a share of the gap: a distance the paper fit
 * measures is at most this share of the gap over the true one.
 * @internal
 */
export declare const MEASURE_SHARE: number;
/**
 * A set of triangles (or of segments), nine numbers each (a segment's
 * third corner repeats its second), and the distance from a point to it.
 * @internal
 */
export declare class NearestTree {
    private readonly t;
    private readonly order;
    /** Per node: box min xyz, max xyz. */
    private box;
    /** Per node: its first triangle and count (a leaf), or -1 and its right child (an inner node, whose left child is the next node). */
    private first;
    private second;
    private stack;
    private readonly near;
    private readonly segments;
    /** Each triangle's flat patch (-1 for a segment set). */
    private readonly patchOf;
    private readonly patches;
    /**
     * `segments`, the set is of segments; `flatWithin`, how far a flat
     * patch's corners may stand off its plane (a bound from a patch adds
     * how far they do); 0 takes no patches.
     */
    constructor(corners: ArrayLike<number>, segments?: boolean, flatWithin?: number);
    /**
     * Group triangles joined along sides into flat patches: those whose
     * corners lie within `flatWithin` of the first one's plane. A patch of
     * one triangle is kept too.
     */
    private findPatches;
    /**
     * A bound from the flat patch nearest the cell's centroid: where the
     * cell, laid on the patch's plane, lies inside the patch (its centroid
     * on the patch, and farther from the patch's outline than from any of
     * its corners), the distance to the patch is the distance to its plane,
     * which is convex, plus how far the patch's own corners stand off it.
     */
    private flatBound;
    get size(): number;
    private build;
    /** The squared distance from p to node n's box. */
    private boxDist2;
    /** The distance from p to the nearest triangle; `Infinity` for an empty set. */
    distance(p: V3): number;
    /** The distance from p to triangle `i` alone. */
    distanceTo(p: V3, i: number): number;
    /**
     * A bound on the largest distance from a point of a cell (its corners, `k` of them, at the start of
     * `cell`) to the set: the distance to one triangle is convex, so over the cell it is largest at a
     * corner, and the set is no farther than any one of its triangles. The triangles tried are those
     * nearest the corners, then their flat patches; it stops once the bound is at or under `settled`.
     */
    cellBound(cell: Float64Array, k: number, settled?: number): number;
    /** Per triangle corner, its corner's id (corners equal in all three numbers share one); built when first asked. */
    private cornerId;
    /** Per corner id, the triangles that have it. */
    private fans;
    private corners;
    /**
     * A bound for a cell that lies over the fold between triangles of a
     * curved set, which no one triangle or flat patch settles: a few
     * triangles that meet (those nearest the cell's corners, or the fan of
     * a corner they share) laid on their mean plane. Where they lie there
     * without overlap and cover their convex hull, every point of that hull
     * is within `dev` (how far their corners stand off the plane) of the
     * set, and the distance to the hull, a convex set, is largest at a
     * corner of the cell.
     */
    private foldBound;
    /** The fold bound from one set of triangles (`foldBound`); `Infinity` where they do not cover their hull, laid flat. */
    private laidBound;
    /** Whether some triangle lies within `r` of p: the nearest search, stopped at the first one found. */
    within(p: V3, r: number): boolean;
    /** The nearest triangle to p and its distance; index -1 and `Infinity` for an empty set. */
    nearest(p: V3): {
        distance: number;
        index: number;
    };
}
/**
 * The largest value of `f` (a distance to some set: it must change no
 * faster than the point moves) over a set of triangles (nine numbers
 * each) or segments (six each, with `segments`).
 * @internal
 */
export interface Largest {
    /** A bound on the largest value: never under it, and at most `margin` over it unless the splits ran out (then `bound − seen` says how far). */
    bound: number;
    /** The largest value seen, and where. */
    seen: number;
    at: V3;
}
/**
 * `segments`, the cells are segments (six numbers each), not triangles;
 * `enough`, a value the search need only decide the largest is over or
 * not; `bound`, a second bound on `f` over a cell (its corners at the
 * start of `cell`, `k` of them), as tight as the caller knows one, which
 * it need not tighten past `settled`; `splits`, how many cells it may
 * split.
 * @internal
 */
export interface LargestOptions {
    segments?: boolean;
    enough?: number;
    bound?: (cell: Float64Array, k: number, settled: number) => number;
    /** The most cells to split; past it the bound is returned as it stands, still never under, maybe more than `margin` over. */
    splits?: number;
    /**
     * Split a triangle in two across its longest side (Rivara's
     * longest-edge bisection) rather than in four at its sides' midpoints:
     * for long thin cells, such as a curved face's fill, which the split in
     * four keeps as thin, needing a power of four more cells to shrink.
     */
    bisect?: boolean;
}
/**
 * The largest value of a 1-Lipschitz `f` over the cells, to within
 * `margin`. With `enough`, stops as soon as it is decided whether the
 * largest value is over `enough` (a value seen over it) or not (the bound
 * at or under it).
 * @internal
 */
export declare function largestOver(cells: ArrayLike<number>, f: (p: V3) => number, margin: number, opts?: LargestOptions): Largest;
/**
 * A bound on the largest distance from a point of a cell (`k` corners at
 * the start of `cell`) to a plane, cylinder or cone, by closed forms: to a
 * plane the distance is convex (largest at a corner); to a cylinder it is
 * |r − R|, r the distance to the axis, which is convex, so r is largest at
 * a corner and least at the cell's nearest point to the axis seen down
 * the axis; to a cone, on the side of its apex the cone opens to, it is
 * |ρ cos α − h sin α| (ρ the distance to the axis, h the height along
 * it), whose inside is convex, bounded the same way. A cell that may reach
 * behind a cone's apex gets no bound here.
 * @internal
 */
export declare function surfaceCellBound(s: Developable, cell: Float64Array, k: number): number;
/**
 * The nearest point of a plane, cylinder or cone to p (on a cylinder's
 * axis, any point of its circle there; on a cone, the nearest point of the
 * ruling through p's side of the axis, the apex behind it).
 * @internal
 */
export declare function shadowOn(s: Developable, p: V3): V3;
/**
 * How much the nearest-point map onto a plane or cylinder can stretch a
 * cell (`k` corners at the start of `cell`): 1 onto a plane; onto a
 * cylinder, its radius over the cell's least distance to the axis (at
 * least 1), `Infinity` where the cell reaches the axis.
 * @internal
 */
export declare function shadowStretch(s: Developable & {
    kind: 'plane' | 'cylinder';
}, cell: Float64Array, k: number): number;
/**
 * The largest distance from a point of triangle abc to a plane, cylinder
 * or cone: by its closed form where it has one, else by the branch and
 * bound, to within `margin`, decided against `enough`.
 * @internal
 */
export declare function triangleGap(s: Developable, a: V3, b: V3, c: V3, margin: number, enough?: number): number;
/**
 * Hold a surface to the gap over every point of some triangles (nine
 * numbers each), not only the points it was fitted on: where a point lies
 * past the gap, refit by the minimax fit on the points and the farthest
 * point found, one more a round (Remez's first algorithm), until every
 * point is within the gap or `rounds` run out. The surface within the gap
 * (`fits`), or the last one tried and how far off it is.
 * @internal
 */
export declare function holdToGap(s: Developable, cells: ArrayLike<number>, points: V3[], gap: number, margin: number, rounds: number): {
    surface: Developable;
    gap: number;
    fits: boolean;
};
