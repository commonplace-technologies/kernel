/**
 * CurvedSurfaceBuilders — the curved-surface BUILDER family for
 * {@link HalfEdgeMesh}.
 *
 * Stage 3 of the carve-up: a pure mechanical extraction of
 * the generative-surface builders out of the 10k-line god-class. The
 * class facade (`HalfEdgeMesh.extrudeFace`, `.loftBetweenEdges`, …)
 * delegates here; signatures and semantics are byte-identical to the
 * pre-extraction implementations.
 *
 * What lives here:
 * - {@link extrudeFace} + its private dispatch targets
 *   `extrudeFaceApexCollapse` (ADR-002 Level 2b) and
 *   `extrudeFaceTangentDevelopable` (ADR-031 F5c-kernel + ADR-014).
 * - {@link loftBetweenEdges} (ADR-027), {@link weldSeamRingsToTube}
 *   (ADR-028), {@link revolveOpenProfileRings} (ADR-028).
 * - {@link makeDevelopableBezierFace} / {@link makeDevelopableBezierFaceFromRail}
 *   (ADR-009 F2/F3a), {@link makeTangentDevelopableFace} + its
 *   Bezier / rational-or-NURBS branches (ADR-031 F5c §8),
 *   {@link makeRationalBezierBicubicPatchFace} (ADR-009 F5a Phase 3d),
 *   {@link makeNurbsSurfaceBicubicFace} (ADR-035 Phase 1).
 * - {@link offsetFace}; its pure plane math is in `FrameInsetMath.ts`.
 * - The builder-only module helpers (directrix clones, NURBS boundary
 *   extraction, knot-vector validation) — their sole callers moved
 *   with them per the call-graph rule.
 *
 * What deliberately does NOT live here (the plan boundary):
 * - Topology-mutation primitives the builders call — `addVertex`,
 *   `createHalfEdgePair`, `linkEdgePairAtVertex`, `indexFace`,
 *   spatial-index writes — stay on the class; this module calls back
 *   through the mesh reference.
 * - The fan-sort family (ADR-053), slit / inner-loop machinery
 *   (ADR-058 Path Y), `splitFace`, and validator hooks — they ARE the
 *   topology kernel.
 * - The containment family (`pointInFaceTrimmed` + planar/ruled
 *   branches) — that is stage 4's `PointLocation.ts` scope.
 */
import { trimmedRailImplOrNull } from './TrimmedRailCore';
import { poleFaceSurface } from './RevolvePoleFaces';
import { registerCurvedSurfaceBuilders } from './CurvedSurfaceBuildersCore';
import { attachWire, removeFromRing, writeRingAroundFaces, writeRingFromThreading } from './VertexRing';
import { joinBoundaryAt } from './BoundaryJoin';
import { OUTSET_BLOCKED, outsetFrameSide } from './FrameOutset';
import { linkNext, rerootLoops, setHalfEdgeFace, setOutgoing, threadLoops } from './LinkSplice';
import { developedArcImplOrNull } from './DevelopedArcCore';
import { isIntrinsicPatchFace } from './HostPatchCore';
import { newEntityId } from './EntityId';
import { Vector3 } from '../math/linear';
import type { ArcCurve, BezierCurve, EdgeCurve, EllipseCurve, RationalBezierCubic, RationalBezierGeneralEdgeCurve } from './EdgeCurve';
import { ellipseNormal } from '../math/EllipseMath';
import { LINE_CURVE, isArc, isBezier } from './EdgeCurve';
import { isBezierKind, type BezierKindCurve } from './CurvedEdgeGeometry';
import type { NurbsCurveCubic } from '../math/NurbsMath';
import { decomposeNurbsToRationalBeziers } from '../math/NurbsMath';
import type { NurbsSurfaceBicubic } from '../math/NurbsSurfaceMath';
import { surfaceNormalTangentDevelopable } from '../math/TangentDevelopableMath';
import { tangentDevelopableBoundaryPieces } from '../math/TangentDevelopableBoundary';
import type { DevelopableBezierSurface, FaceSurface, RuledFaceSurface, TangentDevelopableFaceSurface } from './FaceSurface';
import { faceSurfaceToMathSurface, hasRails, isDevelopableBezier, isTangentDevelopable, makeQuadRuledSurface } from './FaceSurface';
import {
    isLangRoschelDevelopable,
    makeDevelopablePartner,
    type RulingFamily,
} from '../math/BezierMath';
import { TOLERANCES } from '../math/KernelTolerances';
import { developableStripFolds } from './DevelopableStripFold';
import type { HalfEdgeMesh, Vertex, HalfEdge, Face } from './HalfEdgeMesh';
import { taperPivot } from './TaperPivot';
import { isUnitLengthNormal } from './FaceDetection';
import { DegenerateFaceNormal } from './DegeneracyErrors';
import { cloneNurbsCubic, cloneRationalBezierCubic } from './DirectrixClone';
import { degenerateDistanceFloor, scaleFor } from '../math/ScaleRelativeTolerance';
import { collectFaceWires } from './FaceWires';
import { edgeOf, edgeStoresRadialRing, halfEdgesOfEdge, requireRadialEdgeOps } from './RadialRingCore';
import { ANGULAR_RESOLUTION_SQ, UNIT_ZERO } from '../math/tolerances/basis';
import { INSET_HINT_REL, ZERO_INSET_REL, ZERO_LENGTH } from '../math/tolerances/halfEdge';
import { computeFrameInsetPositions, frameInsetIsInvalid, maxSafeFrameInset } from './FrameInsetMath';
import { newFace } from './KernelJournal';
import { loftBetweenEdges } from './LoftBetweenEdges';
import { carriedCopy, isCarriedCurve } from './PatchIntersectionCarry';
import { linkEdgePairAtVertex } from './VertexFanSort';
import { storeSenseLike } from './SelfLoopSense';
import { selfLoopArcForward } from './EdgeTessellation';
import { invalidateFaceSimpleCache } from './MeshFaceSimple';

// ─── ADR-031 F5c §8 — rational + NURBS directrix admission ─────────
//
// For a non-rational cubic directrix c(t), the constant-s boundary
// `B(t) = c(t) + s · c'(t)` is itself a cubic Bezier (§7). For a
// rational or NURBS directrix it is a degree-6 rational Bézier per
// directrix piece, written exactly (carriers K6,
// `math/TangentDevelopableBoundary.ts`); v1 of §8 sampled it as a
// 16-segment polyline.

/**
 * Squared distance under which every control of a net is one point (the
 * net collapsed). ADR-083: a zero sentinel, not a size test — the only
 * length to compare the spread with is the spread itself, so it stays
 * absolute (1e-12 as a length): `TOLERANCES.coincidentPathVertexLengthSq`,
 * the kernel's squared zero-length floor (ADR-041).
 */
const COINCIDENT_CONTROLS_TOL2 = TOLERANCES.coincidentPathVertexLengthSq;

/**
 * ADR-035 helper: validate a 1D clamped non-decreasing knot vector of
 * length `n + p + 1` for a degree-`p` NURBS with `n + 1` controls.
 *
 * Checks:
 *  - Non-decreasing.
 *  - Multiplicity `p + 1` at the start (`knots[0..p]` all equal).
 *  - Multiplicity `p + 1` at the end (`knots[end - p..end]` all equal).
 *  - Non-degenerate range (`knots[0] !== knots[end]`).
 *
 * Mirrors the math substrate's `validateKnotVector` in
 * `NurbsSurfaceMath.ts` but returns a boolean rather than throwing,
 * for use in `make*` builder rejection paths (return `null` on
 * malformed input rather than propagate the throw).
 *
 * `length` is not checked here — the caller is expected to validate
 * the array's length against `n + p + 1` before invoking this helper.
 */
function isValidClampedKnotVector(
    knots: readonly number[],
    p: number,
): boolean {
    if (knots.length < 2 * (p + 1)) return false;
    for (let i = 1; i < knots.length; i++) {
        if (!Number.isFinite(knots[i])) return false;
        if (knots[i] < knots[i - 1]) return false;
    }
    if (!Number.isFinite(knots[0])) return false;
    const k0 = knots[0];
    for (let i = 1; i <= p; i++) {
        if (knots[i] !== k0) return false;
    }
    const kEnd = knots[knots.length - 1];
    for (let i = knots.length - p - 1; i < knots.length - 1; i++) {
        if (knots[i] !== kEnd) return false;
    }
    if (k0 === kEnd) return false;
    return true;
}

/**
 * ADR-035 helper: extract a 1D cubic NURBS curve along the u-direction
 * (varying `i`) at a fixed `j` from a bicubic NURBS surface. Used by
 * `makeNurbsSurfaceBicubicFace` to derive the v=0 and v=1 boundary
 * NURBS curves (each is a cubic NURBS in u at the fixed j-column of
 * the surface's `countU × countV` net).
 *
 * The returned curve uses `surface.knotsU` directly (NURBS curves along
 * the u-direction share the surface's u-knot vector — the tensor-
 * product property) and pulls controls + weights from the
 * `surface.controls[i * countV + j]` strided column. Caller can pass
 * the result straight to `decomposeNurbsToRationalBeziers`.
 */
function boundaryNurbsAlongU(
    surface: NurbsSurfaceBicubic,
    j: number,
): NurbsCurveCubic {
    const controls: Vector3[] = [];
    const weights: number[] = [];
    for (let i = 0; i < surface.countU; i++) {
        const idx = i * surface.countV + j;
        controls.push(surface.controls[idx]);
        weights.push(surface.weights[idx]);
    }
    return {
        degree: 3,
        controls,
        weights,
        knots: [...surface.knotsU],
    };
}

/**
 * ADR-035 helper: extract a 1D cubic NURBS curve along the v-direction
 * (varying `j`) at a fixed `i` from a bicubic NURBS surface. Used by
 * `makeNurbsSurfaceBicubicFace` to derive the u=0 and u=1 boundary
 * NURBS curves.
 *
 * Pulls controls + weights from the `surface.controls[i * countV + j]`
 * contiguous row for the fixed `i`, with `j` varying. Uses
 * `surface.knotsV` directly.
 */
function boundaryNurbsAlongV(
    surface: NurbsSurfaceBicubic,
    i: number,
): NurbsCurveCubic {
    const controls: Vector3[] = [];
    const weights: number[] = [];
    for (let j = 0; j < surface.countV; j++) {
        const idx = i * surface.countV + j;
        controls.push(surface.controls[idx]);
        weights.push(surface.weights[idx]);
    }
    return {
        degree: 3,
        controls,
        weights,
        knots: [...surface.knotsV],
    };
}

/**
 * ADR-031 F5c-kernel + ADR-014 — clone a tangent-developable directrix
 * and translate every control by a constant offset vector. Used by
 * `extrudeFaceTangentDevelopable` to produce the top face's directrix:
 * uniform translation of a tangent-developable surface translates the
 * directrix by the same offset (the rulings have the same length and
 * direction; only the base curve moves).
 *
 * The function dispatches on the directrix's runtime tag — the three
 * shapes (non-rational `BezierCurve`, `RationalBezierCubic`,
 * `NurbsCurveCubic`) all carry their geometric position purely on the
 * control points, so a uniform-offset translation of those controls
 * produces the translated curve exactly. Weights and knots are
 * unchanged. The returned object is a deep copy — the source directrix
 * is left untouched.
 *
 * **Why deep-copy.** The face owns its directrix object reference (the
 * builder's snapshot pattern); reusing the source directrix's `Vector3`
 * instances would couple the source and top faces' geometry through
 * shared references, which a future caller-side mutation of either
 * would break.
 *
 * Also used by `planFaceTranslation` to move a slab's top in place.
 * @internal
 */
export function cloneTangentDevelopableDirectrixTranslated(
    directrix: BezierCurve | RationalBezierCubic | NurbsCurveCubic,
    offset: Vector3,
): BezierCurve | RationalBezierCubic | NurbsCurveCubic {
    if ('type' in directrix && directrix.type === 'bezier-cubic') {
        return {
            type: 'bezier-cubic',
            controls: [
                new Vector3().copy(directrix.controls[0]).add(offset),
                new Vector3().copy(directrix.controls[1]).add(offset),
                new Vector3().copy(directrix.controls[2]).add(offset),
                new Vector3().copy(directrix.controls[3]).add(offset),
            ],
        };
    }
    if ('type' in directrix && directrix.type === 'rational-bezier-cubic') {
        return {
            type: 'rational-bezier-cubic',
            controls: [
                new Vector3().copy(directrix.controls[0]).add(offset),
                new Vector3().copy(directrix.controls[1]).add(offset),
                new Vector3().copy(directrix.controls[2]).add(offset),
                new Vector3().copy(directrix.controls[3]).add(offset),
            ],
            weights: [
                directrix.weights[0],
                directrix.weights[1],
                directrix.weights[2],
                directrix.weights[3],
            ],
        };
    }
    if ('degree' in directrix && directrix.degree === 3 && 'knots' in directrix) {
        return {
            degree: 3,
            controls: directrix.controls.map(
                (c) => new Vector3().copy(c).add(offset),
            ),
            weights: [...directrix.weights],
            knots: [...directrix.knots],
        };
    }
    throw new Error(
        'cloneTangentDevelopableDirectrixTranslated: unsupported directrix shape; ' +
        "expected 'bezier-cubic', 'rational-bezier-cubic', or cubic NurbsCurveCubic.",
    );
}

/**
 * The direction {@link extrudeFace} moves a face's top loop along:
 * `computePathNormal` of the outer-loop corners, or — when that is
 * degenerate (a monogon / digon arc disk) — the first arc edge's plane
 * `normal`, turned to the loop's walk on a monogon (its stored sense).
 *
 * NOTE: on a digon that fallback is the arc's PARAMETER orientation, not
 * the loop's winding, so on a digon disk wound against its arcs (as
 * `detectFace` winds it) it points INTO the side the face faces away
 * from. Callers that need
 * the geometric outward normal (the Offset tool's `planOffset` /
 * `offsetSurface`) read `OffsetPlan.offsetFaceNormal` instead, and use
 * this function only to tell which way `extrudeFace` will actually go.
 * @internal
 */
export function extrudeFaceNormal(mesh: HalfEdgeMesh, face: Face): Vector3 {
    return loopExtrudeNormal(
        mesh,
        mesh.getFaceVertices(face, 'outer'),
        mesh.getFaceEdges(face, 'outer'),
    );
}

function loopExtrudeNormal(mesh: HalfEdgeMesh, verts: Vertex[], edges: HalfEdge[]): Vector3 {
    let normal = mesh.computePathNormal(verts);
    // Unit or not (ADR-083 Note S): `computePathNormal` returns the raw
    // sub-floor Newell vector for a degenerate loop, which on a large
    // loop is far above 1e-12.
    if (!isUnitLengthNormal(normal.lengthSq())) {
        // Digon/monogon fallback: use an arc edge's plane normal
        // on the outer loop (an ellipse's `U × V`, ADR-107: the same
        // convention, since `U = r·refAxis`, `V = r·(normal × refAxis)`).
        for (const be of edges) {
            if (isArc(be.curve)) {
                normal = be.curve.normal.clone().normalize();
                break;
            }
            if (be.curve.type === 'ellipse') {
                const n = ellipseNormal(be.curve);
                if (n) { normal = n; break; }
            }
        }
        // Curve sense: a whole conic (a monogon disc) is wound the way its
        // half walks it, so the loop's own winding names its side.
        const only = edges.length === 1 ? edges[0] : null;
        if (only && only.twin?.vertex === only.vertex && (only.curve.type === 'arc' || only.curve.type === 'ellipse')) {
            const turns = (only.curve.sweepAngle < 0 ? -1 : 1) * (selfLoopArcForward(only) ? 1 : -1);
            if (turns < 0) normal.negate();
        }
    }
    if (!isUnitLengthNormal(normal.lengthSq())) {
        // A loop of two or three corners in a line closed by Bézier edges (an imported flat face bounded by
        // B-spline curves): a planar curve's control points lie in its plane, so the loop through them names it.
        const pts: Vector3[] = [];
        for (const be of edges) {
            const from = be.twin!.vertex.position;
            pts.push(from);
            if (!isBezierKind(be.curve)) continue;
            const c = be.curve.controls;
            const forward = c[0].distanceToSquared(from) <= c[0].distanceToSquared(be.vertex.position);
            const inner = c.slice(1, -1);
            pts.push(...(forward ? inner : inner.reverse()));
        }
        const n = new Vector3();
        for (let i = 0; i < pts.length; i++) {
            const a = pts[i], b = pts[(i + 1) % pts.length];
            n.x += (a.y - b.y) * (a.z + b.z); n.y += (a.z - b.z) * (a.x + b.x); n.z += (a.x - b.x) * (a.y + b.y);
        }
        if (n.lengthSq() > 0) normal = n.normalize();
    }
    return normal;
}

/**
 * Extrudes a face along its normal, creating side walls and a new top face.
 *
 * Builds pillar edges from each base vertex to a new top vertex, connects
 * the top vertices into a closed loop (top face), and stitches quad side
 * faces between the base and top. The original face is consumed.
 *
 * **Arc edges (ADR-002):** when a base edge carries an arc curve, the
 * corresponding top edge receives an independent clone of that arc with
 * the same radius/sweep/normal, and the side face is tagged as a ruled
 * surface. The top arc's center is translated
 * by the extrude offset so that the top face geometry matches the base
 * face geometry. For interactive drag (distance === 0 at call time), the
 * caller must receive the list of top arc curves via the `out` parameter
 * and translate their centers in lockstep with the top vertex positions.
 *
 * **Tapered extrude (ADR-002 Level 2):** when `scale !== 1`, each top
 * vertex is moved toward/away from the base loop's `taperPivot` (the
 * center its arcs share, else its area centroid) by `scale`,
 * producing a frustum whose top cross-section is a scaled copy of the
 * base. Scaled top arcs have their center and radius scaled around the
 * same pivot. Arc-bounded side faces are tagged as ruled surfaces.
 * Straight-edge side faces remain planar
 * trapezoids (not tagged as ruled). `scale === 1` is Level 1 behavior
 * exactly.
 *
 * **Apex collapse (ADR-002 Level 2b):** when `scale === 0` (within
 * tolerance), rail B degenerates to a single apex vertex. The top face
 * disappears; each side face becomes a triangle sharing the apex.
 * A FREE face (no neighbor across any edge) is reused as the bottom
 * cap with reversed winding, so the result is a closed pyramid/cone
 * solid. A face that has a neighbor (the top of a closed box) is
 * removed and the fan takes its place. The apex vertex is
 * published on the `out` parameter as `apexVertex`, and `topFace` is
 * `undefined` (no top face exists). Callers can also retrieve the
 * apex from the returned vertex array (length 1 in this case).
 * `scale < 0` is still rejected.
 *
 * @param mesh - The mesh whose topology is read and mutated.
 * @param face - The face to extrude.
 * @param distance - Offset distance along the face normal. Zero creates
 *        topology only (useful for interactive drag).
 * @param out - Optional out-parameter receiving the top face, top arc
 *        curves, and (for apex collapse) the apex vertex.
 *        Safe to omit.
 * @param scale - Uniform scale factor applied to the top cross-section
 *        around the base loop's `taperPivot` (shared arc center, else
 *        area centroid). Default 1 (parallel extrude).
 *        Must be >= 0. `scale === 0` triggers the apex-collapse path.
 * @returns The newly created top vertices, in the same winding order as
 *          the original face vertices. For apex collapse, returns a
 *          single-element array containing the apex vertex.
 * @internal
 */
