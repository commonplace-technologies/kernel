/**
 * The inverse of a ruled face's bilinear parameterization (split out of
 * `PointLocation.ts` without change): {@link projectPointToRuledUV} and
 * {@link invertRuledBilinear} (a coarse sweep in `u`, then golden-section
 * search; the G2 monogon flip resolution), and the curve-dispatching rail
 * sampler they read. None reads mesh state beyond its arguments.
 */
import { Vector3 } from '../math/linear';
import { isArc } from './EdgeCurve';
import { pointOnEllipse } from '../math/EllipseMath';
import { pointOnArc } from '../math/ArcMath';
import { sampleHalfEdgeAtParameters, selfLoopArcForward } from './EdgeTessellation';
import { type RuledFaceSurface } from './FaceSurface';
import { closedArcRailsSameSense } from './ClosedRailSense';
import type { HalfEdge, Face } from './HalfEdgeMesh';
import { ZERO_LENGTH_REL } from '../math/tolerances/halfEdge';
import { editLane } from './EditLane';
import { isByValueSurfaceBorne } from './CurveCarrier';

/**
 * Public ADR-026 Phase 2(a-curved) — project a world-space point
 * onto a ruled (or developable-bezier) face's `(u, v)` parameter
 * space, returning the parameter pair that minimizes the residual
 * distance to the patch.
 *
 * Thin wrapper over {@link invertRuledBilinear} so the
 * sub-region bump path (`SubRegionExtrude.extrudeFaceSubRegionBump`)
 * can locate each inscribed-loop vertex's host `(u, v)` and ask
 * `RuledSurface.normalAt` for the true surface normal there.
 * Centralizing the monogon self-loop flip resolution (the G2
 * `useFlippedB` xy-distance heuristic) in this one place — rather
 * than re-deriving it in the bump module — keeps the parameter
 * convention single-sourced.
 *
 * @param point - The world-space query point (expected to lie on or
 *        near the face's surface — typically an inner-loop vertex).
 * @param face - A face whose `surface` exposes a `(railA, railB)`
 *        rail pair (`kind: 'ruled'` or `'developable-bezier'`). The
 *        rail pair is read directly; the bilinear blend
 *        `S(u, v) = (1 − v)·A(u) + v·B(1 − u)` is the same for both
 *        kinds (only the rail curve TYPE differs, which the rail
 *        samplers already dispatch on).
 * @returns `{ u, v, distSq }` — the best parameter pair (with `v`
 *        clamped to `[0, 1]`; `u` unclamped) and the squared residual
 *        distance — or `null` when the face is not ruled-with-rails
 *        or the inverse cannot be computed (every sampled ruling
 *        degenerate).
 * @internal
 */
export function projectPointToRuledUV(
    point: Vector3,
    face: Face,
): { u: number; v: number; distSq: number } | null {
    const s = face.surface;
    if (s.kind !== 'ruled' && s.kind !== 'developable-bezier') return null;
    // The inversion only reads `railA` / `railB`; both ruled and
    // developable-bezier expose them with identical semantics.
    return invertRuledBilinear(
        point,
        { kind: 'ruled', railA: s.railA, railB: s.railB },
    );
}

/**
 * Invert the bilinear ruled parameterization
 * `S(u, v) = (1 − v)·A(u) + v·B(u)` at a world-space point.
 *
 * Coarse-samples `u`, picks the closest ruling, then refines with
 * golden-section search. Returns the `(u, v)` achieving the minimum
 * residual distance to the patch, with `v` clamped to `[0, 1]`.
 * `u` is not clamped — callers that care about strict patch
 * containment check `u ∈ [0, 1]` themselves.
 *
 * Rail B is parameterized `1 − u` to match the ADR-002 CCW
 * convention (`u=0 → u=1` on A, `u=1 → u=0` on B).
 *
 * Used by {@link pointInRuledFaceTriState} to project both the query point
 * and every inner-loop vertex into the face's UV space, and by the
 * public {@link projectPointToRuledUV} wrapper for the ADR-026
 * curved-host bump path. Returns `null` when the inverse cannot be
 * computed (e.g., every sampled ruling is degenerate) so the caller
 * can degrade gracefully.
 * @internal
 */
