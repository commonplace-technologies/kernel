/**
 * ADR-036 — Coplanar-overlap resolution for Boolean recombination.
 *
 * Phase 4's simple recombination rule ({@link ./Recombine.ts}) contributes
 * a shared face exactly once — from A's side — and drops **every** B `'on'`
 * fragment. That is correct only when the two coplanar faces are *fully
 * coincident* (same plane, same 2D extent). When they merely **share a
 * plane but cover different extents** — two boxes aligned in two axes and
 * abutting in the third — Phase 3 still emits `'on'` for the whole face
 * (it cannot tell "on the actual shared face" from "on the extended
 * face-plane but outside the face"), so the simple rule over-drops the
 * non-overlapping portions and leaves holes on the shared plane (see
 * the `KNOWN LIMITATION` test in `Recombine.test.ts`).
 *
 * This module is the **additive 2D-overlap resolver** It is invoked from {@link ./Recombine.ts#recombine}
 * for the coplanar branch only; the in/out selection path is untouched and
 * `Classify.ts`'s `'on'` verdict is frozen. For each shared plane it splits
 * the coplanar A/B fragments into three regions:
 *
 *   - **A ∩ B** (genuinely coincident) → the existing same-sense /
 *     opposite-sense coincident rule (contributed once, from A, per the
 *     `onFront` orientation flag — identical to the simple rule for the
 *     fully-coincident case so the frozen tests keep passing).
 *   - **A ∖ B** and **B ∖ A** (coplanar with the other solid's face-plane
 *     but outside its face) → re-classified by the ordinary
 *     **point-in-solid** test against the opposing BSP tree
 *     ({@link ./BspTree.ts#classifyPointAgainstBspTree}) and fed through the
 *     same in/out selection the non-coplanar path uses. The residual is NOT
 *     assumed `out`: a solid that overhangs the face-plane without a face
 *     there yields `in`.
 *
 * **What this slice ships (disjoint-extent case).** The
 * headline motivating bug is the *abutting / disjoint-extent* family
 * (A = `[0,1]^3`, B = `[1,2]×[0,1]^2`): the shared face-planes carry NO
 * genuine 2D overlap (the faces are edge-adjacent, a measure-zero contact),
 * so every coplanar fragment is residual and is kept or dropped by its own
 * in/out verdict. Both faces survive; the false seam edge is dissolved
 * later by the Phase-6 coplanar merge. This resolver detects "these two
 * coplanar faces do not actually overlap in 2D" via a strict
 * triangle-triangle separating-axis test (edge-adjacent ⇒ *separated* ⇒ no
 * coincident region), which is exactly the measure-zero gate.
 *
 * **Scoped to follow-up (interior-overlap holed face).** When the overlap
 * is *interior* to a larger host face (a small box stacked on a big box's
 * top), the trimmed host must become a holed face (inner loop, H+1). The
 * fragment *selection* this resolver computes is already correct for that
 * case (the coincident center is dropped; the surrounding frame is kept),
 * but assembling it watertight additionally requires the BSP fragmentation
 * to avoid the T-junctions it currently introduces on faces far from the
 * coincidence (A's bottom/side faces get split by B's wall planes with no
 * matching split on the neighbor). That assembly gap — not the coplanar
 * selection — is what blocks the holed-face case; it is tracked as the
 * ADR-006/058 inner-loop follow-up and deliberately left to a second PR so
 * this one stays a clean, correct fix for the headline disjoint case.
 *
 * **Correctness gates .**
 *   1. *Interior overlap ⇒ holed host (H+1).* The coincident A∩B region is
 *      removed from the host's contributed area; the residual frame is what
 *      survives. This module computes that split; the inner-loop emission is
 *      the scoped follow-up (see above).
 *   2. *Seam vertices shared by construction.* This resolver never
 *      tolerance-welds new seam vertices: residual fragments are the
 *      original `'on'` polygons (their vertices already came from the shared
 *      plane-edge intersections during Phase 3), passed through unmodified.
 *      The only welding is the existing Phase-5 endpoint hash, which sees
 *      bit-identical / sub-`weldEpsilon` coordinates because both sides were
 *      cut on the same planes.
 *   3. *Measure-zero (edge-adjacent) ⇒ no coincident region.* The strict SAT
 *      overlap test reports edge-adjacent faces as separated, so both faces
 *      are kept (each by its own in/out verdict) and meet at a false edge.
 *
 * `sourceFace` is preserved on every emitted fragment (face re-tagging consumes
 * it downstream): residual fragments pass through the original polygon, and
 * the coincident pick reuses the existing-rule polygon unchanged.
 *
 * @see ./Recombine.ts
 * @see ./Classify.ts
 * @see ./BspTree.ts
 * @see ADR-036
 * @see ADR-006
 * @see ADR-058
 */

import { Vector3 } from '../math/linear';
import {
    classifyPointAgainstBspTree,
    classifyVertexAgainstPlane,
    type BspNode,
    type BspPolygon,
} from './BspTree';
import { splitPolygonAtPlane, type SplittingPlane } from './PlaneEdgeIntersect';
import type { PolygonVerdict } from './Classify';
import type { BooleanOp } from './Recombine';
import { COPLANAR_STRAY_COS_GAP, HULL_CONVEX_AREA_REL } from '../math/tolerances/other';
import { BOOLEAN_BAND_COORDINATE_REL } from '../math/tolerances/halfEdge';
import { TINY } from '../math/tolerances/basis';
import { booleanChord } from './BooleanScale';
import { DegenerateBspPlane } from '../half-edge/DegeneracyErrors';
import { PlaneProjection, insideBeyondBand, project, withinBandOnce, type DropAxis, type FragmentGrid, type P2 } from './CoplanarFragmentIndex';

