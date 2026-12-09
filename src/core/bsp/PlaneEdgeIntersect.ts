/**
 * ADR-036 Phase 3 — Plane-edge intersection helper.
 *
 * Splits a polygon at a splitting plane, producing a front fragment
 * and a back fragment. Consumed by the Phase 3 classifier
 * ({@link ./Classify.ts}) when an input polygon spans a tree node's
 * plane and must be divided before recursion can continue into each
 * half-space.
 *
 * The split logic mirrors what the Phase 2 builder already does
 * internally (see `splitSpanningPolygon` in {@link ./BspTree.ts}). The
 * difference is that the Phase 2 builder fan-triangulates each
 * sub-fragment back into the leaf list because the BSP downstream
 * consumes triangles; Phase 3 returns the sub-fragments AS POLYGONS
 * (potentially convex N-gons, e.g. a quadrilateral when a triangle is
 * cut off-vertex) because the verdict types preserve the input
 * polygon's shape. Phase 4 recombination will re-triangulate at
 * assembly time.
 *
 * **Vertex-classification convention** (round-trip invariant for
 * Phase 2 ↔ Phase 3). The classifier in {@link
 * ./BspTree.ts#classifyVertexAgainstPlane} is the single source of
 * truth: a vertex within the chord band
 * ({@link TOLERANCES.booleanTessellationChord}, scaled to the operands)
 * is on the plane, and outside it the side is the exact sign where the
 * floating dot product's cannot be trusted. Phase 3 inherits this convention by calling the same
 * function — magic-number tolerances are forbidden.
 *
 * **Edge-plane intersection** uses parametric linear interpolation
 * (see `planeEdgeIntersection` re-exported from
 * {@link ./BspTree.ts}). The intersection point's exact-arithmetic
 * snap to the plane is left to the next-level descent:
 * the on-plane classification at the next BSP node will pick up sub-
 * tolerance drift via the chord-band test.
 *
 * **Sub-fragment shape.** Splitting a triangle at a plane produces
 * either:
 *   - One triangle (one vertex isolated on one side, the other two
 *     plus the plane-crossing points form a... wait — exactly: one
 *     vertex isolated + two crossing points = front fragment (3
 *     vertices); the other two vertices + two crossing points = back
 *     fragment (4 vertices, i.e. a quadrilateral).
 *   - For input polygons with > 3 vertices (convex N-gons), the split
 *     produces a single contiguous front sub-polygon and a single
 *     contiguous back sub-polygon, each convex.
 *
 * **Source-face inheritance.** Both sub-fragments carry the SAME
 * `sourceFace` tag as the input polygon (Phase 6 face re-tagging
 * walks `sourceFace.faceId` to recover the parametric face after the
 * Boolean completes). This is the essential invariant the spec calls
 * out: "both fragments retain the same `sourceFace` metadata."
 *
 * @see ./Classify.ts
 * @see ./BspTree.ts
 * @see ADR-036
 */

import { Vector3 } from '../math/linear';
import {
    aggregateSides,
    classifyVertexAgainstPlane,
    planeEdgeIntersection,
    type BspPolygon,
    type VertexSide,
} from './BspTree';

/**
 * A splitter plane: an anchor point plus an outward normal direction.
 * The normal does not need to be unit-length — the vertex classifier
 * only cares about sign.
 * @internal
 */
export interface SplittingPlane {
    anchor: Vector3;
    normal: Vector3;
}

/**
 * Result of splitting a polygon at a plane. Both fragments inherit
 * the input polygon's `sourceFace` metadata and `normal`.
 *
 * `front` is the sub-fragment whose vertices lie on the positive-
 * normal side; `back` lies on the negative-normal side.
 * @internal
 */
export interface SplitPolygonResult {
    front: BspPolygon;
    back: BspPolygon;
}

/**
 * Split `polygon` at the splitting plane `(anchor, normal)`.
 *
 * **Precondition.** The polygon must truly span the plane, i.e.
 * `aggregateSides(polygon.vertices.map(classifyVertexAgainstPlane))
 * === 'spanning'`. The caller (`./Classify.ts`) verifies this before
 * invoking the split.
 *
 * **Algorithm.** Walk vertices in winding order. For each edge `i →
 * j`:
 *
 *   - Both endpoints on the same side or one on-plane: contribute
 *     `polygon.vertices[i]` to the corresponding sub-polygon.
 *   - Endpoints straddle the plane: contribute `vertices[i]` to its
 *     side, compute the plane-intersection point, push it onto BOTH
 *     sub-polygons (it lives on the shared boundary).
 *
 * Each fragment is convex by construction (a convex polygon clipped
 * by a plane is convex), so neither needs further triangulation here.
 *
 * **Tolerance.** The `'on'` classification uses the same band-then-exact-sign
 * convention as Phase 2 — see file-level docstring. Phase
 * 3 deliberately does not introduce a separate magic-number
 * tolerance: drift across the round trip is absorbed at the next-
 * level descent via the same chord band.
 *
 * @param polygon Input polygon — at least 3 vertices, expected to
 *        span `plane`. Caller responsibility.
 * @param plane Splitter plane.
 * @returns `{ front, back }` — both convex sub-polygons. Each
 *          inherits `polygon.normal` and `polygon.sourceFace`.
 * @throws If the polygon does not span (zero crossings) — callers
 *         that pre-classify can avoid this; the throw is a defensive
 *         contract check, not a tolerance-failure path.
 * @internal
 */
export function splitPolygonAtPlane(
    polygon: BspPolygon,
    plane: SplittingPlane,
): SplitPolygonResult {
    const { anchor, normal } = plane;
    const sides: VertexSide[] = polygon.vertices.map((v) =>
        classifyVertexAgainstPlane(v, anchor, normal),
    );

    // Defensive precondition check — `splitPolygonAtPlane` is undefined
    // for non-spanning polygons. The classifier is meant to filter
    // these out before calling here; the throw guards against caller
    // bugs and clarifies the contract for direct tests.
    if (aggregateSides(sides) !== 'spanning') {
        throw new Error(
            'splitPolygonAtPlane: polygon does not span the plane. ' +
                'Classify with classifyVertexAgainstPlane before calling.',
        );
    }

    const frontVerts: Vector3[] = [];
    const backVerts: Vector3[] = [];
    const n = polygon.vertices.length;
    for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        const vi = polygon.vertices[i];
        const vj = polygon.vertices[j];
        const si = sides[i];
        const sj = sides[j];

        // Vertex `vi` itself joins whichever sub-polygons match its
        // side. An on-plane vertex goes into BOTH (it lives on the
        // shared boundary).
        if (si !== 'back') frontVerts.push(vi);
        if (si !== 'front') backVerts.push(vi);

        // If edge `vi → vj` crosses the plane (strict opposite sides),
        // compute the plane-intersection point and push it onto BOTH
        // sub-polygons. This is the shared boundary vertex the Phase
        // 4 recombination later sees as a glue point.
        //
        // We do NOT introduce a crossing point when either endpoint
        // is `'on'` — that endpoint is already the boundary contact,
        // and adding a second one would create a degenerate edge.
        if (
            (si === 'front' && sj === 'back') ||
            (si === 'back' && sj === 'front')
        ) {
            const cross = planeEdgeIntersection(vi, vj, anchor, normal);
            frontVerts.push(cross);
            backVerts.push(cross);
        }
    }

    return {
        front: {
            vertices: frontVerts,
            normal: polygon.normal,
            sourceFace: polygon.sourceFace,
        },
        back: {
            vertices: backVerts,
            normal: polygon.normal,
            sourceFace: polygon.sourceFace,
        },
    };
}
