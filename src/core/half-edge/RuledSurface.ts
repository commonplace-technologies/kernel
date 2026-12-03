/**
 * ADR-002 — Ruled surface tessellation.
 *
 * A ruled face's interior is parameterized as
 *   S(u, v) = (1 − v) · A(u) + v · B(u)
 * where `A` (railA) and `B` (railB) are two rail curves on the face's
 * boundary loop. This module samples the two rails at matching `u`
 * values and emits a strip of quads (two triangles per quad) that the
 * renderer can hand to the GPU.
 *
 * All ruling families (parallel, converging, general) are handled
 * uniformly: both rails are sampled adaptively and resampled at the
 * maximum count. The ruling classification is no longer stored on
 * the surface descriptor -- it is derived from geometry when needed.
 *
 * The rails are sampled via `tessellateHalfEdge`, which already knows
 * how to walk an arc half-edge in its canonical direction and
 * adaptively chooses sample counts based on chord-arc deviation. For a
 * well-formed Level 1 ruled face, the two rails are congruent arcs so
 * they produce the same number of samples at the same maxDeviation,
 * and the strip lines up cleanly.
 */
import { Vector3, type Ray } from 'three';
import { rayTriangle } from '../math/PinnedThreeMath';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { isArc, isBezier, isConic } from './EdgeCurve';
import { arcTangentAt, tessellateArcAdaptive } from '../math/ArcMath';
import { ellipseTangentAt, pointOnEllipse } from '../math/EllipseMath';
import { bezierTangentAt } from '../math/BezierMath';
import { rationalBezierTangentAt } from '../math/RationalBezierMath';
import { bezierGeneralTangentAt, rationalBezierGeneralTangentAt } from '../math/BezierGeneralMath';
import {
    tessellateHalfEdge,
    sampleHalfEdgeUniform,
    sampleHalfEdgeAtParameters,
    selfLoopArcForward,
    selfLoopSenseIsAnchored } from './EdgeTessellation';
import { closedArcRailsSameSense } from './ClosedRailSense';
import { ruledChainRails, sampleRuledChain } from './RuledChain';
import {
    hasRails,
    isRuledChain,
    isTangentDevelopable,
    isRationalBezierBicubicPatchFace,
    isNurbsSurfaceBicubicFace,
    faceSurfaceToMathSurface,
    rationalBezierBicubicPatchFaceToMathPatch,
    type RationalBezierBicubicPatchFaceSurface,
} from './FaceSurface';
import { tessellateTangentDevelopable } from '../math/TangentDevelopableMath';
import { patchPoleSide, rationalBezierBicubicPartials, tessellateRationalBezierBicubic } from '../math/RationalBezierSurfaceMath';
import { decomposeNurbsSurfaceToRationalBezierPatches } from '../math/NurbsSurfaceMath';
import { TOLERANCES } from '../math/KernelTolerances';
import { cornersEffectivelyPlanar } from '../math/NonDegenerateTriple';
import { arcRaycastDeviation, raycastPlanarTrimmedFace } from './PlanarFaceRaycast';
import { degenerateLoopAreaFloorSq, PATH_NORMAL_AREA_CALIBRATION } from './FaceDetection';
import { developedArcImplOrNull } from './DevelopedArcCore';
import { computeFaceBoundingSphere, type FaceBoundingSphere } from './FaceBounds';
import { trimmedRailImplOrNull } from './TrimmedRailCore';
import { walkLoopOrNull, walkLoopStrict } from './DegeneracyErrors';
import { ruledGridOrNull } from '../math/RuledStripTrim';
import { RULED_DIFF_STEP, ZERO_ARC_RADIUS_REL } from '../math/tolerances/halfEdge';
import { OWN_SIZE_DEVIATION, faceDeviation, type ChordDeviation } from './RenderDeviation';
import { ANGULAR_RESOLUTION } from '../math/tolerances/basis';

/**
 * Public test: is a `ruled` or `developable-bezier` face **geometrically
 * planar** (i.e. flat enough that bilinear interpolation reproduces it
 * exactly with a 2-triangle fan)?
 *
 * Per ADR-003, every 4-edge quad face is `kind: 'ruled'`, including
 * cuboid sides that are geometrically planar. Downstream consumers
 * (BSP tessellation gateway, `MeshGLConverter`, future Phase 3 BSP
 * classification) want a fast-path test for this case so they can
 * emit a 2-triangle fan rather than a dense ruling strip.
 *
 * Returns `true` (degenerate-planar; use the 2-triangle fast path)
 * when BOTH:
 *  - both rail edge curves are straight `line` curves
 *  - every corner vertex sits within the planarity band of the plane
 *    through a well-conditioned corner triple
 *    (`cornersEffectivelyPlanar`). ADR-083: exactly planar corners (`selectExactPlaneTriple`) pass outright,
 *    otherwise a scale-relative band from the face's own extent — the kernel's
 *    scale-relative planarity band.
 *
 * Returns `false` (genuinely curved; needs strip tessellation) when
 * either rail is non-line OR the corners are non-coplanar OR the
 * face is not a `ruled` / `developable-bezier` kind.
 *
 * **Why we don't extend to other face kinds:**
 *  - `planar` faces are already planar by descriptor; this test is
 *    redundant for them.
 *  - `tangent-developable` faces' boundary edges are derived (Bezier
 *    plus s-boundary line rulings), not direct user rails. The test
 *    doesn't model "are these tangent samples coplanar?" cleanly.
 *  - `rational-bezier-bicubic-patch` and `nurbs-surface-bicubic` are
 *    doubly-curved by design; coplanarity would be incidental.
 *
 * This helper promotes a pattern that was independently re-invented
 * in three call sites (`MeshGLConverter.isCurvedRuledFace`,
 * `bsp/TessellationGateway.isDegeneratePlanarRuled`, plus a partial
 * mirror in the integration harness) — see ADR-039 Q5 (2026-05-12).
 * @internal
 */
export function isEffectivelyPlanar(mesh: HalfEdgeMesh, face: Face): boolean {
    // Only `ruled` and `developable-bezier` carry rails; other kinds
    // can't be "degenerate-planar via straight rails" by definition.
    // A `ruled-chain` face (ADR-100 amendment) has straight edges only.
    if (!isRuledChain(face.surface)) {
        if (!hasRails(face.surface)) return false;

        const { railA, railB } = face.surface;

        // If either rail is curved, the face is genuinely curved.
        if (railA.curve.type !== 'line') return false;
        if (railB.curve.type !== 'line') return false;
    }

    return cornersEffectivelyPlanar(mesh.getFaceVertices(face).map((v) => v.position));
}

/**
 * Below this magnitude a cross-product / tangent vector is treated as
 * degenerate (the partials are (anti-)parallel or one of them
 * collapsed). Matches the `1e-12` floor the strip emitters and
 * `bezierTangentAt` already use across this module.
 *
 * ADR-083: a zero sentinel — every use guards a normalize (a rail
 * tangent, a partial cross product, a tessellation cell's normal) and
 * none is a size test, so it stays absolute. The corner Newell test in
 * `orientOutward`, which is one, reads Family 5's floor instead.
 *
 * The value is `TOLERANCES.zeroVectorLength` (ADR-041), the floor
 * `bezierTangentAt` reads.
 */
const NORMAL_DEGENERACY_EPS = TOLERANCES.zeroVectorLength;

/**
 * Evaluate the unit tangent of a rail half-edge's curve at the
 * half-edge's **traversal** parameter `t ∈ [0, 1]` (origin → dest),
 * dispatching on the curve kind. The returned vector points in the
 * direction of increasing `t` along the half-edge.
 *
 * This mirrors the forward/reverse parameter-direction resolution used
 * by `sampleHalfEdgeAtParameters` (and the monogon `selfLoopArcForward`
 * tiebreak), so the tangent is consistent with the point this module
 * samples at the same `t`. For a `line` rail the tangent is the
 * constant `normalize(dest − origin)`; for arc / Bezier rails it is the
 * analytic curve tangent at the resolved parameter.
 *
 * Returns the zero vector when the tangent is genuinely undefined
 * (degenerate rail, e.g. coincident control points or a zero-length
 * line) — callers decide how to degrade.
 * @internal
 */
export function railTangentAtTraversal(he: HalfEdge, t: number): Vector3 {
    const origin = he.twin ? he.twin.vertex.position : he.vertex.position;
    const dest = he.vertex.position;
    const curve = he.curve;

    if (isArc(curve)) {
        // Resolve walk direction exactly as `sampleHalfEdgeAtParameters`
        // does: self-loops via the deterministic centroid tiebreak,
        // open arcs by P(0)-vs-origin proximity. The tangent of the
        // half-edge in its traversal direction is `+T(t)` when forward,
        // `−T(1 − t)` when reversed (chain rule on `t ↦ 1 − t`).
        const isSelfLoop = he.twin?.vertex === he.vertex;
        const forward = isSelfLoop
            ? selfLoopArcForward(he)
            : (() => {
                const p0 = pointOnArcLike(he);
                return p0
                    ? p0.distanceToSquared(origin) <= p0.distanceToSquared(dest)
                    : true;
            })();
        const tan = arcTangentAt(curve, forward ? t : 1 - t);
        return forward ? tan : tan.negate();
    }

    if (curve.type === 'ellipse') {
        // ADR-107 — the arc's rule, on the ellipse's own parameter.
        const forward = he.twin?.vertex === he.vertex
            ? selfLoopArcForward(he)
            : (() => {
                const p0 = pointOnEllipse(curve, 0);
                return p0.distanceToSquared(origin) <= p0.distanceToSquared(dest);
            })();
        const tan = ellipseTangentAt(curve, forward ? t : 1 - t);
        return forward ? tan : tan.negate();
    }

    if (isBezier(curve)) {
        const p0 = curve.controls[0];
        const forward = p0.distanceToSquared(origin) <= p0.distanceToSquared(dest);
        const tan = bezierTangentAt(curve, forward ? t : 1 - t);
        return forward ? tan : tan.negate();
    }

    if (curve.type === 'rational-bezier-cubic') {
        const p0 = curve.controls[0];
        const forward = p0.distanceToSquared(origin) <= p0.distanceToSquared(dest);
        const tan = rationalBezierTangentAt(curve, forward ? t : 1 - t);
        const len = tan.length();
        return len < NORMAL_DEGENERACY_EPS ? tan.setScalar(0) : (forward ? tan.divideScalar(len) : tan.divideScalar(-len));
    }

    if (curve.type === 'bezier-general') {
        const p0 = curve.controls[0];
        const forward = p0.distanceToSquared(origin) <= p0.distanceToSquared(dest);
        const tan = bezierGeneralTangentAt(curve, forward ? t : 1 - t);
        const len = tan.length();
        return len < NORMAL_DEGENERACY_EPS ? tan.setScalar(0) : (forward ? tan.divideScalar(len) : tan.divideScalar(-len));
    }

    if (curve.type === 'rational-bezier-general') {
        const p0 = curve.controls[0];
        const forward = p0.distanceToSquared(origin) <= p0.distanceToSquared(dest);
        const tan = rationalBezierGeneralTangentAt(curve, forward ? t : 1 - t);
        const len = tan.length();
        return len < NORMAL_DEGENERACY_EPS ? tan.setScalar(0) : (forward ? tan.divideScalar(len) : tan.divideScalar(-len));
    }

    // `line` (or any unmodeled curve): constant tangent along the chord.
    const chord = new Vector3().subVectors(dest, origin);
    const len = chord.length();
    return len < NORMAL_DEGENERACY_EPS ? chord.setScalar(0) : chord.divideScalar(len);
}