export function extrudeFace(
    mesh: HalfEdgeMesh,
    face: Face,
    distance: number,
    out?: { topFace?: Face; topArcCurves?: Array<ArcCurve | EllipseCurve>; topBezierCurves?: BezierKindCurve[]; apexVertex?: Vertex; carriedVertices?: Vertex[]; carriedPoints?: Vector3[] },
    scale: number = 1,
): Vertex[] {
    // ADR-009 F4 follow-up (2026-05-10) — developable-bezier
    // sources are now supported. The Bezier-cloning branch in
    // step 2 below mirrors the arc branch: control points are
    // deep-cloned onto a fresh `BezierCurve` per top edge, then
    // translated alongside the top vertices in step 7. The top
    // face's `surface` descriptor is set to `developable-bezier`
    // when the source is, with rails rebound to the corresponding
    // top half-edges (computed via `outerLoop`-index lookup, see
    // step 5 below).
    //
    // The uniform-translation extrusion preserves the Lang–Röschel
    // ladder coplanarity (every rung translates as a unit, so the
    // rung-plane test from `BezierMath.isLangRoschelDevelopable`
    // is unchanged). `validateMesh` re-checks the constraint post-
    // extrude as defense in depth.
    //
    // **Tapered extrude (`scale != 1`) is rejected** for
    // developable-bezier sources: per-control-point scaling about
    // the base centroid can take the rails out of the developable
    // family (the Lang–Röschel constraint is NOT scale-invariant
    // about an arbitrary centroid). Untapered + scale=0 (apex
    // collapse) also rejects, since collapsing a Bezier rail to
    // a point loses the rail's degree-3 information.
    // ADR-106 — an intersection chart (rail pairs' or a grid's) or a trim rim is carried to the top
    // loop, untapered (`PatchIntersectionCarry`).
    // ADR-026 4c-7 — a developed-circle disc (a `host-patch` bounded by
    // one developed-arc ring) bumps along its host's normal field: the top rim is the same trim with a normal
    // offset, the wall a ruled face on those two trims. Lazy — a mesh holds
    // a host-patch only once the developed-arc chunk has loaded.
    // ADR-108 D7 — a geodesic-circle disc (on a wall that does not unroll)
    // bumps the same way, its rim lifted along that wall's normals.
    if (isIntrinsicPatchFace(face)) {
        const impl = developedArcImplOrNull();
        if (!impl) throw new Error('extrudeFace: host-patch not loaded');
        return impl.bump.extrudeDisc(mesh, face, distance, out, scale);
    }

    // ADR-026 §G slice 2 — a `trimmed-rail` face is offset along its own
    // surface's normal field (`TrimmedRailOffset`), not along one
    // direction: its corners span nothing a straight sweep could follow.
    if (face.surface.kind === 'trimmed-rail') {
        const impl = trimmedRailImplOrNull();
        if (!impl) throw new Error('extrudeFace: trimmed-rail not loaded');
        if (scale !== 1) throw new Error('extrudeFace: a tapered extrusion of a trimmed-rail face is not supported.');
        // A zero-length seed (the Offset tool's drag start) only builds the
        // topology the live drag then moves; the commit checks the limits.
        return impl.offset.offset(mesh, face, distance, out, { check: false });
    }

    if (face.surface.kind === 'developable-bezier') {
        if (scale !== 1) {
            throw new Error(
                `extrudeFace: tapered extrusion (scale=${scale}) on a developable-bezier face is not supported. ` +
                'Per-control-point scaling about the base centroid can break Lang–Röschel coplanarity. ' +
                'Pass scale=1 (parallel extrude) for developable-bezier sources.',
            );
        }
    }

    // ADR-031 F5c-kernel + ADR-014 — extrudeFace on a tangent-
    // developable face translates the entire surface uniformly by
    // `distance · n̂_centroid`, where `n̂_centroid` is the surface
    // normal at the face's parametric centroid `(t = 0.5, s = mid)`.
    // The top face is a tangent-developable face with the directrix's
    // controls all shifted by the offset vector; the four side faces
    // are ruled (parallel-rail) — Bezier-rail sides for the two
    // t-boundary curves, line-rail sides for the two s-rulings.
    //
    // Tapered extrusion is rejected for the same reason as
    // developable-bezier: per-control-point scaling about the base
    // centroid would shear the directrix relative to its corners.
    if (face.surface.kind === 'tangent-developable') {
        if (scale !== 1) {
            throw new Error(
                `extrudeFace: tapered extrusion (scale=${scale}) on a tangent-developable face is not supported. ` +
                'Per-control-point scaling about the base centroid would shear the directrix ' +
                'relative to its corners. Pass scale=1 (parallel extrude) for tangent-developable sources.',
            );
        }
        return extrudeFaceTangentDevelopable(mesh, face, distance, out);
    }

    // ADR-009 F5a Phase 3d-kernel — extrudeFace on a rational
    // bicubic Bezier patch face would require translating all 16
    // controls in lockstep with the corner vertices AND deriving
    // four fresh boundary curves for the top face. Same family of
    // deferral as the developable-bezier and tangent-developable
    // branches above; reject explicitly rather than producing a
    // top face whose surface descriptor is stranded relative to
    // its corners. The admission slice ships the face kind; the
    // extrude path is a follow-up.
    if (face.surface.kind === 'rational-bezier-bicubic-patch') {
        throw new Error(
            'extrudeFace: rational-bezier-bicubic-patch faces are not ' +
            'yet supported as extrude sources. The top face would ' +
            'need translated controls + rederived boundary curves.',
        );
    }

    // ADR-035 Phase 1 — extrudeFace on a NURBS surface face would
    // require translating the entire countU × countV control net by
    // the extrude vector and rederiving the boundary NURBS curves'
    // sub-edge decomposition for the top face. Same family of
    // deferral as the developable-bezier / tangent-developable /
    // rational-bezier-bicubic-patch branches above; reject
    // explicitly rather than producing a stranded top face. The
    // admission slice ships the face kind; the extrude path is a
    // follow-up.
    if (face.surface.kind === 'nurbs-surface-bicubic') {
        throw new Error(
            'extrudeFace: NURBS surface extrude is a follow-up slice — ' +
            'translate the entire control net by the extrude vector. ' +
            'Not yet wired.',
        );
    }

    // ADR-002 Level 2b: apex collapse path when scale is (essentially) 0.
    // A tight tolerance — smaller than any physically meaningful scale
    // a user would dial — so the regular tapered path handles
    // scale=1e-6 etc. normally. Sourced from
    // `TOLERANCES.minExtrudeDistance` (single source of truth per
    // ADR-041); same numeric value (`1e-9`) preserved across the
    // migration.
    const APEX_COLLAPSE_TOL = TOLERANCES.minExtrudeDistance;
    if (Math.abs(scale) < APEX_COLLAPSE_TOL) {
        // ADR-107 slice 3 — a cone over an ellipse has its apex over the
        // ellipse's center (`taperPivot`).
        return extrudeFaceApexCollapse(mesh, face, distance, out);
    }
    if (scale < 0) {
        throw new Error(`extrudeFace: scale must be >= 0 (got ${scale}). Negative scales are not supported; scale=0 routes to extrudeFaceApexCollapse above.`);
    }
    const isTapered = Math.abs(scale - 1) > UNIT_ZERO;

    // ADR-018 Phase 2 fuzz finding: in the untapered (scale=1) path, a
    // distance of 0 produces top vertices coincident with their base
    // counterparts. The pillar half-edges at every base vertex inherit a
    // direction from the (zero-length) `topV.position − v.position`
    // difference and carry through `sortEdgesAtVertex`'s tangent-plane
    // sort along the *face normal* — which projects to (0, 0) on the
    // tangent plane. When the source face also has a coincident-position
    // wire neighbor (e.g. a degenerate `makeEdgeVertex` against one of
    // its corners), a subsequent topology op at the new top vertex sees
    // two outgoing edges sharing a direction and the geometric sort
    // cannot disambiguate them, corrupting the surrounding face loops.
    //
    // The drag-start idiom in the extrude tool ("create topology now, set
    // distance during drag") needs a small non-zero seed. The recommended
    // value is the `MIN_EXTRUDE_DRAG_SEED` constant in the extrude tool
    // (1e-9). The kernel's reject threshold here (1e-12) sits well below
    // that so any reasonable seed is accepted while exact zero (or
    // smaller noise) is loudly rejected. The apex-collapse path
    // (handled above) keeps `distance=0` semantics — its apex sits at
    // the base centroid by construction and is *not* coincident with
    // any base vertex.
    // ADR-083: zero sentinel, kept absolute — the drag seeds (1e-9) must clear it at every scale.
    if (!isTapered && Math.abs(distance) < ZERO_LENGTH) {
        throw new Error(
            `extrudeFace: distance=${distance} is degenerate in the untapered path — ` +
            `top vertices would coincide with base vertices, producing zero-length pillars ` +
            `whose direction the kernel's tangent-plane edge sort cannot disambiguate. ` +
            `Use a small non-zero distance (e.g. 1e-9) for a zero-height start, ` +
            `or pass scale=0 for apex-collapse.`,
        );
    }

    // ADR-006 H6: extrude walks the outer loop AND every inner loop.
    // Each loop gets its own pillars, top-loop edges, and side faces.
    // The resulting top face is a topological clone of the source
    // face (same outer loop, same inner-loop count and winding),
    // translated by the extrude offset. For no-hole sources this
    // reduces to the pre-H6 behavior identically.
    const sourceLoopsSpec: { verts: Vertex[]; edges: HalfEdge[] }[] = [
        { verts: mesh.getFaceVertices(face, 'outer'), edges: mesh.getFaceEdges(face, 'outer') },
    ];
    // No plane: the cap stayed on its base, every pillar zero.
    if ((distance !== 0 || isTapered)
        && !isUnitLengthNormal(loopExtrudeNormal(mesh, sourceLoopsSpec[0].verts, sourceLoopsSpec[0].edges).lengthSq())) {
        throw new DegenerateFaceNormal('extrudeFace', face.id);
    }
    for (let i = 0; i < face.innerLoops.length; i++) {
        sourceLoopsSpec.push({
            verts: mesh.getFaceVertices(face, i),
            edges: mesh.getFaceEdges(face, i),
        });
    }

    // Per-loop extrusion results, in sourceLoopsSpec order (outer first).
    // Wires drawn on the face and attached to its outline (a line from a
    // corner partway across it) go up with the face, onto the cap
    // (`collectFaceWires`, step 5b).
    const wireScan = collectFaceWires(mesh, face);
    const faceWires = wireScan.kind === 'wires' ? wireScan : null;

    // The top loop is built from copies of the base loop's curves: a
    // line, an arc, an ellipse, and each of the four Bezier kinds (cubic,
    // rational cubic, general degree, rational general degree). The top
    // loop is the base moved by a translation, or by an even scale about
    // the pivot when tapered; both are affine, and an affine map takes a
    // Bezier, rational or not, to the Bezier on the mapped control points
    // with the same weights, so the copy is exact. Anything else is
    // refused here, before any topology is built.
    //
    // A `surface-trim` is let through on purpose: the sub-region bump
    // (`SubRegionExtrude.extrudeFaceSubRegionBump`, ADR-026 Phase 2
    // a-curved) raises a window pane through this path and then moves
    // each top corner along the wall's own normal. Its raised rim is
    // straight between those corners by design (the chord prism), not
    // by this function forgetting the curve.
    //
    // An ellipse (ADR-107 slice 2) is copied like an arc: the top edge is
    // the same ellipse moved with its vertices, and the wall between them
    // is ruled on the two ellipses (an elliptic cylinder or prism). A
    // TAPERED ellipse (slice 3) is scaled about the pivot like an arc: its
    // center moves and both semi-diameters scale, so the wall is an
    // elliptic frustum when the pivot is the ellipse's center.
    const carried = (c: EdgeCurve): boolean =>
        c.type === 'line' || isArc(c) || c.type === 'ellipse' || isBezierKind(c) || c.type === 'surface-trim'
        || (isCarriedCurve(c) && !isTapered);
    for (const { edges } of sourceLoopsSpec) {
        for (const be of edges) {
            if (!carried(be.curve)) {
                throw new Error(
                    `extrudeFace: a face bounded by a '${be.curve.type}' edge cannot be extruded: ` +
                    'the top loop would not carry that curve.',
                );
            }
        }
    }
    if (faceWires) {
        for (const { run } of faceWires.runs) {
            for (const h of run) {
                if (!carried(h.curve)) {
                    throw new Error(
                        `extrudeFace: a face carrying a '${h.curve.type}' wire cannot be extruded: ` +
                        'the wire would not move with the cap.',
                    );
                }
            }
        }
    }

    const loopResults: {
        sourceVerts: Vertex[];
        sourceEdges: HalfEdge[];
        topVertices: Vertex[];
        pillars: HalfEdge[];
        topEdges: HalfEdge[];
        topArcCurves: Array<ArcCurve | EllipseCurve>;
        // ADR-009 F4 follow-up (2026-05-10): cloned Bezier curves
        // for top edges, indexed by which `topEdges[i]` they
        // belong to. Mirrors `topArcCurves` so step 7 can translate
        // every control point alongside the top vertices.
        topBezierCurves: BezierKindCurve[];
    }[] = [];

    // Accumulate all side faces so we can index them in one pass at
    // the end, after top vertices have been offset into their final
    // positions. Indexing earlier would put the centroid at a
    // degenerate location (top and base coincident).
    const allSideFaces: Face[] = [];
    const carriedPoints: Vector3[] = []; // the positions of the top loops' `patch-intersection` copies

    for (const { verts: vertices, edges: baseEdges } of sourceLoopsSpec) {
        const topVertices: Vertex[] = [];
        const pillars: HalfEdge[] = []; // Edges going UP
        const topArcCurves: Array<ArcCurve | EllipseCurve> = []; // ADR-002: independent clones of base arcs
        const topBezierCurves: BezierKindCurve[] = []; // ADR-009 F4 follow-up: clones of base Bezier rails

        // 1. Create Pillars (MEV) — manual to avoid sortEdgesAtVertex
        // breaking neighbor face loops.
        for (const v of vertices) {
            const topV = mesh.addVertex(v.position.clone());
            const { h1: upEdge, h2: downEdge } = mesh.createHalfEdgePair(v, topV);
            topV.halfEdge = downEdge;
            downEdge.next = upEdge;
            upEdge.prev = downEdge;
            // Close the loop for validity check in linkEdgePairAtVertex.
            upEdge.next = downEdge;
            downEdge.prev = upEdge;
            // ADR-109 phase 3 — the top vertex's stored ring is the
            // pillar alone; the top edges' `linkEdgePairAtVertex` sorts
            // that ring, so it must be written before them.
            downEdge.rotationNext = downEdge;
            topVertices.push(topV);
            pillars.push(upEdge);
        }

        // 2. Top loop edges. We DON'T assign `.face` yet — a single
        // top face is created after all loops so it can own its
        // outer loop + every inner loop.
        const topEdges: HalfEdge[] = [];
        for (let i = 0; i < topVertices.length; i++) {
            const v1 = topVertices[i];
            const v2 = topVertices[(i + 1) % topVertices.length];
            // ADR-002: propagate arc curves to matching top edge.
            // ADR-009 F4 follow-up: same for Bezier curves —
            // deep-clone all 4 control points and let step 7
            // translate them alongside the top vertices.
            //
            // Indexing convention: `topEdges[i]` mirrors
            // `baseEdges[(i + 1) % n]` because of how
            // `getFaceVertices` returns destinations and the
            // resulting top loop walks `topV[i] → topV[i+1]`. See
            // the side-face block below for the same `idxOrig` /
            // `idxDest` shift.
            const baseEdgeForTop = baseEdges[(i + 1) % baseEdges.length];
            let topCurve: EdgeCurve = LINE_CURVE;
            if (isArc(baseEdgeForTop.curve)) {
                const baseArc = baseEdgeForTop.curve;
                const clone: ArcCurve = {
                    type: 'arc',
                    center: baseArc.center.clone(),
                    normal: baseArc.normal.clone(),
                    radius: baseArc.radius,
                    startAngle: baseArc.startAngle,
                    sweepAngle: baseArc.sweepAngle,
                    refAxis: baseArc.refAxis.clone(),
                };
                topCurve = clone;
                topArcCurves.push(clone);
            } else if (baseEdgeForTop.curve.type === 'ellipse') {
                // ADR-107 — the same ellipse; step 7 moves its center.
                const e = baseEdgeForTop.curve;
                const clone: EllipseCurve = {
                    type: 'ellipse',
                    center: e.center.clone(),
                    axisU: e.axisU.clone(),
                    axisV: e.axisV.clone(),
                    startAngle: e.startAngle,
                    sweepAngle: e.sweepAngle,
                };
                topCurve = clone;
                topArcCurves.push(clone);
            } else if (isBezierKind(baseEdgeForTop.curve)) {
                const clone = cloneBezierKind(baseEdgeForTop.curve);
                topCurve = clone;
                topBezierCurves.push(clone);
            } else if (isCarriedCurve(baseEdgeForTop.curve)) {
                topCurve = carriedCopy(baseEdgeForTop.curve, carriedPoints, [v1, v2]);
            }
            const { h1, h2 } = mesh.createHalfEdgePair(v1, v2, topCurve);
            // Curve sense: the top rim walks its copy as the base loop walks the base's.
            if (v1 === v2 && topCurve !== baseEdgeForTop.curve) storeSenseLike(h1, baseEdgeForTop, baseEdgeForTop.curveForward ?? selfLoopArcForward(baseEdgeForTop));
            linkEdgePairAtVertex(mesh, v1, h1, h2);
            linkEdgePairAtVertex(mesh, v2, h2, h1);
            topEdges.push(h1);
        }
        // Link top loop next/prev.
        for (let i = 0; i < topEdges.length; i++) {
            topEdges[i].next = topEdges[(i + 1) % topEdges.length];
            topEdges[i].prev = topEdges[(i - 1 + topEdges.length) % topEdges.length];
        }

        // 3. Side faces. Each base edge gets a quad side face whose
        // boundary is `baseEdge → pillar2 → topEdgeTwin → pillar1.twin`.
        // ADR-003 tags quad side faces as ruled (rails = baseEdge,
        // topEdgeTwin). For inner loops the side faces form the
        // walls of a through-hole or pocket.
        for (let i = 0; i < baseEdges.length; i++) {
            const baseEdge = baseEdges[i];
            const idxDest = i;
            const idxOrig = (i - 1 + vertices.length) % vertices.length;
            const pillar1 = pillars[idxOrig];
            const pillar2 = pillars[idxDest];
            const topEdge = topEdges[idxOrig];
            const topEdgeTwin = topEdge.twin!;
            const downPillar1 = pillar1.twin!;

            // Initialized planar then promoted to ruled at the
            // bottom of this block. The ruled descriptor's rails
            // reference half-edges that are wired into this loop
            // by the four `next`/`prev` assignments below, so the
            // surface assignment must follow the wiring.
            const sideFace: Face = newFace({
                id: newEntityId(),
                outerLoop: baseEdge,
                innerLoops: [],
                surface: { kind: 'planar' },
            });
            mesh.faces.set(sideFace.id, sideFace);

            baseEdge.next = pillar2; pillar2.prev = baseEdge;
            pillar2.next = topEdgeTwin; topEdgeTwin.prev = pillar2;
            topEdgeTwin.next = downPillar1; downPillar1.prev = topEdgeTwin;
            downPillar1.next = baseEdge; baseEdge.prev = downPillar1;

            baseEdge.face = sideFace;
            pillar2.face = sideFace;
            topEdgeTwin.face = sideFace;
            downPillar1.face = sideFace;

            // Route through `makeQuadRuledSurface` so the curve-type
            // guard picks rails correctly when the
            // boundary loop has a mixed curve profile. The hardcoded
            // `{ baseEdge, topEdgeTwin }` assignment is right for
            // simple extrusions (single offset on a 2D source —
            // baseEdge and topEdgeTwin both carry the source's
            // curve), but in chained extrusions the topological
            // "base" edge can land on a pillar (line) while the
            // adjacent edges carry the source's arc. Validator
            // rule 7 then rejects the face because the arcs end up
            // in non-rail slots. `makeQuadRuledSurface` forces the
            // arc-bearing pair to be the rails.
            // A carried edge (`isCarriedCurve`) and its copy are the rails of the wall between them (the
            // curve's extrusion); `makeQuadRuledSurface` keeps such a quad flat (a seam of a cut).
            sideFace.surface = isCarriedCurve(baseEdge.curve)
                ? { kind: 'ruled', railA: baseEdge, railB: topEdgeTwin }
                : makeQuadRuledSurface([baseEdge, pillar2, topEdgeTwin, downPillar1]);

            allSideFaces.push(sideFace);
        }

        // 4. Relink boundary twins at each source vertex (only if
        // currently boundary — face=null). Inner-loop twins that
        // belong to a neighbor face are not touched.
        const n = vertices.length;
        for (let i = 0; i < n; i++) {
            const v = vertices[i];
            const incomingBoundary = baseEdges[(i + 1) % n].twin;
            const outgoingBoundary = baseEdges[i].twin;
            if (incomingBoundary && outgoingBoundary && !incomingBoundary.face && !outgoingBoundary.face) {
                joinBoundaryAt(incomingBoundary, outgoingBoundary, mesh.loopWalkBound());
            }
            v.halfEdge = pillars[i];
        }

        loopResults.push({
            sourceVerts: vertices,
            sourceEdges: baseEdges,
            topVertices,
            pillars,
            topEdges,
            topArcCurves,
            topBezierCurves,
        });
    }

    // 5. Create the single top face with outer + every inner loop.
    const outerResult = loopResults[0];
    const innerResults = loopResults.slice(1);
    // ADR-009 F4 follow-up — when the source is `developable-bezier`,
    // the top cap inherits the same surface kind with rails rebound
    // to the corresponding top half-edges. The mapping mirrors the
    // arc-curve propagation shift: `topEdges[i]` corresponds to
    // `baseEdges[(i + 1) % n]`, so source `railA = baseEdges[X]`
    // becomes top `railA' = topEdges[(X - 1 + n) % n]`.
    //
    // The plain `'ruled'` branch below uses the same shift. Without
    // it, the top cap is re-classified via `makeQuadRuledSurface`,
    // which picks rails by twist symmetry — and for a coplanar
    // prismatic extrusion the twist is symmetric, so the picker
    // defaults to `edges[0]+[2]`. After the (i+1)-shift, that's
    // the pair orthogonal to the source's rails: e.g. a curved
    // face with arc rails becomes a top cap with line rails →
    // `isEffectivelyPlanar` → flat tessellation.
    const sourceSurface = face.surface;
    let topSurface: FaceSurface;
    if (isDevelopableBezier(sourceSurface)) {
        const baseEdgesOuter = outerResult.sourceEdges;
        const topEdgesOuter = outerResult.topEdges;
        const idxRailA = baseEdgesOuter.indexOf(sourceSurface.railA);
        const idxRailB = baseEdgesOuter.indexOf(sourceSurface.railB);
        const n = baseEdgesOuter.length;
        if (idxRailA >= 0 && idxRailB >= 0) {
            const topRailA = topEdgesOuter[(idxRailA - 1 + n) % n];
            const topRailB = topEdgesOuter[(idxRailB - 1 + n) % n];
            const desc: DevelopableBezierSurface = {
                kind: 'developable-bezier',
                railA: topRailA,
                railB: topRailB,
            };
            topSurface = desc;
        } else {
            // Defensive — rails not found in the outer loop (which
            // shouldn't happen for a well-formed developable-bezier
            // face). Fall back to planar so the kernel stays in a
            // valid state rather than silently mis-tagging the cap.
            topSurface = { kind: 'planar' };
        }
    } else if (sourceSurface.kind === 'ruled') {
        const baseEdgesOuter = outerResult.sourceEdges;
        const topEdgesOuter = outerResult.topEdges;
        const idxRailA = baseEdgesOuter.indexOf(sourceSurface.railA);
        const idxRailB = baseEdgesOuter.indexOf(sourceSurface.railB);
        const n = baseEdgesOuter.length;
        if (idxRailA >= 0 && idxRailB >= 0) {
            const topRailA = topEdgesOuter[(idxRailA - 1 + n) % n];
            const topRailB = topEdgesOuter[(idxRailB - 1 + n) % n];
            const desc: RuledFaceSurface = {
                kind: 'ruled',
                railA: topRailA,
                railB: topRailB,
            };
            topSurface = desc;
        } else {
            // Defensive — rails live on an inner loop or are stale.
            // Fall back to the twist-heuristic picker rather than
            // silently mis-tagging the cap.
            topSurface = makeQuadRuledSurface(outerResult.topEdges);
        }
    } else if (sourceSurface.kind === 'ruled-chain') {
        // ADR-100 amendment A5 — a twisted n-sided face pushed out: the
        // cap is the same surface shifted, so it keeps the rulings, read
        // off the top edges by the same shift as the rails above.
        const n = outerResult.sourceEdges.length;
        const idxA = outerResult.sourceEdges.indexOf(sourceSurface.rulingA);
        const idxB = outerResult.sourceEdges.indexOf(sourceSurface.rulingB);
        topSurface = idxA >= 0 && idxB >= 0
            ? { kind: 'ruled-chain', rulingA: outerResult.topEdges[(idxA - 1 + n) % n], rulingB: outerResult.topEdges[(idxB - 1 + n) % n] }
            : { kind: 'planar' };
    } else {
        // ADR-003 — every quad is ruled. The top cap inherits its
        // edge count from the base outer loop, so a quad base
        // produces a quad cap whose `surface` is ruled-with-rails;
        // n-gons stay planar (rule + auto-fold remain in n-gon
        // territory). This makes vertex moves on a top-cap quad
        // (a Cuboid being twisted) light up the curvature heatmap
        // immediately — no post-hoc reclassification step.
        topSurface = makeQuadRuledSurface(outerResult.topEdges);
    }
    const topFace: Face = newFace({
        id: newEntityId(),
        outerLoop: outerResult.topEdges[0],
        innerLoops: innerResults.map(r => r.topEdges[0]),
        surface: topSurface,
    });
    mesh.faces.set(topFace.id, topFace);
    for (const he of outerResult.topEdges) he.face = topFace;
    for (const inner of innerResults) {
        for (const he of inner.topEdges) he.face = topFace;
    }

    // 5b. The face's wires move to the cap: each run of them, threaded
    //     at a corner of the outline, is threaded at the same corner of
    //     the top loop, and every end at the base corner becomes the top
    //     corner. Their own vertices move with the top vertices in step 7.
    // 6. Remove the original face — replaced by top face + side faces.
    mesh.spatialIndex.remove(face.id);
    mesh.faces.delete(face.id);

    // 7. Apply distance (and scale) to every top vertex from every
    // loop. Scale pivot is the OUTER loop's `taperPivot` (its shared
    // arc center, else its area centroid); inner loops scale around the same pivot so the
    // frustum shape is consistent. An untapered extrude is a pure
    // translation, so its pivot cancels; it keeps the vertex average
    // there so its output stays bit-identical.
    if (distance !== 0 || isTapered) {
        const outerVerts = outerResult.sourceVerts;
        const normal = loopExtrudeNormal(mesh, outerVerts, outerResult.sourceEdges);
        let baseCentroid: Vector3;
        if (isTapered) {
            baseCentroid = taperPivot(outerVerts, outerResult.sourceEdges, normal);
        } else {
            baseCentroid = new Vector3();
            for (const v of outerVerts) baseCentroid.add(v.position);
            baseCentroid.divideScalar(outerVerts.length);
        }
        const offset = normal.multiplyScalar(distance);

        const tmp = new Vector3();
        for (const result of loopResults) {
            for (let i = 0; i < result.topVertices.length; i++) {
                const basePos = result.sourceVerts[i].position;
                tmp.subVectors(basePos, baseCentroid).multiplyScalar(scale);
                result.topVertices[i].position
                    .copy(baseCentroid)
                    .add(offset)
                    .add(tmp);
            }
            for (const arc of result.topArcCurves) {
                const baseCenter = arc.center.clone();
                tmp.subVectors(baseCenter, baseCentroid).multiplyScalar(scale);
                arc.center
                    .copy(baseCentroid)
                    .add(offset)
                    .add(tmp);
                if (isTapered) {
                    if (arc.type === 'arc') {
                        arc.radius *= scale;
                    } else {
                        // ADR-107 slice 3 — the even scale of an ellipse
                        // about any point: its center (above) and both
                        // semi-diameters; the angles are unchanged.
                        arc.axisU.multiplyScalar(scale);
                        arc.axisV.multiplyScalar(scale);
                    }
                }
            }
            // ADR-009 F4 follow-up — translate every Bezier
            // control point alongside the top vertices. Tapered
            // extrusion was rejected for developable-bezier sources
            // at the top of `extrudeFace` (scale=1 is the only
            // supported case), so the `scale` factor below is 1
            // and the `tmp.multiplyScalar(scale)` is effectively
            // a no-op — but we apply the same scale-and-offset
            // formula for consistency with the arc-center path.
            // The same map holds for every Bezier kind: the weights of a
            // rational one are unchanged by an affine map.
            for (const bezier of result.topBezierCurves) {
                for (const cp of bezier.controls) {
                    tmp.subVectors(cp, baseCentroid).multiplyScalar(scale);
                    cp.copy(baseCentroid).add(offset).add(tmp);
                }
            }
        }
        for (const p of carriedPoints) p.add(offset); // untapered only (`carried`)
        if (faceWires) {
            const move = (p: Vector3) => {
                tmp.subVectors(p, baseCentroid).multiplyScalar(scale);
                p.copy(baseCentroid).add(offset).add(tmp);
            };
            for (const v of faceWires.vertices) move(v.position);
            const curves = new Set<EdgeCurve>();
            for (const { run } of faceWires.runs) for (const h of run) curves.add(h.curve);
            for (const c of curves) {
                if (isArc(c)) {
                    move(c.center);
                    if (isTapered) c.radius *= scale;
                } else if (c.type === 'ellipse') {
                    // ADR-107 — a wire ellipse takes the even scale exactly.
                    move(c.center);
                    if (isTapered) {
                        c.axisU.multiplyScalar(scale);
                        c.axisV.multiplyScalar(scale);
                    }
                } else if (isBezierKind(c)) {
                    for (const cp of c.controls) move(cp);
                }
            }
        }

        // 7b. Re-home the spatial-index entries the translation above just
        // invalidated (ADR-083 scale-fuzz corpus finding, 2026-07-25).
        // `addVertex` / `createHalfEdgePair` indexed every top vertex, top
        // edge, and pillar in steps 1–2 while the top loop still sat AT THE
        // BASE PLANE (pillars zero-length), so after the offset every entry
        // is stale by the full extrude vector. With the default 1.0 cell
        // size the stale cells happen to cover the true positions whenever
        // |distance| ≲ 1 world unit — which is why unit-scale usage never
        // noticed — but any taller extrusion (a 70-unit site-scale cuboid)
        // leaves `findVertexAt` / raycast blind to the entire cap. Mirrors
        // the retired `splitEdge` spatial-index mitigation (2026-05-27);
        // `update` is remove-then-insert, so it is safe for both indexed
        // and never-indexed entries.
        for (const result of loopResults) {
            for (const v of result.topVertices) {
                mesh.spatialIndex.update({
                    id: v.id,
                    position: v.position,
                    type: 'vertex',
                });
            }
            const reindexPair = (he: HalfEdge): void => {
                for (const h of halfEdgesOfEdge(he)) {
                    const start = h.twin ? h.twin.vertex.position : h.prev?.vertex.position;
                    if (!start) continue;
                    mesh.spatialIndex.update({
                        id: h.id,
                        position: start,
                        type: 'edge',
                        start,
                        end: h.vertex.position,
                    });
                }
            };
            for (const he of result.topEdges) reindexPair(he);
            for (const he of result.pillars) reindexPair(he);
        }
        if (faceWires) {
            for (const v of faceWires.vertices) {
                mesh.spatialIndex.update({ id: v.id, position: v.position, type: 'vertex' });
            }
            for (const { run } of faceWires.runs) {
                for (const h of run) {
                    if (!h.twin) continue;
                    mesh.spatialIndex.update({
                        id: h.id,
                        position: h.twin.vertex.position,
                        type: 'edge',
                        start: h.twin.vertex.position,
                        end: h.vertex.position,
                    });
                }
            }
        }
    }

    // 8. Spatial-index the top face and every side face.
    // This must run after step 7, so the top vertices are at their
    // final positions before their centroids are sampled.
    mesh.indexFace(topFace);
    for (const sf of allSideFaces) mesh.indexFace(sf);
    // ADR-109 phase 1: every `.next` assigned above is on the cap's loops
    // or a side face's loop (or a twin of one).
    writeRingAroundFaces([face, topFace, ...allSideFaces], mesh.loopWalkBound());

    // 5b. ADR-109 phase 4 — the wires drawn on the face from a corner of
    //     its outline (`collectFaceWires`) go up with it. A wire is in the
    //     vertex rings and in no face loop: it leaves the base corner's
    //     ring and goes into the top corner's, in the cap's sector there
    //     (after the cap's arriving edge), in the order it had.
    if (faceWires) {
        const n = outerResult.topEdges.length;
        for (const { at, run } of faceWires.runs) {
            const i = outerResult.sourceVerts.indexOf(at);
            const topV = outerResult.topVertices[i];
            const arriving = outerResult.topEdges[(i - 1 + n) % n];
            const leavingAt = run.filter((h) => h.twin!.vertex === at);
            for (const w of leavingAt) removeFromRing(w);
            for (const h of run) if (h.vertex === at) h.vertex = topV;
            let prev = arriving.twin!;
            const after = prev.rotationNext;
            for (const w of leavingAt) {
                prev.rotationNext = w;
                prev = w;
            }
            prev.rotationNext = after;
        }
        invalidateFaceSimpleCache(mesh, topFace);
    }

    // ADR-110 phase 3 (D7) — a base edge with more than one use (a fin
    // stands on it): the side wall took the face's place in its use, and
    // leaves the edge at another angle. The edge keeps its other uses
    // where they are; its ring is re-read in angular order.
    for (const r of loopResults) {
        for (const be of r.sourceEdges) {
            if (edgeStoresRadialRing(be)) requireRadialEdgeOps('extrudeFace').resortEdgeRing(mesh, be);
        }
    }

    // ADR-002: publish the top face and every top-loop arc curve
    // (outer + inner) so interactive tools can translate them all
    // in lockstep during drag.
    // ADR-009 F4 follow-up — also publish top-loop Bezier curves so
    // the extrude tool's drag pass can translate every control point
    // when the source was developable-bezier.
    if (out) {
        out.topFace = topFace;
        out.topArcCurves = loopResults.flatMap(r => r.topArcCurves);
        out.topBezierCurves = loopResults.flatMap(r => r.topBezierCurves);
        out.carriedPoints = carriedPoints;
        // The vertices of the wires carried to the cap (step 5b). Not in
        // the return value: callers read that index for index as the top
        // loops.
        out.carriedVertices = faceWires ? [...faceWires.vertices] : [];
    }

    // Return top vertices from all loops (outer first, then inners
    // in order). The extrude tool treats this as the "active vertices"
    // that move with the drag offset.
    return loopResults.flatMap(r => r.topVertices);
}