export function invertRuledBilinear(
    point: Vector3,
    surface: RuledFaceSurface,
): { u: number; v: number; distSq: number } | null {
    // G2 — monogon arc-boundary handling. For a monogon-cylinder
    // side face, both rails are self-loops with origin === dest.
    // `sampleHalfEdgeAtParameter`'s parameter-direction heuristic
    // (which compares `pointOnArc(arc, 0)` to origin vs dest) can't
    // distinguish the original arc half-edge from its twin in this
    // case, so both halves sample in the same arc-natural direction.
    // The bilinear convention `S(u, v) = (1-v)·A(u) + v·B(1-u)`
    // then puts A and B at OPPOSITE arc angles, producing rulings
    // that wrap diagonally across the cylinder instead of vertical
    // chords.
    //
    // Detection + fix: when both rails are self-loops, sample at
    // u=0.25 with each pairing (`B(1-u)` and `B(u)`) and pick the
    // one whose rails have the SMALLER 3D distance — corresponding
    // to the matching-angle pairing (vertical chord pattern on a
    // cylinder). The chosen `flipB` then drives the whole coarse-
    // sweep + golden-section refinement below. Only one pairing
    // is searched, not both. (Per review —
    // comment updated to match this xy-heuristic, not the
    // earlier "try both, keep smaller" sketch.)
    const railAIsSelfLoop = surface.railA.twin?.vertex === surface.railA.vertex;
    const railBIsSelfLoop = surface.railB.twin?.vertex === surface.railB.vertex;
    // ADR-026 4c-7 — trim rails (an Offset bump's wall) walk opposite
    // senses by the §4c.4.1 side rule: the default pairing is exact.
    const ambiguous = railAIsSelfLoop && railBIsSelfLoop
        && surface.railA.curve.type !== 'surface-trim' && surface.railB.curve.type !== 'surface-trim';

    // Residual of projecting `point` onto the ruling at `u`, along
    // with the clamped `v` that achieves it. Returns `null` if the
    // ruling at `u` is degenerate or a rail sample is missing.
    // `flipB` controls the rail-B parameter (`1-u` vs `u`) — used
    // when the ambiguous monogon case requires trying both.
    const residualAt = (u: number, flipB: boolean): { distSq: number; v: number } | null => {
        const pA = sampleHalfEdgeAtParameter(surface.railA, u);
        const pB = sampleHalfEdgeAtParameter(surface.railB, flipB ? 1 - u : u);
        if (!pA || !pB) return null;
        const dir = new Vector3().subVectors(pB, pA);
        const len2 = dir.lengthSq();
        // Zero sentinel relative to the rails' magnitude — guards the
        // division (a ruling of no length at an apex).
        const zero = ZERO_LENGTH_REL * Math.max(
            Math.abs(pA.x), Math.abs(pA.y), Math.abs(pA.z),
            Math.abs(pB.x), Math.abs(pB.y), Math.abs(pB.z),
        );
        if (len2 <= zero * zero) return null;
        const v = new Vector3().subVectors(point, pA).dot(dir) / len2;
        const vClamped = Math.max(0, Math.min(1, v));
        const projected = pA.clone().addScaledVector(dir, vClamped);
        return { distSq: point.distanceToSquared(projected), v: vClamped };
    };
    // Pre-determine which `flipB` to use. The default (true) matches
    // the existing CCW boundary convention for non-monogon rails.
    // In the ambiguous monogon case, both conventions produce
    // valid bilinear surfaces (the flipped one wraps diagonally
    // across the cylinder; the un-flipped one matches angles).
    // We pick the convention that produces a more axis-aligned
    // ruling pattern — for a cylinder, the un-flipped case
    // gives vertical (axis-parallel) rulings; the flipped case
    // gives diagonal rulings whose xy-spread equals the cylinder
    // diameter. The diagonal pattern is what the existing CCW
    // convention assumes for non-monogon rails (where it's
    // correct), but for self-loops it's geometrically wrong.
    //
    // Test: at u=0.25, the matching-angle pairing has the SHORTER
    // ruling. ADR-026 4c-S: measured in full 3D. It used to be the xy
    // distance, which is only right for a Z-up axis: on a tilted
    // cylinder the axis has an xy component, the ruling's xy length is
    // `h·|axis_xy|`, and the diagonal pairing's xy chord
    // `2R·e + h·axis` can be SHORTER in xy for some seam placements —
    // so the heuristic picked the twisted pairing. In 3D the matching
    // pairing is `h` (a frustum: the slant) against `√(4R² + h²)`
    // (`√((R_A + R_B)² + h²)`), shorter at every orientation and seam.
    let useFlippedB = true;
    if (ambiguous) {
        // Two circles pair the way that runs them round the same way, at
        // any twist (`ClosedRailSense`); the chord rule is that pairing
        // only under a quarter turn, and is kept for other rails.
        // The samples walk each rail as its half-edge does
        // (`selfLoopArcForward`), as `RuledSurface.resolveRailBFlip`'s do,
        // so the arcs' own sense is turned into the walks' sense first.
        const arcsSameSense = closedArcRailsSameSense(surface.railA.curve, surface.railB.curve);
        if (arcsSameSense !== null) {
            const walksSameSense = arcsSameSense === (walksForward(surface.railA) === walksForward(surface.railB));
            useFlippedB = !walksSameSense;
        } else {
            const aMid = sampleHalfEdgeAtParameter(surface.railA, 0.25);
            const bNatural = sampleHalfEdgeAtParameter(surface.railB, 0.25);
            const bFlipped = sampleHalfEdgeAtParameter(surface.railB, 0.75);
            if (aMid && bNatural && bFlipped) {
                // ADR-026 4c-S — FULL 3D distance, not xy (see the comment
                // above `resolveRailBFlip`, which mirrors this).
                useFlippedB = aMid.distanceToSquared(bFlipped) < aMid.distanceToSquared(bNatural);
            }
        }
    }

    // Coarse sweep to find the neighborhood of the minimum.
    const N = 24;
    let bestDistSq = Infinity;
    let bestU = -1;
    let bestV = -1;
    for (let i = 0; i <= N; i++) {
        const u = i / N;
        const r = residualAt(u, useFlippedB);
        if (!r) continue;
        if (r.distSq < bestDistSq) {
            bestDistSq = r.distSq;
            bestU = u;
            bestV = r.v;
        }
    }
    if (bestU < 0) return null;

    // Golden-section refinement around the best coarse u. The
    // coarse minimum is within `1/N` of the true one, so bracket
    // by that span and shrink. 40 iterations take the bracket
    // well below double-precision noise.
    //
    // On a closed band (both rails self-loops) `u = 0` and `u = 1` are
    // one ruling: the coarse sweep keeps the first of the two, so a point
    // just across the seam from it would be refined against the clamped
    // end. Refine from the other end too, and keep the closer.
    const refine = (u0: number): void => {
        let lo = Math.max(0, u0 - 1 / N);
        let hi = Math.min(1, u0 + 1 / N);
        const PHI = (Math.sqrt(5) - 1) / 2;
        let a = hi - PHI * (hi - lo);
        let b = lo + PHI * (hi - lo);
        let ra = residualAt(a, useFlippedB);
        let rb = residualAt(b, useFlippedB);
        for (let iter = 0; iter < 40 && ra && rb; iter++) {
            if (ra.distSq < rb.distSq) {
                hi = b;
                b = a;
                rb = ra;
                a = hi - PHI * (hi - lo);
                ra = residualAt(a, useFlippedB);
            } else {
                lo = a;
                a = b;
                ra = rb;
                b = lo + PHI * (hi - lo);
                rb = residualAt(b, useFlippedB);
            }
        }
        if (ra && ra.distSq < bestDistSq) { bestDistSq = ra.distSq; bestU = a; bestV = ra.v; }
        if (rb && rb.distSq < bestDistSq) { bestDistSq = rb.distSq; bestU = b; bestV = rb.v; }
    };
    const coarseU = bestU;
    refine(coarseU);
    if (railAIsSelfLoop && railBIsSelfLoop && (coarseU === 0 || coarseU === 1)) refine(1 - coarseU);

    return { u: bestU, v: bestV, distSq: bestDistSq };
}