/**
 * Read the `P(0)` point of an arc half-edge's curve (for the
 * forward/reverse proximity test). Returns `null` if the half-edge is
 * not an arc.
 */
function pointOnArcLike(he: HalfEdge): Vector3 | null {
    if (!isArc(he.curve)) return null;
    return arcPointAt(he.curve, 0);
}

/**
 * Local copy of `pointOnArc(arc, 0)` to avoid importing the full
 * evaluation surface just for the proximity probe. Inlined as
 * `center + radius·(cos·refAxis + sin·binormal)` at `t = 0`
 * (i.e. `angle = startAngle`).
 */
function arcPointAt(arc: { center: Vector3; normal: Vector3; refAxis: Vector3; radius: number; startAngle: number; sweepAngle: number }, t: number): Vector3 {
    const angle = arc.startAngle + t * arc.sweepAngle;
    const binormal = new Vector3().crossVectors(arc.normal, arc.refAxis);
    return new Vector3()
        .addScaledVector(arc.refAxis, Math.cos(angle))
        .addScaledVector(binormal, Math.sin(angle))
        .multiplyScalar(arc.radius)
        .add(arc.center);
}

/**
 * Decide the rail-B parameter convention (`flipB`) for a rail pair,
 * mirroring `HalfEdgeMesh.invertRuledBilinear`'s G2 self-loop heuristic
 * so `normalAt` evaluates `S(u, v)` in the SAME convention that
 * `projectPointToRuledUV` produced the `(u, v)` in.
 *
 * Default (the ADR-002 CCW boundary convention) is `flipB = true`:
 * `S(u, v) = (1 − v)·A(u) + v·B(1 − u)`, so rail B is sampled at
 * `1 − u`. When BOTH rails are self-loops (the monogon-cylinder side
 * face), the endpoints can't disambiguate the rails' angular sense. Two
 * arcs pair the way that runs them round the same way
 * (`closedArcRailsSameSense`), which holds at any twist of one rail
 * against the other. Rails that are not both arcs, or whose planes are
 * near perpendicular, take the pairing whose rails are CLOSER at
 * `u = 0.25` — the matching-angle (shortest-ruling) pairing, right under
 * a quarter turn of twist. `invertRuledBilinear` does the same.
 *
 * ADR-026 4c-S — the distance is full 3D. It was the xy distance, which
 * is right only for a Z-up axis: on a tilted cylinder the ruling has an
 * xy component `h·|axis_xy|`, and the diagonal pairing's chord
 * `2R·e + h·axis` can be shorter IN XY for some seam placements, so the
 * twisted pairing won. In 3D the matching pairing (`h`, or a frustum's
 * slant) is shorter than the diagonal one (`√((R_A + R_B)² + h²)`) at
 * every orientation and seam. Seam relocation surfaced it: a tilted
 * cylinder whose pillar moved half a turn inverted its own wall.
 *
 * Exported for the hidden-line pass (ADR-097), which evaluates the same
 * surface `S(u, v) = (1 − v)·A(u) + v·B(ũ)`.
 * @internal
 */
export function resolveRailBFlip(railA: HalfEdge, railB: HalfEdge): boolean {
    const railAIsSelfLoop = railA.twin?.vertex === railA.vertex;
    const railBIsSelfLoop = railB.twin?.vertex === railB.vertex;
    if (!(railAIsSelfLoop && railBIsSelfLoop)) return true;
    // ADR-026 4c-7 — trim rails (an Offset bump's wall) are never
    // ambiguous: the §4c.4.1 side rule fixes each self-loop's walk, and
    // the wall pairs A(u) with B(1 − u) by construction. The xy heuristic
    // below would misread a wall whose rungs run along the xy plane.
    if (railA.curve.type === 'surface-trim' || railB.curve.type === 'surface-trim') return true;

    // Two circles pair the way that runs them round the same way, at any
    // twist (`ClosedRailSense`); the chord rule below is that pairing only
    // under a quarter turn.
    // The samples below walk each rail as its half-edge does
    // (`selfLoopArcForward`), so the arcs' own sense is turned into the
    // walks' sense first.
    const arcsSameSense = closedArcRailsSameSense(railA.curve, railB.curve);
    if (arcsSameSense !== null) {
        const walksSameSense = arcsSameSense === (selfLoopArcForward(railA) === selfLoopArcForward(railB));
        return !walksSameSense;
    }

    const aMid = sampleHalfEdgeAtParameters(railA, [0.25])[0];
    const bNatural = sampleHalfEdgeAtParameters(railB, [0.25])[0];
    const bFlipped = sampleHalfEdgeAtParameters(railB, [0.75])[0];
    if (!aMid || !bNatural || !bFlipped) return true;
    // ADR-026 4c-S — full 3D distance (was xy; see the doc comment).
    return aMid.distanceToSquared(bFlipped) < aMid.distanceToSquared(bNatural);
}

/**
 * `∂S/∂u × ∂S/∂v` at `(u, v)`, unit, in the rails' own sense (not yet
 * turned to the face's front); `null` where both partials degenerate.
 */
function unorientedNormal(railA: HalfEdge, railB: HalfEdge, flipB: boolean, u: number, v: number): Vector3 | null {
    // Rail-B parameter: `1 − u` under the default CCW convention, `u` under
    // the monogon pairing. Points endpoint-snapped: the chord is exact at corners.
    const uB = flipB ? 1 - u : u;
    const pA = sampleHalfEdgeAtParameters(railA, [u])[0];
    const pB = sampleHalfEdgeAtParameters(railB, [uB])[0];
    if (!pA || !pB) return null;

    // ∂S/∂v = B(1−u) − A(u): the ruling chord. Rail tangents run their own way.
    const dSdv = new Vector3().subVectors(pB, pA);
    const tanA = railTangentAtTraversal(railA, u);
    const tanB = railTangentAtTraversal(railB, uB);

    // ∂S/∂u = (1−v)·A′(u) − v·B′(1−u)  (or `+v·B′(u)` when the monogon
    // pairing is un-flipped — encoded by `flipB`: d(uB)/du = −1 when
    // flipped, +1 otherwise).
    const dUbDu = flipB ? -1 : 1;
    const dSdu = new Vector3()
        .addScaledVector(tanA, 1 - v)
        .addScaledVector(tanB, v * dUbDu);

    let normal = new Vector3().crossVectors(dSdu, dSdv);
    let len = normal.length();
    if (len < NORMAL_DEGENERACY_EPS) {
        // Degenerate partials (the ruling collapses, or the tangents align):
        // retry with central differences sampled off the point.
        const fallback = centralDifferenceNormal(railA, railB, flipB, u, v);
        if (fallback) {
            normal = fallback;
            len = normal.length();
        }
        if (len < NORMAL_DEGENERACY_EPS) return null;
    }
    return normal.divideScalar(len);
}

