/**
 * ADR-036 Phase 4 — Boolean recombination.
 *
 * Consumes the {@link PolygonVerdict} lists produced by Phase 3
 * ({@link ./Classify.ts#classifyPolygonsAgainstBspTree}) and selects
 * the subset of boundary fragments that belong to the result solid of
 * a Boolean operation. This is the Thibault-Naylor 1987 §4
 * recombination step — the last purely-combinatorial stage before
 * Phase 5 stitches the selected triangle list back into a
 * `HalfEdgeMesh`.
 *
 * **Inputs.** Two classification passes, run in opposite directions:
 *
 *   - `verdictsAvsB` — A's boundary polygons classified against B's
 *     BSP tree. `'in'` ⇒ that A-fragment lies inside B; `'out'` ⇒
 *     outside B; `'on'` ⇒ coplanar with a B face (`onFront` records
 *     whether A's outward normal agrees with B's at that plane).
 *   - `verdictsBvsA` — B's boundary polygons classified against A's
 *     BSP tree, symmetrically.
 *
 * **The recombination table.** For each operation we keep a different
 * subset. Writing `A_out` for "A-fragments outside B", `B_in` for
 * "B-fragments inside A", and so on:
 *
 * | Op            | From A (vs B)              | From B (vs A)                      |
 * |---------------|----------------------------|------------------------------------|
 * | union         | `A_out` + coplanar-same    | `B_out`                            |
 * | intersection  | `A_in`  + coplanar-same    | `B_in`                             |
 * | difference    | `A_out` + coplanar-opposed | `B_in` **flipped**                 |
 *
 * The asymmetry is deliberate:
 *
 *   - **Coplanar faces are contributed once, from A's side.** When two
 *     boundaries share a plane, keeping both copies would double the
 *     surface. We keep A's copy (per `onFront`) and drop every B `'on'`
 *     fragment. Union / intersection keep the *same*-oriented shared
 *     face (`onFront === true`); difference keeps the *opposed* one
 *     (`onFront === false`) — see the worked examples in the function
 *     docs.
 *   - **Difference flips B's interior fragments.** The part of B's
 *     boundary inside A becomes the wall of the carved cavity, so its
 *     outward normal must point *into* the removed region — the
 *     opposite of B's original outward normal. {@link flipPolygon}
 *     reverses winding and negates the normal.
 *
 * **What this phase is NOT.** It does not build a `HalfEdgeMesh`
 * (Phase 5, `AssembleBrep.ts`) and does not re-merge coplanar
 * triangles back into parametric faces (Phase 6). Its output is a flat
 * `BspPolygon[]` — the boundary of the result solid as triangles, each
 * still carrying its `sourceFace` tag for Phase 6 re-tagging.
 *
 * @see ./Classify.ts
 * @see ./BspTree.ts
 * @see ADR-036
 */

import {
    classifyPolygonsAgainstBspTree,
    type PolygonVerdict,
} from './Classify';
import type { BspNode, BspPolygon } from './BspTree';
import {
    resolveCoplanarOnFragments,
    type SidedOnVerdict,
} from './CoplanarResolve';

/**
 * The three binary set operations this phase recombines. The
 * user-facing `meshUnion` / `meshIntersection` / `meshDifference`
 * entry points (Phase 7) map one-to-one onto these.
 * @internal
 */
export type BooleanOp = 'union' | 'intersection' | 'difference';

