/**
 * Cut conventions: how a drawing cuts the model along its view direction.
 *
 * An architectural drawing is not a plain wireframe projection but a
 * cut: a plan slices the building at eye height, an elevation shows one
 * side of a plane, a section is an elevation whose plane passes through
 * the building. This module holds the data model and the depth
 * classification for those cuts:
 *
 * - **Slab**: a thickened cut band `[lower, upper]` measured along the
 *   view frame's normal `n` (which points toward the viewer; the frame's
 *   plane sits at depth 0). Geometry below the band (farther from the
 *   viewer) is `'solid'`; geometry inside or crossing it is `'cut'`;
 *   geometry above it (between the band and the viewer) is `'above'`,
 *   the overhead convention.
 * - **Halfspace**: show one side of the plane. Geometry on the far side
 *   (depth ≤ 0) is visible; geometry on the near side is removed;
 *   geometry crossing the plane is cut at its trace.
 * - **Range**: a cut surface at depth `cutAt`, keeping `near` in front
 *   (overhead) and `far` behind, each unbounded when null. A jogged cut
 *   adds `steps`: the cut depth is piecewise constant along the frame's
 *   `u` axis.
 *
 * All depths are the signed offset `s = (P − O) · n`, positive toward
 * the viewer. The geometry that consumes these classifications (edge
 * splitting, cut traces) is in `ProjectedEntities.ts`.
 */

import { CUT_DEPTH_REL } from '../../math/tolerances/scene';

/**
 * The two fixed cut-convention families.
 * @internal
 */
export type CutConventionKind = 'slab' | 'halfspace';

/**
 * Slab cut — a thickened cut band along the plane normal (plan-family
 * default). `lower` / `upper` are depths (`s = (P − O) · n`, positive
 * toward the viewer) bounding the band; `lower < upper` is required and
 * the default band straddles the frame's plane (`s = 0`).
 * @internal
 */
export interface SlabCutConvention {
    kind: 'slab';
    /** Lower band depth (farther from the viewer), in model units. */
    lower: number;
    /** Upper band depth (nearer the viewer), in model units. */
    upper: number;
}

/**
 * Halfspace cut — show the far side of the projection plane (elevation /
 * section default). The plane is always the frame's own plane
 * (`s = 0`); there are no parameters in v1.
 * @internal
 */
export interface HalfspaceCutConvention {
    kind: 'halfspace';
}

/**
 * A drawing's cut convention; see the module header.
 * @internal
 */
export type CutConvention =
    | SlabCutConvention
    | HalfspaceCutConvention
    | RangeCutConvention;

/**
 * A cut at a depth range: the cut surface sits at depth `cutAt` (from the
 * frame's plane);
 * relative to it, a drawing keeps `near` in front (overhead, `'above'`)
 * and `far` behind (`'solid'`), each `null` for unbounded; the rest is
 * `'removed'`. `near` is 0 or more and `far` more than 0. `{ cutAt: 0, near: 0, far: null }` is the halfspace.
 * A section plane seen face-on resolves to one of these.
 *
 * A jogged cut adds `steps`: the cut depth is
 * piecewise-constant along the frame's `u` axis — `steps[i].cutAt` from
 * `u = steps[i].at` onward, the first run extending to −∞ (its `at` is
 * ignored). `cutAt` is then the first run's. Depth alone no longer
 * classifies a point; {@link rangeRuns} splits the cut into flat ranges.
 * @internal
 */
export interface RangeCutConvention {
    kind: 'range';
    cutAt: number;
    near: number | null;
    far: number | null;
    steps?: { at: number; cutAt: number }[];
}

/**
 * One run of a (possibly jogged) cut: `u ∈ [from, to)` under a flat cut.
 * @internal
 */
export interface CutRun {
    from: number;
    to: number;
    cut: CutConvention;
}

/**
 * The runs of `cut` along the frame's `u` axis: one unbounded run for
 * anything but a jogged range, whose runs are each a flat range.
 * @internal
 */
export function rangeRuns(cut: CutConvention): CutRun[] {
    if (cut.kind !== 'range' || !cut.steps || cut.steps.length < 2) {
        const flat: CutConvention = cut.kind === 'range' ? { kind: 'range', cutAt: cut.cutAt, near: cut.near, far: cut.far } : cut;
        return [{ from: -Infinity, to: Infinity, cut: flat }];
    }
    const steps = cut.steps;
    return steps.map((s, i) => ({
        from: i === 0 ? -Infinity : s.at,
        to: i + 1 < steps.length ? steps[i + 1].at : Infinity,
        cut: { kind: 'range', cutAt: s.cutAt, near: cut.near, far: cut.far },
    }));
}