/**
 * ADR-002 Level 2b — Apex-collapse extrusion (scale === 0).
 *
 * Converts an N-gon base face into a closed pyramid / cone solid:
 *   - One apex vertex at `baseCentroid + normal * distance`.
 *   - N triangular side faces, each spanning one base edge and the apex.
 *   - The ORIGINAL base face is reused as the bottom cap; its winding is
 *     reversed so its outward normal points away from the apex
 *     (downward / outward), producing a closed manifold pyramid (Path
 *     A(b) in the design discussion: closed solid, not an open shell).
 *     We reuse — rather than delete — the original face so downstream
 *     references (commands, selection) keep working across the
 *     transformation.
 *   - That holds for a FREE base face (no neighbor across any of its
 *     edges). A base face with a neighbor — the top of a closed box,
 *     one region of a split sheet — is REMOVED instead, and the fan
 *     takes its place: a box gets a pyramid roof (ΔV = +1, ΔE = +N,
 *     ΔF = N − 1, χ unchanged) and stays one closed shell.
 *
 * A side over a straight base edge is a triangle, `planar`. A side over a
 * curved base edge (an arc or ellipse arc) is a cone patch: its surface
 * is read off the rim and apex (`poleFaceSurface`, a `trimmed-rail`
 * whose rail B is the apex), as a revolved cone's tip is.
 *
 * Preconditions / limitations:
 *   - `face.innerLoops` must be empty. Apex collapse on a face with
 *     holes isn't physically meaningful (the hole has nothing to
 *     collapse to), so it is out of scope.
 *   - The face outer loop must have >= 3 vertices.
 *
 * Return value: `[apex]` — a single-element Vertex array. This matches
 * the existing `extrudeFace` return contract (the "top vertices" that
 * move with the drag) while remaining truthful about the collapsed
 * top.
 */
function extrudeFaceApexCollapse(
    mesh: HalfEdgeMesh,
    face: Face,
    distance: number,
    out?: { topFace?: Face; topArcCurves?: Array<ArcCurve | EllipseCurve>; apexVertex?: Vertex },
): Vertex[] {
    if (face.innerLoops.length > 0) {
        throw new Error(
            'extrudeFace: apex collapse (scale=0) on a face with inner loops is not supported.'
        );
    }
    const baseVerts = mesh.getFaceVertices(face, 'outer');
    const baseEdges = mesh.getFaceEdges(face, 'outer');
    const n = baseVerts.length;
    if (n < 3 && baseEdges.every((e) => e.curve.type === 'line')) {
        throw new Error(
            `extrudeFace: apex collapse requires at least 3 outer-loop vertices (got ${n}).`
        );
    }

    // 1. Compute apex position from the base centroid + face normal.
    let normal = mesh.computePathNormal(baseVerts);
    if (!isUnitLengthNormal(normal.lengthSq())) { // ADR-083 Note S
        // Degenerate (monogon/digon/co-linear) fallback: use an arc
        // edge's plane normal if present.
        for (const be of baseEdges) {
            if (isArc(be.curve)) {
                normal = be.curve.normal.clone().normalize();
                break;
            }
            if (be.curve.type === 'ellipse') {
                const n = ellipseNormal(be.curve);
                if (n) { normal = n; break; }
            }
        }
    }
    // The apex sits over the same pivot a taper uses (`taperPivot`), so
    // a circle split into unequal arcs collapses to a RIGHT cone's apex
    // on the circle's axis, not over the average of its corners.
    if (!isUnitLengthNormal(normal.lengthSq())) throw new DegenerateFaceNormal('extrudeFaceApexCollapse', face.id);
    const baseCentroid = taperPivot(baseVerts, baseEdges, normal);
    const apexPos = baseCentroid.clone().add(normal.clone().multiplyScalar(distance));
    const apex = mesh.addVertex(apexPos);

    // 2. Build one pillar edge pair per base vertex:
    //    pillarUp[i] : v[i] -> apex
    //    pillarUp[i].twin (pillarDown[i]) : apex -> v[i]
    //
    // We DON'T link edges into vertex rotations yet (no calls to
    // linkEdgePairAtVertex). All side-face loops are wired below; we
    // set v[i].halfEdge and apex.halfEdge at the end, matching the
    // main extrudeFace's approach of avoiding sortEdgesAtVertex mid-
    // construction (it reads face loops that are still being built).
    const pillarsUp: HalfEdge[] = [];
    for (const v of baseVerts) {
        const { h1: up } = mesh.createHalfEdgePair(v, apex);
        pillarsUp.push(up);
    }

    // 3. Side faces, one per base edge.
    //
    //    **Index convention.** `getFaceVertices` / `getFaceEdges` are
    //    parallel arrays keyed on each loop half-edge's DESTINATION:
    //    `baseEdges[i].vertex === baseVerts[i]`, so `baseEdges[i]`
    //    runs v[i-1] → v[i], NOT v[i] → v[i+1]. `extrudeFace`'s own
    //    side-face block applies the same `idxOrig = i - 1` /
    //    `idxDest = i` shift.
    //
    //    Boundary loop (CCW when viewed from outside the pyramid):
    //       baseEdges[i]               (v[idxOrig] -> v[idxDest])
    //     -> pillarsUp[idxDest]        (v[idxDest] -> apex)
    //     -> pillarsUp[idxOrig].twin   (apex       -> v[idxOrig])
    //
    //    Reading the shift the other way round joined each base edge
    //    to the pillars one step further along the loop, leaving both
    //    corner links of every side triangle pointing at a half-edge
    //    that starts somewhere else. Counts, Euler and `validateMesh`
    //    all stayed happy; the vertex rotation at each base corner did
    //    not close. Same defect, same cause, as the frame-inset
    //    (`offsetFace`) one — both were listed as the reason rule 11
    //    (rotation closure) had to stay opt-in.
    //
    //    The original face's outer-loop edges (baseEdges[i]) were
    //    previously owned by `face`; they are reassigned to the new
    //    side faces here. The TWINS of those edges (formerly
    //    boundary) are re-stitched in step 4 to form `face`'s new
    //    outer loop as the bottom cap.
    const sideFaces: Face[] = [];
    for (let i = 0; i < n; i++) {
        const idxDest = i;
        const idxOrig = (i - 1 + n) % n;
        const baseEdge = baseEdges[i];
        const pillarUp = pillarsUp[idxDest];
        const pillarDown = pillarsUp[idxOrig].twin!;

        const sideFace: Face = newFace({
            id: newEntityId(),
            outerLoop: baseEdge,
            innerLoops: [],
            surface: { kind: 'planar' },
        });
        mesh.faces.set(sideFace.id, sideFace);
        sideFaces.push(sideFace);

        baseEdge.next = pillarUp; pillarUp.prev = baseEdge;
        pillarUp.next = pillarDown; pillarDown.prev = pillarUp;
        pillarDown.next = baseEdge; baseEdge.prev = pillarDown;

        baseEdge.face = sideFace;
        pillarUp.face = sideFace;
        pillarDown.face = sideFace;
    }

    // 4. The bottom. What the base face was attached to decides it.
    //
    //    A FREE face (every twin of its loop on the open boundary) is
    //    re-wired as the bottom cap, below. A face that already has a
    //    neighbor across any edge — the top of a closed box, one
    //    region of a split sheet — cannot be: those twins are the
    //    neighbors' own loop half-edges, and stitching them into a
    //    cap takes them out of the faces that own them (every wall of
    //    a box lost one edge of its loop and the count came back one
    //    face over: V 9, E 16, F 10 where a box with a pyramid roof is
    //    V 9, E 16, F 9). There the apex fan REPLACES the face, as the
    //    side walls and top replace it in the tapered path: the face
    //    is removed and no twin is touched.
    const baseTwins: HalfEdge[] = [];
    for (let i = 0; i < n; i++) baseTwins.push(baseEdges[i].twin!);
    const capsBase = baseTwins.every((t) => !t.face);
    if (!capsBase) {
        mesh.spatialIndex.remove(face.id);
        mesh.faces.delete(face.id);
    } else {
        // Re-wire the ORIGINAL face as the bottom cap. Its new outer
        //    loop uses the TWINS of baseEdges (which were boundary
        //    before this op), walked in REVERSE order so the winding
        //    reverses — the bottom cap now points outward/downward,
        //    closing the pyramid into a manifold solid.
        //
        //    baseEdges[i] goes v[i] -> v[i+1]; its twin goes v[i+1] ->
        //    v[i]. To walk the reversed loop starting at v[0]:
        //       v[0] -> v[n-1] -> v[n-2] -> ... -> v[1] -> v[0]
        //    that's baseEdges[n-1].twin, baseEdges[n-2].twin, ...,
        //    baseEdges[0].twin. The natural iteration is descending i.
        //
        //    The original face's `outerLoop` and the
        //    `next`/`prev` of its new edges are about to be rewired
        //    to a different boundary; any previously warmed simplicity
        //    cache on `face` is now stale. Invalidate before the
        //    rewire so a subsequent `isFaceOuterLoopSimple` recomputes.
        invalidateFaceSimpleCache(mesh, face);
        for (let i = 0; i < n; i++) {
            const twin = baseTwins[(n - 1 - i + n) % n];
            const nextTwin = baseTwins[(n - 2 - i + n) % n];
            twin.next = nextTwin;
            nextTwin.prev = twin;
            twin.face = face;
        }
        face.outerLoop = baseTwins[n - 1]; // starts at v[0] -> v[n-1]

        // 4a. If the base face was tagged as a rail-bearing surface
        //     (ADR-003 auto-tags all quads as `ruled`; ADR-009 adds
        //     `developable-bezier` as a sibling variant), its rails
        //     referred to the ORIGINAL baseEdges — which now belong
        //     to the side faces. Swap each rail to its twin so the
        //     descriptor points at the bottom-cap's new loop. Mirrors
        //     the fix-up in reverseFaceWinding.
        if (hasRails(face.surface)) {
            const s = face.surface;
            if (s.railA.twin) s.railA = s.railA.twin;
            if (s.railB.twin) s.railB = s.railB.twin;
            // Written in place: assign it back so the journal sees the face change.
            face.surface = s;
        }
    }

    // 5. Vertex-rotation fix-up. With the side faces now owning the
    //    base edges (and their twins owning the base face), each
    //    vertex `halfEdge` should point at ONE valid outgoing
    //    half-edge. Consumers that need the rotation walk it via
    //    `h.twin.next`, which is consistent with the face loops we
    //    just wrote.
    for (let i = 0; i < n; i++) {
        baseVerts[i].halfEdge = pillarsUp[i];
    }
    apex.halfEdge = pillarsUp[0].twin!;

    // 6. Reindex the spatial-index entry for the bottom face (its
    //    outer loop just changed) and register the new side faces.
    //    The main extrudeFace path doesn't reindex its new faces
    //    today — that's a separate gap. For the
    //    apex-collapse path we index the bottom + sides so picking
    //    and snapping hits the new topology immediately; doing so
    //    here has no interaction with the parallel path.
    writeRingAroundFaces([face, ...sideFaces], mesh.loopWalkBound()); // ADR-109 phase 1
    // A side over a curved base edge is a cone patch, read off its rim and apex as a revolved
    // cone's tip is; left `planar` only when it cannot be read, for validator rule 24 to refuse.
    for (const [i, sf] of sideFaces.entries()) if (baseEdges[i].curve.type !== 'line') sf.surface = poleFaceSurface(mesh, sf) ?? sf.surface;
    if (capsBase) mesh.reindexFace(face);
    for (const sf of sideFaces) mesh.indexFace(sf);
    // ADR-110 phase 3 — the fan took the base face's place on each base
    // edge (or, on a sheet, the base face moved to the twins): re-read
    // the ring of a base edge with more than one use.
    for (const be of baseEdges) {
        if (edgeStoresRadialRing(be)) requireRadialEdgeOps('extrudeFace').resortEdgeRing(mesh, be);
    }

    // 7. Publish outputs.
    if (out) {
        out.topFace = undefined; // no top face exists — there's an apex vertex instead
        out.topArcCurves = [];
        out.apexVertex = apex;
    }

    return [apex];
}