/**
 * An `'on'` verdict paired with the side it came from. `'A'` means the
 * fragment is a face of mesh A classified against B's tree; `'B'` means a
 * face of mesh B classified against A's tree. The side decides which
 * opposing tree the residual region is re-classified against and which
 * selection column ("from A" vs "from B") the residual obeys.
 * @internal
 */
export interface SidedOnVerdict {
    side: 'A' | 'B';
    /** The `'on'` verdict — `polygon` is the coplanar fragment, `onFront`
     * records whether its outward normal agrees with the splitter's. */
    verdict: Extract<PolygonVerdict, { kind: 'on' }>;
}

/**
 * Resolve the coplanar (`'on'`) fragments of a Boolean into the subset that
 * belongs to the result solid, handling the partial/adjacent-coplanar case
 * the simple recombination rule over-drops.
 *
 * Non-coplanar (`'in'` / `'out'`) verdicts are NOT passed here — the caller
 * ({@link ./Recombine.ts#recombine}) keeps the frozen in/out selection for
 * those and routes only the `'on'` fragments to this resolver.
 *
 * @param onVerdicts  Every `'on'` fragment from both classification passes,
 *                    tagged with its originating side.
 * @param treeA       BSP tree of mesh A (for re-classifying B's residual).
 * @param treeB       BSP tree of mesh B (for re-classifying A's residual).
 * @param op          The Boolean operation being recombined.
 * @returns The coplanar fragments kept for the result solid, each retaining
 *          its `sourceFace` tag (flipped fragments included). Disjoint with
 *          the in/out selection the caller computes separately.
 * @internal
 */
export function resolveCoplanarOnFragments(
    onVerdicts: readonly SidedOnVerdict[],
    treeA: BspNode,
    treeB: BspNode,
    op: BooleanOp,
    all?: { A: readonly PolygonVerdict[]; B: readonly PolygonVerdict[] },
): BspPolygon[] {
    if (onVerdicts.length === 0) return [];

    // Group fragments by the plane they lie on. Opposite-facing coplanar
    // faces share a plane, so a face and its flush neighbor land in the
    // same group and can be overlap-tested.
    const groups = groupByPlane(onVerdicts, (sv) => sv.verdict.polygon);

    const kept: BspPolygon[] = [];
    for (const bucket of groups) {
        resolvePlaneGroup(bucket, treeA, treeB, op, kept, all);
    }
    return kept;
}

/**
 * Resolve one shared-plane group: partition each side's fragments into the
 * coincident region (overlaps the other side) and the residual region (does
 * not), then apply the coincident rule to the former and an in/out
 * reclassification to the latter.
 */
function resolvePlaneGroup(
    bucket: readonly SidedOnVerdict[],
    treeA: BspNode,
    treeB: BspNode,
    op: BooleanOp,
    out: BspPolygon[],
    all?: { A: readonly PolygonVerdict[]; B: readonly PolygonVerdict[] },
): void {
    const aFrags = bucket.filter((sv) => sv.side === 'A').map((sv) => sv.verdict);
    const bFrags = bucket.filter((sv) => sv.side === 'B').map((sv) => sv.verdict);

    // Pick the projection axis once per plane from any fragment's normal —
    // every fragment in the group is coplanar, so they share a dominant axis.
    const sample = (aFrags[0] ?? bFrags[0]).polygon;
    const drop = dominantAxis(sample.normal);

    // Holed host — when one side's coplanar extent is strictly interior
    // to the other's AND the coincident region dissolves (a true ring forms),
    // emit the host residual as a conformal windowpane frame so it merges to a
    // single clean bridge edge. The per-fragment clip below would instead leave
    // a pinched / collinear-overlap bridge that `splitAnnularFaces` (KEMR)
    // cannot promote, stranding the host face at H = 0. See
    // {@link tryResolveHoledHost}.
    if (tryResolveHoledHost(aFrags, bFrags, drop, op, treeA, treeB, out)) {
        return;
    }

    // Each fragment projected once, and each side's fragments (and stray
    // fragments) gridded once, so a fragment meets only those its box reaches.
    const plane = new PlaneProjection(drop);
    const sideOf = (frags: readonly OnFragment[], stray: readonly PolygonVerdict[]): Opposing => {
        const polys = frags.map((f) => f.polygon);
        return { frags, polys, grid: plane.grid(polys), stray: { frags: stray, grid: plane.grid(stray.map((f) => f.polygon)) } };
    };
    const sideB = sideOf(bFrags, all ? strayFragments(all.B, bFrags, sample.normal) : []);
    const sideA = sideOf(aFrags, all ? strayFragments(all.A, aFrags, sample.normal) : []);
    for (const aFrag of aFrags) partitionFragment(aFrag, sideB, plane, 'A', treeB, op, out);
    for (const bFrag of bFrags) partitionFragment(bFrag, sideA, plane, 'B', treeA, op, out);
}

type OnFragment = Extract<PolygonVerdict, { kind: 'on' }>;

/** One side's fragments on a plane group, gridded, and its stray fragments, gridded. */
interface Opposing {
    frags: readonly OnFragment[];
    polys: readonly BspPolygon[];
    grid: FragmentGrid;
    stray: { frags: readonly PolygonVerdict[]; grid: FragmentGrid };
}

/**
 * The other side's fragments parallel to this plane group that the group
 * does not hold: its `'in'` / `'out'` fragments, and `'on'` fragments that
 * joined another group (coplanar with its first fragment, not with this
 * group's). A face of one operand that lies, within the plane band, in a face
 * of the other can reach the other side's tree as `'on'` while the other
 * face, whose far corners leave the band, is cut and sorted `'in'` or
 * `'out'` (a long slanted wall and a short wall of the prism filling its
 * notch, the short wall's corner rounded off the long one's line). The
 * group then holds one side only, and its pieces were read as residual:
 * front of the plane, so `'out'`, whatever the other side's copy was
 * given. {@link emitUnmatched} matches them here instead.
 */