/**
 * ADR-026 Phase 2(a-curved) — the true unit surface normal of a ruled
 * (or developable-bezier) face at parameter `(u, v)`.
 *
 * ## Parameterization & derivation
 *
 * The host's ruled interior is `S(u, v) = (1 − v)·A(u) + v·B(1 − u)`
 * where `A = railA`, `B = railB` are the face's two rail half-edges
 * (`face.surface.railA / railB`) and the `B(1 − u)` argument encodes
 * the ADR-002 CCW boundary convention (rail A walks `u = 0 → 1`, rail B
 * walks `u = 1 → 0`). The two analytic partials are:
 *
 *   ∂S/∂v = B(1 − u) − A(u)                         … the ruling chord
 *   ∂S/∂u = (1 − v)·A′(u) + v·(d/du)B(1 − u)
 *         = (1 − v)·A′(u) − v·B′(1 − u)             … chain rule
 *
 * where `A′`, `B′` are the rails' unit tangents in their own traversal
 * direction (line rails → constant chord direction; arc / Bezier rails
 * → the analytic curve tangent at the resolved parameter — see
 * {@link railTangentAtTraversal}). The surface normal is the normalized
 * cross product
 *
 *   n̂ = normalize(∂S/∂u × ∂S/∂v).
 *
 * For a cylinder side face (vertical-ruling monogon) `∂S/∂v` is the
 * axis-parallel ruling and `∂S/∂u` is the circumferential tangent, so
 * `∂S/∂u × ∂S/∂v` is **radial** — exactly the per-vertex surface normal
 * the sub-region bump needs.
 *
 * ## Orientation convention
 *
 * The raw cross product's sign depends on the rails' winding. We orient
 * the normal **outward** — away from the solid's interior — by
 * comparing against the face's Newell normal (computed from its
 * topological corner vertices, the same outward-facing reference
 * `tessellateRuledFace` uses to fix strip winding). If the analytic
 * normal opposes the Newell reference, it is negated. For a genuinely
 * curved patch where the corner-Newell normal is itself degenerate
 * (e.g. a monogon side face whose 4 corners are collinear — only two
 * unique positions), we fall back to orienting **away from the rail-pair
 * centroid** (the patch's local interior axis), which points radially
 * outward for a convex host. This makes the returned normal
 * deterministic and outward-facing for the cylinder case the bump path
 * targets.
 *
 * ## Planar faces
 *
 * On an effectively-planar ruled face (straight rails, coplanar
 * corners) the partials are constant across the patch and
 * `∂S/∂u × ∂S/∂v` is parallel to the Newell normal everywhere — so
 * `normalAt` returns (a unit vector equal to) the Newell normal at
 * every `(u, v)`. The planar sub-region bump fast-path therefore stays
 * geometrically identical whether it uses the single Newell normal or
 * `normalAt`; the curved path only diverges where curvature is real.
 *
 * @param mesh - The owning mesh (used only for the face's corner Newell
 *        reference; no mutation).
 * @param face - A face whose `surface` exposes a `(railA, railB)` rail
 *        pair (`kind: 'ruled'` or `'developable-bezier'`).
 * @param u - Rail parameter in `[0, 1]` (rail A's traversal direction).
 * @param v - Ruling parameter in `[0, 1]` (`v = 0` on rail A, `v = 1`
 *        on rail B).
 * @returns The outward unit surface normal at `(u, v)`. Returns a
 *        zero-length `Vector3` only when the face lacks rails or both
 *        partials are degenerate (a fully collapsed patch) — callers
 *        should treat a zero return as "no normal available" and fall
 *        back (e.g. to the Newell normal).
 * @internal
 */
export function normalAt(mesh: HalfEdgeMesh, face: Face, u: number, v: number): Vector3 {
    if (!hasRails(face.surface)) return new Vector3(0, 0, 0);
    const { railA, railB } = face.surface;
    const flipB = resolveRailBFlip(railA, railB);
    const normal = unorientedNormal(railA, railB, flipB, u, v);
    if (!normal) return new Vector3(0, 0, 0);
    return orientOutward(mesh, face, normal, u, v, railA, railB, flipB);
}

/**
 * Evaluate the ruled surface point `S(u, v) = (1 − v)·A(u) + v·B(1 − u)`
 * (or `v·B(u)` when the monogon pairing is un-flipped, per `flipB`) at a
 * parameter pair, sampling the rails via the shared
 * `sampleHalfEdgeAtParameters` (which endpoint-snaps + resolves walk
 * direction). Parameters are clamped to `[0, 1]`. Returns `null` if
 * either rail sample fails.
 */
function ruledSurfacePoint(
    railA: HalfEdge,
    railB: HalfEdge,
    flipB: boolean,
    u: number,
    v: number,
): Vector3 | null {
    const uClamped = Math.max(0, Math.min(1, u));
    const a = sampleHalfEdgeAtParameters(railA, [uClamped])[0];
    const uB = flipB ? 1 - uClamped : uClamped;
    const b = sampleHalfEdgeAtParameters(railB, [uB])[0];
    if (!a || !b) return null;
    return new Vector3().addScaledVector(a, 1 - v).addScaledVector(b, v);
}

/**
 * Central-difference fallback for `∂S/∂u × ∂S/∂v` when the analytic
 * partials degenerate at the requested `(u, v)`. Samples the ruled
 * surface point `S(u, v)` at four neighboring parameters and forms the
 * finite-difference partials. Returns `null` if any sample fails.
 */
function centralDifferenceNormal(
    railA: HalfEdge,
    railB: HalfEdge,
    flipB: boolean,
    u: number,
    v: number,
): Vector3 | null {
    const H = RULED_DIFF_STEP;
    const uPlus = ruledSurfacePoint(railA, railB, flipB, u + H, v);
    const uMinus = ruledSurfacePoint(railA, railB, flipB, u - H, v);
    const vPlus = ruledSurfacePoint(railA, railB, flipB, u, Math.min(1, v + H));
    const vMinus = ruledSurfacePoint(railA, railB, flipB, u, Math.max(0, v - H));
    if (!uPlus || !uMinus || !vPlus || !vMinus) return null;
    const dU = new Vector3().subVectors(uPlus, uMinus);
    const dV = new Vector3().subVectors(vPlus, vMinus);
    const n = new Vector3().crossVectors(dU, dV);
    return n.lengthSq() < NORMAL_DEGENERACY_EPS * NORMAL_DEGENERACY_EPS ? null : n;
}

/**
 * Orient a candidate unit normal **outward** for the face.
 *
 * Primary reference: the face's corner Newell normal (the same outward
 * reference `tessellateRuledFace` uses). If the candidate opposes it,
 * negate. When the Newell normal is degenerate (collinear corners — the
 * monogon-cylinder side face, whose 4 corners are only 2 unique
 * positions), fall back to orienting away from the rail-pair midpoint:
 * `n̂` should point from the patch's local interior axis toward the
 * surface point `S(u, v)`, which is radially outward for a convex host —
 * unless the rails' sense is anchored by a hole (ADR-026 4c-0), in which
 * case the traversal-derived candidate already is the face's side.
 */
function orientOutward(
    mesh: HalfEdgeMesh,
    face: Face,
    candidate: Vector3,
    u: number,
    v: number,
    railA: HalfEdge,
    railB: HalfEdge,
    flipB: boolean,
): Vector3 {
    const newell = cornerNewellNormal(mesh, face);
    if (newell) {
        // `∂S/∂u × ∂S/∂v` keeps one side of the face throughout, so read its
        // sense at the middle: on a wall past π the surface turns more than a
        // right angle from the corners' normal near its ends (DeepCAD 0090).
        const mid = unorientedNormal(railA, railB, flipB, 0.5, 0.5);
        const ref = mid && Math.abs(mid.dot(newell)) > Math.abs(candidate.dot(newell)) ? mid : candidate;
        if (ref.dot(newell) < 0) candidate.negate();
        return candidate;
    }

    // ADR-026 4c-0 — a monogon wall whose rails are oriented by a hole
    // (the wall of a boss or pocket raised from an imprinted circle) is
    // already oriented by its own traversal: `∂S/∂u × ∂S/∂v` follows the
    // face loop. The radial fallback below would turn a POCKET wall —
    // which faces its axis — inside out.
    if (selfLoopSenseIsAnchored(railA) || selfLoopSenseIsAnchored(railB)) {
        return candidate;
    }
    // ADR-026 4c-7 — so is an Offset bump's wall (trim rails, oriented by
    // the side rule): a recess wall faces its own axis, and the rail-pair
    // "axis" point below would be a point ON the wall.
    if (railA.curve.type === 'surface-trim' || railB.curve.type === 'surface-trim') {
        return candidate;
    }

    // Degenerate-corner fallback (monogon side face). Build an outward
    // reference: from the rail-pair "axis" point toward the surface
    // point S(u, v). For a cylinder the axis point is the midpoint of
    // the two arc centers (which lies on the cylinder axis), so
    // S(u, v) − axisPoint is radial — exactly the outward direction.
    const surfacePt = ruledSurfacePoint(railA, railB, flipB, u, v);
    const axisRef = railPairAxisPoint(railA, railB);
    if (surfacePt && axisRef) {
        const outward = new Vector3().subVectors(surfacePt, axisRef);
        if (outward.lengthSq() > NORMAL_DEGENERACY_EPS && candidate.dot(outward) < 0) {
            candidate.negate();
        }
    }
    return candidate;
}

/**
 * The Newell normal of a face's topological **corner** vertices (outer
 * loop). Mirrors the corner-Newell reference inside
 * `tessellateRuledFace`. Returns `null` when the face has no outer loop.
 */
function cornerNewellNormal(mesh: HalfEdgeMesh, face: Face): Vector3 | null {
    void mesh;
    if (!face.outerLoop) return null;
    // An open loop has no winding: null, as for no area.
    // The fan sort reads this mid-splice, so it is not an error here.
    const loop = walkLoopOrNull(face.outerLoop);
    if (!loop) return null;
    const corners = loop.filter((h) => h.twin).map((h) => h.twin!.vertex.position);

    const newell = new Vector3();
    for (let ci = 0; ci < corners.length; ci++) {
        const ca = corners[ci];
        const cb = corners[(ci + 1) % corners.length];
        newell.x += (ca.y - cb.y) * (ca.z + cb.z);
        newell.y += (ca.z - cb.z) * (ca.x + cb.x);
        newell.z += (ca.x - cb.x) * (ca.y + cb.y);
    }
    // ADR-083 Wave 3: |Newell|² is a length⁴, so "degenerate corners" is
    // Family 5's floor on the corners' extent (1e-12 at unit extent, as
    // the absolute test was). Before, any wall under ~5e-7 in area (a
    // sub-millimeter wall on a 2 mm model) skipped this check for the
    // radial fallback.
    return newell.lengthSq() > degenerateLoopAreaFloorSq(corners, PATH_NORMAL_AREA_CALIBRATION)
        ? newell
        : null;
}

/**
 * An interior "axis" reference point for a rail pair, used only to
 * resolve outward orientation when the corner Newell normal is
 * degenerate. When both rails are arcs (cylinder side face), the
 * midpoint of the two arc centers is a point on the cylinder axis, so a
 * surface point minus this reference is radial. Otherwise falls back to
 * the midpoint of the two rails' parametric midpoints.
 */
function railPairAxisPoint(railA: HalfEdge, railB: HalfEdge): Vector3 | null {
    // ADR-107 — an ellipse's center is on the axis of an elliptic
    // cylinder or frustum too.
    const ca = isConic(railA.curve) ? railA.curve.center : null;
    const cb = isConic(railB.curve) ? railB.curve.center : null;
    if (ca && cb) {
        return new Vector3().addVectors(ca, cb).multiplyScalar(0.5);
    }
    const aMid = sampleHalfEdgeAtParameters(railA, [0.5])[0];
    const bMid = sampleHalfEdgeAtParameters(railB, [0.5])[0];
    if (!aMid || !bMid) return null;
    return new Vector3().addVectors(aMid, bMid).multiplyScalar(0.5);
}