/**
 * ADR-031 F5c-kernel + ADR-014 — Extrude a tangent-developable face
 * by uniform translation along its centroid-normal direction.
 *
 * **Design (Strategy A, centroid-normal):** the kernel evaluates the
 * surface normal `n̂` at the face's parametric centroid
 * `S(0.5, (s_min + s_max) / 2)` and translates the entire surface by
 * `v = distance · n̂`. The choice of centroid-normal closes the
 * "which normal?" question for curved faces — the surface normal is
 * not constant across a tangent-developable, so picking a
 * representative point (parametric center) is the design call.
 *
 * **Topology produced:**
 * - One new top face with `kind: 'tangent-developable'`, the same
 *   directrix curve as the source but with all controls translated
 *   by `v`, and the SAME `sRange` (rulings have unchanged length and
 *   direction; only the directrix moves).
 * - `N` pillar edges, one per source-face boundary vertex, going from
 *   the base vertex to the corresponding translated top vertex.
 * - `N` ruled side faces, one per source-face boundary edge. Each
 *   side face's rails are the base half-edge and the top half-edge's
 *   twin; pillars form the two straight rulings. For the §7 path
 *   (closed-form cubic-Bezier boundary) and a rational directrix
 *   `N = 4`; a NURBS directrix of `M` spans has `N = 2·M + 2`.
 * - The original face is consumed (its slot in `faces` is removed;
 *   its boundary half-edges are repurposed as the bottom rails of
 *   the side faces).
 *
 * **Why uniform translation preserves the tangent-developable
 * surface family:** the translated surface is `S'(t, s) = S(t, s) + v
 * = (c(t) + v) + s · c'(t)`. The new directrix `c'(t) = c(t) + v`
 * has derivative `(c + v)'(t) = c'(t)` (the constant `v` differentiates
 * to zero), so the new surface is `c'(t) + s · c'(t)`, which is the
 * tangent-developable surface generated by the translated directrix
 * with the same `sRange`. Gaussian curvature `K ≡ 0` is preserved by
 * construction.
 *
 * **Side faces — ruled with parallel rails.** Each source boundary
 * half-edge and its translated top counterpart have constant offset
 * `v` between corresponding points (a uniform translation), so
 * `classifyRuling` returns `'parallel'`. The ruled-face validator
 * rule 7c's parallel invariant is satisfied. For straight base edges
 * (the s-boundary rulings) the side face is a planar quad; for curved
 * base edges (the t-boundaries: cubic Béziers in the §7 path, degree-6
 * rational Béziers in the §8 path) the side face is a parallel-ruled
 * curved strip whose rails are translated copies. Both cases use the same `'ruled'`
 * surface descriptor — mirroring `extrudeFace`'s existing convention
 * for developable-bezier sources.
 *
 * **Degenerate directrix → polygon-normal fallback.** If
 * `surfaceNormalTangentDevelopable` returns the zero vector (e.g.
 * the directrix is locally straight at `t = 0.5`, so `c'(t) × c''(t) = 0`
 * even at the limiting `s → 0` direction), the kernel falls back to
 * the polygon normal computed from the source boundary loop. This
 * keeps the operation defined for degenerate-but-non-rejected
 * inputs.
 *
 * **Negative `distance` (inward offset per ADR-014).** The offset
 * direction inverts when `distance < 0`. Topology is identical; only
 * the translated geometry moves the opposite way. No "carving"
 * surgery is attempted in this slice — a future extension may
 * inter-secting through a host's far face for through-cut topology,
 * matching the ADR-014 Phase 2 framework for planar faces.
 *
 * **Zero distance.** Per ADR-014 §4 zero-state semantics, a `0`
 * distance is a no-op: the source face is returned unchanged. No
 * pillars, no top face, no side faces are created. This avoids the
 * `extrudeFace` distance-zero hazard (degenerate zero-length
 * pillars).
 *
 * @param mesh - The mesh whose topology is read and mutated.
 * @param face - The tangent-developable face to extrude.
 * @param distance - Offset distance along the centroid-normal.
 *        Positive → outward, negative → inward (ADR-014).
 * @param out - Optional out-parameter receiving the new top face and
 *        cloned Bezier curves (§7 path) for downstream drag updates.
 * @returns Top vertices in boundary-loop order, mirroring
 *        `extrudeFace`'s contract.
 */
function extrudeFaceTangentDevelopable(
    mesh: HalfEdgeMesh,
    face: Face,
    distance: number,
    out?: { topFace?: Face; topArcCurves?: Array<ArcCurve | EllipseCurve>; topBezierCurves?: BezierKindCurve[]; apexVertex?: Vertex },
): Vertex[] {
    // Narrow the surface type — this method is only called from
    // extrudeFace after `isTangentDevelopable(face.surface)` was
    // checked, but the narrowing keeps the body free of type asserts.
    if (!isTangentDevelopable(face.surface)) {
        throw new Error(
            'extrudeFaceTangentDevelopable: face does not carry a tangent-developable surface.',
        );
    }
    const sourceSurface: TangentDevelopableFaceSurface = face.surface;
    const sMin = sourceSurface.sRange[0];
    const sMax = sourceSurface.sRange[1];
    const sMid = 0.5 * (sMin + sMax);

    // Zero-distance no-op (ADR-014 §4 zero state — no top face is
    // created, no side faces; the source face is returned with its
    // existing top loop vertices). Skip pillar creation entirely so
    // we don't have to deal with zero-length pillars. ADR-083: zero
    // sentinel, kept absolute like `extrudeFace`'s (the drag seeds clear it).
    if (Math.abs(distance) < ZERO_LENGTH) {
        if (out) {
            out.topFace = face;
            out.topArcCurves = [];
            out.topBezierCurves = [];
        }
        return mesh.getFaceVertices(face, 'outer');
    }

    // 1. Compute the centroid-normal direction.
    //    The math substrate's `surfaceNormalTangentDevelopable`
    //    returns `n̂ ∝ c''(t) × c'(t)` at the parametric centroid; we
    //    pick the sign matching the source face's boundary
    //    orientation (CCW outer loop ⇒ outward normal).
    const mathSurface = faceSurfaceToMathSurface(sourceSurface);
    let normal = surfaceNormalTangentDevelopable(mathSurface, 0.5, sMid);

    // Fallback: if the math substrate's normal is zero (degenerate
    // directrix locally straight at `t = 0.5`), use the polygon
    // normal computed from the source boundary's 3D walk.
    const sourceVerts = mesh.getFaceVertices(face, 'outer');
    // `surfaceNormalTangentDevelopable` returns a unit vector or zero.
    if (normal.lengthSq() < ANGULAR_RESOLUTION_SQ) {
        normal = mesh.computePathNormal(sourceVerts);
        if (!isUnitLengthNormal(normal.lengthSq())) { // ADR-083 Note S
            throw new Error(
                'extrudeFaceTangentDevelopable: degenerate normal — both the centroid surface ' +
                'normal and the polygon normal vanish. The directrix may be entirely collinear.',
            );
        }
    }

    // Pick the sign of `normal` to align with the boundary
    // orientation. The polygon normal (right-hand rule on the CCW
    // outer loop) defines "outward"; if the surface-substrate
    // normal disagrees with the polygon normal, flip the sign so
    // a positive `distance` is consistently "outward".
    const polyNormal = mesh.computePathNormal(sourceVerts);
    if (isUnitLengthNormal(polyNormal.lengthSq()) && polyNormal.dot(normal) < 0) {
        normal.negate();
    }

    const offset = new Vector3().copy(normal).multiplyScalar(distance);

    // 2. Walk the source face's outer boundary; build pillars + top
    //    vertices in walking order. Each pillar goes from the source
    //    vertex to a fresh top vertex at `sourceVertex + offset`.
    const sourceEdges = mesh.getFaceEdges(face, 'outer');
    const n = sourceVerts.length;
    if (sourceEdges.length !== n) {
        throw new Error(
            `extrudeFaceTangentDevelopable: boundary vertex / edge count mismatch (${n} vs ${sourceEdges.length}).`,
        );
    }

    const topVertices: Vertex[] = [];
    const pillars: HalfEdge[] = [];
    for (const v of sourceVerts) {
        const topV = mesh.addVertex(new Vector3().copy(v.position).add(offset));
        const { h1: upEdge, h2: downEdge } = mesh.createHalfEdgePair(v, topV);
        topV.halfEdge = downEdge;
        // Local 2-edge cycle at the new top vertex so the validity
        // check in linkEdgePairAtVertex sees a closed loop. Subsequent
        // wiring overwrites these with the actual top-loop next/prev.
        downEdge.next = upEdge;
        upEdge.prev = downEdge;
        upEdge.next = downEdge;
        downEdge.prev = upEdge;
        // ADR-109 phase 3 — the stored ring, read by the sorts below.
        downEdge.rotationNext = downEdge;
        topVertices.push(topV);
        pillars.push(upEdge);
    }

    // 3. Build top boundary edges. Each top edge `topEdges[i]` runs
    //    from `topVertices[i]` to `topVertices[(i + 1) % n]`,
    //    matching the source's `sourceEdges[(i + 1) % n]` (the edge
    //    whose destination is `sourceVerts[(i + 1) % n]`). The shift
    //    mirrors the main `extrudeFace` indexing convention.
    const topBezierCurves: BezierCurve[] = [];
    const topEdges: HalfEdge[] = [];
    for (let i = 0; i < n; i++) {
        const v1 = topVertices[i];
        const v2 = topVertices[(i + 1) % n];
        const sourceTopEdge = sourceEdges[(i + 1) % n];
        let topCurve: EdgeCurve = LINE_CURVE;
        if (isBezier(sourceTopEdge.curve)) {
            const baseBezier = sourceTopEdge.curve;
            const clone: BezierCurve = {
                type: 'bezier-cubic',
                controls: [
                    new Vector3().copy(baseBezier.controls[0]).add(offset),
                    new Vector3().copy(baseBezier.controls[1]).add(offset),
                    new Vector3().copy(baseBezier.controls[2]).add(offset),
                    new Vector3().copy(baseBezier.controls[3]).add(offset),
                ],
            };
            topCurve = clone;
            topBezierCurves.push(clone);
        } else if (sourceTopEdge.curve.type === 'rational-bezier-general') {
            // §8 path: the degree-6 rational boundary, translated.
            const c = sourceTopEdge.curve;
            topCurve = { type: c.type, controls: c.controls.map((q) => q.clone().add(offset)), weights: c.weights };
        }
        // Tangent-developable boundaries never carry arc curves (lines,
        // cubic Béziers and degree-6 rational Béziers only).
        const { h1, h2 } = mesh.createHalfEdgePair(v1, v2, topCurve);
        linkEdgePairAtVertex(mesh, v1, h1, h2);
        linkEdgePairAtVertex(mesh, v2, h2, h1);
        topEdges.push(h1);
    }

    // Link top loop next/prev.
    for (let i = 0; i < topEdges.length; i++) {
        topEdges[i].next = topEdges[(i + 1) % n];
        topEdges[i].prev = topEdges[(i - 1 + n) % n];
    }

    // 4. Build side faces. Each side face's boundary is:
    //    `baseEdge → pillar2 → topEdgeTwin → pillar1.twin`.
    //    Mirrors the main `extrudeFace` side-face wiring exactly.
    const sideFaces: Face[] = [];
    for (let i = 0; i < n; i++) {
        const baseEdge = sourceEdges[i];
        const idxDest = i;
        const idxOrig = (i - 1 + n) % n;
        const pillar1 = pillars[idxOrig];
        const pillar2 = pillars[idxDest];
        const topEdge = topEdges[idxOrig];
        const topEdgeTwin = topEdge.twin!;
        const downPillar1 = pillar1.twin!;

        const sideFace: Face = newFace({
            id: newEntityId(),
            outerLoop: baseEdge,
            innerLoops: [],
            surface: { kind: 'planar' },
        });
        mesh.faces.set(sideFace.id, sideFace);

        baseEdge.next = pillar2; pillar2.prev = baseEdge;
        pillar2.next = topEdgeTwin; topEdgeTwin.prev = pillar2;
        topEdgeTwin.next = downPillar1; downPillar1.prev = topEdgeTwin;
        downPillar1.next = baseEdge; baseEdge.prev = downPillar1;

        baseEdge.face = sideFace;
        pillar2.face = sideFace;
        topEdgeTwin.face = sideFace;
        downPillar1.face = sideFace;

        // Tag as `'ruled'` with rails picked by curve type
        // (the curve-type guard via `makeQuadRuledSurface`). The
        // hardcoded `{ baseEdge, topEdgeTwin }` assignment is
        // right when the boundary loop has matching curves at
        // positions 0 + 2 (e.g. line/Bezier base + line/Bezier
        // top + line pillars), but fails when the loop has the
        // [pillar, source-curve, pillar, source-curve] pattern
        // a chained extrusion produces. Routing through
        // `makeQuadRuledSurface` forces the curve-bearing pair
        // to be the rails.
        sideFace.surface = makeQuadRuledSurface([
            baseEdge,
            pillar2,
            topEdgeTwin,
            downPillar1,
        ]);

        sideFaces.push(sideFace);
    }

    // 5. Relink boundary twins at each source vertex (only if
    //    currently boundary — face=null). Inner-loop twins aren't
    //    relevant here (tangent-developable faces don't carry inner
    //    loops in v1), but the same defensive pattern as the main
    //    extrudeFace keeps the kernel state self-consistent.
    for (let i = 0; i < n; i++) {
        const v = sourceVerts[i];
        const incomingBoundary = sourceEdges[(i + 1) % n].twin;
        const outgoingBoundary = sourceEdges[i].twin;
        if (
            incomingBoundary && outgoingBoundary &&
            !incomingBoundary.face && !outgoingBoundary.face
        ) {
            incomingBoundary.next = outgoingBoundary;
            outgoingBoundary.prev = incomingBoundary;
        }
        v.halfEdge = pillars[i];
    }

    // 6. Build the top face. Surface descriptor is `tangent-developable`
    //    with a translated clone of the source directrix and the
    //    same sRange. The directrix sits on the surface descriptor;
    //    its controls move by `offset` alongside the boundary.
    const ownedDirectrix = cloneTangentDevelopableDirectrixTranslated(
        sourceSurface.directrix,
        offset,
    );
    const topFace: Face = newFace({
        id: newEntityId(),
        outerLoop: topEdges[0],
        innerLoops: [],
        surface: {
            kind: 'tangent-developable',
            directrix: ownedDirectrix,
            sRange: [sMin, sMax],
        },
    });
    mesh.faces.set(topFace.id, topFace);
    for (const he of topEdges) he.face = topFace;

    // 7. Remove the original face — replaced by top face + side faces.
    mesh.spatialIndex.remove(face.id);
    mesh.faces.delete(face.id);

    // 8. Spatial-index the top face and every side face (this
    //    must run after step 2 placed the top vertices at their final
    //    positions, which is already true here since we passed `offset`
    //    at vertex construction time).
    mesh.indexFace(topFace);
    for (const sf of sideFaces) mesh.indexFace(sf);
    writeRingAroundFaces([topFace, ...sideFaces], mesh.loopWalkBound()); // ADR-109 phase 1

    // 9. Publish outputs.
    if (out) {
        out.topFace = topFace;
        out.topArcCurves = [];
        out.topBezierCurves = topBezierCurves;
    }

    return topVertices;
}

/**
 * ADR-028 Phase R1.1 — weld two open boundary rings into a closed
 * tube of ruled-quad faces (the seam closure for a full-2π revolve).
 *
 * Given two equal-length free (face === null) boundary rings — ring A
 * and ring B — with a known index correspondence (`ringA[j]` welds
 * across the seam to `ringB[j]`), this creates `M` ruling edges
 * bridging the rings and `M` ruled-quad faces filling the gap. No new
 * vertices are created (the rings' existing vertices are reused), so
 * the seam carries **no duplicate vertices** — the explicit
 * requirement of the full-2π closure.
 *
 * This is a single-pass sibling of {@link loftBetweenEdges}: where
 * `loftBetweenEdges` bridges ONE isolated rail pair (and splices its
 * rulings via `sortEdgesAtVertex`), a closed ring of consecutive
 * bridges shares corner vertices between adjacent quads, so the
 * vertex rotations must be wired in one consistent pass — invoking
 * the geometric edge sort mid-ring would read half-built loops and
 * corrupt them (same hazard class as `extrudeFace`'s manual side-ring
 * wiring, ADR-053 Risk #1). Every rung edge borders exactly two
 * adjacent bridge quads, so the whole seam is interior after the weld
 * (no residual free boundary).
 *
 * ## Boundary-edge orientation contract
 *
 * The two rings wind in OPPOSITE senses across the gap (one ring is
 * an outer-loop-turned-free, the other an outside-twin loop), matching
 * how a revolve's first profile boundary and its last extruded ring
 * present after `extrudeFace`. Concretely, indexed by the shared
 * profile-vertex `j`:
 *
 * - `ringAFree[j]` is the free half-edge `ringA[(j+1) % M] → ringA[j]`.
 * - `ringBFree[j]` is the free half-edge `ringB[j] → ringB[(j+1) % M]`.
 *
 * The bridge quad for rung `j` then walks the loop
 *   `ringBFree[j]` (B[j] → B[j+1])
 *     → rung[j+1] (B[j+1] → A[j+1])
 *     → ringAFree[j] (A[j+1] → A[j])
 *     → rung[j].twin (A[j] → B[j])
 * which is a consistently-wound quad whose ruled rails are the two
 * ring edges (both line-or-curve boundary edges), with the two rungs
 * as straight rulings — exactly the `extrudeFace` side-face shape.
 *
 * @param mesh - The mesh whose topology is read and mutated.
 * @param ringA - The M vertices of ring A, in correspondence order.
 * @param ringAFree - The M free boundary half-edges of ring A, where
 *        `ringAFree[j]` goes `ringA[(j+1) % M] → ringA[j]`.
 * @param ringB - The M vertices of ring B; `ringB[j]` welds to
 *        `ringA[j]` across the seam.
 * @param ringBFree - The M free boundary half-edges of ring B, where
 *        `ringBFree[j]` goes `ringB[j] → ringB[(j+1) % M]`.
 * @returns The M newly-created ruled-quad bridge faces.
 * @throws If the inputs are not equal-length, shorter than 3, or if
 *         any supplied boundary half-edge is not actually free.
 * @internal
 */
export function weldSeamRingsToTube(
    mesh: HalfEdgeMesh,
    ringA: Vertex[],
    ringAFree: HalfEdge[],
    ringB: Vertex[],
    ringBFree: HalfEdge[],
): Face[] {
    const M = ringA.length;
    if (
        ringAFree.length !== M ||
        ringB.length !== M ||
        ringBFree.length !== M
    ) {
        throw new Error(
            'weldSeamRingsToTube: all four ring arrays must be the same ' +
            `length (got ringA=${ringA.length}, ringAFree=${ringAFree.length}, ` +
            `ringB=${ringB.length}, ringBFree=${ringBFree.length}).`,
        );
    }
    if (M < 3) {
        throw new Error(
            `weldSeamRingsToTube: ring length must be ≥ 3 (got ${M}).`,
        );
    }
    for (let j = 0; j < M; j++) {
        if (ringAFree[j].face !== null) {
            throw new Error(
                `weldSeamRingsToTube: ringAFree[${j}] is not a free ` +
                'boundary half-edge (face !== null).',
            );
        }
        if (ringBFree[j].face !== null) {
            throw new Error(
                `weldSeamRingsToTube: ringBFree[${j}] is not a free ` +
                'boundary half-edge (face !== null).',
            );
        }
    }

    // Create the M rung edges. rung[j] goes ringB[j] → ringA[j]; its
    // twin rungTwin[j] goes ringA[j] → ringB[j]. No new vertices.
    const rung: HalfEdge[] = [];
    const rungTwin: HalfEdge[] = [];
    for (let j = 0; j < M; j++) {
        const { h1, h2 } = mesh.createHalfEdgePair(ringB[j], ringA[j]);
        rung.push(h1);
        rungTwin.push(h2);
    }

    const bridgeFaces: Face[] = [];
    for (let j = 0; j < M; j++) {
        const jn = (j + 1) % M;
        // Quad loop (see method JSDoc):
        //   e0 = ringBFree[j]   (B[j]   → B[j+1])
        //   e1 = rung[j+1]      (B[j+1] → A[j+1])
        //   e2 = ringAFree[j]   (A[j+1] → A[j])
        //   e3 = rungTwin[j]    (A[j]   → B[j])
        const e0 = ringBFree[j];
        const e1 = rung[jn];
        const e2 = ringAFree[j];
        const e3 = rungTwin[j];

        e0.next = e1; e1.prev = e0;
        e1.next = e2; e2.prev = e1;
        e2.next = e3; e3.prev = e2;
        e3.next = e0; e0.prev = e3;

        const face: Face = newFace({
            id: newEntityId(),
            outerLoop: e0,
            innerLoops: [],
            // Promote to ruled with the two ring edges as rails (the
            // straight rungs are the rulings). `makeQuadRuledSurface`
            // picks the line-ruling pair, matching extrudeFace's side
            // faces. Mixed line/arc ring edges resolve correctly via
            // the same curve-type guard.
            surface: makeQuadRuledSurface([e0, e1, e2, e3]),
        });
        mesh.faces.set(face.id, face);
        e0.face = face;
        e1.face = face;
        e2.face = face;
        e3.face = face;
        bridgeFaces.push(face);
    }

    // Repair vertex rotations. Each ring vertex gains exactly one new
    // outgoing rung edge; point each vertex's `halfEdge` at a valid
    // outgoing half-edge. The rungs are interior on both sides, and
    // the ring edges' next/prev were the free-loop pointers we just
    // overwrote, so no `sortEdgesAtVertex` is needed — the rotations
    // are now fully consistent by construction.
    for (let j = 0; j < M; j++) {
        ringB[j].halfEdge = rung[j];      // outgoing from ringB[j]
        ringA[j].halfEdge = rungTwin[j];  // outgoing from ringA[j]
    }

    // Spatial-index the new faces so picking / raycasting find them.
    for (const f of bridgeFaces) mesh.indexFace(f);
    writeRingAroundFaces(bridgeFaces, mesh.loopWalkBound()); // ADR-109 phase 1

    return bridgeFaces;
}