function strayFragments(
    fragments: readonly PolygonVerdict[],
    grouped: readonly Extract<PolygonVerdict, { kind: 'on' }>[],
    normal: Vector3,
): PolygonVerdict[] {
    const inGroup = new Set(grouped);
    const n = normal.clone().normalize();
    const out: PolygonVerdict[] = [];
    for (const f of fragments) {
        if (f.kind === 'on' && inGroup.has(f)) continue;
        const m = f.polygon.normal;
        const len = m.length();
        if (len === 0 || Math.abs(m.dot(n)) / len < PARALLEL_COS) continue;
        out.push(f);
    }
    return out;
}

/**
 * Cosine above which two fragment normals are parallel enough for a piece
 * of one to be tested as lying in the other's plane; the plane band test
 * on the piece's corners ({@link liesInPlaneOf}) is what decides.
 */
const PARALLEL_COS = 1 - COPLANAR_STRAY_COS_GAP;

/** Every corner of `piece` lies within the plane band of `other`'s plane. */
function liesInPlaneOf(piece: BspPolygon, other: BspPolygon): boolean {
    const anchor = other.vertices[0];
    return piece.vertices.every((v) => classifyVertexAgainstPlane(v, anchor, other.normal) === 'on');
}

/**
 * Emit a coplanar piece that overlaps no fragment of the other side's
 * plane group. What of it lies in, and overlaps, one of the other side's
 * stray fragments ({@link strayFragments}) is the same surface as that
 * fragment, so it takes its verdict from it: from an `'on'` fragment, the
 * coincident rule; from an `'in'` / `'out'` one, the verdict the same
 * perturbation gives this side. The other's fragment sits a hair to one
 * side of this face's plane; if it is inside this side's solid it lies
 * behind this face, so this face lies in front of it: outside the other
 * solid when the two face the same way, inside it when they are opposed.
 * So opposed faces take the other's verdict and same-facing ones the
 * reverse, and the pair is kept once or not at all. The rest is residual,
 * as before.
 */
function emitUnmatched(
    piece: BspPolygon,
    onFront: boolean,
    plane: PlaneProjection,
    side: 'A' | 'B',
    opposingTree: BspNode,
    op: BooleanOp,
    out: BspPolygon[],
    stray: Opposing['stray'],
): void {
    let residual: BspPolygon[] = [piece];
    // Stray fragments whose boxes miss the piece's overlap no piece of it: skipping them skips no cut.
    for (const k of stray.grid.candidates(piece)) {
        const other = stray.frags[k];
        if (residual.length === 0) break;
        const next: BspPolygon[] = [];
        for (const r of residual) {
            const cut = plane.overlap(r, other.polygon) && liesInPlaneOf(r, other.polygon)
                ? clipFragmentByExtent(r, [other.polygon], plane.drop)
                : null;
            if (cut === null) {
                next.push(r);
                continue;
            }
            if (cut.coincident !== null) {
                const c = cut.coincident;
                let kept: BspPolygon | null;
                if (other.kind === 'on') {
                    kept = selectCoincident(c, onFront, side, op);
                } else {
                    const opposed = c.normal.dot(other.polygon.normal) < 0;
                    const verdict = opposed ? other.kind : (other.kind === 'in' ? 'out' : 'in');
                    kept = selectResidual(c, verdict, side, op);
                }
                if (kept !== null) out.push(kept);
            }
            next.push(...cut.residual);
        }
        residual = next;
    }
    for (const r of residual) emitResidual(r, opposingTree, side, op, out);
}

/**
 * ADR-036 holed-host — emit a conformal **windowpane** residual when the
 * coplanar group is an interior-patch ring.
 *
 * Engages only when, on this shared plane, one side's coplanar face (the
 * *host*) strictly contains the other's (the *hole*), the coincident region
 * dissolves under the current op (so a genuine ring forms — e.g. a union
 * where B's footprint is interior to A's face), and the host's fragments are
 * **not already conformal** with the hole boundary. That last gate excludes
 * the stacked case, where B's walls already grid-split the host at the
 * hole corners — there the per-fragment path merges to a clean bridge and
 * must be left untouched.
 *
 * When it engages, it replaces the whole group's output with the four frame
 * trapezoids (host outer edge → facing hole edge). Their merge is
 * `4 faces −(3×KEF)→ 1 face −(1×KEMR)→ 1 holed face`: three radial cuts die
 * in the coplanar merge, the fourth survives as the single clean bridge
 * `splitAnnularFaces` needs (Mäntylä 1988 §4.4). Tightly gated to convex
 * quad ↔ quad (the box family); anything else returns `false` and defers to
 * the per-fragment clip.
 *
 * @returns `true` if it handled the group (caller must not also run the
 *          per-fragment clip); `false` to defer.
 */