/**
 * Sample the 3D point on a half-edge's curve at fraction `u` along
 * the half-edge's traversal direction (origin → destination).
 * Resolves the twin-vs-canonical ambiguity for arcs by checking
 * which parameter endpoint matches the half-edge's origin vertex.
 *
 * Returns `null` if the half-edge has no twin (only possible for
 * wire edges that aren't participating in a face loop).
 */
/**
 * The way a closed rail (a self-loop circle or ellipse) walks its curve,
 * read as every other sampler reads it (`selfLoopArcForward`): its ends
 * are one vertex and cannot tell. Reading the curve's own sense instead
 * put `u` the other way round the band from the strip that triangulates
 * it (`RimSamplerFrames.buildTrimFrame`) whenever rail A walks its circle
 * backward, so a hole's rim was split at mirrored columns.
 */
function walksForward(he: HalfEdge): boolean {
    return he.curve.type !== 'arc' && he.curve.type !== 'ellipse' ? true : selfLoopArcForward(he);
}

function sampleHalfEdgeAtParameter(he: HalfEdge, u: number): Vector3 | null {
    if (!he.twin) return null;
    const originPos = he.twin.vertex.position;
    const destPos = he.vertex.position;
    // ADR-026 4c-7 — a SELF-LOOP trim is a rail of an Offset bump's wall.
    // The chord below would be its one vertex, collapsing every ruling
    // onto the seam; the shared sampler resolves it through the trim's
    // resolved-host cache and the §4c.4.1 side rule. An unresolvable one
    // is no rail (`null`), never a point. Open trims keep the chord (the
    // Phase 3 no-mesh contract).
    if (he.curve.type === 'surface-trim' && he.twin.vertex === he.vertex) {
        try {
            return sampleHalfEdgeAtParameters(he, [u])[0] ?? null;
        } catch {
            return null;
        }
    }
    if (isArc(he.curve)) {
        const arc = he.curve;
        const p0 = pointOnArc(arc, 0);
        const reversed = he.twin.vertex === he.vertex
            ? !walksForward(he)
            : p0.distanceToSquared(originPos) > p0.distanceToSquared(destPos);
        return pointOnArc(arc, reversed ? 1 - u : u);
    }
    if (he.curve.type === 'ellipse') {
        // ADR-107 — exactly the arc's reading above, so a rail pair of
        // ellipses pairs by `closedArcRailsSameSense` as two arcs do.
        const e = he.curve;
        const p0 = pointOnEllipse(e, 0);
        const reversed = he.twin.vertex === he.vertex
            ? !walksForward(he)
            : p0.distanceToSquared(originPos) > p0.distanceToSquared(destPos);
        return pointOnEllipse(e, reversed ? 1 - u : u);
    }
    if (he.curve.type === 'bezier-cubic') {
        const bezier = he.curve;
        const p0 = bezier.controls[0];
        const reversed =
            p0.distanceToSquared(originPos) > p0.distanceToSquared(destPos);
        return editLane().pointOnBezier(bezier, reversed ? 1 - u : u);
    }
    if (he.curve.type === 'rational-bezier-cubic') {
        // F5a Phase 2a — rational Bezier dispatch. Same forward/
        // reverse heuristic as the non-rational case.
        const rb = he.curve;
        const p0 = rb.controls[0];
        const reversed =
            p0.distanceToSquared(originPos) > p0.distanceToSquared(destPos);
        return editLane().pointOnRationalBezier(rb, reversed ? 1 - u : u);
    }
    if (he.curve.type === 'bezier-general') {
        // F5b-kernel — general-degree non-rational Bezier dispatch.
        // P0-vs-origin proximity drives the forward/reverse choice,
        // identical to the cubic case.
        const bg = he.curve;
        const p0 = bg.controls[0];
        const reversed =
            p0.distanceToSquared(originPos) > p0.distanceToSquared(destPos);
        return editLane().pointOnBezierGeneral(bg, reversed ? 1 - u : u);
    }
    if (he.curve.type === 'rational-bezier-general') {
        // F5b-kernel — general-degree rational Bezier dispatch.
        const rbg = he.curve;
        const p0 = rbg.controls[0];
        const reversed =
            p0.distanceToSquared(originPos) > p0.distanceToSquared(destPos);
        return editLane().pointOnRationalBezierGeneral(rbg, reversed ? 1 - u : u);
    }
    if (isByValueSurfaceBorne(he.curve)) {
        // ADR-106 — read the curve, never its chord.
        return sampleHalfEdgeAtParameters(he, [u])[0];
    }
    return originPos.clone().lerp(destPos, u);
}