/**
 * ADR-028 Phase R2 — build a faceted surface of revolution from an
 * OPEN profile, collapsing axis-touching endpoints to a single pole
 * apex (sphere / dome construction).
 *
 * This is the open-wire-chain sibling of {@link revolveProfileFaceted}
 * (which consumes a closed `Face`). Where the closed path extrudes a
 * cap ring N times, an open profile has no cap to extrude — so this
 * builds the station rings of vertices explicitly and wires every band
 * face from scratch in one consistent DCEL pass (the same manual-wiring
 * idiom as {@link extrudeFaceApexCollapse} and
 * {@link weldSeamRingsToTube}: no `sortEdgesAtVertex` mid-construction,
 * which would read half-built loops — ADR-053 Risk #1).
 *
 * ## Pole collapse
 *
 * A profile endpoint flagged on the axis (`poleFlags[j] === true`)
 * sweeps to zero radius: instead of an `N`-fold ring of coincident
 * vertices (a non-manifold zero-radius spike), all its rotated copies
 * collapse to ONE shared **apex** vertex. The band adjacent to a pole
 * is then a **triangle fan** converging on the apex (one quad rail
 * degenerates because both its endpoints are the apex); non-pole bands
 * are ordinary ruled quads. Both endpoints on the axis → two poles
 * (sphere); one endpoint → one pole (dome).
 *
 * ## Seam handling
 *
 * For a full 2π sweep the last station IS station 0 (the same ring
 * vertices are reused for the wrap-around band), so the seam carries
 * **no duplicate vertices** — the structural equivalent of the R1.1
 * {@link weldSeamRingsToTube} guarantee, achieved here by construction
 * rather than by welding two pre-existing free rings (an open build has
 * none to weld). For a partial sweep the two angular end stations get
 * planar **cap** faces closing the wedge (the profile polyline closed
 * by a chord from the last profile vertex back to the first).
 *
 * ## Topology
 *
 * - **Sphere** (both ends poles, full 2π): a closed genus-0 solid,
 *   `χ = V − E + F = 2`. Two triangle fans + `M−3` quad bands.
 * - **Dome** (one end pole, full 2π): a hemisphere-bowl open shell
 *   whose off-axis end is a free boundary ring — disk topology,
 *   `χ = 1`.
 * - **Partial sweep**: an open wedge capped at both angular ends —
 *   disk topology, `χ = 1`.
 *
 * @param mesh - The mesh whose topology is read and mutated.
 * @param profileVerts - The ordered open profile vertices `P[0..M-1]`
 *        (M ≥ 2), already present in the mesh. Walk order defines the
 *        band correspondence; the chain is treated as open (no segment
 *        between `P[M-1]` and `P[0]`).
 * @param poleFlags - Per-vertex axis-touch flags, parallel to
 *        `profileVerts`. Only the two endpoints (`0` and `M−1`) may be
 *        flagged; an interior pole would split the surface and is
 *        rejected.
 * @param rotate - Maps a profile position + station index to its
 *        rotated world position. The caller owns the axis math; this
 *        method owns only the topology.
 * @param segments - Angular subdivisions `N` (≥ 3 for a full revolve, ≥ 1 otherwise).
 * @param fullRevolve - `true` for a full-2π closure (stations
 *        `0..N−1`, wrap band `N−1 → 0`, no caps); `false` for a partial
 *        sweep (stations `0..N`, caps at stations `0` and `N`).
 * @param caps - `false` leaves a partial sweep open at its ends (a ribbon).
 * @returns The created faces split into `sideFaces` (the band quads /
 *          fan triangles) and `capFaces` (the two angular end caps, or
 *          `[]` for a full revolve), plus the `apexVertices` actually
 *          created (0, 1, or 2).
 * @internal
 */
export function revolveOpenProfileRings(
    mesh: HalfEdgeMesh,
    profileVerts: Vertex[],
    poleFlags: boolean[],
    rotate: (position: Vector3, station: number) => Vector3,
    segments: number,
    fullRevolve: boolean,
    caps = true,
): { sideFaces: Face[]; capFaces: Face[]; apexVertices: Vertex[] } {
    const M = profileVerts.length;
    if (M < 2) {
        throw new Error(
            `revolveOpenProfileRings: open profile needs ≥ 2 vertices (got ${M}).`,
        );
    }
    if (poleFlags.length !== M) {
        throw new Error(
            'revolveOpenProfileRings: poleFlags length ' +
            `(${poleFlags.length}) must match profile length (${M}).`,
        );
    }
    // A closed sweep needs three stations to close round; an open one (a
    // ribbon along a straight path) one band.
    if (segments < (fullRevolve ? 3 : 1)) {
        throw new Error(
            `revolveOpenProfileRings: need at least ${fullRevolve ? 3 : 1} segments, got ${segments}.`,
        );
    }
    for (let j = 1; j < M - 1; j++) {
        if (poleFlags[j]) {
            throw new Error(
                `revolveOpenProfileRings: interior profile vertex ${j} lies ` +
                'on the axis. Only the two endpoints may be poles; an ' +
                'interior axis-touch would pinch the surface into two ' +
                'lobes (unsupported).',
            );
        }
    }
    // A two-point profile cannot have BOTH ends on the axis — that is a
    // zero-radius segment (the whole profile is on the axis), which
    // sweeps to nothing.
    if (M === 2 && poleFlags[0] && poleFlags[1]) {
        throw new Error(
            'revolveOpenProfileRings: a 2-vertex profile with both ' +
            'endpoints on the axis is degenerate (zero-radius sweep).',
        );
    }

    const N = segments;
    const stationCount = fullRevolve ? N : N + 1;
    // Snapshot the profile positions before any vertex creation (the
    // input vertices are reused as station 0 below; their positions are
    // not mutated, but capturing up front keeps the rotation source
    // stable and self-documenting).
    const profilePositions = profileVerts.map((v) => v.position.clone());

    // ── 1. Generate the station rings of vertices.
    //
    // `ring[s][j]` is the vertex for profile index `j` at angular
    // station `s`. **Station 0 REUSES the caller's `profileVerts`** —
    // no fresh coincident copies — so the input wire's vertices become
    // the seam ring (and a pole endpoint becomes its own apex). Pole
    // indices collapse to that single shared apex across all stations.
    // For a full revolve there is no station N: the wrap-around band
    // reads station 0 directly (via `vertAt`'s modulo), so the 2π seam
    // has no duplicate vertices.
    const apexByIndex = new Map<number, Vertex>();
    const ring: Vertex[][] = [];
    for (let s = 0; s < stationCount; s++) {
        const row: Vertex[] = [];
        for (let j = 0; j < M; j++) {
            if (poleFlags[j]) {
                // Pole: one apex shared by every station, taken to be
                // the input endpoint vertex itself (it already sits on
                // the axis within tolerance). Created once.
                let apex = apexByIndex.get(j);
                if (!apex) {
                    apex = profileVerts[j];
                    apexByIndex.set(j, apex);
                }
                row.push(apex);
            } else if (s === 0) {
                // Station 0 reuses the caller's profile vertex.
                row.push(profileVerts[j]);
            } else {
                row.push(
                    mesh.addVertex(rotate(profilePositions[j], s)),
                );
            }
        }
        ring.push(row);
    }
    const apexVertices = [...apexByIndex.values()];

    // Resolve the vertex for a (station, profileIndex), wrapping the
    // station for a full revolve so band `N−1` closes onto station 0.
    const vertAt = (station: number, j: number): Vertex =>
        ring[fullRevolve ? station % N : station][j];

    // ── 2. Undirected-edge registry. Each topological edge is created
    // exactly once (with its twin); a face loop fetches the half-edge
    // pointing in its own walk direction. Keyed by an ordered
    // vertex-id pair so the two faces sharing an edge agree on twins.
    // This is the robust from-scratch DCEL build — equivalent to the
    // explicit twin bookkeeping in `extrudeFaceApexCollapse`, but
    // generalized so caps, fans, and quad bands all share rungs and
    // ring edges correctly. `firstOutgoing` remembers one outgoing
    // half-edge per vertex for the rotation reseed in step 5.
    const edgeByKey = new Map<string, HalfEdge>();
    const firstOutgoing = new Map<string, HalfEdge>();
    const key = (a: Vertex, b: Vertex) => `${a.id}->${b.id}`;
    const directedEdge = (from: Vertex, to: Vertex): HalfEdge => {
        const existing = edgeByKey.get(key(from, to));
        if (existing) return existing;
        const { h1, h2 } = mesh.createHalfEdgePair(from, to);
        edgeByKey.set(key(from, to), h1);
        edgeByKey.set(key(to, from), h2);
        if (!firstOutgoing.has(from.id)) firstOutgoing.set(from.id, h1);
        if (!firstOutgoing.has(to.id)) firstOutgoing.set(to.id, h2);
        return h1;
    };

    // Wire a single face from an ordered vertex loop (≥ 3 vertices).
    const makeLoopFace = (
        loopVerts: Vertex[],
        surface: FaceSurface,
    ): Face => {
        const edges: HalfEdge[] = [];
        for (let k = 0; k < loopVerts.length; k++) {
            edges.push(
                directedEdge(loopVerts[k], loopVerts[(k + 1) % loopVerts.length]),
            );
        }
        const face: Face = newFace({
            id: newEntityId(),
            outerLoop: edges[0],
            innerLoops: [],
            surface,
        });
        mesh.faces.set(face.id, face);
        for (let k = 0; k < edges.length; k++) {
            const e = edges[k];
            const nx = edges[(k + 1) % edges.length];
            e.next = nx;
            nx.prev = e;
            e.face = face;
        }
        return face;
    };

    const sideFaces: Face[] = [];
    const capFaces: Face[] = [];

    // ── 3. Band faces. Band `s` connects station `s` to the next
    // station. For each profile segment `j → j+1`:
    //   - neither end a pole → a ruled quad
    //     [ v(s,j), v(s,j+1), v(s+1,j+1), v(s+1,j) ] (CCW outward)
    //   - exactly one end a pole → a triangle (the pole vertex is
    //     shared by both stations, collapsing one quad rail).
    // The winding lists the lower station's edge first, then climbs to
    // the next station and walks back — matching the ruled-quad shape
    // of `extrudeFace`'s side faces.
    for (let s = 0; s < N; s++) {
        for (let j = 0; j < M - 1; j++) {
            const a0 = vertAt(s, j);
            const a1 = vertAt(s, j + 1);
            const b0 = vertAt(s + 1, j);
            const b1 = vertAt(s + 1, j + 1);
            const poleLo = poleFlags[j];
            const poleHi = poleFlags[j + 1];

            if (poleLo && poleHi) {
                // Both ends poles on one segment — only possible for
                // M === 2 with both flagged, already rejected above.
                continue;
            }
            if (!poleLo && !poleHi) {
                // Ruled quad. Loop: a0 → a1 → b1 → b0.
                const edges = [
                    directedEdge(a0, a1),
                    directedEdge(a1, b1),
                    directedEdge(b1, b0),
                    directedEdge(b0, a0),
                ];
                sideFaces.push(
                    makeLoopFace([a0, a1, b1, b0], makeQuadRuledSurface(edges)),
                );
            } else if (poleLo) {
                // P[j] is the apex (a0 === b0). Triangle: apex → a1 → b1.
                sideFaces.push(makeLoopFace([a0, a1, b1], { kind: 'planar' }));
            } else {
                // P[j+1] is the apex (a1 === b1). Triangle: a0 → apex → b0.
                sideFaces.push(makeLoopFace([a0, a1, b0], { kind: 'planar' }));
            }
        }
    }

    // ── 4. Angular end caps (partial sweep only). The cap at a station
    // is the planar region bounded by that station's profile polyline,
    // closed by the chord from the last profile vertex back to the
    // first. Station 0's cap is wound opposite to station N's so both
    // point outward from the wedge.
    if (!fullRevolve && caps) {
        // De-duplicate consecutive (and first==last) vertices so a
        // pole endpoint — which appears once per station — yields a
        // simple loop.
        const dedupLoop = (verts: Vertex[]): Vertex[] => {
            const out: Vertex[] = [];
            for (const v of verts) {
                if (out.length === 0 || out[out.length - 1] !== v) out.push(v);
            }
            while (out.length > 1 && out[0] === out[out.length - 1]) out.pop();
            return out;
        };
        const cap0 = dedupLoop(
            Array.from({ length: M }, (_, j) => vertAt(0, j)),
        );
        const capN = dedupLoop(
            Array.from({ length: M }, (_, j) => vertAt(N, j)),
        );
        if (cap0.length >= 3) {
            capFaces.push(
                makeLoopFace([...cap0].reverse(), { kind: 'planar' }),
            );
        }
        if (capN.length >= 3) {
            capFaces.push(makeLoopFace(capN, { kind: 'planar' }));
        }
    }

    // ── 5. Close the free boundary loops. Any half-edge still on no
    // face (`face === null`) is a boundary half-edge whose `.next` was
    // never set by a face loop (e.g. the equator ring of a full-2π
    // dome, or the open angular edges of a partial wedge). A valid DCEL
    // requires these free half-edges to chain into their own loops so
    // the vertex-rotation walk `h → h.twin → h.twin.next` closes at
    // boundary vertices (otherwise consumers like `findHalfEdge` /
    // selection hit a null `.next`). For a boundary half-edge
    // `h: u → v`, its successor is the unique free half-edge leaving
    // `v`. We index free half-edges by their origin vertex (the twin's
    // destination) and stitch each one to its successor.
    const freeOutByOrigin = new Map<string, HalfEdge>();
    for (const he of edgeByKey.values()) {
        if (he.face === null && he.twin) {
            // `he` goes (he.twin.vertex) → (he.vertex); its origin is
            // `he.twin.vertex`. On a manifold boundary each vertex has
            // at most one free outgoing half-edge.
            freeOutByOrigin.set(he.twin.vertex.id, he);
        }
    }
    for (const he of edgeByKey.values()) {
        if (he.face !== null || he.next !== null) continue;
        const successor = freeOutByOrigin.get(he.vertex.id);
        if (successor) {
            he.next = successor;
            successor.prev = he;
        }
    }

    // ── 6. Vertex rotations + spatial index. Point every touched vertex
    // at one of its outgoing half-edges (consumers walk the rotation via
    // `h.twin.next`). Then index every new face for picking / raycasting.
    for (const [vid, he] of firstOutgoing) {
        const v = mesh.vertices.get(vid);
        if (v) v.halfEdge = he;
    }
    const allFaces = [...sideFaces, ...capFaces];
    for (const f of allFaces) {
        invalidateFaceSimpleCache(mesh, f);
        mesh.indexFace(f);
    }
    // ADR-109 phase 1: every half-edge this built is in `edgeByKey`.
    writeRingFromThreading(edgeByKey.values());

    return { sideFaces, capFaces, apexVertices };
}

/**
 * ADR-009 F.2 — create a developable (1, 3) Bezier face between
 * two cubic-Bezier rails that satisfy the Lang–Röschel ladder
 * condition.
 *
 * Topology mirrors {@link loftBetweenEdges}: the boundary loop is
 *   railA → ruling1 → railB → ruling0
 * where ruling1 connects railA's destination to railB's origin and
 * ruling0 connects railB's destination to railA's origin. Both
 * rulings are straight LineCurve edges — required by the (1, 3)
 * patch's linear-in-v parameterization.
 *
 * **Preconditions:**
 * - Both rails carry cubic Bezier curves — either non-rational
 *   `bezier-cubic` or rational `rational-bezier-cubic` (admitted
 *   in F5a Phase 2b on 2026-05-11). Mixed pairs (one non-rational,
 *   one rational) are also accepted; non-rational rails are
 *   treated as `w ≡ 1` for the proportionality check.
 * - Both rails are boundary edges (`face === null`).
 * - Rails are distinct and not twins of each other.
 * - The eight control points satisfy the Lang–Röschel ladder and
 *   the rulings do not twist, per {@link isLangRoschelDevelopable}
 *   (default tolerance 1e-6); the strip does not fold over itself ({@link developableStripFolds}).
 *   For rational rails, the weight tuples must additionally be
 *   proportional (`w_{B,j} = k·w_{A,j}` for constant `k > 0`,
 *   after Shelden, p. 184).
 *
 * **F2 scope:** this constructor is programmatic-only. Callers
 * supply pre-computed compatible rails. The "make developable"
 * authoring operator (one rail + ruling-family parameter, with a
 * solver that produces the partner) is F3 and lives outside the
 * kernel; F3 calls this method after producing its solution.
 *
 * @returns The newly created face, or `null` on any precondition
 *   failure. The mesh is left untouched on failure.
 * @internal
 */
export function makeDevelopableBezierFace(mesh: HalfEdgeMesh, railA: HalfEdge, railB: HalfEdge): Face | null {
    // Precondition: edges in the mesh.
    if (!mesh.halfEdges.has(railA.id) || !mesh.halfEdges.has(railB.id)) {
        return null;
    }
    // Boundary edges (no face on the side we'll fill).
    if (railA.face !== null || railB.face !== null) return null;
    // Distinct, not a twin pair.
    if (railA === railB || railA.twin === railB || edgeOf(railA) === edgeOf(railB)) return null; // one edge (ADR-110: any use)
    // Both must be cubic Bezier (non-rational or rational).
    const aType = railA.curve.type;
    const bType = railB.curve.type;
    if (aType !== 'bezier-cubic' && aType !== 'rational-bezier-cubic') return null;
    if (bType !== 'bezier-cubic' && bType !== 'rational-bezier-cubic') return null;
    // Lang–Röschel ladder must hold, and the strip not fold over itself.
    if (!isLangRoschelDevelopable(railA, railB).ok || developableStripFolds(railA, railB)) return null;

    // Identify the four corner vertices, mirroring loftBetweenEdges.
    const railATwin = railA.twin;
    const railBTwin = railB.twin;
    if (!railATwin || !railBTwin) return null;
    const aOrigin = railATwin.vertex;
    const aDest = railA.vertex;
    const bOrigin = railBTwin.vertex;
    const bDest = railB.vertex;

    // Ruling edges (straight lines).
    // ADR-109 phase 4 — built on the rails' threading.
    attachWire(railA, mesh.loopWalkBound(), 'makeDevelopableBezierFace');
    attachWire(railB, mesh.loopWalkBound(), 'makeDevelopableBezierFace');
    const { h1: ruling1, h2: ruling1Twin } = mesh.createHalfEdgePair(aDest, bOrigin);
    const { h1: ruling0, h2: ruling0Twin } = mesh.createHalfEdgePair(bDest, aOrigin);

    // Create the face with the developable-bezier descriptor.
    const face: Face = newFace({
        id: newEntityId(),
        outerLoop: railA,
        innerLoops: [],
        surface: {
            kind: 'developable-bezier',
            railA,
            railB,
        },
    });
    mesh.faces.set(face.id, face);

    // Wire the boundary loop: railA → ruling1 → railB → ruling0.
    railA.next = ruling1;
    ruling1.prev = railA;
    ruling1.next = railB;
    railB.prev = ruling1;
    railB.next = ruling0;
    ruling0.prev = railB;
    ruling0.next = railA;
    railA.prev = ruling0;

    // Assign face ownership to the four boundary half-edges.
    railA.face = face;
    ruling1.face = face;
    railB.face = face;
    ruling0.face = face;

    // Splice ruling twins into vertex rotations (same pattern as
    // loftBetweenEdges).
    linkEdgePairAtVertex(mesh, aDest, ruling1, ruling1Twin);
    linkEdgePairAtVertex(mesh, bOrigin, ruling1Twin, ruling1);
    linkEdgePairAtVertex(mesh, bDest, ruling0, ruling0Twin);
    linkEdgePairAtVertex(mesh, aOrigin, ruling0Twin, ruling0);

    // Spatial index — picking / raycasting find the new face
    // immediately.
    mesh.indexFace(face);

    return face;
}

/**
 * ADR-009 F.3a — "make developable" authoring primitive.
 *
 * Given one cubic Bezier wire-edge rail and a {@link RulingFamily}
 * (the user's single-DoF intent — cylindrical or conic per
 * ADR-009 §5), produce the partner rail via the exact-form
 * solver, add it to the mesh as a Bezier wire edge, then close
 * the face via {@link makeDevelopableBezierFace}.
 *
 * **Topology produced:**
 *   - Two new vertices at the partner's `controls[0]` and
 *     `controls[3]` positions.
 *   - One new Bezier wire edge between them (the partner rail).
 *   - One new face with `kind: 'developable-bezier'`, plus two
 *     straight-line ruling edges connecting the rail endpoints.
 *
 * **Preconditions:**
 *   - `rail` is a Bezier half-edge in this mesh.
 *   - `rail` is a wire edge (no face on either side).
 *   - The chosen `family` doesn't produce a degenerate partner —
 *     {@link makeDevelopablePartner} throws on degenerate cases
 *     (zero offset, scale ≈ 1, apex coincident with a control).
 *
 * **Failure mode:** returns `null` on any precondition failure.
 *   The mesh is left untouched on solver-detected degeneracies
 *   (the partner edge is never added). If `makeDevelopableBezier-
 *   Face` rejects the resulting pair (Lang–Röschel ladder
 *   violation — shouldn't happen by construction), the partner
 *   wire edge is left in the mesh as an orphan; this is
 *   defensible because the solver bug it indicates needs to be
 *   investigated, not silently rolled back.
 *
 * **Scope:** F3a. F3b adds a tool that calls this; F4 lights up
 * downstream consumers (extrude, cutter, analysis) for the new
 * face variant.
 * @internal
 */
export function makeDevelopableBezierFaceFromRail(
    mesh: HalfEdgeMesh,
    rail: HalfEdge,
    family: RulingFamily,
): Face | null {
    if (!mesh.halfEdges.has(rail.id)) return null;
    if (rail.curve.type !== 'bezier-cubic') return null;
    // Wire edge — no face on either side. (Bezier face-splitting
    // isn't supported until F2's `makeDevelopableBezierFace` does
    // the topology, which itself rejects shared-face rails.)
    if (rail.face !== null) return null;
    if (rail.twin && rail.twin.face !== null) return null;

    // Solver — exact closed form per ADR-009 §5.
    let partnerCurve;
    try {
        partnerCurve = makeDevelopablePartner(rail.curve, family);
    } catch {
        // Solver-detected degeneracy (zero offset, scale ≈ 1,
        // apex on a control). Leave the mesh untouched.
        return null;
    }

    // Create vertices at partner's P3 and P0 (reverse order — see
    // below) and a Bezier wire edge between them. The partner
    // edge MUST walk reverse of its underlying curve so the F2
    // boundary loop closes geometrically with parallel rulings:
    //
    //   railA    walks α(0) → α(1)         (forward, u = 0 → 1)
    //   ruling1  α(1) → β(1)               (rung 3 of the patch)
    //   railB    walks β(1) → β(0)         (reverse, u = 1 → 0)
    //   ruling0  β(0) → α(0)               (rung 0)
    //
    // If the partner edge walked forward (β(0) → β(1)), the
    // boundary's ruling1 would diagonally connect α(1) to β(0)
    // — the patch would be a twisted strip, not a flat-rung
    // developable. ADR-002's ruled convention (railA u=0→1,
    // railB u=1→0) is what F2's `makeDevelopableBezierFace`
    // expects.
    //
    // Implementation: build the half-edge with origin = P3 and
    // dest = P0. F1's twin-direction resolution then has the
    // shared `BezierCurve` traversed reverse on this half-edge.
    const partnerStart = mesh.addVertex(partnerCurve.controls[3].clone());
    const partnerEnd = mesh.addVertex(partnerCurve.controls[0].clone());
    const partnerEdge = mesh.makeBezierEdge(partnerStart, partnerEnd, partnerCurve);

    // Close the face. F2 entry validates Lang–Röschel; by
    // construction the solver's output should always pass.
    return makeDevelopableBezierFace(mesh, rail, partnerEdge);
}