function tryResolveHoledHost(
    aFrags: readonly Extract<PolygonVerdict, { kind: 'on' }>[],
    bFrags: readonly Extract<PolygonVerdict, { kind: 'on' }>[],
    drop: DropAxis,
    op: BooleanOp,
    treeA: BspNode,
    treeB: BspNode,
    out: BspPolygon[],
): boolean {
    if (aFrags.length === 0 || bFrags.length === 0) return false;

    // Each side's region as its convex hull, or `null` when the fragments
    // do not cover their hull: the frame is built on the hulls, so a
    // concave host (a U whose hull is a square) would have its notch
    // filled. The same gate `convexExtentHull`
    // puts on a clip extent.
    const hullA = convexExtentHull(aFrags.map((f) => f.polygon), drop);
    const hullB = convexExtentHull(bFrags.map((f) => f.polygon), drop);
    // Box family only: a convex quad host with a convex quad hole.
    if (hullA?.length !== 4 || hullB?.length !== 4) return false;

    // Determine host (strictly contains) and hole (strictly contained).
    let host: HullPoint[];
    let hole: HullPoint[];
    let hostFrags: readonly Extract<PolygonVerdict, { kind: 'on' }>[];
    let hostSide: 'A' | 'B';
    let hostOpposingTree: BspNode;
    if (hullStrictlyInside(hullB, hullA)) {
        host = hullA; hole = hullB; hostFrags = aFrags; hostSide = 'A'; hostOpposingTree = treeB;
    } else if (hullStrictlyInside(hullA, hullB)) {
        host = hullB; hole = hullA; hostFrags = bFrags; hostSide = 'B'; hostOpposingTree = treeA;
    } else {
        return false; // not an interior patch
    }

    const hostNormal = hostFrags[0].polygon.normal;
    const hostOnFront = hostFrags[0].onFront;
    const sourceFace = hostFrags[0].polygon.sourceFace;

    // Only when the coincident region (the hole) DISSOLVES does a ring form.
    // If the op keeps it (e.g. difference of a far-side B), the host face stays
    // whole — the per-fragment clip already produces that correctly.
    const holePoly: BspPolygon = { vertices: hole.map((h) => h.p3.clone()), normal: hostNormal, sourceFace };
    if (selectCoincident(holePoly, hostOnFront, hostSide, op) !== null) return false;

    // Conformality gate: if the host fragments already carry the hole's
    // corners as vertices, they are grid-split at the hole boundary (the
    // stacked case) and the per-fragment path merges cleanly — defer.
    if (hostFragmentsConformalWithHole(hostFrags, hole, drop)) return false;

    // Emit the four frame trapezoids as residual.
    const traps = windowpaneFrame(host, hole, hostNormal, sourceFace);
    if (traps === null) return false; // degenerate correspondence — defer
    for (const trap of traps) {
        const inferred = classifyResidual(trap, hostOpposingTree);
        const kept = selectResidual(trap, inferred, hostSide, op);
        if (kept !== null) out.push(kept);
    }
    return true;
}

/**
 * Partition one fragment against the opposing side's coplanar fragments and
 * emit the kept pieces.
 *
 * Three cases:
 *
 *   1. *No 2D overlap with any opposing fragment* (the disjoint-extent /
 *      edge-adjacent family). The whole fragment is residual — kept-or-
 *      dropped by its own in/out verdict against the opposing solid.
 *
 *   2. *Genuine overlap, convex opposing extent* (the box family).
 *      Clip the fragment into its coincident sub-region (∩ the opposing
 *      extent) and its residual sub-region(s) (∖ the extent) via
 *      {@link clipFragmentByExtent}, then apply the coincident rule to the
 *      former and the in/out residual rule to each of the latter. This is
 *      what makes the *partial*-overlap case watertight: a single
 *      whole-face `'on'` fragment that straddles the opposing face's edge
 *      no longer drops in its entirety — only its truly-coincident part
 *      obeys the coincident rule; the overhang is reclassified and kept.
 *
 *   3. *Genuine overlap, non-convex opposing extent* (≥2 opposing faces
 *      unioning to an L/U on the shared plane — out of the scope).
 *      `clipFragmentByExtent` returns `null`; we fall back to the atomic
 *      coincident pick (earlier behavior — correct for fully-coincident,
 *      and no worse than before for the unsupported non-convex case).
 */
function partitionFragment(
    frag: OnFragment,
    opposing: Opposing,
    plane: PlaneProjection,
    side: 'A' | 'B',
    opposingTree: BspNode,
    op: BooleanOp,
    out: BspPolygon[],
): void {
    const drop = plane.drop;
    const unmatched = (piece: BspPolygon) =>
        emitUnmatched(piece, frag.onFront, plane, side, opposingTree, op, out, opposing.stray);
    // The opposing fragments whose boxes reach this one's, in order; the rest overlap no piece of it.
    const near = opposing.grid.candidates(frag.polygon).map((k) => opposing.frags[k]);
    const overlapsOpposing = near.some((other) => plane.overlap(frag.polygon, other.polygon));

    if (!overlapsOpposing) {
        // Case 1 — residual region (A∖B or B∖A): re-classify by point-in-
        // solid against the opposing tree and apply the ordinary in/out
        // selection. The residual is NOT assumed `out`.
        unmatched(frag.polygon);
        return;
    }

    // Cases 2 / 3 — genuine overlap. Clip the fragment against the opposing
    // coplanar extent.
    const clip = clipFragmentByExtent(frag.polygon, opposing.polys, drop);

    if (clip === null) {
        // Case 3 — the opposing extent is not one convex region (a cap with
        // a notch in it, a face with a hole). Its fragments are each convex,
        // so the fragment is clipped by them ONE AT A TIME: what falls
        // inside a fragment is coincident with it, what is left after all
        // of them is residual. (Before ADR-026 §G slice 4 this case took the
        // whole fragment by the coincident rule, which drops the part of it
        // that overlaps nothing.)
        let residual: BspPolygon[] = [frag.polygon];
        const coincident: BspPolygon[] = [];
        for (const other of near) {
            const next: BspPolygon[] = [];
            for (const piece of residual) {
                const cut = plane.overlap(piece, other.polygon)
                    ? clipFragmentByExtent(piece, [other.polygon], drop)
                    : null;
                if (cut === null) {
                    next.push(piece);
                    continue;
                }
                if (cut.coincident !== null) coincident.push(cut.coincident);
                next.push(...cut.residual);
            }
            residual = next;
        }
        for (const piece of coincident) {
            const kept = selectCoincident(piece, frag.onFront, side, op);
            if (kept !== null) out.push(kept);
        }
        for (const piece of residual) unmatched(piece);
        return;
    }

    // Case 2 — coincident piece obeys the coincident rule (kept once, from A);
    // each residual piece is reclassified in/out independently. The clipped
    // pieces inherit the fragment's normal + `sourceFace`, so `onFront` (used
    // by the coincident rule) and downstream re-tagging are preserved.
    if (clip.coincident !== null) {
        const keptCoincident = selectCoincident(
            clip.coincident,
            frag.onFront,
            side,
            op,
        );
        if (keptCoincident !== null) out.push(keptCoincident);
    }
    for (const piece of clip.residual) unmatched(piece);
}

