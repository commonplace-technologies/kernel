/**
 * ADR-036 Phase 3 — Polygon classification against a BSP tree.
 *
 * Implements the Thibault-Naylor 1987 §4 classification primitive:
 * given a triangulated polygon and a BSP tree built from another
 * solid's faces (per Phase 2), return a flat list of in / out / on
 * verdicts. Spanning polygons are split at each tree node's plane via
 * {@link ./PlaneEdgeIntersect.ts#splitPolygonAtPlane} and each
 * sub-fragment continues into the corresponding child subtree until
 * every output fragment reaches a leaf or an on-plane verdict.
 *
 * Phase 4 (Boolean recombination) consumes the verdict list: union /
 * intersection / difference each pick the subset of verdicts that
 * belong to the output solid per the standard Thibault-Naylor table.
 *
 * **Vertex-classification convention — inherited from Phase 2.**
 * Phase 3 uses the same primitive
 * ({@link ./BspTree.ts#classifyVertexAgainstPlane}) the Phase 2
 * builder used:
 *
 *   - A vertex whose distance from the plane is within the chord band
 *     ({@link TOLERANCES.booleanTessellationChord}, scaled to the
 *     operands) is on the plane.
 *   - Outside the band, the side is the floating dot product's sign
 *     where its rounding cannot reach zero, and the exact `planeSide`
 *     sign otherwise.
 *
 * This consistency is essential for the round trip from Phase 2's
 * BSP tree construction to Phase 3's classification: a vertex placed
 * on the splitting plane during Phase 2 continues to be on-plane in
 * Phase 3 by the chord-band test.
 *
 * **Source-face preservation.** A polygon split during descent into
 * sub-fragments shares the parent's `sourceFace` tag across every
 * fragment — Phase 6 face re-tagging walks the fragment tags to
 * recover the parametric face after Boolean assembly. The
 * preservation is verified by {@link ./Classify.test.ts} as a hard
 * invariant.
 *
 * @see ./BspTree.ts
 * @see ./PlaneEdgeIntersect.ts
 * @see ADR-036
 */

import { checkWork } from '../WorkLimits';
import {
    aggregateSides,
    classifyVertexAgainstPlane,
    type BspNode,
    type BspPolygon,
    type VertexSide,
} from './BspTree';
import { splitPolygonAtPlane } from './PlaneEdgeIntersect';

/**
 * Result of classifying a polygon against a BSP tree.
 *
 * `'in'` — strictly inside the polyhedron the tree represents (a
 *          back-leaf reached by negative-side descent at every
 *          ancestor splitter).
 * `'out'` — strictly outside (a front-leaf reached by positive-side
 *           descent).
 * `'on'` — coplanar with one of the tree's splitting planes (within
 *          `TOLERANCES.booleanTessellationChord`), and either oriented
 *          with the tree's outward normal (`onFront: true`) or
 *          opposed (`onFront: false`). Phase 4 uses `onFront` to
 *          decide which on-plane fragments contribute to the output
 *          for union / intersection / difference (the standard
 *          Thibault-Naylor table).
 *
 * Spanning polygons are not exposed as a verdict — the classifier
 * splits them recursively into front + back fragments via plane
 * intersection. Each fragment is then classified against the
 * appropriate child subtree until every output fragment is `'in'` /
 * `'out'` / `'on'` at some leaf or on-plane match.
 * @internal
 */
export type PolygonVerdict =
    | { kind: 'in'; polygon: BspPolygon }
    | { kind: 'out'; polygon: BspPolygon }
    | { kind: 'on'; polygon: BspPolygon; onFront: boolean };