/**
 * ADR-031 F5c-kernel — create a tangent-developable face from a
 * cubic directrix and a constant ruling parameter range. The
 * directrix may be any of `BezierCurve` (non-rational cubic),
 * `RationalBezierCubic`, or `NurbsCurveCubic` (cubic clamped) —
 * §7 admits the first; §8 extends to the latter two.
 *
 * Constructs a free-standing face whose interior is the
 * tangent-developable surface
 *
 *     S(t, s) = c(t) + s · c'(t),    t ∈ [0, 1], s ∈ [s_min, s_max]
 *
 * with `c` the directrix. The face is **developable by
 * construction** — Gaussian curvature vanishes off the edge of
 * regression at `s = 0`. No Lang–Röschel constraint check is
 * required; the parameterization itself guarantees `K = 0`.
 *
 * **Topology produced (non-rational cubic directrix — §7 path).**
 * Four fresh boundary half-edge pairs and four corner vertices,
 * none shared with any existing mesh entity:
 *
 *   - `topBoundary` (Bezier-cubic): the curve `B_top(t) = c(t) +
 *     s_max · c'(t)` from `t = 0` to `t = 1`.
 *   - `rulingT1`   (line): `c(1) + s_max · c'(1)` → `c(1) +
 *     s_min · c'(1)` (the s = ruling at `t = 1`, walked from
 *     s_max to s_min).
 *   - `bottomBoundary` (Bezier-cubic, walked reverse): the curve
 *     `B_bot(t) = c(t) + s_min · c'(t)` walked from `t = 1` to
 *     `t = 0` (so the half-edge direction is reverse of the
 *     underlying curve).
 *   - `rulingT0`   (line): `c(0) + s_min · c'(0)` → `c(0) +
 *     s_max · c'(0)` (s ruling at `t = 0`, walked from s_min to
 *     s_max).
 *
 * **Topology produced (rational / NURBS directrix — §8 path).**
 * The constant-s boundary `B(t) = c(t) + s · c'(t)` is no longer
 * a cubic Bezier: it is a degree-6 rational Bézier per directrix
 * piece (one for a rational cubic, one per span for a NURBS), written
 * exactly (carriers K6). A directrix of `N` pieces gives `2·(N + 1)`
 * vertices and `2·N + 2` boundary half-edges; a rational cubic has
 * the §7 path's 4 and 4. (ADR-031 §8 v1 sampled the boundary as a
 * 16-segment polyline instead.)
 *
 * Boundary walk (CCW): `topBoundary → rulingT1 → bottomBoundary →
 * rulingT0 → topBoundary` (on a NURBS directrix, one top edge per
 * span → ruling → one bottom edge per span → ruling). No twin half-edge is wired into any other
 * face — the face is created standalone, with its twin half-edges
 * left as boundary edges in the outside loop.
 *
 * **The directrix lives on the surface descriptor**, NOT on any
 * boundary half-edge. The directrix can sit outside the patch (when
 * `s_min > 0` it lies between the patch and the edge of regression
 * at `s = 0`). This matches ADR-031 D1 — directrix is a surface-
 * private curve, not a face-boundary entity.
 *
 * **Rejection paths.** Returns `null` on any of:
 *   - Inverted or degenerate `sRange` (`s_min >= s_max`).
 *   - Non-finite `sRange` components.
 *   - Degenerate directrix:
 *     - Any non-finite control.
 *     - For `bezier-cubic`: all four controls coincident
 *       (c'(t) ≡ 0 everywhere → rulings would all be zero vectors).
 *     - For `rational-bezier-cubic`: any non-positive or
 *       non-finite weight; all four controls coincident.
 *     - For NURBS: any invariant that
 *       `decomposeNurbsToRationalBeziers` rejects (wrong degree,
 *       non-clamped knots, non-positive weights, ...).
 *
 * @param mesh - The mesh whose topology is read and mutated.
 * @param directrix - Cubic directrix curve (Bezier, rational
 *        Bezier, or NURBS cubic clamped). The directrix is
 *        deep-copied into the face's surface descriptor.
 * @param sRange - Constant ruling range `[s_min, s_max]` with
 *        `s_min < s_max`. Both values must be finite.
 * @returns The newly created `tangent-developable` face, or `null`
 *        on any precondition failure. The mesh is left untouched
 *        on failure.
 * @internal
 */
export function makeTangentDevelopableFace(
    mesh: HalfEdgeMesh,
    directrix: BezierCurve | RationalBezierCubic | NurbsCurveCubic,
    sRange: readonly [number, number],
): Face | null {
    // Validate sRange (shared across all directrix types).
    const sMin = sRange[0];
    const sMax = sRange[1];
    if (!Number.isFinite(sMin) || !Number.isFinite(sMax)) return null;
    if (!(sMin < sMax)) return null;

    // Dispatch on directrix type.
    if ('type' in directrix && directrix.type === 'bezier-cubic') {
        return makeTangentDevelopableFaceBezier(mesh, directrix, sMin, sMax);
    }
    if ('type' in directrix && directrix.type === 'rational-bezier-cubic') {
        return makeTangentDevelopableFaceRationalOrNurbs(
            mesh,
            cloneRationalBezierCubic(directrix),
            sMin,
            sMax,
        );
    }
    if ('degree' in directrix && directrix.degree === 3 && 'knots' in directrix) {
        // Validate the NURBS up-front by attempting decomposition —
        // any invariant violation (non-clamped knots, non-positive
        // weights, wrong knot vector length) surfaces here. We
        // discard the decomposition result; the math substrate
        // recomputes + caches it on first evaluation. The cheap
        // duplicate is fine — happens once per face authoring.
        try {
            decomposeNurbsToRationalBeziers(directrix);
        } catch {
            return null;
        }
        return makeTangentDevelopableFaceRationalOrNurbs(
            mesh,
            cloneNurbsCubic(directrix),
            sMin,
            sMax,
        );
    }
    // Unrecognized directrix shape.
    return null;
}

/**
 * §7 path — closed-form cubic-Bezier boundary derivation for a
 * non-rational cubic directrix. Bit-identical to the original
 * implementation (regression cover: the existing
 * `TangentDevelopable.face.test.ts` suite).
 */
function makeTangentDevelopableFaceBezier(
    mesh: HalfEdgeMesh,
    directrix: BezierCurve,
    sMin: number,
    sMax: number,
): Face | null {
    // Validate directrix controls — must be finite Vector3s.
    for (const c of directrix.controls) {
        if (!Number.isFinite(c.x) || !Number.isFinite(c.y) || !Number.isFinite(c.z)) {
            return null;
        }
    }
    // Validate not fully degenerate (all four controls equal).
    // For a cubic Bezier, c'(t) ≡ 0 iff every control is the same
    // point — equivalent to the curve collapsing to a single point.
    // We accept partial degeneracy (e.g. P0 = P1 at a cusp) because
    // the math substrate handles that — only fully-coincident
    // controls produce an unauthorable surface.
    {
        const [P0, P1, P2, P3] = directrix.controls;
        const tol2 = COINCIDENT_CONTROLS_TOL2;
        if (
            P0.distanceToSquared(P1) < tol2 &&
            P0.distanceToSquared(P2) < tol2 &&
            P0.distanceToSquared(P3) < tol2
        ) {
            return null;
        }
    }

    // Snapshot the directrix into a fresh BezierCurve so the face
    // owns its own control points (immune to caller-side mutation).
    const ownedDirectrix: BezierCurve = {
        type: 'bezier-cubic',
        controls: [
            directrix.controls[0].clone(),
            directrix.controls[1].clone(),
            directrix.controls[2].clone(),
            directrix.controls[3].clone(),
        ],
    };

    // Derive the boundary curves.
    // `c'(t)` is the degree-2 Bezier with controls D_i = 3·(P_{i+1} − P_i).
    // After degree-elevating to cubic the controls are
    //   E_0 = D_0
    //   E_1 = (1/3)·D_0 + (2/3)·D_1
    //   E_2 = (2/3)·D_1 + (1/3)·D_2
    //   E_3 = D_2
    // The boundary curve at constant `s` is the cubic Bezier with
    // controls B_i = P_i + s · E_i.
    const tBoundaryControls = (s: number): [Vector3, Vector3, Vector3, Vector3] => {
        const [P0, P1, P2, P3] = ownedDirectrix.controls;
        const D0 = new Vector3().subVectors(P1, P0).multiplyScalar(3);
        const D1 = new Vector3().subVectors(P2, P1).multiplyScalar(3);
        const D2 = new Vector3().subVectors(P3, P2).multiplyScalar(3);
        // Degree-elevated derivative controls.
        const E0 = D0.clone();
        const E1 = new Vector3()
            .copy(D0).multiplyScalar(1 / 3)
            .addScaledVector(D1, 2 / 3);
        const E2 = new Vector3()
            .copy(D1).multiplyScalar(2 / 3)
            .addScaledVector(D2, 1 / 3);
        const E3 = D2.clone();
        return [
            new Vector3().copy(P0).addScaledVector(E0, s),
            new Vector3().copy(P1).addScaledVector(E1, s),
            new Vector3().copy(P2).addScaledVector(E2, s),
            new Vector3().copy(P3).addScaledVector(E3, s),
        ];
    };

    const topControls = tBoundaryControls(sMax);
    const bottomControls = tBoundaryControls(sMin);

    // Corner vertices:
    //   c00 = c(0) + sMin · c'(0) = bottom-left  (t=0, s=sMin)
    //   c01 = c(0) + sMax · c'(0) = top-left     (t=0, s=sMax)
    //   c10 = c(1) + sMin · c'(1) = bottom-right (t=1, s=sMin)
    //   c11 = c(1) + sMax · c'(1) = top-right    (t=1, s=sMax)
    // For the cubic boundary curves derived above:
    //   top runs c01 → c11
    //   bottom runs c00 → c10
    const c00 = bottomControls[0].clone();
    const c10 = bottomControls[3].clone();
    const c01 = topControls[0].clone();
    const c11 = topControls[3].clone();

    // Reject if any corner is non-finite (defensive against
    // numerical pathologies — should be impossible given the
    // finite-controls / finite-sRange pre-checks).
    for (const c of [c00, c10, c01, c11]) {
        if (!Number.isFinite(c.x) || !Number.isFinite(c.y) || !Number.isFinite(c.z)) {
            return null;
        }
    }

    // Build the Bezier curves for the t = const boundary edges.
    const topCurve: BezierCurve = {
        type: 'bezier-cubic',
        controls: [
            topControls[0].clone(),
            topControls[1].clone(),
            topControls[2].clone(),
            topControls[3].clone(),
        ],
    };
    // bottomBoundary will be walked reverse in the boundary loop
    // (from c10 to c00) — but the underlying curve still runs
    // c00 → c10 in its own t = 0 → 1 parameterization. The half-
    // edge twin walks the shared curve in reverse, mirroring the
    // ArcCurve / BezierCurve twin-sharing convention.
    const bottomCurve: BezierCurve = {
        type: 'bezier-cubic',
        controls: [
            bottomControls[0].clone(),
            bottomControls[1].clone(),
            bottomControls[2].clone(),
            bottomControls[3].clone(),
        ],
    };

    // Author corner vertices and boundary edges. These are all
    // fresh — none shared with existing mesh entities.
    const v00 = mesh.addVertex(c00);
    const v10 = mesh.addVertex(c10);
    const v01 = mesh.addVertex(c01);
    const v11 = mesh.addVertex(c11);

    // Top boundary: half-edge walks c01 → c11 in the canonical
    // forward direction of `topCurve`.
    const { h1: topBoundary, h2: topBoundaryTwin } =
        mesh.createHalfEdgePair(v01, v11, topCurve);

    // Bottom boundary: half-edge walks c10 → c00 (reverse of the
    // underlying curve). The twin walks c00 → c10 (forward). Both
    // half-edges share the same `bottomCurve` reference per the
    // ArcCurve / BezierCurve twin-sharing pattern.
    const { h1: bottomBoundary, h2: bottomBoundaryTwin } =
        mesh.createHalfEdgePair(v10, v00, bottomCurve);

    // Ruling at t = 1: c11 → c10 (top-right to bottom-right) —
    // straight line.
    const { h1: rulingT1, h2: rulingT1Twin } =
        mesh.createHalfEdgePair(v11, v10);

    // Ruling at t = 0: c00 → c01 (bottom-left to top-left) —
    // straight line.
    const { h1: rulingT0, h2: rulingT0Twin } =
        mesh.createHalfEdgePair(v00, v01);

    // Create the face with the tangent-developable descriptor.
    const face: Face = newFace({
        id: newEntityId(),
        outerLoop: topBoundary,
        innerLoops: [],
        surface: {
            kind: 'tangent-developable',
            directrix: ownedDirectrix,
            sRange: [sMin, sMax],
        },
    });
    mesh.faces.set(face.id, face);

    // Wire the CCW boundary loop:
    //   topBoundary (v01 → v11)
    //   → rulingT1 (v11 → v10)
    //   → bottomBoundary (v10 → v00)
    //   → rulingT0 (v00 → v01)
    //   → topBoundary
    topBoundary.next = rulingT1;
    rulingT1.prev = topBoundary;
    rulingT1.next = bottomBoundary;
    bottomBoundary.prev = rulingT1;
    bottomBoundary.next = rulingT0;
    rulingT0.prev = bottomBoundary;
    rulingT0.next = topBoundary;
    topBoundary.prev = rulingT0;

    // Assign face ownership to the four interior-facing half-edges.
    topBoundary.face = face;
    rulingT1.face = face;
    bottomBoundary.face = face;
    rulingT0.face = face;

    // Wire the outside (null-face) loop on the twin side:
    //   topBoundaryTwin (v11 → v01)
    //   → rulingT0Twin (v01 → v00)
    //   → bottomBoundaryTwin (v00 → v10)
    //   → rulingT1Twin (v10 → v11)
    //   → topBoundaryTwin
    topBoundaryTwin.next = rulingT0Twin;
    rulingT0Twin.prev = topBoundaryTwin;
    rulingT0Twin.next = bottomBoundaryTwin;
    bottomBoundaryTwin.prev = rulingT0Twin;
    bottomBoundaryTwin.next = rulingT1Twin;
    rulingT1Twin.prev = bottomBoundaryTwin;
    rulingT1Twin.next = topBoundaryTwin;
    topBoundaryTwin.prev = rulingT1Twin;

    // Attach vertex.halfEdge pointers (point to one outgoing edge
    // each — the convention is "any outgoing edge in the boundary
    // loop"). Each corner has both interior and twin half-edges
    // leaving it; pick the interior-side one for the cleanest
    // walk.
    v01.halfEdge = topBoundary;
    v11.halfEdge = rulingT1;
    v10.halfEdge = bottomBoundary;
    v00.halfEdge = rulingT0;

    // Spatial index — make the new face pickable immediately.
    mesh.indexFace(face);
    writeRingAroundFaces([face], mesh.loopWalkBound()); // ADR-109 phase 1: both loops of a free face

    return face;
}

/**
 * ADR-009 F5a Phase 3d-kernel — create a free-standing face whose
 * interior surface is a rational bicubic Bezier patch.
 *
 * The patch carries a 4×4 net of control points and a 4×4 net of
 * positive weights, both stored row-major in flat arrays of length
 * 16. With `i` indexing the u-direction and `j` the v-direction,
 * the surface is
 *
 *   S(u, v) = (Σ_{i,j} B_i(u) B_j(v) w_{i,j} P_{i,j})
 *           / (Σ_{i,j} B_i(u) B_j(v) w_{i,j})
 *
 * for `(u, v) ∈ [0, 1]²`. The four corner controls coincide with
 * the surface corners:
 *
 *   `P_{0,0} = S(0, 0)`   `P_{3,0} = S(1, 0)`
 *   `P_{0,3} = S(0, 1)`   `P_{3,3} = S(1, 1)`
 *
 * **Boundary derivation.** The four boundary curves are themselves
 * rational cubic Beziers extracted directly from the rows / columns
 * of the 4×4 net. The face's outer loop is a 4-edge cycle whose
 * half-edge curves are exactly those derived rational cubics. The
 * boundary walk (CCW from the surface's outward normal) is:
 *
 *   `(u=0,v=0)` → `(u=1,v=0)` via row `v = 0`           — `edgeV0`
 *   `(u=1,v=0)` → `(u=1,v=1)` via column `u = 1`        — `edgeU1`
 *   `(u=1,v=1)` → `(u=0,v=1)` via row `v = 1` (reversed) — `edgeV1`
 *   `(u=0,v=1)` → `(u=0,v=0)` via column `u = 0` (reversed) — `edgeU0`
 *
 * The half-edges walk the boundary; their twins walk the outside
 * loop. Each curve object is shared between a half-edge pair via
 * the `EdgeCurve` twin-sharing convention (same pattern as
 * `ArcCurve` / `BezierCurve` / `RationalBezierCubic`).
 *
 * **Free-standing.** No twin half-edge is wired into any other
 * face; the face is created standalone with its twins left in the
 * outside loop. Mirrors `makeTangentDevelopableFace` /
 * `makeDevelopableBezierFaceFromRail`'s "fresh free face" pattern.
 *
 * **Rejection paths.** Returns `null` if any precondition fails;
 * the mesh is left untouched.
 *
 *   - `controls.length !== 16` or `weights.length !== 16`.
 *   - Any weight is `≤ 0` or non-finite (rational evaluation
 *     requires positive weights; see `RationalBezierSurfaceMath`).
 *   - Any control component is non-finite.
 *   - All four corner controls coincide (zero-area patch — would
 *     produce a degenerate boundary loop).
 *
 * Caller-side mutation of the passed-in `controls` / `weights`
 * arrays does NOT affect the face: the builder snapshots both into
 * freshly allocated arrays of fresh `Vector3` instances. The
 * boundary curves' control points are likewise fresh clones so the
 * mesh owns its full geometric state.
 *
 * @param mesh - The mesh whose topology is read and mutated.
 * @param controls Row-major 4×4 control net (length 16).
 * @param weights Row-major 4×4 weight net (length 16, all > 0).
 * @returns The newly created face, or `null` on any precondition
 *          failure.
 * @internal
 */