/**
 * Depth classification of projected geometry under a cut convention.
 *
 * - `'cut'`   — at the cut (inside/crossing a slab band, or lying in a
 *               halfspace plane): section profile, heavier weight.
 * - `'solid'` — visible body: below a slab band, or on a halfspace's
 *               shown side. Renders solid; lighter than the cut.
 * - `'above'` — slab only: between the band and the viewer ("overhead").
 *               Renders dashed.
 * - `'removed'`— halfspace only: on the clipped (viewer) side. Dropped
 *               from the substrate entirely.
 * @internal
 */
export type CutClassification = 'cut' | 'solid' | 'above' | 'removed';

/**
 * Depth tolerance for "on the plane / on a band boundary" decisions at
 * unit model size: {@link CUT_DEPTH_REL} × 1, the default band of
 * {@link classifyDepth} for a caller
 * with no model size. A caller that knows its size `L` passes
 * {@link cutDepthBand}`(L)` instead; `ProjectedEntities.ts` passes the
 * same band to the classifier and to its edge splitter / trace builder,
 * so the two never disagree about whether an endpoint sits ON the cut
 * plane.
 * @internal
 */
export const CUT_DEPTH_EPS = CUT_DEPTH_REL;

/**
 * The cut depth band for a cut of model size `size` (the cut geometry's
 * largest world coordinate): {@link CUT_DEPTH_REL} × `size`.
 * @internal
 */
export function cutDepthBand(size: number): number {
    return CUT_DEPTH_REL * size;
}

/**
 * Classify a single depth under a cut convention.
 *
 * Band boundaries are inclusive toward `'cut'` (within `band`, by default
 * {@link CUT_DEPTH_EPS}, the band at unit size; pass
 * {@link cutDepthBand}`(size)` for a cut of known size): a point exactly
 * on a slab boundary — or exactly on a halfspace plane — is AT the cut,
 * never silently on one side.
 * @internal
 */
export function classifyDepth(s: number, cut: CutConvention, band = CUT_DEPTH_EPS): CutClassification {
    if (cut.kind === 'range') {
        const r = s - cut.cutAt;
        if (Math.abs(r) <= band) return 'cut';
        if (r > 0) return cut.near === null || r <= cut.near + band ? 'above' : 'removed';
        return cut.far === null || r >= -cut.far - band ? 'solid' : 'removed';
    }
    if (cut.kind === 'slab') {
        if (s < cut.lower - band) return 'solid';
        if (s > cut.upper + band) return 'above';
        return 'cut';
    }
    // Halfspace: the plane itself is 'cut'; far side visible; near side clipped.
    if (Math.abs(s) <= band) return 'cut';
    return s < 0 ? 'solid' : 'removed';
}

/**
 * Classify a depth SPAN (an entity's least and greatest depth) under a cut
 * convention: the entity's single classification when it lies entirely in
 * one region, else `'cut'` (it crosses a cut boundary). Used for whole-
 * entity decisions (projected vertices, quick rejects); the edge splitter
 * in `ProjectedEntities.ts` refines crossing edges into per-region runs.
 * `band` as for {@link classifyDepth}.
 * @internal
 */
export function classifyDepthSpan(
    minS: number, maxS: number, cut: CutConvention, band = CUT_DEPTH_EPS,
): CutClassification {
    const a = classifyDepth(minS, cut, band);
    const b = classifyDepth(maxS, cut, band);
    return a === b ? a : 'cut';
}

/**
 * The region boundaries (ascending depths) and per-region
 * classifications for a convention — the splitter's driving table.
 * `classes.length === boundaries.length + 1`; `classes[i]` is the region
 * below `boundaries[i]` (and `classes[last]` the region above the last).
 * @internal
 */
export function cutRegions(cut: CutConvention): {
    boundaries: number[];
    classes: CutClassification[];
} {
    if (cut.kind === 'slab') {
        return { boundaries: [cut.lower, cut.upper], classes: ['solid', 'cut', 'above'] };
    }
    if (cut.kind === 'range') {
        // Ascending: [far limit], the cut surface, [near limit].
        const boundaries: number[] = [];
        const classes: CutClassification[] = [cut.far !== null ? 'removed' : 'solid'];
        if (cut.far !== null) {
            boundaries.push(cut.cutAt - cut.far);
            classes.push('solid');
        }
        boundaries.push(cut.cutAt);
        classes.push(cut.near === null || cut.near > 0 ? 'above' : 'removed');
        if (cut.near !== null && cut.near > 0) {
            boundaries.push(cut.cutAt + cut.near);
            classes.push('removed');
        }
        return { boundaries, classes };
    }
    return { boundaries: [0], classes: ['solid', 'removed'] };
}

/**
 * The depth of the cut surface — where section traces are taken: the
 * range's `cutAt`, else the frame's plane (0).
 * @internal
 */
export function cutPlaneDepth(cut: CutConvention): number {
    return cut.kind === 'range' ? cut.cutAt : 0;
}