/**
 * Triangulated strip geometry for a ruled face, ready to be merged
 * into a batched mesh buffer. All arrays are parallel: `positions[i]`,
 * `normals[i]`, and (when provided) `color` apply to the same vertex.
 *
 * `positions` is a flat array of xyz triples (length % 3 === 0).
 * `normals` is a flat array of xyz triples of the same length.
 * `triangleVertexCount` is `positions.length / 3` — use this rather
 * than recomputing.
 * @internal
 */
export interface RuledStripGeometry {
    positions: number[];
    normals: number[];
    triangleVertexCount: number;
    /**
     * ADR-026 4c-5 — set by {@link tessellateRuledFace} only: samples per
     * rail `N` (quad `i` spans `u ∈ [i, i+1]/(N−1)`, emitted as triangles
     * `(a_i, a_{i+1}, b_{i+1})`, `(a_i, b_{i+1}, b_i)`), and whether every
     * triangle's vertices 1 and 2 were then swapped. Enough to read any
     * hit's grid `(u, v)` back without inverting.
     */
    railSamples?: number;
    /**
     * Set only when the face twists and the strip was cut into rows: the
     * row boundaries in `v`, ascending from `0` to `1`. Cell `(i, r)` spans
     * `u ∈ [i, i+1]/(N−1)`, `v ∈ [rows[r], rows[r+1]]`; cells are emitted
     * column by column, bottom row first, each as the two triangles the
     * one-row quad is (with `v = 0, 1` replaced by the row's bounds).
     */
    rows?: readonly number[];
    reversed?: boolean;
}

/** The one-row strip's rows: a single cell per column. */
const ONE_ROW: readonly number[] = [0, 1];

/**
 * Tessellate a ruled face into a triangle strip.
 *
 * Returns `null` if the face is not ruled, if its rails do not belong
 * to the face's boundary loop, or if the two rails produce mismatched
 * sample counts (which would indicate the parallel-ruling invariant is
 * violated).
 *
 * @param face - A face with `surface?.kind === 'ruled'`.
 * @param maxDeviation - Maximum chord-arc sag in world units. Defaults
 *        to the renderer's standard deviation.
 */
/**
 * The unit normal of the ruled surface `S(u, v) = (1 − v)·a(u) + v·b(u)`
 * at sample `i`, ruling parameter `v`: `S_u × S_v`, with `S_u` the rails'
 * central difference (one-sided at open ends, wrapped on closed rails)
 * and `S_v = b − a`, turned to
 * agree with `cell`, the normal of a cell the vertex is on. `null` where
 * it degenerates (a ruling of zero length, a rail that stops), so the
 * caller keeps the cell's.
 */
function ruledVertexNormal(
    a: readonly Vector3[], b: readonly Vector3[], i: number, v: number, cell: Vector3,
): Vector3 | null {
    const last = a.length - 1;
    // Rails that close on themselves (a cylinder's circles) wrap: the seam
    // vertex takes the samples either side of it, so both its copies agree.
    const closed = last > 1 && a[0].equals(a[last]) && b[0].equals(b[last]);
    const lo = i > 0 ? i - 1 : closed ? last - 1 : 0;
    const hi = i < last ? i + 1 : closed ? 1 : last;
    if (hi === lo) return null;
    const su = new Vector3()
        .subVectors(a[hi], a[lo]).multiplyScalar(1 - v)
        .addScaledVector(new Vector3().subVectors(b[hi], b[lo]), v);
    const sv = new Vector3().subVectors(b[i], a[i]);
    const scale = su.length() * sv.length();
    const nrm = su.cross(sv);
    const len = nrm.length();
    // The sine of the angle between the derivatives: scale-free.
    if (!(scale > 0) || !(len > ANGULAR_RESOLUTION * scale)) return null;
    nrm.divideScalar(len);
    return nrm.dot(cell) < 0 ? nrm.negate() : nrm;
}

/**
 * Minimum number of samples along each rail when tessellating a ruled
 * face. Straight-line rails produce only 2 adaptive samples (start +
 * end), which yields a single flat quad — far too coarse for twisted
 * or non-planar faces. Eight subdivisions (7 quads, 14 triangles)
 * captures moderate twist at negligible cost.
 */
const MIN_RULED_SUBDIVISIONS = 8;

/** @internal */
export function tessellateRuledFace(
    face: Face,
    maxDeviation: ChordDeviation = OWN_SIZE_DEVIATION,
): RuledStripGeometry | null {
    // Paired samples of the two rails, at least `count` of each.
    let sample: (count: number) => { a: Vector3[]; b: Vector3[] } | null;
    let N: number;
    if (isRuledChain(face.surface)) {
        // ADR-100 amendment: an n-sided ruled face. Its rails are chains
        // of straight edges, sampled at every breakpoint of either.
        const rails = ruledChainRails(null, face, face.surface);
        if (!rails) return null;
        sample = (count) => sampleRuledChain(rails, count);
        N = MIN_RULED_SUBDIVISIONS;
    } else {
        if (!hasRails(face.surface)) return null;

        const { railA, railB } = face.surface;

        // Sanity: rails must be on the face's own boundary loop. A caller
        // that violates this is almost certainly buggy, so fail loudly.
        if (railA.face !== face || railB.face !== face) return null;

        // Sample both rails adaptively to choose a sample count N that
        // honors the chord-arc deviation budget, then clamp to a minimum
        // so that straight-line rails (N=2) still produce enough quads to
        // capture surface twist.
        //
        // The two rails may have very different adaptive sample counts.
        // Take N = max(countA, countB, MIN) and re-sample both rails
        // uniformly at N points.
        const adaptiveSamplesA = tessellateHalfEdge(railA, maxDeviation);
        if (adaptiveSamplesA.length < 2) return null;

        const adaptiveSamplesB = tessellateHalfEdge(railB, maxDeviation);
        if (adaptiveSamplesB.length < 2) return null;

        N = Math.max(adaptiveSamplesA.length, adaptiveSamplesB.length, MIN_RULED_SUBDIVISIONS);
        sample = (count) => {
            const a = sampleHalfEdgeUniform(railA, count);
            const b = sampleHalfEdgeUniform(railB, count).slice().reverse();
            return a.length === count && b.length === count ? { a, b } : null;
        };
    }
    const first = sample(N);
    if (!first) return null;
    let aSamples = first.a;
    let bSamples = first.b;
    N = aSamples.length;

    // A wall that does not unroll is cut into rows as well as columns
    // (`RuledTwistGrid`, the compose converter's planner, once its lazy
    // chunk has registered it): one row per column holds the budget only
    // where the face does not twist. The strip is cut in cells, not as
    // the full square grid, so it asks for the count that needs the
    // fewest (the planner's `trimmed` reading). Developable walls measure
    // no twist and keep the one-row strip exactly; before the chunk loads
    // every face does.
    let rows: readonly number[] = ONE_ROW;
    const plan = ruledGridOrNull()?.plan(aSamples, bSamples, faceDeviation(maxDeviation, face), true);
    if (plan?.vRows && plan.vRows.length > 2) {
        if (plan.N !== N) {
            const again = sample(plan.N);
            if (!again) return null;
            aSamples = again.a;
            bSamples = again.b;
        }
        rows = plan.vRows.map((j) => j / (plan.N - 1));
    }

    const positions: number[] = [];
    const normals: number[] = [];
    const tmpNormal = new Vector3();
    const tmpEdge1 = new Vector3();
    const tmpEdge2 = new Vector3();
    // The first non-degenerate cell's normal: the winding check below
    // reads it, whatever the vertices carry.
    let firstCellNormal: Vector3 | null = null;

    // Emit each cell [p(i, r), p(i+1, r), p(i+1, r+1), p(i, r+1)] as two
    // CCW triangles, column by column and bottom row first; with one row
    // the cell is the quad [a_i, a_{i+1}, b_{i+1}, b_i]. A face between
    // two curves carries the surface's own normal at every vertex
    // ({@link ruledVertexNormal}), so it shades smoothly and the
    // reflection overlays (zebra, isophotes) draw unbroken stripes; a
    // ruled chain keeps each cell's flat normal, since its rails turn at
    // every breakpoint. The renderer's shader is two-sided so sign
    // doesn't strictly matter, but we compute it consistently so lit
    // previews look correct.
    const n = aSamples.length;
    const R = rows.length - 1;
    const at = (i: number, r: number): Vector3 => {
        const v = rows[r];
        if (v === 0) return aSamples[i];
        if (v === 1) return bSamples[i];
        return new Vector3().lerpVectors(aSamples[i], bSamples[i], v);
    };
    const smooth = !isRuledChain(face.surface);
    const vertexNormal = (i: number, r: number, cell: Vector3): Vector3 =>
        (smooth ? ruledVertexNormal(aSamples, bSamples, i, rows[r], cell) : null) ?? cell;
    let below0 = rows.map((_, r) => at(0, r));
    for (let i = 0; i < n - 1; i++) {
        const below1 = rows.map((_, r) => at(i + 1, r));
        for (let r = 0; r < R; r++) {
            const a0 = below0[r];
            const a1 = below1[r];
            const b1 = below1[r + 1];
            const b0 = below0[r + 1];

            // Normal from two cell edges. Cross(a1 - a0, b0 - a0).
            tmpEdge1.subVectors(a1, a0);
            tmpEdge2.subVectors(b0, a0);
            tmpNormal.crossVectors(tmpEdge1, tmpEdge2);
            const len = tmpNormal.length();
            // Any cell with area orients the strip; the shading band is
            // absolute, and a 1e-7 face has every cell under it.
            if (!firstCellNormal && len > 0) firstCellNormal = tmpNormal.clone().divideScalar(len);
            if (len > NORMAL_DEGENERACY_EPS) tmpNormal.divideScalar(len);
            else tmpNormal.set(0, 0, 1);

            // Triangle 1: a0, a1, b1
            positions.push(a0.x, a0.y, a0.z);
            positions.push(a1.x, a1.y, a1.z);
            positions.push(b1.x, b1.y, b1.z);
            // Triangle 2: a0, b1, b0
            positions.push(a0.x, a0.y, a0.z);
            positions.push(b1.x, b1.y, b1.z);
            positions.push(b0.x, b0.y, b0.z);

            // The vertex order of the two triangles above.
            const n00 = vertexNormal(i, r, tmpNormal);
            const n10 = vertexNormal(i + 1, r, tmpNormal);
            const n11 = vertexNormal(i + 1, r + 1, tmpNormal);
            const n01 = vertexNormal(i, r + 1, tmpNormal);
            for (const vn of [n00, n10, n11, n00, n11, n01]) normals.push(vn.x, vn.y, vn.z);
        }
        below0 = below1;
    }

    // Orientation check: ensure strip winding is consistent with the
    // face's boundary winding. Compute a Newell normal from the
    // topological corner vertices. If the first non-degenerate strip
    // normal disagrees, reverse the winding of every triangle (swap
    // vertices 1 and 2) AND negate all normals. Reversing winding is
    // what makes the GPU's front/back classification correct; negating
    // the normal attribute keeps the lighting math consistent.
    let reversed = false;
    if (normals.length >= 3) {
        const newellNormal = new Vector3();
        const corners: Vector3[] = [];
        for (const h of walkLoopStrict(face.outerLoop!, 'tessellateRuledFace')) {
            if (h.twin) corners.push(h.twin.vertex.position);
        }

        for (let ci = 0; ci < corners.length; ci++) {
            const ca = corners[ci];
            const cb = corners[(ci + 1) % corners.length];
            newellNormal.x += (ca.y - cb.y) * (ca.z + cb.z);
            newellNormal.y += (ca.z - cb.z) * (ca.x + cb.x);
            newellNormal.z += (ca.x - cb.x) * (ca.y + cb.y);
        }
        // The corners' raw Newell ([L⁴]) against Family 5's deriver on
        // their own extent, 1e-12 at unit extent as before (ADR-083 Wave 1).
        if (newellNormal.lengthSq() > degenerateLoopAreaFloorSq(corners, PATH_NORMAL_AREA_CALIBRATION)) {
            newellNormal.normalize();
            // All cells degenerate: no strip normal; keep the winding.
            if (firstCellNormal && firstCellNormal.dot(newellNormal) < 0) {
                reversed = true;
                // Reverse winding: swap vertices 1 and 2 in each triangle.
                for (let ti = 0; ti < positions.length; ti += 9) {
                    // Swap positions[ti+3..5] with positions[ti+6..8]
                    let tmp: number;
                    tmp = positions[ti + 3]; positions[ti + 3] = positions[ti + 6]; positions[ti + 6] = tmp;
                    tmp = positions[ti + 4]; positions[ti + 4] = positions[ti + 7]; positions[ti + 7] = tmp;
                    tmp = positions[ti + 5]; positions[ti + 5] = positions[ti + 8]; positions[ti + 8] = tmp;
                    // The vertex normals travel with their vertices.
                    tmp = normals[ti + 3]; normals[ti + 3] = normals[ti + 6]; normals[ti + 6] = tmp;
                    tmp = normals[ti + 4]; normals[ti + 4] = normals[ti + 7]; normals[ti + 7] = tmp;
                    tmp = normals[ti + 5]; normals[ti + 5] = normals[ti + 8]; normals[ti + 8] = tmp;
                }
                // Negate all normals to match the new winding.
                for (let ni = 0; ni < normals.length; ni++) {
                    normals[ni] = -normals[ni];
                }
            }
        }
    }

    return {
        positions,
        normals,
        triangleVertexCount: positions.length / 3,
        railSamples: n,
        ...(R > 1 ? { rows } : {}),
        reversed,
    };
}