/**
 * Classify a polygon against a BSP tree.
 *
 * **Algorithm (Thibault-Naylor 1987 §4).**
 *
 *   1. At each tree node, classify the polygon's vertices against the
 *      node's plane by the chord band, then the exact sign
 *      via {@link classifyVertexAgainstPlane}.
 *   2. If all vertices on the same side → recurse into that child.
 *      A null child means we've reached a leaf:
 *        - Front leaf (positive-side descent fell off) → `'out'`.
 *        - Back leaf (negative-side descent fell off) → `'in'`.
 *   3. If vertices straddle the plane → split the polygon via
 *      {@link splitPolygonAtPlane}; send the front fragment to the
 *      front child, the back fragment to the back child; recurse on
 *      each.
 *   4. If all vertices on-plane → emit `{ kind: 'on', onFront }`
 *      where `onFront` is `true` iff `polygon.normal · splitter.normal
 *      > 0`. Phase 4 recombination uses `onFront` to decide whether
 *      the on-plane fragment contributes to union / intersection /
 *      difference.
 *
 * **`sourceFace` preservation.** Every output verdict's `polygon`
 * inherits its `sourceFace` tag from the input (or its parent
 * fragment if it came from a span split). Phase 6 face re-tagging
 * walks the tags to recover the parametric face. This is the
 * essential invariant the spec calls out.
 *
 * **Termination.** Each spanning split strictly reduces the polygon's
 * span across the current node (each fragment lies entirely on one
 * side). The BSP tree is finite, so the recursion terminates at most
 * `tree-depth` levels below the input — bounded by the Phase 2
 * builder's tree depth.
 *
 * @param polygon Input triangulated polygon. Caller is responsible
 *        for ensuring `normal` is consistent with `vertices` winding.
 * @param tree Non-null root of the BSP tree.
 * @returns A list of verdicts — one per fragment for spanning input,
 *          one for non-spanning input. Each verdict's `polygon` is
 *          either the original input or a sub-fragment with the
 *          inherited `sourceFace`.
 * @internal
 */
export function classifyPolygonAgainstBspTree(
    polygon: BspPolygon,
    tree: BspNode,
): PolygonVerdict[] {
    const out: PolygonVerdict[] = [];
    classifyAtNode(polygon, tree, out);
    return out;
}

/**
 * Convenience batch: classify each polygon in `polygons` against
 * `tree` and concatenate the verdicts.
 *
 * Useful for Phase 4's "classify A's polygons against B's tree" /
 * "classify B's polygons against A's tree" symmetric pair — the
 * recombination consumes the union of the two verdict lists.
 * @internal
 */
export function classifyPolygonsAgainstBspTree(
    polygons: readonly BspPolygon[],
    tree: BspNode,
): PolygonVerdict[] {
    const out: PolygonVerdict[] = [];
    for (const polygon of polygons) {
        classifyAtNode(polygon, tree, out);
    }
    return out;
}

/**
 * Descent helper. Classifies `polygon` against `node`'s splitting
 * plane, descends into the appropriate child(ren), and accumulates
 * verdicts in `out`.
 *
 * Uses the same band-then-exact-sign convention as the Phase 2
 * builder via {@link classifyVertexAgainstPlane}. The `'spanning'`
 * branch delegates the geometric split to
 * {@link splitPolygonAtPlane}, which itself delegates the vertex
 * classification AND the parametric edge-plane intersection back to
 * the Phase 2 primitives — single source of truth for the round-trip
 * convention.
 *
 * **Null-child semantics** (matches `classifyPointAgainstBspTree`):
 *
 *   - A `null` front child means there are no polygons strictly in
 *     front of `node.plane`. A polygon that fell into the front
 *     subtree therefore reaches the exterior of the polyhedron —
 *     verdict `'out'`.
 *   - A `null` back child means there are no polygons strictly behind
 *     `node.plane`. A polygon in the back subtree therefore reaches
 *     the interior — verdict `'in'`.
 *
 * **Plane-less node defense.** A defensively-constructed node with
 * `plane === null` (not produced by `buildBspTree` for non-empty
 * input) is treated as a pass-through: descend into whichever child
 * exists; if both are absent, the input polygon is `'out'` (the
 * exterior leaf).
 */