/**
 * Recombine two classification passes into the boundary of the result
 * solid.
 *
 * Pure selection over pre-computed verdict lists — no geometry is
 * built here beyond the winding flip that {@link flipPolygon} applies
 * to difference's interior-B fragments. This is the testable core of
 * Phase 4; {@link recombine} is the convenience that classifies first.
 *
 * **Worked examples** (cuboids; `[lo, hi]^3` shorthand):
 *
 *   - *Difference, disjoint interiors.* A = `[0,1]^3`, B shares A's
 *     `x = 1` face from the far side. A − B = A unchanged. A's `+x`
 *     face is coplanar-opposed to B's `−x` face (`onFront === false`),
 *     so it is **kept**; all of B is `'out'` of A, so B contributes
 *     nothing. Result = A's six faces. ✓
 *   - *Difference, overlap.* A = `[0,2]^3`, B = `[1,3]^3`. A's faces
 *     inside the overlap are `'in'` ⇒ dropped; the rest are `'out'` ⇒
 *     kept. B's faces inside A are `'in'` ⇒ kept **flipped**, forming
 *     the concave bite wall. ✓
 *   - *Union, face-adjacent.* A = `[0,1]^3`, B = `[1,2]×[0,1]^2`. The
 *     shared `x = 1` face is coplanar-opposed (interior to the union)
 *     ⇒ dropped from both sides. Of the rest, most classify `'out'`
 *     and are kept — but a side-face such as B's `y = 0` square shares
 *     A's `y = 0` *plane* (different x-extent) and classifies `'on'`,
 *     not `'out'`. The **pure selector here over-drops those** (it sees
 *     only the verdict, not the geometry); the {@link recombine} entry
 *     point fixes it by routing `'on'` fragments through the coplanar
 *     resolver ({@link ./CoplanarResolve.ts}, ADR-036), which
 *     keeps B's non-overlapping side-faces so the merged
 *     `[0,2]×[0,1]^2` box has no holes. ✓
 *
 * @param verdictsAvsB A's boundary polygons classified against B's tree.
 * @param verdictsBvsA B's boundary polygons classified against A's tree.
 * @param op Which set operation to recombine for.
 * @returns The result solid's boundary as a flat triangle list. Every
 *          polygon retains its `sourceFace` tag (flipped fragments
 *          included) for Phase 6 re-tagging.
 * @internal
 */
export function recombineVerdicts(
    verdictsAvsB: readonly PolygonVerdict[],
    verdictsBvsA: readonly PolygonVerdict[],
    op: BooleanOp,
): BspPolygon[] {
    const result: BspPolygon[] = [];

    for (const verdict of verdictsAvsB) {
        const kept = selectFromA(verdict, op);
        if (kept !== null) result.push(kept);
    }
    for (const verdict of verdictsBvsA) {
        const kept = selectFromB(verdict, op);
        if (kept !== null) result.push(kept);
    }

    return result;
}

/**
 * Classify both meshes against each other, then recombine.
 *
 * The full Phase 4 entry point that Phase 5 (`meshUnion` /
 * `meshIntersection` / `meshDifference`) will call after tessellating
 * the operands and building their BSP trees.
 *
 * Note the cross-wiring: A's polygons are classified against **B's**
 * tree (does this piece of A lie inside B?) and vice-versa.
 *
 * **Coplanar split (ADR-036).** Unlike the pure
 * {@link recombineVerdicts} — which applies the simple
 * "coplanar-once-from-A, drop-all-B-`on`" rule — this entry point routes
 * the `'on'` fragments through {@link ./CoplanarResolve.ts} instead. The
 * resolver has the BSP trees, so it can tell a genuinely-shared face
 * (`A ∩ B`, the coincident rule) from a coplanar-but-non-overlapping
 * residual (`A ∖ B` / `B ∖ A`, re-classified by an ordinary in/out test
 * against the opposing tree). This is what fixes the abutting /
 * disjoint-extent case: B's side-faces that share a *plane* with A's but
 * cover a different extent are kept (they are real exterior faces of the
 * result) instead of over-dropped, so the merged shell has no holes. The
 * in/out fragments still flow through `recombineVerdicts` unchanged.
 *
 * @param polysA Mesh A's tessellated boundary polygons.
 * @param polysB Mesh B's tessellated boundary polygons.
 * @param treeA BSP tree built from `polysA` (Phase 2).
 * @param treeB BSP tree built from `polysB` (Phase 2).
 * @param op Which set operation to compute.
 * @returns The result solid's boundary as a flat triangle list.
 * @internal
 */