export function makeRationalBezierBicubicPatchFace(
    mesh: HalfEdgeMesh,
    controls: readonly Vector3[],
    weights: readonly number[],
): Face | null {
    // 1. Shape check — exact length 16 each.
    if (controls.length !== 16 || weights.length !== 16) return null;

    // 2. Weights: positive and finite.
    for (let i = 0; i < 16; i++) {
        const w = weights[i];
        if (!Number.isFinite(w) || w <= 0) return null;
    }

    // 3. Controls: finite components.
    for (let i = 0; i < 16; i++) {
        const c = controls[i];
        if (
            !c ||
            !Number.isFinite(c.x) ||
            !Number.isFinite(c.y) ||
            !Number.isFinite(c.z)
        ) {
            return null;
        }
    }

    // 4. Reject the fully-degenerate case where all four corners
    //    coincide. Partial degeneracy (e.g. one row collapsed to a
    //    point) is admitted: the math substrate handles cusps and
    //    the boundary curves still walk distinct vertices unless
    //    every corner is the same point.
    const cornerIdx = [0, 12, 3, 15]; // P_{0,0}, P_{3,0}, P_{0,3}, P_{3,3}
    const c00 = controls[cornerIdx[0]];
    const c10 = controls[cornerIdx[1]];
    const c01 = controls[cornerIdx[2]];
    const c11 = controls[cornerIdx[3]];
    const tol2 = COINCIDENT_CONTROLS_TOL2;
    if (
        c00.distanceToSquared(c10) < tol2 &&
        c00.distanceToSquared(c01) < tol2 &&
        c00.distanceToSquared(c11) < tol2
    ) {
        return null;
    }

    // 5. Snapshot controls + weights into the face-owned arrays.
    //    The face owns fresh Vector3 instances so caller-side
    //    mutation of the input controls doesn't corrupt the kernel.
    const ownedControls: Vector3[] = [];
    const ownedWeights: number[] = [];
    for (let i = 0; i < 16; i++) {
        ownedControls.push(controls[i].clone());
        ownedWeights.push(weights[i]);
    }

    // 6. Derive the four boundary rational-cubic Bezier curves from
    //    rows / columns of the 4×4 net.
    //    Row `j = 0` (v=0 boundary): controls[i*4 + 0] for i=0..3.
    //    Column `i = 0` (u=0 boundary): controls[0*4 + j] for j=0..3.
    //    Same pattern for the j=3 / i=3 boundaries.
    //
    //    The boundary edges are walked in CCW order matching the
    //    convention noted above. The twin half-edge for each edge
    //    pair walks the curve in reverse, sharing the same curve
    //    object reference (the standard `RationalBezierCubic` twin-
    //    sharing pattern).
    const rowV0Curve: import('./EdgeCurve').RationalBezierCubic = {
        type: 'rational-bezier-cubic',
        controls: [
            ownedControls[0 * 4 + 0].clone(),
            ownedControls[1 * 4 + 0].clone(),
            ownedControls[2 * 4 + 0].clone(),
            ownedControls[3 * 4 + 0].clone(),
        ] as const,
        weights: [
            ownedWeights[0 * 4 + 0],
            ownedWeights[1 * 4 + 0],
            ownedWeights[2 * 4 + 0],
            ownedWeights[3 * 4 + 0],
        ] as const,
    };
    const colU1Curve: import('./EdgeCurve').RationalBezierCubic = {
        type: 'rational-bezier-cubic',
        controls: [
            ownedControls[3 * 4 + 0].clone(),
            ownedControls[3 * 4 + 1].clone(),
            ownedControls[3 * 4 + 2].clone(),
            ownedControls[3 * 4 + 3].clone(),
        ] as const,
        weights: [
            ownedWeights[3 * 4 + 0],
            ownedWeights[3 * 4 + 1],
            ownedWeights[3 * 4 + 2],
            ownedWeights[3 * 4 + 3],
        ] as const,
    };
    const rowV1Curve: import('./EdgeCurve').RationalBezierCubic = {
        type: 'rational-bezier-cubic',
        controls: [
            ownedControls[0 * 4 + 3].clone(),
            ownedControls[1 * 4 + 3].clone(),
            ownedControls[2 * 4 + 3].clone(),
            ownedControls[3 * 4 + 3].clone(),
        ] as const,
        weights: [
            ownedWeights[0 * 4 + 3],
            ownedWeights[1 * 4 + 3],
            ownedWeights[2 * 4 + 3],
            ownedWeights[3 * 4 + 3],
        ] as const,
    };
    const colU0Curve: import('./EdgeCurve').RationalBezierCubic = {
        type: 'rational-bezier-cubic',
        controls: [
            ownedControls[0 * 4 + 0].clone(),
            ownedControls[0 * 4 + 1].clone(),
            ownedControls[0 * 4 + 2].clone(),
            ownedControls[0 * 4 + 3].clone(),
        ] as const,
        weights: [
            ownedWeights[0 * 4 + 0],
            ownedWeights[0 * 4 + 1],
            ownedWeights[0 * 4 + 2],
            ownedWeights[0 * 4 + 3],
        ] as const,
    };

    // 7. Author corner vertices.
    const v00 = mesh.addVertex(c00.clone());
    const v10 = mesh.addVertex(c10.clone());
    const v11 = mesh.addVertex(c11.clone());
    const v01 = mesh.addVertex(c01.clone());

    // 8. Author the four boundary edge pairs.
    //    Walk direction in the CCW interior loop:
    //      edgeV0 : v00 → v10 (along row j=0, forward in u)
    //      edgeU1 : v10 → v11 (along column i=3, forward in v)
    //      edgeV1 : v11 → v01 (along row j=3, reverse in u)
    //      edgeU0 : v01 → v00 (along column i=0, reverse in v)
    //
    //    The "forward" half-edges run with the curve's t = 0 → 1
    //    direction; the "reverse" half-edges run with the curve's
    //    t = 1 → 0 direction. The twin always walks the opposite
    //    direction along the same curve, mirroring the existing
    //    RationalBezierCubic / ArcCurve twin-sharing convention.
    const { h1: edgeV0, h2: edgeV0Twin } =
        mesh.createHalfEdgePair(v00, v10, rowV0Curve);
    const { h1: edgeU1, h2: edgeU1Twin } =
        mesh.createHalfEdgePair(v10, v11, colU1Curve);
    const { h1: edgeV1, h2: edgeV1Twin } =
        mesh.createHalfEdgePair(v11, v01, rowV1Curve);
    const { h1: edgeU0, h2: edgeU0Twin } =
        mesh.createHalfEdgePair(v01, v00, colU0Curve);

    // 9. Build the face descriptor.
    const face: Face = newFace({
        id: newEntityId(),
        outerLoop: edgeV0,
        innerLoops: [],
        surface: {
            kind: 'rational-bezier-bicubic-patch',
            controls: ownedControls,
            weights: ownedWeights,
        },
    });
    mesh.faces.set(face.id, face);

    // 10. Wire the CCW interior loop:
    //     edgeV0 → edgeU1 → edgeV1 → edgeU0 → edgeV0
    edgeV0.next = edgeU1;
    edgeU1.prev = edgeV0;
    edgeU1.next = edgeV1;
    edgeV1.prev = edgeU1;
    edgeV1.next = edgeU0;
    edgeU0.prev = edgeV1;
    edgeU0.next = edgeV0;
    edgeV0.prev = edgeU0;

    // 11. Assign face ownership to the four interior half-edges.
    edgeV0.face = face;
    edgeU1.face = face;
    edgeV1.face = face;
    edgeU0.face = face;

    // 12. Wire the outside (null-face) loop on the twin side, in
    //     the reverse direction:
    //       edgeV0Twin (v10 → v00) → edgeU0Twin (v00 → v01)
    //       → edgeV1Twin (v01 → v11) → edgeU1Twin (v11 → v10)
    //       → edgeV0Twin
    edgeV0Twin.next = edgeU0Twin;
    edgeU0Twin.prev = edgeV0Twin;
    edgeU0Twin.next = edgeV1Twin;
    edgeV1Twin.prev = edgeU0Twin;
    edgeV1Twin.next = edgeU1Twin;
    edgeU1Twin.prev = edgeV1Twin;
    edgeU1Twin.next = edgeV0Twin;
    edgeV0Twin.prev = edgeU1Twin;

    // 13. Attach vertex.halfEdge pointers (one outgoing edge per
    //     vertex, picked from the interior side of the boundary).
    v00.halfEdge = edgeV0;
    v10.halfEdge = edgeU1;
    v11.halfEdge = edgeV1;
    v01.halfEdge = edgeU0;

    // 14. Spatial index.
    mesh.indexFace(face);
    writeRingAroundFaces([face], mesh.loopWalkBound()); // ADR-109 phase 1: both loops of a free face

    return face;
}

/**
 * ADR-035 Phase 1 — author a free-standing face carrying a full
 * `NurbsSurfaceBicubic` as its interior surface (the "single-source
 * NURBS face" design).
 *
 * The face owns the entire NURBS surface (control net, weights,
 * clamped knot vectors `knotsU` / `knotsV`) — the geometric source
 * of truth. Lazy decomposition into a grid of rational bicubic
 * Bezier patches happens on first consumer access via
 * {@link decomposeNurbsSurfaceToRationalBezierPatches}; the result
 * is cached on the face surface descriptor's `cachedPatches`. In
 * Phase 1 the surface is immutable after construction, so the cache
 * is set-once.
 *
 * The boundary loop is derived as **rational cubic Bezier sub-edges**
 * (Phase 1 boundary derivation strategy — see ADR-035 §"Phase 3
 * boundary edges as NURBS sub-edges", option 3a). Each of the four
 * NURBS boundary curves (u=0, u=1, v=0, v=1) is decomposed via
 * {@link decomposeNurbsToRationalBeziers} into one rational cubic
 * Bezier per distinct internal knot interval. The face's outer loop
 * concatenates those sub-edges in CCW order:
 *
 *     bottomPieces[0..numU-1]   along v=0,  forward in u
 *     rightPieces[0..numV-1]    along u=1,  forward in v
 *     topPieces[numU-1..0]       along v=1,  reverse in u
 *     leftPieces[numV-1..0]      along u=0,  reverse in v
 *
 * Each sub-edge's curve is given in its natural (forward-parameter)
 * orientation; the half-edge tessellation dispatch (`tessellateHalf
 * Edge`) determines direction by comparing `controls[0]` against the
 * half-edge's origin vertex. This mirrors the convention used by
 * `makeRationalBezierBicubicPatchFace`.
 *
 * Total boundary half-edge count:
 *
 *     2 · numU_pieces + 2 · numV_pieces
 *
 * where `numU_pieces` = distinct internal knots in `knotsU` + 1 and
 * `numV_pieces` = distinct internal knots in `knotsV` + 1. For a
 * 4×4 NURBS (no internal knots in either direction), the count is
 * 4 — matching the rational bicubic patch face. For a 5×4 NURBS
 * (1 internal u-knot, 0 internal v-knots), the count is
 * 2·2 + 2·1 = 6.
 *
 * **Free-standing.** No twin half-edge is wired into any other face;
 * the face is created standalone with its twins left in the outside
 * loop. Mirrors {@link makeRationalBezierBicubicPatchFace} /
 * {@link makeTangentDevelopableFace}'s "fresh free face" pattern.
 *
 * **Rejection paths.** Returns `null` if any precondition fails;
 * the mesh is left untouched.
 *
 *   - `surface.degreeU !== 3` or `surface.degreeV !== 3`.
 *   - `surface.countU < 4` or `surface.countV < 4`.
 *   - Mismatched array lengths (`controls`, `weights`, `knotsU`,
 *     `knotsV` against `countU` and `countV`).
 *   - Any weight `<= 0` or non-finite.
 *   - Any control component non-finite.
 *   - Non-clamped or non-monotonic knot vectors (degenerate
 *     parameter range, periodic / unclamped NURBS).
 *   - All four corner controls coincide (zero-area patch — would
 *     produce a degenerate boundary loop). Other partial degeneracy
 *     is admitted (the math substrate handles cusps).
 *
 * The builder snapshots all surface arrays so caller-side mutation
 * of the input does NOT affect the face. Boundary sub-edge curves
 * carry freshly cloned control points.
 *
 * @param mesh - The mesh whose topology is read and mutated.
 * @param surface The NURBS surface to author as a face.
 * @returns The newly created face, or `null` on any precondition
 *          failure.
 * @internal
 */
export function makeNurbsSurfaceBicubicFace(mesh: HalfEdgeMesh, surface: NurbsSurfaceBicubic): Face | null {
    // 1. Validate degrees and counts up-front.
    if (surface.degreeU !== 3 || surface.degreeV !== 3) return null;
    if (surface.countU < 4 || surface.countV < 4) return null;
    const expectedNetSize = surface.countU * surface.countV;
    if (
        !Array.isArray(surface.controls) ||
        surface.controls.length !== expectedNetSize
    ) {
        return null;
    }
    if (
        !Array.isArray(surface.weights) ||
        surface.weights.length !== expectedNetSize
    ) {
        return null;
    }

    // 2. Weights must be positive and finite.
    for (let i = 0; i < expectedNetSize; i++) {
        const w = surface.weights[i];
        if (!Number.isFinite(w) || w <= 0) return null;
    }

    // 3. Controls must be finite-componented.
    for (let i = 0; i < expectedNetSize; i++) {
        const c = surface.controls[i];
        if (
            !c ||
            !Number.isFinite(c.x) ||
            !Number.isFinite(c.y) ||
            !Number.isFinite(c.z)
        ) {
            return null;
        }
    }

    // 4. Knot vectors: length, non-decreasing, clamped (multiplicity
    //    p+1 at both ends), non-degenerate parameter range.
    const p = 3;
    const expectedKnotsULen = surface.countU + p + 1;
    const expectedKnotsVLen = surface.countV + p + 1;
    if (
        !Array.isArray(surface.knotsU) ||
        surface.knotsU.length !== expectedKnotsULen
    ) {
        return null;
    }
    if (
        !Array.isArray(surface.knotsV) ||
        surface.knotsV.length !== expectedKnotsVLen
    ) {
        return null;
    }
    if (!isValidClampedKnotVector(surface.knotsU, p)) return null;
    if (!isValidClampedKnotVector(surface.knotsV, p)) return null;

    // 5. Reject fully-collapsed corner case (zero-area patch).
    const cornerI0J0 = 0 * surface.countV + 0;
    const cornerI3J0 = (surface.countU - 1) * surface.countV + 0;
    const cornerI0J3 = 0 * surface.countV + (surface.countV - 1);
    const cornerI3J3 = (surface.countU - 1) * surface.countV + (surface.countV - 1);
    const c00 = surface.controls[cornerI0J0];
    const c10 = surface.controls[cornerI3J0];
    const c01 = surface.controls[cornerI0J3];
    const c11 = surface.controls[cornerI3J3];
    const tol2 = COINCIDENT_CONTROLS_TOL2;
    if (
        c00.distanceToSquared(c10) < tol2 &&
        c00.distanceToSquared(c01) < tol2 &&
        c00.distanceToSquared(c11) < tol2
    ) {
        return null;
    }

    // 6. Snapshot the surface so caller-side mutation can't corrupt
    //    the face's owned state. Fresh Vector3 instances; fresh
    //    arrays for weights and knots.
    const ownedControls: Vector3[] = [];
    for (let i = 0; i < expectedNetSize; i++) {
        ownedControls.push(surface.controls[i].clone());
    }
    const ownedWeights: number[] = [...surface.weights];
    const ownedKnotsU: number[] = [...surface.knotsU];
    const ownedKnotsV: number[] = [...surface.knotsV];
    const ownedSurface: NurbsSurfaceBicubic = {
        degreeU: 3,
        degreeV: 3,
        controls: ownedControls,
        weights: ownedWeights,
        countU: surface.countU,
        countV: surface.countV,
        knotsU: ownedKnotsU,
        knotsV: ownedKnotsV,
    };

    // 7. Extract 1D NURBS curves for the four boundaries and
    //    decompose each into rational cubic Bezier pieces (Phase 3a
    //    math, the F5a Phase 1 boundary derivation strategy).
    //
    //    The math-substrate `decomposeNurbsToRationalBeziers` may
    //    throw on (defensively-validated) malformed input; we
    //    already validated above so success is expected, but wrap
    //    in try/catch as defense in depth — any failure rolls back
    //    cleanly because we haven't mutated `mesh.vertices`,
    //    `mesh.halfEdges`, or `mesh.faces` yet.
    let bottomPieces: RationalBezierCubic[];
    let rightPieces: RationalBezierCubic[];
    let topPieces: RationalBezierCubic[];
    let leftPieces: RationalBezierCubic[];
    try {
        bottomPieces = decomposeNurbsToRationalBeziers(
            boundaryNurbsAlongU(ownedSurface, 0), // j = 0, varying i
        );
        rightPieces = decomposeNurbsToRationalBeziers(
            boundaryNurbsAlongV(ownedSurface, ownedSurface.countU - 1), // i = countU-1, varying j
        );
        topPieces = decomposeNurbsToRationalBeziers(
            boundaryNurbsAlongU(ownedSurface, ownedSurface.countV - 1), // j = countV-1
        );
        leftPieces = decomposeNurbsToRationalBeziers(
            boundaryNurbsAlongV(ownedSurface, 0), // i = 0
        );
    } catch {
        return null;
    }

    // 8. Build the boundary half-edges in CCW order:
    //      bottom (v=0, forward in u)  — pieces in natural order, half-edges in natural direction
    //      right  (u=1, forward in v)  — pieces in natural order
    //      top    (v=1, reverse in u)  — pieces in REVERSE order, half-edge twins walk the curves naturally
    //      left   (u=0, reverse in v)  — pieces in REVERSE order
    //
    //    Adjacent pieces share endpoint positions (Phase 3a guarantees
    //    this). We author ONE vertex per shared position so the
    //    boundary loop is topologically connected without coincident-
    //    vertex pathologies.
    //
    //    The corner vertices are shared between adjacent boundary
    //    sides. We author them first to bind the cycle, then walk
    //    each side authoring inter-piece vertices.
    const v00Vertex = mesh.addVertex(c00.clone());
    const v10Vertex = mesh.addVertex(c10.clone());
    const v11Vertex = mesh.addVertex(c11.clone());
    const v01Vertex = mesh.addVertex(c01.clone());

    // Helper: build a sequence of half-edge pairs along one boundary
    // side, sharing corner vertices at the endpoints and authoring
    // fresh interior vertices for each inter-piece seam. Walks
    // `pieces` in the given direction (forward or reverse) and
    // produces an array of half-edges whose CCW walk matches the
    // boundary loop direction.
    //
    // `direction = 'forward'` means the boundary loop walks from
    // pieces[0]'s start to pieces[N-1]'s end (i.e., in the NURBS's
    // natural parameter direction). `'reverse'` means we walk from
    // pieces[N-1]'s end back to pieces[0]'s start. In both cases
    // each piece's curve is stored in its natural orientation; the
    // half-edge tessellation dispatch resolves direction via
    // endpoint matching.
    //
    // Returns the half-edges in CCW boundary-loop order (= the
    // order the face's outer loop walks them).
    const addBoundarySide = (
        pieces: RationalBezierCubic[],
        startVertex: Vertex,
        endVertex: Vertex,
        direction: 'forward' | 'reverse',
    ): HalfEdge[] => {
        const halfEdges: HalfEdge[] = [];
        const orderedPieces = direction === 'forward'
            ? pieces
            : pieces.slice().reverse();
        // Walk through the ordered pieces. The CCW boundary walks
        // from `startVertex` through `(N - 1)` interior vertices to
        // `endVertex`. Each piece's curve corresponds to one
        // half-edge pair.
        let currentStart: Vertex = startVertex;
        for (let pi = 0; pi < orderedPieces.length; pi++) {
            const piece = orderedPieces[pi];
            const isLast = pi === orderedPieces.length - 1;
            const pieceCurve: RationalBezierCubic = {
                type: 'rational-bezier-cubic',
                controls: [
                    piece.controls[0].clone(),
                    piece.controls[1].clone(),
                    piece.controls[2].clone(),
                    piece.controls[3].clone(),
                ] as const,
                weights: [
                    piece.weights[0],
                    piece.weights[1],
                    piece.weights[2],
                    piece.weights[3],
                ] as const,
            };
            let pieceEnd: Vertex;
            if (isLast) {
                pieceEnd = endVertex;
            } else {
                // Author a fresh interior vertex at the piece's end
                // position. For `forward`, that's the end of the
                // natural-direction piece (`piece.controls[3]`). For
                // `reverse`, the boundary walks the piece backward
                // (the original piece's start, which under our
                // ordering is `orderedPieces[pi].controls[0]`).
                //
                // The PIECE's curve always stores its natural-
                // direction control polygon; only the *order in
                // which we walk pieces* changes between forward and
                // reverse. So `forward` end position = `piece.controls[3]`,
                // `reverse` end position = `piece.controls[0]` (we're
                // visiting pieces back-to-front, and within each
                // piece going from controls[3] back to controls[0]).
                const endPos = direction === 'forward'
                    ? piece.controls[3]
                    : piece.controls[0];
                pieceEnd = mesh.addVertex(endPos.clone());
            }
            const { h1 } = mesh.createHalfEdgePair(
                currentStart,
                pieceEnd,
                pieceCurve,
            );
            halfEdges.push(h1);
            currentStart = pieceEnd;
        }
        return halfEdges;
    };

    const bottomEdges = addBoundarySide(
        bottomPieces, v00Vertex, v10Vertex, 'forward',
    );
    const rightEdges = addBoundarySide(
        rightPieces, v10Vertex, v11Vertex, 'forward',
    );
    const topEdges = addBoundarySide(
        topPieces, v11Vertex, v01Vertex, 'reverse',
    );
    const leftEdges = addBoundarySide(
        leftPieces, v01Vertex, v00Vertex, 'reverse',
    );

    const allEdges: HalfEdge[] = [
        ...bottomEdges,
        ...rightEdges,
        ...topEdges,
        ...leftEdges,
    ];
    if (allEdges.length === 0) return null; // defensive — never empty

    // 9. Build the face descriptor.
    const face: Face = newFace({
        id: newEntityId(),
        outerLoop: allEdges[0],
        innerLoops: [],
        surface: {
            kind: 'nurbs-surface-bicubic',
            surface: ownedSurface,
            // cachedPatches left undefined — populated lazily.
        },
    });
    mesh.faces.set(face.id, face);

    // 10. Wire the CCW interior loop. Each interior half-edge runs
    //     to the next in CCW order; the last wraps back to the
    //     first. Each carries the face as its `face` reference.
    for (let i = 0; i < allEdges.length; i++) {
        const cur = allEdges[i];
        const next = allEdges[(i + 1) % allEdges.length];
        cur.next = next;
        next.prev = cur;
        cur.face = face;
    }

    // 11. Wire the outside (null-face) loop on the twin side. The
    //     twins walk the boundary in the reverse direction: if the
    //     CCW interior is e0 → e1 → ... → e_{N-1} → e0, the twin
    //     cycle is e0.twin ← e1.twin ← ... ← e_{N-1}.twin ← e0.twin,
    //     i.e., e_{N-1}.twin → e_{N-2}.twin → ... → e0.twin →
    //     e_{N-1}.twin.
    for (let i = 0; i < allEdges.length; i++) {
        const curTwin = allEdges[i].twin!;
        // The twin of e_i runs from e_i.dest back to e_i.origin.
        // The next twin in the outside loop is the twin of the
        // PREVIOUS interior half-edge (i.e., e_{i-1}.twin).
        const prevIdx = (i + allEdges.length - 1) % allEdges.length;
        const nextTwin = allEdges[prevIdx].twin!;
        curTwin.next = nextTwin;
        nextTwin.prev = curTwin;
        // `face: null` — twins live on the outside.
    }

    // 12. Attach vertex.halfEdge pointers. Each corner / interior
    //     vertex gets one outgoing interior half-edge.
    //     Walk the interior loop and pick the outgoing edge for
    //     each unique origin vertex.
    for (const he of allEdges) {
        const originVertex = he.twin!.vertex; // origin = twin's destination
        if (!originVertex.halfEdge) {
            originVertex.halfEdge = he;
        }
    }

    // 13. Spatial index.
    mesh.indexFace(face);
    writeRingAroundFaces([face], mesh.loopWalkBound()); // ADR-109 phase 1: both loops of a free face

    return face;
}

/**
 * §8 path — rational-Bezier and NURBS cubic directrices. The
 * constant-s boundary `B(t) = c(t) + s · c'(t)` is a degree-6
 * rational Bézier per directrix piece
 * (`tangentDevelopableBoundaryPieces`), each a half-edge between the
 * vertices at its piece's ends: exact, as the §7 path is.
 *
 * The owned directrix passed in here MUST already be a fresh deep
 * copy (caller responsibility — `cloneRationalBezierCubic` /
 * `cloneNurbsCubic`).
 */