/** `u` values {@link railFaceMayTwist} probes the twist at. */
const TWIST_PROBE_U = [0.2, 0.5, 0.8] as const;

/**
 * Might `face` twist — is it a rail-pair face whose surface does not
 * unroll, so that {@link tessellateRuledFace} cuts it into rows once the
 * twist planner (`RuledTwistGrid`, lazy) is registered? Eager and cheap:
 * the normal part of `S_uv = B' − A'` by central differences at three
 * rulings, against `TOLERANCES.developability` of the face's own size. A
 * cylinder, cone, flat quad or any torsal wall answers `false` (up to
 * rounding); so does a face with holes (the grid fill draws it) or a
 * face the strip would not draw.
 * @internal
 */
export function railFaceMayTwist(mesh: HalfEdgeMesh, face: Face): boolean {
    if (!hasRails(face.surface) || face.innerLoops.length > 0) return false;
    const { railA, railB } = face.surface;
    if (railA.face !== face || railB.face !== face) return false;
    if (isEffectivelyPlanar(mesh, face)) return false;
    const h = 1 / 64;
    for (const u of TWIST_PROBE_U) {
        const [a0, a1, a2] = sampleHalfEdgeAtParameters(railA, [u - h, u, u + h]);
        const [b0, b1, b2] = sampleHalfEdgeAtParameters(railB, [1 - u + h, 1 - u, 1 - u - h]);
        if (!a0 || !a1 || !a2 || !b0 || !b1 || !b2) return true;
        const dA = new Vector3().subVectors(a2, a0);
        const dB = new Vector3().subVectors(b2, b0);
        const su = dA.clone().add(dB).multiplyScalar(0.5);
        const sv = new Vector3().subVectors(b1, a1).multiplyScalar(2 * h);
        const n = new Vector3().crossVectors(su, sv);
        const len = n.length();
        if (!(len > 0)) continue;
        const twist = Math.abs(dB.sub(dA).dot(n)) / len;
        if (twist > TOLERANCES.developability * (su.length() + sv.length())) return true;
    }
    return false;
}

/**
 * Does `mesh` hold a face {@link tessellateRuledFace} would cut into rows
 * once the twist planner loads, while it has not? The viewport starts the
 * load (the developed-arc chunk registers it) and draws again when it
 * lands; before that the face is drawn one row deep, as it always was.
 * @internal
 */
export function meshAwaitsTwistGrid(mesh: HalfEdgeMesh): boolean {
    if (ruledGridOrNull()) return false;
    for (const f of mesh.faces.values()) if (railFaceMayTwist(mesh, f)) return true;
    return false;
}

/**
 * Build a triangle fan around an arc edge, fanning from the arc's
 * tessellated samples to a fan-center point. Returns a flat positions
 * array (xyz triples, length % 9 === 0 — three vertices per triangle).
 *
 * The samples include both arc endpoints, so the fan covers every chord
 * between consecutive samples joined to the fan center. CCW winding is
 * not enforced here — `raycastFace` uses two-sided triangle intersection
 * (`backfaceCulling = false`), which works regardless of winding.
 *
 * Returns an empty array when the arc has fewer than 2 samples (which
 * would produce no triangles) — callers should treat that as "no fan".
 */
function buildArcFanTriangles(
    samples: Vector3[],
    fanCenter: Vector3,
): number[] {
    const positions: number[] = [];
    if (samples.length < 2) return positions;
    for (let i = 0; i < samples.length - 1; i++) {
        const a = samples[i];
        const b = samples[i + 1];
        positions.push(fanCenter.x, fanCenter.y, fanCenter.z);
        positions.push(a.x, a.y, a.z);
        positions.push(b.x, b.y, b.z);
    }
    return positions;
}

/** Scratch sphere for {@link rayMissesFaceSphere} (`raycastFace` is synchronous and never re-entered). */
const PICK_SPHERE: FaceBoundingSphere = { cx: 0, cy: 0, cz: 0, maxRsq: Infinity };

/**
 * Does `ray` provably miss `face`? The ray's closest approach to the face's
 * conservative bounding sphere (`computeFaceBoundingSphere`) is farther than
 * its radius, or the sphere lies wholly behind the origin. `false` whenever
 * the sphere is unbounded.
 */
function rayMissesFaceSphere(face: Face, vertices: readonly Vertex[], ray: Ray): boolean {
    computeFaceBoundingSphere(face, vertices, PICK_SPHERE);
    const r2 = PICK_SPHERE.maxRsq;
    if (!(r2 < Infinity)) return false;
    const o = ray.origin, d = ray.direction;
    const dl2 = d.x * d.x + d.y * d.y + d.z * d.z;
    if (!(dl2 > 0)) return false;
    const wx = PICK_SPHERE.cx - o.x, wy = PICK_SPHERE.cy - o.y, wz = PICK_SPHERE.cz - o.z;
    const w2 = wx * wx + wy * wy + wz * wz;
    const along = (wx * d.x + wy * d.y + wz * d.z) / Math.sqrt(dl2);
    // Origin outside the sphere and the sphere behind it.
    if (along < 0 && w2 > r2) return true;
    return w2 - along * along > r2;
}

/**
 * ADR-108 K2.2 — the exact pick, when its lazy chunk is loaded: `true` /
 * `false` is the answer; `null` means "not loaded, or cannot answer this
 * face", and `raycastFace`'s tessellated path runs. The broad phase stays in
 * front: a ray that misses the face's conservative bounding sphere costs no
 * solve.
 */
function exactPick(face: Face, vertices: readonly Vertex[], ray: Ray, out: Vector3): boolean | null {
    const pick = developedArcImplOrNull()?.pick;
    if (!pick) return null;
    if (rayMissesFaceSphere(face, vertices, ray)) return false;
    return pick.raycastExact(face, ray, out);
}

/**
 * Is the exact pick loaded? A planar face asks this only at its first curved
 * boundary edge (`raycastPlanarTrimmedFace`'s `deferCurved`), so a
 * straight-edged face never touches the lazy chunk.
 */
function exactLoaded(): boolean {
    return developedArcImplOrNull() !== null;
}