export function recombine(
    polysA: readonly BspPolygon[],
    polysB: readonly BspPolygon[],
    treeA: BspNode,
    treeB: BspNode,
    op: BooleanOp,
): BspPolygon[] {
    const verdictsAvsB = classifyPolygonsAgainstBspTree(polysA, treeB);
    const verdictsBvsA = classifyPolygonsAgainstBspTree(polysB, treeA);

    // Split into the in/out path (frozen) and the coplanar path (resolved).
    // The coplanar `'on'` fragments are NOT handled by the simple selection
    // table here — they go to the coplanar-overlap resolver, which has the
    // BSP trees needed to distinguish a genuinely-shared face (A∩B) from a
    // coplanar-but-non-overlapping residual (A∖B / B∖A). See ADR-036
    // and {@link ./CoplanarResolve.ts}.
    const inOutAvsB = verdictsAvsB.filter((v) => v.kind !== 'on');
    const inOutBvsA = verdictsBvsA.filter((v) => v.kind !== 'on');
    const result = recombineVerdicts(inOutAvsB, inOutBvsA, op);

    const onFragments: SidedOnVerdict[] = [];
    for (const v of verdictsAvsB) {
        if (v.kind === 'on') onFragments.push({ side: 'A', verdict: v });
    }
    for (const v of verdictsBvsA) {
        if (v.kind === 'on') onFragments.push({ side: 'B', verdict: v });
    }
    result.push(...resolveCoplanarOnFragments(onFragments, treeA, treeB, op, { A: verdictsAvsB, B: verdictsBvsA }));

    return result;
}

/**
 * Select an A-fragment (classified against B) for the result, or
 * `null` to discard it.
 *
 * Coplanar (`'on'`) fragments are contributed from A's side only, so
 * that a shared face appears exactly once in the output:
 *   - union / intersection keep the **same**-oriented shared face
 *     (`onFront === true`) — the face that bounds the combined solid;
 *   - difference keeps the **opposed** one (`onFront === false`) — the
 *     face of A that survives because B sits flush on the far side.
 */
function selectFromA(verdict: PolygonVerdict, op: BooleanOp): BspPolygon | null {
    const sameFacing = verdict.kind === 'on' && verdict.onFront;
    return keepsPiece('A', verdict.kind, sameFacing, op) ? verdict.polygon : null;
}

/**
 * Select a B-fragment (classified against A) for the result, or `null`
 * to discard it.
 *
 * B never contributes coplanar fragments — those are handled from A's
 * side (see {@link selectFromA}). For difference, B's interior
 * fragments are flipped so their normals face into the carved cavity.
 */
function selectFromB(verdict: PolygonVerdict, op: BooleanOp): BspPolygon | null {
    if (!keepsPiece('B', verdict.kind, false, op)) return null;
    return op === 'difference' ? flipPolygon(verdict.polygon) : verdict.polygon;
}

/**
 * The Thibault–Naylor table itself: whether a piece of the boundary of
 * operand `operand`, lying `side` of the other operand, belongs to the
 * result of `op`. `sameFacing` matters only for `'on'` (a piece on the
 * other operand's boundary): whether the two outward normals agree there.
 *
 * | Op           | From A                    | From B             |
 * |--------------|---------------------------|--------------------|
 * | union        | out, on same-facing       | out                |
 * | intersection | in, on same-facing        | in                 |
 * | difference   | out, on opposed           | in (kept reversed) |
 *
 * A shared region is contributed once, from A's side: B's `'on'` pieces
 * are never kept. A difference keeps B's pieces turned over (the caller
 * reverses them). The BSP selection above reads its triangle verdicts
 * through this; ADR-118's exact Boolean reads its face pieces through it
 * (`ExactBoolean.ts`), so both engines select by one table.
 * @internal
 */
export function keepsPiece(
    operand: 'A' | 'B', side: 'in' | 'out' | 'on', sameFacing: boolean, op: BooleanOp,
): boolean {
    if (operand === 'B') {
        if (side === 'on') return false;
        return op === 'union' ? side === 'out' : side === 'in';
    }
    switch (op) {
        case 'union': return side === 'out' || (side === 'on' && sameFacing);
        case 'intersection': return side === 'in' || (side === 'on' && sameFacing);
        case 'difference': return side === 'out' || (side === 'on' && !sameFacing);
    }
}

/**
 * Reverse a polygon's orientation: reverse the vertex winding and
 * negate the stored normal. Used by difference to turn B's
 * interior-of-A boundary into the inward-facing cavity wall of A − B.
 *
 * `sourceFace` is preserved so Phase 6 can still recover the
 * originating parametric face of the flipped wall.
 */
function flipPolygon(polygon: BspPolygon): BspPolygon {
    return {
        vertices: [...polygon.vertices].reverse(),
        normal: polygon.normal.clone().negate(),
        sourceFace: polygon.sourceFace,
    };
}