/**
 * Classify a residual piece against the opposing solid and emit what the
 * operation keeps of it.
 *
 * A residual piece is whatever arrived at the tree node whose plane it lies
 * in: it was clipped by the nodes ABOVE that node and by nothing below it.
 * When the opposing solid's boundary crosses the piece further down — a
 * cutter wall flush with one face of a solid and running out through
 * another, far from that face — one in/out answer for the whole piece is
 * wrong for part of it, and which part depends on the tree's splitter
 * order. So the piece is clipped by the rest of the tree
 * ({@link classifyResidualPieces}); a piece that comes back all `in` or all
 * `out` is emitted whole, exactly as before.
 */
function emitResidual(
    polygon: BspPolygon,
    opposingTree: BspNode,
    side: 'A' | 'B',
    op: BooleanOp,
    out: BspPolygon[],
): void {
    const pieces: ResidualPiece[] = [];
    classifyResidualPieces(polygon, opposingTree, pieces);
    const first = pieces[0]?.verdict;
    if (first === undefined || pieces.every((x) => x.verdict === first)) {
        // Uniform (or nothing survived the split): the whole piece, by the
        // centroid test this module has always used.
        const inferred = first ?? classifyResidual(polygon, opposingTree);
        const kept = selectResidual(polygon, inferred, side, op);
        if (kept !== null) out.push(kept);
        return;
    }
    for (const piece of pieces) {
        const kept = selectResidual(piece.polygon, piece.verdict, side, op);
        if (kept !== null) out.push(kept);
    }
}

interface ResidualPiece {
    polygon: BspPolygon;
    verdict: 'in' | 'out';
}

/**
 * Clip a residual coplanar piece by the opposing tree, the polygon form of
 * {@link ./BspTree.ts#classifyPointAgainstBspTree}'s rule for a point on a
 * splitting plane but off its faces: at a node the piece is coplanar with,
 * descend to the FRONT child (a `null` front child is exterior). By the
 * residual precondition the piece overlaps no on-plane face of the opposing
 * solid, so the solid is the same on both sides of the plane across it and
 * the front side's answer is the answer.
 */
function classifyResidualPieces(polygon: BspPolygon, node: BspNode, out: ResidualPiece[]): void {
    // A work list, not recursion (a convex operand's tree is a chain as
    // deep as its soup is long); a stack, the front piece popped first,
    // so the pieces come out in the recursive descent's order.
    const work: Array<{ polygon: BspPolygon; node: BspNode | null; verdict: 'in' | 'out' }> = [{ polygon, node, verdict: 'out' }];
    const descend = (p: BspPolygon, n: BspNode | null, leaf: 'in' | 'out') => work.push({ polygon: p, node: n, verdict: leaf });
    while (work.length > 0) {
        const item = work.pop()!;
        const at = item.node;
        if (at === null) { out.push({ polygon: item.polygon, verdict: item.verdict }); continue; }
        const plane = at.plane;
        if (plane === null) {
            const next = at.front ?? at.back;
            descend(item.polygon, next, 'out');
            continue;
        }
        let front = false;
        let back = false;
        for (const v of item.polygon.vertices) {
            const side = classifyVertexAgainstPlane(v, plane.anchor, plane.normal);
            if (side === 'front') front = true;
            else if (side === 'back') back = true;
        }
        if (front && back) {
            const split = splitPolygonAtPlane(item.polygon, { anchor: plane.anchor, normal: plane.normal });
            if (split.back.vertices.length >= 3) descend(split.back, at.back, 'in');
            if (split.front.vertices.length >= 3) descend(split.front, at.front, 'out');
            continue;
        }
        if (back) { descend(item.polygon, at.back, 'in'); continue; }
        // In front of the plane, or lying in it (off its faces): the front side.
        descend(item.polygon, at.front, 'out');
    }
}

/**
 * Clip an on-fragment against the opposing coplanar **extent** (the union of
 * the opposing side's coplanar fragments on this shared plane), splitting it
 * into its coincident piece (∩ extent) and residual pieces (∖ extent).
 *
 * **Supported when the opposing extent is a single convex region** — the box
 * family, where the opposing face is a convex quad tiled by triangles. The
 * extent's convex hull then equals the extent, and clipping the fragment by
 * the hull's inward edge-planes (via {@link splitPolygonAtPlane}, the BSP's
 * own predicate-consistent split) yields convex coincident + residual pieces
 * with no 2D polygon-Boolean library and no re-triangulation of a non-convex
 * difference. Returns `null` when the opposing extent is NOT its own hull
 * (non-convex / holed — out of scope), so the caller can fall back.
 *
 * The decomposition: maintain the running interior piece; each inward
 * bounding plane peels off the part *exterior* to it (which is therefore
 * outside the convex hull = residual) and keeps the interior part. What
 * survives every plane is the coincident piece. All pieces are convex
 * (a convex polygon clipped by a half-plane stays convex).
 */