/**
 * Raycast a face: the nearest point where `ray` meets the TRIMMED face.
 *
 * **Exact (ADR-108 K2.2).** Every curved face (`ruled` / `developable-bezier`
 * with curved rails or a twist, `host-patch`, `trimmed-rail`,
 * `tangent-developable`, `rational-bezier-bicubic-patch`,
 * `nurbs-surface-bicubic`), and a planar face whose answer depends on a
 * curved boundary edge, is answered by `intersectCurveFace` with a ray
 * (`ExactFacePick.ts`): the hit lies ON the true surface, and every loop —
 * holes in the grid kinds included — is trimmed in its own form. The
 * conservative bounding-sphere reject (`computeFaceBoundingSphere`) runs in
 * front, so a ray that cannot reach the face costs no solve. The solver
 * rides in the developed-arc evaluator's lazy chunk; until it loads (and
 * whenever it refuses a face) the tessellated picks described below answer,
 * as they did before, and the first curved pick starts the load.
 *
 * **Planar, straight-edged** (and the ADR-003 quads that carry a `ruled`
 * descriptor but are flat, i.e. every cuboid side): ray ∩ face plane, then
 * point-in-TRIMMED-region, concave-correct — exact as it stands (the plane
 * hit and the polygon test are both exact), so it stays on the eager path
 * at its old cost. See {@link raycastPlanarTrimmedFace} for why the
 * corner-vertex triangle fan it replaced was wrong three ways (arc edges,
 * holes, concavity).
 *
 * Writes the nearest hit (by distance from ray origin) into `out` and
 * returns true when any hit is found. Shared by the host's snapping
 * on-face snap and occlusion test, the Offset / Revolve / Loft / Sweep along path
 * hover picks, and the wall-depth probes in `Shell`, `SubRegionExtrude` and
 * `OffsetPlan` — so "hit" must mean "on the face", not "on its corner fan".
 *
 * **Dispatch order for rail-carrying faces.** Straight rails ⇒ try the
 * plane first under the STRICT band: a flat quad is answered exactly (and
 * its holes honored), at a fraction of any curved solve's cost; a twisted
 * quad fails the band and takes the exact pick. Curved rails ⇒ the exact
 * pick.
 *
 * **Before the lazy chunk loads (the tessellated fallback).** A curved face
 * intersects its tessellated strip / grid (nearest hit). A strip that
 * tessellated is definitive — the corner fan is NOT a backstop for it (on a
 * digon cylinder band the four corners span the flat seam plane). A holed
 * rail-pair strip and a `host-patch` use `CurvedFacePick` (same chunk, so
 * before it loads a holed strip picks untrimmed and a patch is not
 * pickable). A planar face's curved boundary edges are densified.
 *
 * **Monogon and digon support (ADR-026 Phase 3 step 1).** A planar monogon
 * (a `makeCircleEdge` disk) or digon (lens / half-disk) has fewer than 3
 * corners; the planar path takes its plane from the DENSIFIED boundary, so
 * they need no special case. The arc-fan code below is retained only as the
 * fallback for a boundary that is not within the planarity band of one
 * plane.
 *
 * **Fallback (never throws from a pick).** A descriptor-less face whose
 * boundary is not planar within the kernel band, a degenerate boundary, or
 * a corrupt loop falls back to the legacy fans over the caller's
 * `vertices`. Those are approximate (that is the defect this function used
 * to have everywhere) but cannot make a face unpickable that was pickable.
 * @internal
 */
export function raycastFace(
    face: Face,
    vertices: Vertex[],
    ray: Ray,
    out: Vector3,
): boolean {
    // Shared helper: raycast a flat positions array of triangle triples.
    const raycastTris = (positions: number[]): boolean => {
        const tmpA = new Vector3();
        const tmpB = new Vector3();
        const tmpC = new Vector3();
        const tmpHit = new Vector3();
        let bestDist = Infinity;
        for (let i = 0; i + 8 < positions.length; i += 9) {
            tmpA.set(positions[i], positions[i + 1], positions[i + 2]);
            tmpB.set(positions[i + 3], positions[i + 4], positions[i + 5]);
            tmpC.set(positions[i + 6], positions[i + 7], positions[i + 8]);
            if (rayTriangle(ray, tmpA, tmpB, tmpC, false, tmpHit)) {
                const d = tmpHit.distanceTo(ray.origin);
                if (d < bestDist) {
                    bestDist = d;
                    out.copy(tmpHit);
                }
            }
        }
        return bestDist < Infinity;
    };

    if (hasRails(face.surface)) {
        const { railA, railB } = face.surface;
        if (railA.curve.type === 'line' && railB.curve.type === 'line') {
            // ADR-003: every quad carries rails, flat or not. A flat one is
            // a planar face and gets the planar answer (exact when every
            // edge it reads is straight; a curved hole defers to the exact
            // pick).
            const flat = raycastPlanarTrimmedFace(face, vertices, ray, out, 'strict', exactLoaded);
            if (flat === 'hit' || flat === 'miss') return flat === 'hit';
            if (flat === 'curved') {
                const e = exactPick(face, vertices, ray, out);
                if (e !== null) return e;
                const again = raycastPlanarTrimmedFace(face, vertices, ray, out, 'strict');
                if (again !== 'not-planar') return again === 'hit';
            }
        }
        const e = exactPick(face, vertices, ray, out);
        if (e !== null) return e;
        const strip = tessellateRuledFace(face);
        if (strip && strip.positions.length >= 9) {
            // ADR-026 4c-5 — holes are trimmed in `(u, v)` (lazy chunk;
            // until it loads, the untrimmed nearest hit as before).
            if (face.innerLoops.length > 0) {
                const trimmed = developedArcImplOrNull()?.pick.raycastHoledStrip(face, strip, ray, out);
                if (trimmed != null) return trimmed;
            }
            return raycastTris(strip.positions);
        }
        // No strip could be built (rails off the loop, degenerate
        // sampling) — fall through to the planar path / legacy fans.
    } else if (isRuledChain(face.surface)) {
        // ADR-100 amendment — an n-sided ruled face: flat, the planar
        // answer; twisted, its strip (the triangles the viewport draws).
        const flat = raycastPlanarTrimmedFace(face, vertices, ray, out, 'strict', exactLoaded);
        if (flat === 'hit' || flat === 'miss') return flat === 'hit';
        const strip = tessellateRuledFace(face);
        if (strip && strip.positions.length >= 9) return raycastTris(strip.positions);
    } else if (face.surface.kind === 'host-patch') {
        const e = exactPick(face, vertices, ray, out);
        if (e !== null) return e;
        // ADR-026 4c-5 — a patch is picked on its host's strip. Not
        // pickable while the lazy chunk loads (its rim cannot even be
        // tessellated then); `null` (e.g. an offset cap) falls through.
        const pick = developedArcImplOrNull()?.pick;
        if (!pick) return false;
        const hit = pick.raycastHostPatch(face, ray, out);
        if (hit !== null) return hit;
    } else if (face.surface.kind === 'trimmed-rail') {
        // ADR-026 §G — a region of a rail-pair surface carried by value:
        // cast against that surface's own strip and keep a hit only inside
        // the face's loops in `(u, v)`. Its corners span nothing useful (a
        // band's chords, a seam), so nothing below applies; until the lazy
        // implementation lands the face is not pickable.
        const e = exactPick(face, vertices, ray, out);
        if (e !== null) return e;
        return trimmedRailImplOrNull()?.raycast(face, ray, out) ?? false;
    } else if (face.surface.kind === 'trimmed-patch') {
        // ADR-108 K4 — a region of a grid surface: the exact pick reads
        // its loops in `(u, v)`; not pickable until it loads.
        return exactPick(face, vertices, ray, out) ?? false;
    } else if (isTangentDevelopable(face.surface)) {
        const e = exactPick(face, vertices, ray, out);
        if (e !== null) return e;
        // ADR-031 F5c-kernel — raycast the actual tangent-developable
        // surface, not the flat corner-fan, so hover / on-face picking
        // tracks the bulge.
        const strip = tessellateTangentDevelopableFace(face);
        if (strip && strip.positions.length >= 9) return raycastTris(strip.positions);
    } else if (isRationalBezierBicubicPatchFace(face.surface)) {
        // ADR-009 F5a Phase 3d-kernel — raycast the bicubic patch's
        // tessellated surface so hover / on-face picking tracks the
        // doubly-curved geometry rather than the flat corner-fan.
        // Exact raycast against the patch (e.g. Bezier clipping) is
        // future work; tessellation is the same fallback used for
        // tangent-developable and ruled faces.
        const e = exactPick(face, vertices, ray, out);
        if (e !== null) return e;
        const strip = tessellateRationalBezierBicubicPatchFace(face);
        if (strip && strip.positions.length >= 9) return raycastTris(strip.positions);
    } else if (isNurbsSurfaceBicubicFace(face.surface)) {
        // ADR-035 Phase 1 — raycast the NURBS surface via its decomposed
        // Bezier-patch tessellation. Same tessellation-fallback pattern
        // as the bicubic patch case above. Exact NURBS raycast (Bezier
        // clipping per Sederberg–Nishita on each patch sub-cell, or
        // adaptive interval subdivision) is a future slice.
        const e = exactPick(face, vertices, ray, out);
        if (e !== null) return e;
        const strip = tessellateNurbsSurfaceBicubicFace(face);
        if (strip && strip.positions.length >= 9) return raycastTris(strip.positions);
    }

    // The planar path: the face's true trimmed region. Definitive whenever
    // the boundary lies in one plane (within the kernel's planarity band).
    // A curved boundary edge (outer, or a hole the hit falls in the outer
    // loop of) defers to the exact pick: the plane hit is exact either way,
    // but the in/out decision near an arc or a Bezier is then made on the
    // curve, not on its densified polyline.
    const planar = raycastPlanarTrimmedFace(face, vertices, ray, out, 'kernel-band', exactLoaded);
    if (planar === 'hit' || planar === 'miss') return planar === 'hit';
    if (planar === 'curved') {
        const e = exactPick(face, vertices, ray, out);
        if (e !== null) return e;
        const again = raycastPlanarTrimmedFace(face, vertices, ray, out, 'kernel-band');
        if (again !== 'not-planar') return again === 'hit';
    }

    // ---- Legacy fallbacks: boundary not within the band of one plane. ----

    // Monogon: tessellate the single arc and fan from rim samples to the
    // arc center.
    if (vertices.length === 1 && face.outerLoop && isArc(face.outerLoop.curve)) {
        const arc = face.outerLoop.curve;
        // Zero sentinel, relative to the center's magnitude (plan 041 P3).
        if (!(arc.radius > ZERO_ARC_RADIUS_REL * arc.center.length())) return false;
        const samples = tessellateArcAdaptive(arc, arcRaycastDeviation(arc.radius));
        const fan = buildArcFanTriangles(samples, arc.center);
        return raycastTris(fan);
    }

    // Digon: each arc edge contributes its own fan to its chord midpoint;
    // straight edges contribute nothing (a single line segment has zero
    // interior). The chord-midpoint anchor isn't exact for asymmetric arcs
    // but is robust enough that any ray hitting the lens region finds at
    // least one fan triangle.
    if (vertices.length === 2 && face.outerLoop) {
        const positions: number[] = [];
        let anyArc = false;
        for (const h of walkLoopStrict(face.outerLoop, 'raycastFace')) {
            if (isArc(h.curve)) {
                anyArc = true;
                const arc = h.curve;
                // Zero sentinel, as for the monogon above.
                if (arc.radius > ZERO_ARC_RADIUS_REL * arc.center.length()) {
                    const samples = tessellateArcAdaptive(arc, arcRaycastDeviation(arc.radius));
                    const originPos = h.twin ? h.twin.vertex.position : h.vertex.position;
                    const destPos = h.vertex.position;
                    const midpoint = new Vector3().addVectors(originPos, destPos).multiplyScalar(0.5);
                    const fan = buildArcFanTriangles(samples, midpoint);
                    for (const v of fan) positions.push(v);
                }
            }
        }
        if (anyArc && positions.length > 0) {
            if (raycastTris(positions)) return true;
        }
    }

    if (vertices.length < 3) return false;
    const v0 = vertices[0].position;
    const tmpHit = new Vector3();
    let bestDist = Infinity;
    for (let i = 1; i < vertices.length - 1; i++) {
        const v1 = vertices[i].position;
        const v2 = vertices[i + 1].position;
        if (rayTriangle(ray, v0, v1, v2, false, tmpHit)) {
            const d = tmpHit.distanceTo(ray.origin);
            if (d < bestDist) {
                bestDist = d;
                out.copy(tmpHit);
            }
        }
    }
    return bestDist < Infinity;
}