function makeTangentDevelopableFaceRationalOrNurbs(
    mesh: HalfEdgeMesh,
    ownedDirectrix: RationalBezierCubic | NurbsCurveCubic,
    sMin: number,
    sMax: number,
): Face | null {
    // Validate directrix shape per type.
    if (
        'type' in ownedDirectrix &&
        ownedDirectrix.type === 'rational-bezier-cubic'
    ) {
        const r = ownedDirectrix;
        for (const c of r.controls) {
            if (!Number.isFinite(c.x) || !Number.isFinite(c.y) || !Number.isFinite(c.z)) {
                return null;
            }
        }
        for (const w of r.weights) {
            if (!Number.isFinite(w) || w <= 0) return null;
        }
        const [P0, P1, P2, P3] = r.controls;
        const tol2 = COINCIDENT_CONTROLS_TOL2;
        if (
            P0.distanceToSquared(P1) < tol2 &&
            P0.distanceToSquared(P2) < tol2 &&
            P0.distanceToSquared(P3) < tol2
        ) {
            return null;
        }
    }
    // NURBS validity was already confirmed by
    // `decomposeNurbsToRationalBeziers` in the dispatch.

    // The constant-s boundaries, exactly: one degree-6 rational Bézier
    // per directrix piece (carriers K6, `TangentDevelopableBoundary.ts`).
    // Vertices sit at the pieces' ends, so on a NURBS directrix each
    // boundary has a vertex at every span break.
    let topPieces: RationalBezierGeneralEdgeCurve[];
    let bottomPieces: RationalBezierGeneralEdgeCurve[];
    try {
        topPieces = tangentDevelopableBoundaryPieces(ownedDirectrix, sMax).map((p) => p.curve);
        bottomPieces = tangentDevelopableBoundaryPieces(ownedDirectrix, sMin).map((p) => p.curve);
    } catch {
        // A degenerate NURBS parameter range that slipped past the
        // upfront decomposition check.
        return null;
    }
    const N = topPieces.length;
    const ends = (pieces: RationalBezierGeneralEdgeCurve[]): Vector3[] =>
        [...pieces.map((c) => c.controls[0]), pieces[N - 1].controls[pieces[N - 1].controls.length - 1]];
    const topPolyline = ends(topPieces);
    const bottomPolyline = ends(bottomPieces);
    for (const c of [...topPieces, ...bottomPieces]) {
        for (const q of c.controls) {
            if (!Number.isFinite(q.x) || !Number.isFinite(q.y) || !Number.isFinite(q.z)) return null;
        }
    }

    // Corner positions are the boundaries' ends.
    const c00 = bottomPolyline[0].clone();
    const c10 = bottomPolyline[N].clone();
    const c01 = topPolyline[0].clone();
    const c11 = topPolyline[N].clone();

    // Vertices: 4 corners, and (N - 1) span breaks on each boundary.
    const v00 = mesh.addVertex(c00);
    const v10 = mesh.addVertex(c10);
    const v01 = mesh.addVertex(c01);
    const v11 = mesh.addVertex(c11);

    // Intermediate vertices, in walking order (i = 1 ... N - 1).
    const topInterior: Vertex[] = [];
    const bottomInterior: Vertex[] = [];
    for (let i = 1; i < N; i++) {
        topInterior.push(mesh.addVertex(topPolyline[i].clone()));
        bottomInterior.push(mesh.addVertex(bottomPolyline[i].clone()));
    }

    // Build the top boundary (CCW boundary direction: v01 → ... → v11).
    // `topVerts[i]` is the vertex at t = i / N along the top boundary.
    const topVerts: Vertex[] = [v01, ...topInterior, v11];

    // Build the bottom boundary (CCW boundary direction is REVERSE:
    // walked from v10 to v00). `bottomVerts[i]` is the vertex at
    // t = i / N along the bottom boundary in the natural curve
    // direction (t = 0 → 1), so v00, bottomInterior[0], ..., v10.
    // The CCW walk visits them in reverse.
    const bottomVerts: Vertex[] = [v00, ...bottomInterior, v10];

    // Author the half-edge pairs, one per directrix piece.
    // We collect them in CCW boundary order:
    //   topSegments[0..N-1]      (v01 → topInterior[0] → ... → v11)
    //   bottomSegments[0..N-1]   (v10 → bottomInterior[-1] → ... → v00) — reversed
    const topSegments: { h1: HalfEdge; h2: HalfEdge }[] = [];
    for (let i = 0; i < N; i++) {
        const a = topVerts[i];
        const b = topVerts[i + 1];
        topSegments.push(mesh.createHalfEdgePair(a, b, topPieces[i]));
    }
    // Bottom segments: each pair walks (v_i → v_{i+1}) in natural
    // (t = 0 → 1) order. The boundary-loop walk uses the TWIN of
    // each pair (`h2`) to go in reverse.
    const bottomSegments: { h1: HalfEdge; h2: HalfEdge }[] = [];
    for (let i = 0; i < N; i++) {
        const a = bottomVerts[i];
        const b = bottomVerts[i + 1];
        bottomSegments.push(mesh.createHalfEdgePair(a, b, bottomPieces[i]));
    }

    // Ruling at t = 1: c11 → c10 (top-right to bottom-right) — line.
    const { h1: rulingT1, h2: rulingT1Twin } =
        mesh.createHalfEdgePair(v11, v10);

    // Ruling at t = 0: c00 → c01 (bottom-left to top-left) — line.
    const { h1: rulingT0, h2: rulingT0Twin } =
        mesh.createHalfEdgePair(v00, v01);

    // Create the face with the tangent-developable descriptor.
    const face: Face = newFace({
        id: newEntityId(),
        outerLoop: topSegments[0].h1,
        innerLoops: [],
        surface: {
            kind: 'tangent-developable',
            directrix: ownedDirectrix,
            sRange: [sMin, sMax],
        },
    });
    mesh.faces.set(face.id, face);

    // Wire the CCW boundary loop:
    //   topSegments[0..N-1] (v01 → ... → v11)
    //   → rulingT1 (v11 → v10)
    //   → bottomSegments[N-1..0].h2 (v10 → ... → v00, reverse)
    //   → rulingT0 (v00 → v01)
    // Collect the interior-facing half-edges in walk order.
    const interiorWalk: HalfEdge[] = [];
    for (const seg of topSegments) interiorWalk.push(seg.h1);
    interiorWalk.push(rulingT1);
    // Bottom in reverse: take the twin half-edges in reverse index.
    for (let i = N - 1; i >= 0; i--) {
        interiorWalk.push(bottomSegments[i].h2);
    }
    interiorWalk.push(rulingT0);

    for (let i = 0; i < interiorWalk.length; i++) {
        const cur = interiorWalk[i];
        const next = interiorWalk[(i + 1) % interiorWalk.length];
        cur.next = next;
        next.prev = cur;
        cur.face = face;
    }

    // Wire the outside (null-face) loop on the twin side. The twin
    // walk goes around the face in the OPPOSITE direction — so for
    // each interior half-edge in `interiorWalk`, its twin is in the
    // outside loop, walked in reverse order.
    const outsideWalk: HalfEdge[] = interiorWalk.map((h) => h.twin as HalfEdge);
    // Reverse the walk order to get the outer loop CW direction.
    outsideWalk.reverse();
    for (let i = 0; i < outsideWalk.length; i++) {
        const cur = outsideWalk[i];
        const next = outsideWalk[(i + 1) % outsideWalk.length];
        cur.next = next;
        next.prev = cur;
        // .face stays null for outside loop.
    }

    // Mark ruling-twin references as used (lint guard — these are
    // already wired through the outside loop above).
    void rulingT1Twin;
    void rulingT0Twin;

    // Attach vertex.halfEdge pointers — pick the interior-facing
    // outgoing half-edge from each vertex. Corners follow the §7
    // convention; intermediate vertices each have exactly one
    // outgoing interior half-edge along the boundary walk.
    v01.halfEdge = topSegments[0].h1; // outgoing: v01 → top[1]
    v11.halfEdge = rulingT1;
    v10.halfEdge = bottomSegments[N - 1].h2; // outgoing reverse: v10 → bottom[N-1]
    v00.halfEdge = rulingT0;
    // Interior vertices on top: outgoing into the next forward top
    // segment.
    for (let i = 0; i < topInterior.length; i++) {
        topInterior[i].halfEdge = topSegments[i + 1].h1;
    }
    // Interior vertices on bottom: outgoing along the REVERSE walk
    // (the boundary uses the twin half-edges going from
    // bottomSegments[i] to bottomSegments[i-1]).
    for (let i = 0; i < bottomInterior.length; i++) {
        // bottomInterior[i] is bottomVerts[i + 1]. The outgoing
        // CCW-boundary half-edge from it is the twin of
        // bottomSegments[i] (i.e. bottomSegments[i].h2),
        // which walks bottomVerts[i+1] → bottomVerts[i].
        bottomInterior[i].halfEdge = bottomSegments[i].h2;
    }

    // Spatial index — make the new face pickable immediately.
    mesh.indexFace(face);
    writeRingAroundFaces([face], mesh.loopWalkBound()); // ADR-109 phase 1: both loops of a free face

    return face;
}

/**
 * Offsets a planar face inward (or outward for negative distance),
 * creating an inner face and connecting "frame" quads between the
 * original boundary and the new offset boundary.
 *
 * @param mesh - The mesh whose topology is read and mutated.
 * @param face - The face to offset.
 * @param distance - Positive = inset, negative = outset.
 * @returns The newly created inner face and its vertices, or null on failure.
 * @internal
 */
export function offsetFace(mesh: HalfEdgeMesh, face: Face, distance: number): { face: Face, vertices: Vertex[] } | null {
    const origVertices = mesh.getFaceVertices(face);
    const origEdges = mesh.getFaceEdges(face);
    const n = origVertices.length;

    if (n < 3) return null;
    // `getFaceVertices` / `getFaceEdges` are documented as parallel
    // arrays (both delegate to the same simple-view `walkFaceLoop`).
    // The frame construction below indexes them against each other, so
    // a length disagreement would silently build a mismatched frame —
    // bail instead.
    if (origEdges.length !== n) return null;
    // ADR-083 D2: a zero inset is relative to the face's extent (the old
    // absolute 1e-12 at unit extent).
    const faceScale = scaleFor(origVertices.map((v) => v.position));
    if (!(Math.abs(distance) >= degenerateDistanceFloor(faceScale, ZERO_INSET_REL))) return null;

    // ADR-078 PR2 — frame inset is a straight-edge polygon operation.
    // Arc / Bézier boundary edges carry curve metadata (center, control
    // points) that the chord-based inset cannot honor: the inner cap
    // would no longer hug the curve and the side faces would get
    // mismatched rails (curved outer edge ↔ straight inner edge). Reject
    // honestly rather than emit an incoherent inset. (offsetSurface
    // already rejects curved edges; this brings frame-inset in line.)
    for (const he of mesh.getFaceHalfEdges(face, 'outer')) {
        if (he.curve && he.curve.type !== 'line') {
            if (mesh.onWarning) {
                mesh.onWarning(
                    'Frame inset needs straight edges — this face has a curved (arc/Bézier) edge.',
                );
            }
            return null;
        }
    }

    const faceNormal = mesh.computePathNormal(origVertices);
    const origPositions = origVertices.map((v) => v.position);
    // No plane: the inset was the outline itself, and passed.
    if (!isUnitLengthNormal(faceNormal.lengthSq())) {
        if (mesh.onWarning) mesh.onWarning('Frame inset needs a flat face with area — this face has no plane.');
        return null;
    }

    // Compute the inward-inset polygon vertex positions.
    const offsetPositions = computeFrameInsetPositions(origPositions, faceNormal, distance);

    // Self-intersection guard (ADR-078 PR2) — the combined predicate
    // (`frameInsetIsInvalid`): per-edge flip (convex over-inset; the
    // polygon inverts but stays simple) OR global non-adjacent edge
    // crossing (non-convex bowtie). The two are complementary — convex
    // over-inset trips only the flip, non-convex self-overlap trips only
    // the crossing — so both are needed. Either → reject honestly and
    // report the largest safe inset distance.
    if (frameInsetIsInvalid(origPositions, offsetPositions, faceNormal)) {
        if (mesh.onWarning) {
            const safe = maxSafeFrameInset(origPositions, faceNormal, distance);
            const hint = safe > INSET_HINT_REL * faceScale
                ? ` Largest safe inset here is about ${safe.toFixed(3)}.`
                : '';
            mesh.onWarning(
                `Offset distance too large — the inset would self-intersect.${hint}`,
            );
        }
        return null;
    }

    // An outset builds its frame outside the face (`outsetFrame`).
    if (distance < 0) return outsetFrame(mesh, face, origVertices, origEdges, offsetPositions, faceNormal);

    // Create offset vertices
    const innerVertices: Vertex[] = [];
    for (let i = 0; i < n; i++) {
        innerVertices.push(mesh.addVertex(offsetPositions[i]));
    }

    // Build inner face
    const innerFace: Face = newFace({ id: newEntityId(), outerLoop: null, innerLoops: [], surface: { kind: 'planar' } });
    mesh.faces.set(innerFace.id, innerFace);

    // Link the whole ring as wires first, and only then claim it for
    // `innerFace` (the ring's vertices are sorted while every edge of it
    // is still face-less, as for any drawn loop).
    const innerEdges: HalfEdge[] = [];
    for (let i = 0; i < n; i++) {
        const v1 = innerVertices[i];
        const v2 = innerVertices[(i + 1) % n];
        const { h1, h2 } = mesh.createHalfEdgePair(v1, v2);
        linkEdgePairAtVertex(mesh, v1, h1, h2);
        linkEdgePairAtVertex(mesh, v2, h2, h1);
        innerEdges.push(h1);
    }
    for (const h1 of innerEdges) h1.face = innerFace;
    innerFace.outerLoop = innerEdges[0];

    // Link inner loop next/prev
    for (let i = 0; i < n; i++) {
        innerEdges[i].next = innerEdges[(i + 1) % n];
        innerEdges[i].prev = innerEdges[(i - 1 + n) % n];
    }

    // ADR-003 — promote the inner cap to ruled when it's a quad,
    // so a Cuboid-on-cuboid offset later twisted by a vertex move
    // shows curvature feedback consistent with the rest of the
    // mesh. n-gon offsets keep the planar default (auto-fold
    // territory if the user moves a vertex out of plane).
    innerFace.surface = makeQuadRuledSurface(innerEdges);

    // Build connecting edges (spokes) between original and offset vertices
    const spokes: HalfEdge[] = [];
    for (let i = 0; i < n; i++) {
        const { h1, h2 } = mesh.createHalfEdgePair(origVertices[i], innerVertices[i]);
        innerVertices[i].halfEdge = innerVertices[i].halfEdge || h2;
        spokes.push(h1);
    }

    // Build side (frame) faces — one quad per original boundary edge:
    //
    //     origV[idxOrig] --oe--> origV[idxDest]
    //           ^                      |
    //       sp1_twin                  sp2
    //           |                      v
    //     innerV[idxOrig] <--ie_twin-- innerV[idxDest]
    //
    // **Index convention.** `getFaceVertices` and `getFaceEdges` are
    // parallel arrays of loop half-edges mapped to their DESTINATIONS:
    // `origEdges[i].vertex === origVertices[i]`, so `origEdges[i]` runs
    // origV[i-1] → origV[i], NOT origV[i] → origV[i+1]. `extrudeFace`
    // applies the same `idxOrig = i - 1` / `idxDest = i` shift for the
    // same reason (see its side-face block).
    //
    // Reading the shift the other way round was the frame-inset
    // rotation bug: every quad joined `origEdges[i]` to the spokes and
    // inner edge one step further along the loop, so all four `.next`
    // links at the ORIGINAL corners pointed at a half-edge that starts
    // somewhere else. The loop still closed after four hops and every
    // count still balanced (V/E/F, Euler, bbox), so `validateMesh`
    // passed — but the `h → h.twin → h.twin.next` vertex rotation no
    // longer came back to its own vertex at each of the n original
    // corners, which is what the per-command postcondition gate
    // refused. The same slip also spanned each quad across THREE
    // original corners instead of two — its inner edge was the
    // counterpart of a different original edge — so the ruled
    // descriptor below was classified off a quad that is not the one
    // the frame is made of.
    //
    // Per ADR-003 these quads carry a ruled descriptor — flat by
    // construction (offset is a 2D operation), but the rails are there
    // if the user later moves a vertex out of plane. Which opposite
    // pair of the four becomes the rails is `makeQuadRuledSurface`'s
    // twist-symmetry call, not this op's.
    const sideFaces: Face[] = [];
    for (let i = 0; i < n; i++) {
        const idxDest = i;
        const idxOrig = (i - 1 + n) % n;

        const oe = origEdges[i];                    // origV[idxOrig] → origV[idxDest]
        const sp2 = spokes[idxDest];                // origV[idxDest] → innerV[idxDest]
        const ie_twin = innerEdges[idxOrig].twin!;  // innerV[idxDest] → innerV[idxOrig]
        const sp1_twin = spokes[idxOrig].twin!;     // innerV[idxOrig] → origV[idxOrig]

        const sideFace: Face = newFace({
            id: newEntityId(),
            outerLoop: oe,
            innerLoops: [],
            surface: makeQuadRuledSurface([oe, sp2, ie_twin, sp1_twin]),
        });
        mesh.faces.set(sideFace.id, sideFace);
        sideFaces.push(sideFace);

        oe.next = sp2;
        sp2.prev = oe;

        sp2.next = ie_twin;
        ie_twin.prev = sp2;

        ie_twin.next = sp1_twin;
        sp1_twin.prev = ie_twin;

        sp1_twin.next = oe;
        oe.prev = sp1_twin;

        oe.face = sideFace;
        sp2.face = sideFace;
        ie_twin.face = sideFace;
        sp1_twin.face = sideFace;
    }

    // Link boundary edges at original vertices
    for (let i = 0; i < n; i++) {
        const v = origVertices[i];
        const iNext = (i + 1) % n;

        const incomingBoundary = origEdges[iNext].twin;
        const outgoingBoundary = origEdges[i].twin;

        if (incomingBoundary && outgoingBoundary
            && !incomingBoundary.face && !outgoingBoundary.face) {
            incomingBoundary.next = outgoingBoundary;
            outgoingBoundary.prev = incomingBoundary;
        }

        v.halfEdge = spokes[i];
    }

    // Remove the original face
    mesh.spatialIndex.remove(face.id);
    mesh.faces.delete(face.id);

    // Spatial-index the new inner face and every frame side face
    // so picking / raycasting finds them immediately.
    mesh.indexFace(innerFace);
    for (const sf of sideFaces) mesh.indexFace(sf);
    writeRingAroundFaces([innerFace, ...sideFaces], mesh.loopWalkBound()); // ADR-109 phase 1

    return { face: innerFace, vertices: innerVertices };
}

/**
 * A frame outset: the face stays as it is and a ring of quads is built
 * outside it, between its outline and the outline moved out, in the face
 * around it (which gives that strip up) or, for a loose sheet, in open
 * space. One quad per outline edge `v[i-1] → v[i]`: the edge's twin, the
 * spoke out of `v[i-1]`, the new outline's edge, the spoke back into
 * `v[i]`, wound as the face is. The far side's loop runs the new outline
 * instead of the old.
 *
 * The inset's construction run with a negative distance built the ring
 * on the face's own side of its outline and a face on the moved-out
 * outline over it, so the strip was covered three times, the ring wound
 * against the other two: a fold (rule 20, on by default since 2026-11-26).
 *
 * Null (nothing changed) where `outsetFrameSide` finds no one place for
 * the ring.
 */
function outsetFrame(
    mesh: HalfEdgeMesh, face: Face, origVertices: Vertex[], origEdges: HalfEdge[], offsetPositions: Vector3[], faceNormal: Vector3,
): { face: Face, vertices: Vertex[] } | null {
    const n = origVertices.length;
    const side = outsetFrameSide(mesh, origVertices, origEdges, offsetPositions, faceNormal);
    if (!side) {
        if (mesh.onWarning) mesh.onWarning(OUTSET_BLOCKED);
        return null;
    }
    const { far, around } = side;

    const out = offsetPositions.map((p) => mesh.addVertex(p));
    const ring: HalfEdge[] = [], back: HalfEdge[] = [];
    for (let i = 0; i < n; i++) {
        const { h1, h2 } = mesh.createHalfEdgePair(out[(i - 1 + n) % n], out[i]);
        ring.push(h1);  // out[i-1] → out[i]
        back.push(h2);  // out[i] → out[i-1]
    }
    const spokeOut: HalfEdge[] = [], spokeIn: HalfEdge[] = [];
    for (let i = 0; i < n; i++) {
        const { h1, h2 } = mesh.createHalfEdgePair(origVertices[i], out[i]);
        spokeOut.push(h1); // v[i] → out[i]
        spokeIn.push(h2);  // out[i] → v[i]
    }
    // The far side's loop: the new outline's back edges, as the twins ran.
    setHalfEdgeFace(back, around);
    for (let i = 0; i < n; i++) linkNext(back[i], back[(i - 1 + n) % n]);
    if (around) rerootLoops(around, new Set<HalfEdge>(far), back[0]);
    const quads: Face[] = [];
    for (let i = 0; i < n; i++) {
        const prev = (i - 1 + n) % n;
        const loop = [far[i], spokeOut[prev], ring[i], spokeIn[i]];
        const quad: Face = newFace({ id: newEntityId(), outerLoop: far[i], innerLoops: [], surface: makeQuadRuledSurface(loop) });
        mesh.faces.set(quad.id, quad);
        threadLoops([loop], quad);
        quads.push(quad);
    }
    for (let i = 0; i < n; i++) setOutgoing(out[i], ring[(i + 1) % n]);

    for (const q of quads) mesh.indexFace(q);
    if (around) {
        mesh.spatialIndex.remove(around.id);
        mesh.indexFace(around);
    }
    writeRingAroundFaces(around ? [face, around, ...quads] : [face, ...quads], mesh.loopWalkBound()); // ADR-109 phase 1
    return { face, vertices: out };
}

/**
 * The builders `HalfEdgeMesh`'s facade calls, registered with the eager seam
 * (`CurvedSurfaceBuildersCore.ts`) as this module evaluates.
 * @internal
 */
export const CURVED_SURFACE_BUILDERS = {
    extrudeFace,
    loftBetweenEdges,
    weldSeamRingsToTube,
    revolveOpenProfileRings,
    makeDevelopableBezierFace,
    makeDevelopableBezierFaceFromRail,
    makeTangentDevelopableFace,
    makeRationalBezierBicubicPatchFace,
    makeNurbsSurfaceBicubicFace,
    offsetFace,
};

registerCurvedSurfaceBuilders(CURVED_SURFACE_BUILDERS);

export { computeFrameInsetPositions, frameInsetIsInvalid, frameInsetSelfIntersects, maxSafeFrameInset } from './FrameInsetMath';

/** An independent copy of a Bezier of any kind: fresh control points, the same weights. */
function cloneBezierKind(c: BezierKindCurve): BezierKindCurve {
    switch (c.type) {
        case 'bezier-cubic':
            return { type: c.type, controls: [c.controls[0].clone(), c.controls[1].clone(), c.controls[2].clone(), c.controls[3].clone()] };
        case 'rational-bezier-cubic':
            return {
                type: c.type,
                controls: [c.controls[0].clone(), c.controls[1].clone(), c.controls[2].clone(), c.controls[3].clone()],
                weights: [c.weights[0], c.weights[1], c.weights[2], c.weights[3]],
            };
        case 'bezier-general':
            return { type: c.type, controls: c.controls.map((p) => p.clone()) };
        case 'rational-bezier-general':
            return { type: c.type, controls: c.controls.map((p) => p.clone()), weights: [...c.weights] };
    }
}
