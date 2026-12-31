/**
 * What a face sampler of the tessellation core returns (plan 2026-11-24,
 * slice T2′): one face as an indexed triangle mesh over the shared rim
 * samples ({@link ./RimSampler.ts}), each triangle wound to face the
 * face's front, with the `(u, v)` of each point where the sampler placed
 * it in a frame, and how the triangles' planes are to be read.
 *
 * The emitters read it: the BSP gateway turns each triangle into a
 * `BspPolygon` with the face's source tag; the MeshGL emitter (slice T3)
 * welds the points into indexed buffers.
 * @internal
 */
import type { Vector3 } from '../math/linear';
import type { UvPoint } from '../math/RuledStripTrim';
import { spendWork } from '../WorkBudget';

/**
 * How the triangles of a {@link SampledFace} carry planes:
 *
 * - `face`: a flat face, one plane for every triangle (`normal`, the
 *   Newell normal of its dense boundary), so co-planar triangles stay
 *   exactly co-planar;
 * - `off-plane`: a flat face whose dense boundary a curved neighbor has
 *   pulled off its plane (a pane across a window's rim): each
 *   triangle its own plane, `reference` the face's normal, for a
 *   triangle of no area;
 * - `own`: a curved face, each triangle its own plane; a triangle of no
 *   area has none.
 * @internal
 */
export type SampledPlanes =
    | { readonly kind: 'face'; readonly normal: Vector3 }
    | { readonly kind: 'off-plane'; readonly reference: Vector3 }
    | { readonly kind: 'own' };

/**
 * One face, sampled. `triangles` holds three indices into `positions` a
 * triangle, wound counter-clockwise about the face's front. Rim points
 * are the rim sampler's own objects, shared with the face across the rim:
 * read-only, an emitter copies before it changes one. `uv[i]` is where
 * the sampler placed point `i` in the frame it triangulated on (a strip's
 * `(u, v)`, a grid's unit square, a trimmed frame's `(u′, v)`), or `null`
 * where it placed none (a flat face's boundary, a bump wall).
 * @internal
 */
export interface SampledFace {
    readonly positions: readonly Vector3[];
    readonly uv: readonly (UvPoint | null)[];
    readonly triangles: readonly number[];
    readonly planes: SampledPlanes;
}

/**
 * Builds a {@link SampledFace}: a point added twice (the same object, or
 * the same `(u, v)` through {@link at}) is one index.
 * @internal
 */
export class SampledFaceBuilder {
    private readonly positions: Vector3[] = [];
    private readonly uv: (UvPoint | null)[] = [];
    private readonly triangles: number[] = [];
    private readonly byPoint = new Map<Vector3, number>();
    /** By `u`, then `v`: no key made per lookup. */
    private readonly byUV = new Map<number, Map<number, number>>();

    /** The index of `p`, added with `uv` the first time. */
    point(p: Vector3, uv: UvPoint | null = null): number {
        let i = this.byPoint.get(p);
        if (i === undefined) {
            spendWork(1);
            i = this.positions.length;
            this.positions.push(p);
            this.uv.push(uv);
            this.byPoint.set(p, i);
        }
        return i;
    }

    /** The index of the point at `uv`, `evaluate(uv)` the first time. */
    at(uv: UvPoint, evaluate: (uv: UvPoint) => Vector3): number {
        let byV = this.byUV.get(uv[0]);
        if (byV === undefined) this.byUV.set(uv[0], (byV = new Map()));
        let i = byV.get(uv[1]);
        if (i === undefined) {
            spendWork(1);
            i = this.positions.length;
            this.positions.push(evaluate(uv));
            this.uv.push(uv);
            byV.set(uv[1], i);
        }
        return i;
    }

    /** The position of index `i`. */
    position(i: number): Vector3 {
        return this.positions[i];
    }

    /** A triangle `(a, b, c)`, or `(a, c, b)` when `orientation` is −1. */
    triangle(a: number, b: number, c: number, orientation: 1 | -1 = 1): void {
        spendWork(1);
        if (orientation > 0) this.triangles.push(a, b, c);
        else this.triangles.push(a, c, b);
    }

    get empty(): boolean {
        return this.triangles.length === 0;
    }

    build(planes: SampledPlanes): SampledFace {
        return { positions: this.positions, uv: this.uv, triangles: this.triangles, planes };
    }
}

/** The planes of a curved face: each triangle its own.
 * @internal */
export const OWN_PLANES: SampledPlanes = Object.freeze({ kind: 'own' });