function classifyAtNode(
    polygon: BspPolygon,
    node: BspNode,
    out: PolygonVerdict[],
): void {
    // An explicit work list, not recursion: a convex operand's tree is a
    // chain as deep as its soup is long, which overflowed the call stack.
    // The list is a stack whose front fragment is popped first, so the
    // verdicts come out in the order the recursive descent gave them.
    const work: ClassifyWork[] = [{ polygon, node }];
    while (work.length > 0) {
        const item = work.pop()!;
        if (item.node === null) out.push(item.verdict);
        else classifyStep(item.polygon, item.node, out, work);
    }
}

/** A descent still to make, or a leaf verdict held back until the
 * descents queued after it (which run first) have emitted theirs. */
type ClassifyWork =
    | { polygon: BspPolygon; node: BspNode }
    | { node: null; verdict: PolygonVerdict };

/**
 * One step of {@link classifyAtNode}: classify `polygon` against `node`'s
 * splitting plane, emitting a verdict at a leaf and queuing the
 * descent(s) into `work` otherwise.
 */
function classifyStep(
    polygon: BspPolygon,
    node: BspNode,
    out: PolygonVerdict[],
    work: ClassifyWork[],
): void {
    checkWork();
    const plane = node.plane;
    if (plane === null) {
        // Plane-less internal node — defensively treat as a
        // pass-through to whichever child exists. Both-absent is an
        // exterior leaf.
        const next = node.front ?? node.back;
        if (next === null) {
            out.push({ kind: 'out', polygon });
            return;
        }
        work.push({ polygon, node: next });
        return;
    }

    const sides: VertexSide[] = polygon.vertices.map((v) =>
        classifyVertexAgainstPlane(v, plane.anchor, plane.normal),
    );
    const polyClass = aggregateSides(sides);

    if (polyClass === 'on') {
        // Coplanar with this node's splitter (within chord-band
        // tolerance). Emit the on-plane verdict with the orientation
        // flag: `true` iff the polygon's outward normal agrees with
        // the splitter's outward normal. Phase 4 recombination uses
        // the flag to decide whether the on-plane fragment
        // contributes to the output for union / intersection /
        // difference.
        const onFront = polygon.normal.dot(plane.normal) > 0;
        out.push({ kind: 'on', polygon, onFront });
        return;
    }

    if (polyClass === 'front') {
        // Strictly on the positive-normal side of the splitter (some
        // vertices may be on-plane, but none are on the negative
        // side). Descend into the front child.
        if (node.front === null) {
            // Front leaf — the polygon is in exterior space.
            out.push({ kind: 'out', polygon });
            return;
        }
        work.push({ polygon, node: node.front });
        return;
    }

    if (polyClass === 'back') {
        // Strictly on the negative-normal side. Descend into the
        // back child.
        if (node.back === null) {
            // Back leaf — the polygon is in interior space.
            out.push({ kind: 'in', polygon });
            return;
        }
        work.push({ polygon, node: node.back });
        return;
    }

    // Spanning: split at the plane and descend with each fragment.
    // `splitPolygonAtPlane` shares the same vertex-classification
    // convention; the sub-fragments inherit the parent's
    // `sourceFace` (verified in `./Classify.test.ts`).
    const { front: frontFrag, back: backFrag } = splitPolygonAtPlane(
        polygon,
        { anchor: plane.anchor, normal: plane.normal },
    );

    // The recursive descent emitted everything under the front fragment
    // before anything under the back one. The work list is a stack, so
    // the back fragment's step (a descent, or its leaf verdict) is queued
    // first and the front fragment's popped first.
    const front = frontFrag.vertices.length >= 3 ? frontFrag : null;
    const back = backFrag.vertices.length >= 3 ? backFrag : null;
    if (back) {
        work.push(node.back === null
            ? { node: null, verdict: { kind: 'in', polygon: back } }
            : { polygon: back, node: node.back });
    }
    if (front) {
        work.push(node.front === null
            ? { node: null, verdict: { kind: 'out', polygon: front } }
            : { polygon: front, node: node.front });
    }
}