/**
 * Helper: identify the straight "ruling" half-edges on a ruled face's
 * boundary loop — everything that isn't a rail. Used by consumers that
 * need to iterate the rulings specifically (e.g. for rendering the
 * strip's side edges as hard lines). Returns an empty array if the
 * face isn't ruled.
 * @internal
 */
export function getRulingHalfEdges(face: Face): HalfEdge[] {
    if (!hasRails(face.surface)) return [];
    const { railA, railB } = face.surface;
    const rulings: HalfEdge[] = [];
    if (!face.outerLoop) return rulings;
    let h: HalfEdge = face.outerLoop;
    do {
        if (h !== railA && h !== railB) rulings.push(h);
        h = h.next!;
    } while (h !== face.outerLoop);
    return rulings;
}

/**
 * Default tessellation density along each parameter direction for a
 * tangent-developable face. The math substrate's
 * `tessellateTangentDevelopable` accepts `densityT` and `densityS` and
 * returns a `(densityT + 1) × (densityS + 1)` sample grid. The density
 * is matched to the renderer's typical chord-arc deviation (the same
 * spirit as `MIN_RULED_SUBDIVISIONS`) — 16 across `t` captures the
 * directrix shape, 4 across `s` is sufficient for a ruling strip since
 * the surface is linear in `s`.
 */
const TANGENT_DEVELOPABLE_DENSITY_T = 16;
const TANGENT_DEVELOPABLE_DENSITY_S = 4;

/**
 * ADR-031 F5c-kernel — tessellate a tangent-developable face into a
 * triangulated quad grid.
 *
 * The surface is `S(t, s) = c(t) + s · c'(t)` over `(t, s) ∈ [0, 1]
 * × sRange`. We sample the math substrate's
 * `tessellateTangentDevelopable` on a `(N + 1) × (M + 1)` grid (default
 * 17 × 5 — 16 subdivisions across `t` and 4 across `s`) and emit two
 * triangles per quad cell.
 *
 * Returns `null` if the face is not tangent-developable, or if the
 * sample grid is degenerate.
 *
 * Note: the surface is singular along the edge of regression at
 * `s = 0`. If the face's `sRange` straddles or includes 0, the row at
 * `s = 0` will collapse to the directrix and produce zero-area
 * triangles in that band. The math substrate evaluates this correctly
 * — callers that want a clean strip should choose `sRange` so the
 * patch lies entirely on one side of the directrix (typically
 * `sRange[0] > 0`).
 * @internal
 */
export function tessellateTangentDevelopableFace(
    face: Face,
    densityT: number = TANGENT_DEVELOPABLE_DENSITY_T,
    densityS: number = TANGENT_DEVELOPABLE_DENSITY_S,
): RuledStripGeometry | null {
    if (!isTangentDevelopable(face.surface)) return null;

    let grid: Vector3[];
    try {
        grid = tessellateTangentDevelopable(
            faceSurfaceToMathSurface(face.surface),
            densityT,
            densityS,
        );
    } catch {
        return null;
    }
    const cols = densityS + 1;
    const rows = densityT + 1;
    if (grid.length !== rows * cols) return null;

    const positions: number[] = [];
    const normals: number[] = [];

    const tmpEdge1 = new Vector3();
    const tmpEdge2 = new Vector3();
    const tmpNormal = new Vector3();

    // Walk the grid in (t, s) row-major order. Each cell (i, j)
    // covers the quad [a, b, c, d] where:
    //   a = grid[(i) * cols + j]       (t_i, s_j)
    //   b = grid[(i + 1) * cols + j]   (t_{i+1}, s_j)
    //   c = grid[(i + 1) * cols + j+1] (t_{i+1}, s_{j+1})
    //   d = grid[(i) * cols + j+1]     (t_i, s_{j+1})
    // Emit two CCW triangles: (a, b, c) + (a, c, d).
    for (let i = 0; i < rows - 1; i++) {
        for (let j = 0; j < cols - 1; j++) {
            const a = grid[i * cols + j];
            const b = grid[(i + 1) * cols + j];
            const c = grid[(i + 1) * cols + (j + 1)];
            const d = grid[i * cols + (j + 1)];

            // Quad normal from (b - a) × (d - a).
            tmpEdge1.subVectors(b, a);
            tmpEdge2.subVectors(d, a);
            tmpNormal.crossVectors(tmpEdge1, tmpEdge2);
            const len = tmpNormal.length();
            if (len > NORMAL_DEGENERACY_EPS) tmpNormal.divideScalar(len);
            else tmpNormal.set(0, 0, 1);

            // Tri 1: a, b, c
            positions.push(a.x, a.y, a.z);
            positions.push(b.x, b.y, b.z);
            positions.push(c.x, c.y, c.z);
            // Tri 2: a, c, d
            positions.push(a.x, a.y, a.z);
            positions.push(c.x, c.y, c.z);
            positions.push(d.x, d.y, d.z);

            for (let k = 0; k < 6; k++) {
                normals.push(tmpNormal.x, tmpNormal.y, tmpNormal.z);
            }
        }
    }

    if (positions.length === 0) return null;

    return {
        positions,
        normals,
        triangleVertexCount: positions.length / 3,
    };
}

/**
 * Default tessellation density along each parameter direction for a
 * rational bicubic Bezier patch face. The math substrate's
 * `tessellateRationalBezierBicubic` returns a `(density + 1)²` grid of
 * samples in `(u, v)`. The patch is doubly curved in general, so we
 * pick a density similar to the tangent-developable's directrix
 * density — 12 subdivisions on each axis (= 144 quads = 288 triangles)
 * captures moderate curvature without ballooning the GPU buffer.
 *
 * Exact-curvature-driven adaptive tessellation (chord-deviation per
 * `(u, v)` cell with quad-tree refinement) is a future slice; this
 * uniform density matches the renderer's other curved-face baselines.
 */
const RATIONAL_BEZIER_BICUBIC_DENSITY = 12;

/**
 * ADR-009 F5a Phase 3d-kernel — tessellate a rational bicubic Bezier
 * patch face into a triangulated quad grid.
 *
 * The surface is `S(u, v)` parameterized over `[0, 1]²`. We sample the
 * math substrate's `tessellateRationalBezierBicubic` on a `(N + 1)²`
 * grid and emit two CCW triangles per quad cell, with per-quad flat
 * normals from the cross product of two strip edges. The renderer's
 * shader is two-sided so sign doesn't strictly matter — we compute it
 * consistently so lit previews look correct.
 *
 * Returns `null` if the face is not a rational bicubic Bezier patch,
 * or if the math substrate's tessellator throws (malformed control /
 * weight arrays).
 *
 * Note that **the surface is generally not developable** — Gaussian
 * curvature varies across the patch. The renderer treats the color
 * uniformly per face (or per curvature heatmap value, when wired);
 * the strip is just a triangulation of the analytic surface.
 * @internal
 */