function clipFragmentByExtent(
    frag: BspPolygon,
    opposing: readonly BspPolygon[],
    drop: DropAxis,
): { coincident: BspPolygon | null; residual: BspPolygon[] } | null {
    let hull = extentHulls.get(opposing);
    if (hull === undefined) {
        hull = convexExtentHull(opposing, drop);
        extentHulls.set(opposing, hull);
    }
    if (hull === null) return null;

    // Inward-oriented bounding planes from the hull edges (perpendicular to
    // the shared plane, normal pointing toward the hull interior).
    const centroid3 = new Vector3();
    for (const h of hull) centroid3.add(h.p3);
    centroid3.multiplyScalar(1 / hull.length);

    const planes: SplittingPlane[] = [];
    for (let i = 0; i < hull.length; i++) {
        const a3 = hull[i].p3;
        const b3 = hull[(i + 1) % hull.length].p3;
        const edge = new Vector3().subVectors(b3, a3);
        const normal = new Vector3().crossVectors(frag.normal, edge); // ⊥ edge, in-plane
        if (normal.lengthSq() < areaEps()) continue; // degenerate hull edge
        normal.normalize();
        // Orient inward: hull interior on the +normal side.
        if (normal.dot(new Vector3().subVectors(centroid3, a3)) < 0) normal.negate();
        planes.push({ anchor: a3.clone(), normal });
    }
    if (planes.length < 3) return null;

    let inside: BspPolygon | null = frag;
    const residual: BspPolygon[] = [];
    for (const plane of planes) {
        if (inside === null) break;
        const sides = inside.vertices.map((v) =>
            classifyVertexAgainstPlane(v, plane.anchor, plane.normal),
        );
        const hasFront = sides.some((s) => s === 'front'); // interior side
        const hasBack = sides.some((s) => s === 'back'); // exterior side
        if (!hasBack) continue; // entirely interior to this plane — nothing to peel
        if (!hasFront) {
            // Entirely exterior to this plane ⇒ entirely outside the hull.
            residual.push(inside);
            inside = null;
            break;
        }
        const { front, back } = splitPolygonAtPlane(inside, plane);
        if (fragmentArea2D(back, drop) > areaEps()) residual.push(back);
        inside = fragmentArea2D(front, drop) > areaEps() ? front : null;
    }

    return { coincident: inside, residual };
}

/** Each opposing extent's hull, built once however many fragments it clips (a group's list is built once). */
const extentHulls = new WeakMap<readonly BspPolygon[], HullPoint[] | null>();

/**
 * The convex hull of an opposing extent, or `null` when the extent is not
 * one convex region. The 3D position rides along with each hull point so
 * the bounding planes are derived in 3D (no projection round-trip).
 */
function convexExtentHull(opposing: readonly BspPolygon[], drop: DropAxis): HullPoint[] | null {
    const pts: HullPoint[] = [];
    for (const o of opposing) {
        for (const v of o.vertices) pts.push({ p2: project(v, drop), p3: v });
    }
    const hull = convexHull(pts);
    if (hull.length < 3) return null; // degenerate (collinear) extent

    // Convexity gate: the clip-by-hull is correct only when the opposing
    // region EQUALS its convex hull. If the opposing fragments cover less
    // area than the hull, the region is non-convex or holed — bail rather
    // than over-clip (which would drop residual that should be kept).
    const hullArea = polygonArea2D(hull.map((h) => h.p2));
    const fragsArea = opposing.reduce((s, o) => s + fragmentArea2D(o, drop), 0);
    if (hullArea <= areaEps()) return null;
    if (Math.abs(hullArea - fragsArea) > HULL_CONVEX_REL_TOL * hullArea) {
        return null; // opposing extent is non-convex / holed — unsupported
    }
    return hull;
}

/**
 * The coincident-region selection — the existing Thibault-Naylor rule.
 *
 * A shared face is contributed once, from A's side, by `onFront`:
 *   - union / intersection keep A's same-oriented copy (`onFront === true`);
 *   - difference keeps A's opposed copy (`onFront === false`);
 *   - B's coincident copy is always dropped (handled from A).
 *
 * Identical to {@link ./Recombine.ts}'s coplanar branch — kept in lock-step
 * so the fully-coincident path is unchanged when routed through the resolver.
 */
function selectCoincident(
    polygon: BspPolygon,
    onFront: boolean,
    side: 'A' | 'B',
    op: BooleanOp,
): BspPolygon | null {
    if (side === 'B') return null; // coincident faces contributed from A only
    switch (op) {
        case 'union':
        case 'intersection':
            return onFront ? polygon : null;
        case 'difference':
            return onFront ? null : polygon;
    }
}

/**
 * The residual-region selection — the ordinary in/out rule applied to a
 * fragment that is coplanar with the *other* solid's face-plane but lies
 * outside its face, so it behaves as if it had classified `in` / `out`.
 *
 * This mirrors `selectFromA` / `selectFromB` in {@link ./Recombine.ts} for
 * the `'in'` / `'out'` cases (the `'on'` cases there do not apply — this
 * fragment's coincident portion, if any, was already handled separately):
 *
 * | Op           | From A         | From B                 |
 * |--------------|----------------|------------------------|
 * | union        | keep if `out`  | keep if `out`          |
 * | intersection | keep if `in`   | keep if `in`           |
 * | difference   | keep if `out`  | keep if `in`, flipped  |
 */
function selectResidual(
    polygon: BspPolygon,
    inferred: 'in' | 'out',
    side: 'A' | 'B',
    op: BooleanOp,
): BspPolygon | null {
    if (side === 'A') {
        switch (op) {
            case 'union':
                return inferred === 'out' ? polygon : null;
            case 'intersection':
                return inferred === 'in' ? polygon : null;
            case 'difference':
                return inferred === 'out' ? polygon : null;
        }
    }
    // side === 'B'
    switch (op) {
        case 'union':
            return inferred === 'out' ? polygon : null;
        case 'intersection':
            return inferred === 'in' ? polygon : null;
        case 'difference':
            return inferred === 'in' ? flipPolygon(polygon) : null;
    }
}

/**
 * Re-classify a residual coplanar fragment as `in` / `out` of the opposing
 * solid via the point-in-solid test at the fragment's centroid.
 *
 * The centroid of a coplanar residual fragment lies on the opposing solid's
 * face-plane but, by construction (no 2D overlap with any opposing face),
 * outside every on-plane face there — so
 * {@link ./BspTree.ts#classifyPointAgainstBspTree} returns `'in'` or `'out'`
 * (never `'on'`: an `'on'` requires the point to fall inside an on-plane
 * polygon, which the no-overlap precondition rules out). The defensive
 * `'on'` → `'out'` fold keeps the function total without affecting the
 * supported family.
 */