export function tessellateRationalBezierBicubicPatchFace(
    face: Face,
    density: number = RATIONAL_BEZIER_BICUBIC_DENSITY,
): RuledStripGeometry | null {
    if (!isRationalBezierBicubicPatchFace(face.surface)) return null;

    let grid: Vector3[];
    try {
        grid = tessellateRationalBezierBicubic(
            rationalBezierBicubicPatchFaceToMathPatch(face.surface),
            density,
        );
    } catch {
        return null;
    }
    const stride = density + 1;
    if (grid.length !== stride * stride) return null;

    const positions: number[] = [];
    const normals: number[] = [];
    // ADR-028 R4 slice 3 — smooth shading: the surface's own unit normal
    // at every grid point (a sphere drawn with one normal per cell looked
    // faceted), or `null` where it degenerates and the cell's flat normal
    // is used instead.
    const vertexNormals = patchGridNormals(face.surface, density);

    const tmpEdge1 = new Vector3();
    const tmpEdge2 = new Vector3();
    const tmpNormal = new Vector3();

    // Walk the grid in (u, v) row-major order (`grid[i*stride + j]`
    // is the sample at `u = i / density`, `v = j / density`). Each
    // cell (i, j) covers the quad [a, b, c, d]:
    //   a = grid[i*stride + j]       (u_i,     v_j)
    //   b = grid[(i+1)*stride + j]   (u_{i+1}, v_j)
    //   c = grid[(i+1)*stride + j+1] (u_{i+1}, v_{j+1})
    //   d = grid[i*stride + j+1]     (u_i,     v_{j+1})
    // Emit two CCW triangles: (a, b, c) + (a, c, d).
    for (let i = 0; i < density; i++) {
        for (let j = 0; j < density; j++) {
            const a = grid[i * stride + j];
            const b = grid[(i + 1) * stride + j];
            const c = grid[(i + 1) * stride + (j + 1)];
            const d = grid[i * stride + (j + 1)];

            tmpEdge1.subVectors(b, a);
            tmpEdge2.subVectors(d, a);
            tmpNormal.crossVectors(tmpEdge1, tmpEdge2);
            const len = tmpNormal.length();
            if (len > NORMAL_DEGENERACY_EPS) tmpNormal.divideScalar(len);
            else tmpNormal.set(0, 0, 1);

            positions.push(a.x, a.y, a.z);
            positions.push(b.x, b.y, b.z);
            positions.push(c.x, c.y, c.z);
            positions.push(a.x, a.y, a.z);
            positions.push(c.x, c.y, c.z);
            positions.push(d.x, d.y, d.z);

            const corners = [i * stride + j, (i + 1) * stride + j, (i + 1) * stride + (j + 1), i * stride + j, (i + 1) * stride + (j + 1), i * stride + (j + 1)];
            for (const k of corners) {
                const n = vertexNormals?.[k] ?? tmpNormal;
                normals.push(n.x, n.y, n.z);
            }
        }
    }

    if (positions.length === 0) return null;

    return {
        positions,
        normals,
        triangleVertexCount: positions.length / 3,
    };
}

/**
 * The unit front normal `S_u × S_v` at every point of a patch's uniform
 * `(density + 1)²` grid, row-major as `tessellateRationalBezierBicubic`
 * lays it out. A row that is one point (a revolved cap's pole,
 * `patchPoleSide`) has `S_u = 0`: its normal is read off the tangents the
 * meridians arrive with, `S_v(0) × S_v(1)` there, turned to face as the
 * middle of the patch does. Any other point where the normal vanishes
 * is `null`.
 */
function patchGridNormals(s: RationalBezierBicubicPatchFaceSurface, density: number): (Vector3 | null)[] | null {
    const patch = rationalBezierBicubicPatchFaceToMathPatch(s);
    const stride = density + 1;
    const out: (Vector3 | null)[] = [];
    const pole = patchPoleSide(s.controls);
    const mid = (() => {
        const { su, sv } = rationalBezierBicubicPartials(patch, 0.5, 0.5);
        return su.cross(sv);
    })();
    let poleNormal: Vector3 | null = null;
    if (pole) {
        const a = rationalBezierBicubicPartials(patch, 0, pole.v).sv;
        const b = rationalBezierBicubicPartials(patch, 1, pole.v).sv;
        const n = a.cross(b);
        if (n.lengthSq() > 0) poleNormal = (n.dot(mid) < 0 ? n.negate() : n).normalize();
    }
    try {
        for (let i = 0; i <= density; i++) {
            for (let j = 0; j <= density; j++) {
                const v = j / density;
                if (pole && v === pole.v) { out.push(poleNormal); continue; }
                const { su, sv } = rationalBezierBicubicPartials(patch, i / density, v);
                const n = su.cross(sv);
                const len = n.length();
                out.push(len > 0 ? n.divideScalar(len) : null);
            }
        }
    } catch {
        return null;
    }
    return out.length === stride * stride ? out : null;
}

/**
 * ADR-035 Phase 1 — default tessellation density per Bezier patch sub-
 * cell when tessellating a NURBS surface face. The math substrate
 * `decomposeNurbsSurfaceToRationalBezierPatches` partitions the surface
 * into a `numPiecesU × numPiecesV` grid of rational bicubic Bezier
 * patches; each patch is then tessellated at this density via
 * `tessellateRationalBezierBicubic`. So the total tessellation grid is
 * `(numPiecesU * density + 1) × (numPiecesV * density + 1)` after
 * de-duplicating shared seams.
 *
 * Picked smaller (per-patch) than the standalone bicubic patch density
 * because each NURBS surface decomposes into multiple patches and the
 * total sample count is multiplicative. 8 subdivisions per patch
 * captures moderate curvature within each patch without exploding the
 * vertex count for surfaces with multiple internal knots.
 */
const NURBS_SURFACE_BICUBIC_DENSITY_PER_PATCH = 8;

/**
 * ADR-035 Phase 1 — tessellate a NURBS surface face into a triangulated
 * grid by decomposing the surface into rational bicubic Bezier patches
 * (lazy + cached) and tessellating each.
 *
 * **Lazy + cached decomposition.** First call populates
 * `face.surface.cachedPatches` via
 * `decomposeNurbsSurfaceToRationalBezierPatches`; subsequent calls
 * reuse the cached grid. The cache lives for the entire face lifetime
 * in Phase 1 because the surface is immutable after construction. The
 * cache invalidation policy will be revisited when NURBS surface
 * mutation lands.
 *
 * **Per-patch tessellation.** Each cached patch is tessellated at
 * `NURBS_SURFACE_BICUBIC_DENSITY_PER_PATCH` via the math substrate's
 * `tessellateRationalBezierBicubic`. Adjacent patches share seam
 * vertices in 3D (Phase 3d-math guarantees position equality at the
 * shared boundaries); this tessellation emits each patch's triangles
 * independently — adjacent quads in adjacent patches have coincident
 * boundary vertices but the strip is still watertight at render time
 * (per-vertex shading just produces small redundant emissions across
 * the seam). De-duplicating shared seam vertices is a follow-up
 * optimization that doesn't affect correctness.
 *
 * Returns `null` if the face is not a NURBS surface face, if the
 * decomposition throws, or if the math substrate's tessellator throws
 * (which it shouldn't on a builder-validated face — defensive).
 * @internal
 */
export function tessellateNurbsSurfaceBicubicFace(
    face: Face,
    densityPerPatch: number = NURBS_SURFACE_BICUBIC_DENSITY_PER_PATCH,
): RuledStripGeometry | null {
    if (!isNurbsSurfaceBicubicFace(face.surface)) return null;
    const nurbsSurfaceDescriptor = face.surface;

    // Lazy decomposition + cache. The cache is set-once in Phase 1
    // because the NURBS surface is immutable after construction.
    let patches = nurbsSurfaceDescriptor.cachedPatches;
    if (!patches) {
        try {
            const decomposed = decomposeNurbsSurfaceToRationalBezierPatches(
                nurbsSurfaceDescriptor.surface,
            );
            patches = decomposed;
            // Persist on the descriptor. The interface field is
            // optional (`cachedPatches?`) — we mutate the live face
            // surface object so the cache persists across calls. The
            // mutation is a single property write; safe under the
            // builder's guarantee that the descriptor is owned by the
            // face.
            (nurbsSurfaceDescriptor as {
                cachedPatches?: typeof decomposed;
            }).cachedPatches = decomposed;
        } catch {
            return null;
        }
    }

    const positions: number[] = [];
    const normals: number[] = [];

    const tmpEdge1 = new Vector3();
    const tmpEdge2 = new Vector3();
    const tmpNormal = new Vector3();

    // Walk every patch in the grid. For each patch we sample the math
    // substrate and emit two triangles per (u, v)-cell, exactly the
    // same pattern as `tessellateRationalBezierBicubicPatchFace` above.
    const numPiecesU = patches.length;
    const numPiecesV = patches[0]?.length ?? 0;
    for (let pi = 0; pi < numPiecesU; pi++) {
        for (let pj = 0; pj < numPiecesV; pj++) {
            const patch = patches[pi][pj];
            let grid: Vector3[];
            try {
                grid = tessellateRationalBezierBicubic(patch, densityPerPatch);
            } catch {
                return null;
            }
            const stride = densityPerPatch + 1;
            if (grid.length !== stride * stride) return null;
            for (let i = 0; i < densityPerPatch; i++) {
                for (let j = 0; j < densityPerPatch; j++) {
                    const a = grid[i * stride + j];
                    const b = grid[(i + 1) * stride + j];
                    const c = grid[(i + 1) * stride + (j + 1)];
                    const d = grid[i * stride + (j + 1)];

                    tmpEdge1.subVectors(b, a);
                    tmpEdge2.subVectors(d, a);
                    tmpNormal.crossVectors(tmpEdge1, tmpEdge2);
                    const len = tmpNormal.length();
                    if (len > NORMAL_DEGENERACY_EPS) tmpNormal.divideScalar(len);
                    else tmpNormal.set(0, 0, 1);

                    positions.push(a.x, a.y, a.z);
                    positions.push(b.x, b.y, b.z);
                    positions.push(c.x, c.y, c.z);
                    positions.push(a.x, a.y, a.z);
                    positions.push(c.x, c.y, c.z);
                    positions.push(d.x, d.y, d.z);

                    for (let k = 0; k < 6; k++) {
                        normals.push(tmpNormal.x, tmpNormal.y, tmpNormal.z);
                    }
                }
            }
        }
    }

    if (positions.length === 0) return null;

    return {
        positions,
        normals,
        triangleVertexCount: positions.length / 3,
    };
}