function classifyResidual(polygon: BspPolygon, opposingTree: BspNode): 'in' | 'out' {
    const c = centroid(polygon.vertices);
    const verdict = classifyPointAgainstBspTree(c, opposingTree);
    return verdict === 'in' ? 'in' : 'out';
}

// ─── Geometry helpers ───────────────────────────────────────────────────

/**
 * Choose the coordinate to drop when projecting a planar polygon to 2D:
 * the axis the normal points most strongly along (so the projection
 * preserves area and never degenerates).
 */
function dominantAxis(normal: Vector3): DropAxis {
    const ax = Math.abs(normal.x);
    const ay = Math.abs(normal.y);
    const az = Math.abs(normal.z);
    if (ax >= ay && ax >= az) return 'x';
    if (ay >= ax && ay >= az) return 'y';
    return 'z';
}

/**
 * Areas at or below this (in the shared plane's 2D projection) are treated
 * as zero — a clipped sliver of this size carries no boundary worth keeping
 * (and any that slips through is folded away by the coplanar-merge sliver
 * pass). Tied to the Boolean pipeline's single chord tolerance so a
 * piece narrower than the weld grid in any direction rounds out.
 */
const areaEps = (): number => booleanChord() ** 2;

/**
 * Relative slack on the convexity gate in {@link clipFragmentByExtent}: the
 * opposing extent counts as "its own convex hull" only when its fragments
 * cover all but this fraction of the hull area. A non-convex / holed extent
 * leaves a larger deficit and is rejected (clip falls back to atomic).
 */
const HULL_CONVEX_REL_TOL = HULL_CONVEX_AREA_REL;

/** A hull vertex: its 2D projection plus the 3D position it came from. */
interface HullPoint {
    p2: P2;
    p3: Vector3;
}

/** Centroid of a vertex list (uniform vertex weighting — adequate for the
 * point-in-solid probe, which only needs a point strictly interior to the
 * fragment for a convex tessellated triangle). */
function centroid(vertices: readonly Vector3[]): Vector3 {
    const c = new Vector3();
    for (const v of vertices) c.add(v);
    return c.multiplyScalar(1 / vertices.length);
}

/** |signed shoelace area| of a 2D polygon (winding-agnostic). */
function polygonArea2D(poly: readonly P2[]): number {
    let a = 0;
    for (let i = 0; i < poly.length; i++) {
        const p = poly[i];
        const q = poly[(i + 1) % poly.length];
        a += p.x * q.y - q.x * p.y;
    }
    return Math.abs(a) / 2;
}

/** 2D projected area of a fragment (its outer loop), used by the clip. */
function fragmentArea2D(frag: BspPolygon, drop: DropAxis): number {
    return polygonArea2D(frag.vertices.map((v) => project(v, drop)));
}

/**
 * Convex hull (CCW, strict — no collinear interior points) of a set of
 * 2D-projected points, carrying each hull vertex's 3D position. Andrew's
 * monotone-chain ({@link https://en.wikipedia.org/wiki/Convex_hull_algorithms}):
 * sort by `(x, y)`, sweep a lower and an upper chain, popping any vertex that
 * would not make a strict left turn (exact `orient2d`). `O(n log n)`;
 * robust to input order. Copies of one point, within the coordinates'
 * rounding of each other (ADR-133 D6), are merged by distance; distinct
 * points nearer than the band stay (a model's own sub-band edge is real), so
 * a rectangle yields its four corners — the bounding-edge set the clip needs.
 */
function convexHull(points: readonly HullPoint[]): HullPoint[] {
    let reach = 0;
    for (const pt of points) reach = Math.max(reach, Math.abs(pt.p2.x), Math.abs(pt.p2.y));
    const uniq = withinBandOnce(points, Math.max(BOOLEAN_BAND_COORDINATE_REL * reach, TINY));
    if (uniq.length < 3) return uniq;

    uniq.sort((a, b) => a.p2.x - b.p2.x || a.p2.y - b.p2.y);
    // Only a strict left turn keeps the middle point; collinear points drop.
    const pops = (o: P2, a: P2, b: P2): boolean => !insideBeyondBand(o, b, a, -1, 0);

    const lower: HullPoint[] = [];
    for (const p of uniq) {
        while (lower.length >= 2 && pops(lower[lower.length - 2].p2, lower[lower.length - 1].p2, p.p2)) lower.pop();
        lower.push(p);
    }
    const upper: HullPoint[] = [];
    for (let i = uniq.length - 1; i >= 0; i--) {
        const p = uniq[i];
        while (upper.length >= 2 && pops(upper[upper.length - 2].p2, upper[upper.length - 1].p2, p.p2)) upper.pop();
        upper.push(p);
    }
    // Drop each chain's last point (it's the other chain's first).
    lower.pop();
    upper.pop();
    return lower.concat(upper);
}

/** Newell normal (un-normalized) of a 3D polygon's vertex loop. */
function newellNormal(verts: readonly Vector3[]): Vector3 {
    const n = new Vector3();
    for (let i = 0; i < verts.length; i++) {
        const c = verts[i];
        const d = verts[(i + 1) % verts.length];
        n.x += (c.y - d.y) * (c.z + d.z);
        n.y += (c.z - d.z) * (c.x + d.x);
        n.z += (c.x - d.x) * (c.y + d.y);
    }
    return n;
}

/** Is `p` strictly inside the convex polygon `poly` (winding-agnostic, with a
 *  `booleanTessellationChord` boundary margin)? A point within tolerance of any
 *  edge, or on the far side of one, is not strictly inside. */
function pointStrictlyInsideConvex(p: P2, poly: readonly HullPoint[]): boolean {
    const tol = booleanChord();
    let sign = 0;
    for (let i = 0; i < poly.length; i++) {
        const a = poly[i].p2;
        const b = poly[(i + 1) % poly.length].p2;
        const cr = (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
        const len = Math.hypot(b.x - a.x, b.y - a.y) || 1; // eslint-disable-line no-restricted-syntax -- file at its size entry; hypot2/hypot3 once it is split
        const dist = cr / len; // signed perpendicular distance to the edge line
        if (Math.abs(dist) <= tol) return false; // on the boundary
        const s = dist > 0 ? 1 : -1;
        if (sign === 0) sign = s;
        else if (s !== sign) return false; // outside (opposite side of an edge)
    }
    return true;
}

/** Every vertex of convex `inner` strictly inside convex `outer`. */
function hullStrictlyInside(inner: readonly HullPoint[], outer: readonly HullPoint[]): boolean {
    return inner.every((pt) => pointStrictlyInsideConvex(pt.p2, outer));
}

/**
 * Are the host fragments already conformal with the hole boundary — i.e. do
 * they carry all of the hole's corner vertices? When true the host was
 * grid-split at the hole (the stacked case): its per-fragment clip + merge
 * already yields a clean bridge, so the windowpane must defer.
 */
function hostFragmentsConformalWithHole(
    hostFrags: readonly Extract<PolygonVerdict, { kind: 'on' }>[],
    hole: readonly HullPoint[],
    drop: DropAxis,
): boolean {
    // A hole corner is carried when a host vertex lies within the band of
    // it (by distance, not by a key of rounded coordinates).
    const band2 = booleanChord() ** 2;
    const hostPts = hostFrags.flatMap((f) => f.polygon.vertices.map((v) => project(v, drop)));
    return hole.every((h) => hostPts.some((p) => (p.x - h.p2.x) ** 2 + (p.y - h.p2.y) ** 2 <= band2));
}

/**
 * The four frame trapezoids of a host quad with an interior hole quad: each
 * pairs a host edge with the facing hole edge. The hole is rotated to the
 * corner correspondence that minimizes total corner distance (robust to the
 * two hulls starting at different vertices, e.g. a rotated nested quad). Each
 * trapezoid is wound to agree with `normal` and carries the host `sourceFace`.
 * Returns `null` if either is not a quad.
 */
function windowpaneFrame(
    host: readonly HullPoint[],
    hole: readonly HullPoint[],
    normal: Vector3,
    sourceFace: BspPolygon['sourceFace'],
): BspPolygon[] | null {
    if (host.length !== 4 || hole.length !== 4) return null;

    let bestOff = 0;
    let bestCost = Infinity;
    for (let off = 0; off < 4; off++) {
        let cost = 0;
        for (let i = 0; i < 4; i++) {
            cost += host[i].p3.distanceToSquared(hole[(i + off) % 4].p3);
        }
        if (cost < bestCost) {
            bestCost = cost;
            bestOff = off;
        }
    }

    const traps: BspPolygon[] = [];
    for (let i = 0; i < 4; i++) {
        const o0 = host[i].p3;
        const o1 = host[(i + 1) % 4].p3;
        const i1 = hole[(i + 1 + bestOff) % 4].p3;
        const i0 = hole[(i + bestOff) % 4].p3;
        const verts = [o0.clone(), o1.clone(), i1.clone(), i0.clone()];
        if (newellNormal(verts).dot(normal) < 0) verts.reverse();
        traps.push({ vertices: verts, normal: normal.clone(), sourceFace });
    }
    return traps;
}

/**
 * Do two fragments lie on one plane? Each one's corners lie within the
 * Boolean's band of the other's plane: `classifyVertexAgainstPlane`, the
 * test the BSP put them `'on'` its splitter by (ADR-133's band, the exact
 * sign of `(p − anchor) · n` where the band is narrower than the dot
 * product's rounding). Both ways round, so a sliver lying across a plane
 * at an angle does not join it, and either normal's sense will do.
 */
function coplanarInBand(p: BspPolygon, q: BspPolygon): boolean {
    const onPlaneOf = (a: BspPolygon, b: BspPolygon): boolean => {
        const anchor = b.vertices[0];
        return a.vertices.every((v) => classifyVertexAgainstPlane(v, anchor, b.normal) === 'on');
    };
    return onPlaneOf(p, q) && onPlaneOf(q, p);
}

/**
 * Items grouped by the plane their fragments lie on, opposite-facing ones
 * included, in the order each group is first met: an item joins the first
 * group whose first fragment is coplanar with its own within the band
 * ({@link coplanarInBand}), else starts a group.
 * This was a string of the unit normal rounded to 1e-6 and the
 * offset rounded to the band, which put two copies of one face, a hair
 * apart, in two groups whenever the offset fell either side of a rounding
 * boundary; neither copy then saw the other. A zero normal throws.
 * @internal Exported for the sentinel regression.
 */
export function groupByPlane<T>(items: readonly T[], polygonOf: (item: T) => BspPolygon): T[][] {
    const groups: { first: BspPolygon; members: T[] }[] = [];
    for (const item of items) {
        const p = polygonOf(item);
        const n = p.normal;
        if (!(Math.hypot(n.x, n.y, n.z) > 0)) throw new DegenerateBspPlane('CoplanarResolve.groupByPlane'); // eslint-disable-line no-restricted-syntax -- file at its size entry; hypot2/hypot3 once it is split
        const g = groups.find((c) => coplanarInBand(p, c.first));
        if (g) g.members.push(item);
        else groups.push({ first: p, members: [item] });
    }
    return groups.map((g) => g.members);
}

/**
 * Reverse a polygon's orientation (winding + normal). Mirrors
 * {@link ./Recombine.ts}'s `flipPolygon` — difference flips a B residual
 * that classified `in` so the carved-cavity wall faces inward. `sourceFace`
 * is preserved for downstream re-tagging.
 */
function flipPolygon(polygon: BspPolygon): BspPolygon {
    return {
        vertices: [...polygon.vertices].reverse(),
        normal: polygon.normal.clone().negate(),
        sourceFace: polygon.sourceFace,
    };
}
