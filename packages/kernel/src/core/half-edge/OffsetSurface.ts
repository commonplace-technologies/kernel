/**
 * ADR-014 Phase 2a — `offsetSurface` kernel primitive.
 *
 * Translates the input face's vertices along its normal by the given
 * distance, mutating the mesh in place. Side faces sharing edges with
 * the input face stretch along their existing topology — no new
 * vertices, no new edges, no new faces. The simplest case of inward
 * offset on a 3D solid: the SHORTEN gesture.
 *
 * **Scope (Phase 2a):** single full-face input, planar host, simple
 * translation. The hard cases — through-cut into another face, sub-
 * region surgery, curved host — throw {@link OffsetSurgeryFallback}.
 * The extrude tool catches that and routes to the existing
 * `carvePocketIntoSolid` (the composer-as-substrate fallback per
 * ADR-014 Phase 2 deliverable §7).
 *
 * **What's NOT here:**
 * - Sub-region surgery (translate a face's sub-region) — Phase 2b.
 * - Several faces at once: that is `PlaneResolve.offsetFaceSet` and
 *   `OffsetWall.offsetWall` (ADR-101). The Phase 6 multi-face primitives
 *   that lived here (`offsetSurfaces`, `offsetSurfacesPerFace`, the miter
 *   helpers) were deleted 2026-10-02 with the compositor shell op.
 * - Through-cut detection that auto-applies `punchHole` per ADR-006 —
 *   Phase 2b's deeper kernel work.
 * - Curved-host trim curves in `(u, v)` parameter space — gated on
 *   ADR-009 F2's `(u, v)`-trim deferred work (see ADR-009 plan F5+).
 *
 * Per ADR-014 Phase 2 deliverable §6, the existing composer-substrate
 * path is **kept** as the fallback — not retired. This op is the
 * default path for the SHORTEN case; everything else falls through.
 */

import { halfEdgesOfEdge } from './RadialRingCore';
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import type { EdgeCurve } from './EdgeCurve';
import { collectFaceWires } from './FaceWires';
import { collectVertexRing } from './VertexRing';
import { signedVolumeViolation, validateMesh } from './MeshValidator';
import { hasCurvedEdges, offsetFaceNormal, planarCurvedBoundary, tangentDevelopableStandsOnWalls, wallsAlongNormal } from './OffsetPlan';
import { cloneTangentDevelopableDirectrixTranslated } from './CurvedSurfaceBuilders';
import { isUnitLengthNormal } from './FaceDetection';
import { faceOuterScale } from './PointLocation';
import { degenerateDistanceFloor, scaleFor } from '../math/ScaleRelativeTolerance';
import { RESOLUTION_REL } from '../math/tolerances/basis';
import { TANGENT_PARALLELISM } from '../math/tolerances/shared';
import { DegenerateFaceNormal } from './DegeneracyErrors';
import { flatFaceNormal } from './FaceRegion';

/**
 * {@link offsetSurface}'s through-cut pre-flight: how far below the face's
 * plane a vertex must sit to count as below it, and the slack on the
 * closest one's depth, as a fraction of the face's extent (ADR-083 D2):
 * `1e-9` at unit extent, the absolute band it was.
 */
const OFFSET_PLANE_REL = RESOLUTION_REL;

/**
 * Categorizes why {@link offsetSurface}'s pre/post-flight checks
 * rejected an input.
 *
 * The discriminator lets the extrude tool branch the catch — most
 * cases fall through to the composer-substrate path, but
 * `'through-cut'` on a `-1` void operand is rejected outright per
 * ADR-014 Q2 (offset through a void's opposite wall is not
 * supported in v1; see ADR-014 Decision 7).
 * @internal
 */
export type OffsetSurgeryFallbackKind =
    | 'degenerate'         // distance below tolerance
    | 'curved-host'        // developable-bezier face
    | 'has-holes'          // outer + inner loops; deferred to Phase 2b
    | 'few-vertices'       // fewer than 3 outer-loop vertices
    | 'curved-edges'       // arc / Bezier edge curves on the outer loop
    | 'face-degenerate'    // zero-area / collinear corners
    | 'sub-region'         // input face's outer loop is shared with a coplanar parent face
    | 'through-cut'        // inward distance >= opposite-vertex depth
    | 'face-wires'         // wires on the face that cannot move rigidly with it
    | 'post-validation';   // post-translation `validateMesh` failure

/**
 * Thrown by {@link offsetSurface} when the input is outside the
 * Phase 2a happy path — through-cut, self-intersection, sub-region,
 * curved host, or any post-translation mesh-validity violation.
 *
 * The extrude tool is the canonical catcher: it falls
 * through to the composer-substrate path (`carvePocketIntoSolid`)
 * for most {@link OffsetSurgeryFallbackKind}s, except
 * `'through-cut'` on a `-1` void operand which is rejected per
 * ADR-014 Q2. Tests can also catch this directly to confirm the
 * fallback fired and pin the kind.
 * @internal
 */
export class OffsetSurgeryFallback extends Error {
    readonly kind: OffsetSurgeryFallbackKind;

    constructor(reason: string, kind: OffsetSurgeryFallbackKind) {
        super(`OffsetSurgeryFallback: ${reason}`);
        this.name = 'OffsetSurgeryFallback';
        this.kind = kind;
    }
}

/**
 * Translate the vertices of a single face along its normal by
 * `distance`, mutating the mesh in place. Side faces sharing edges
 * with this face stretch along their existing topology.
 *
 * **Pre-flight checks** (any failure throws {@link OffsetSurgeryFallback}):
 * - Translation distance is non-degenerate (`> 1e-9`).
 * - The face's surface descriptor is `'planar'` or `'ruled'` (curved
 *   `developable-bezier` faces fall through; `(u, v)`-trim is deferred).
 * - The face has no inner loops (Phase 2a does not yet handle holes).
 * - The face has at least 3 vertices on its outer loop — OR it has
 *   curved boundary edges, in which case its densified boundary must
 *   lie in one plane (a monogon / digon cap qualifies).
 * - Curved outer-loop edges are translated WITH the vertices: each
 *   curve's positional metadata (arc center, Bézier control points) is
 *   replaced by a translated copy on the half-edge and its twin.
 *   `surface-trim` edges, and curved edges bordering a surface that
 *   stores its own boundary geometry, are refused.
 *
 * **Post-translation validation**: `validateMesh` is run on the
 * mutated mesh. Any error reverts the affected vertices'
 * positions and the boundary curves in-place (no topology changes
 * occur, so this rollback restores the mesh exactly) and throws
 * `OffsetSurgeryFallback`. The common failure mode — translation
 * distance exceeds the solid's thickness so side faces invert — is
 * caught here.
 *
 * **Side-effect contract**: success mutates `mesh` in place; failure
 * leaves `mesh` exactly as it was before the call.
 *
 * @param mesh The host mesh.
 * @param face The face whose vertices should be translated.
 * @param distance Signed translation distance along the face's
 *                 outward normal. Positive = outward (face moves
 *                 along normal); negative = inward (against normal,
 *                 the SHORTEN case).
 * @param opts.expectClosed When `true`, the post-translation
 *                 `validateMesh` also asserts the Euler–Poincaré
 *                 invariant (rule 14). Callers operating on a closed
 *                 solid pass this so the single internal validation is
 *                 the authoritative postcondition — letting the caller
 *                 skip a redundant second `validateMesh` pass (ADR-078
 *                 fast-follow). Omitted → legacy local-rule validation.
 * @param opts.componentSign When supplied, threaded to `validateMesh`
 *                 to activate rules 9 (interior-face policy) and 10
 *                 (signed-volume-vs-sign inversion) — the residual
 *                 signal for a translate-past-thickness full-shell
 *                 inversion that keeps all topological rules intact.
 *                 The kernel cannot derive this itself (sign is
 *                 Context metadata, ADR-007). NOTE for callers: an
 *                 AUTHORED definition mesh is always positively wound
 *                 per the orientation-guard convention (`sign`
 *                 is metadata; even `-1` void defs are wound
 *                 outward), so a tool operating on a def mesh passes
 *                 '+1' regardless of the operand Context's sign
 *                 (validator-enforcement lane, 2026-07-25).
 * @internal
 */
export function offsetSurface(
    mesh: HalfEdgeMesh,
    face: Face,
    distance: number,
    opts?: { expectClosed?: boolean; componentSign?: '+1' | '-1' },
): void {
    // ADR-083 D2: degenerate relative to the face's extent.
    const faceScale = faceOuterScale(mesh, face);
    if (!(Math.abs(distance) > degenerateDistanceFloor(faceScale))) {
        throw new OffsetSurgeryFallback(
            /* internal */ `degenerate distance ${distance}`,
            'degenerate',
        );
    }
    const plan = planFaceTranslation(mesh, face);
    const { verts } = plan;
    const normal = offsetFaceNormal(mesh, face);

    const displacement = normal.clone().multiplyScalar(distance);

    // Pre-flight through-cut check (geometric). For inward translation
    // (distance < 0), translating the face past any non-input vertex
    // that lives *below* the face's plane would invert side faces and
    // cause through-cut topology that needs ADR-006's `punchHole` —
    // not in Phase 2a's scope. Detect via signed perpendicular depth:
    //
    //   d_v = (v.position - referencePoint) · faceNormal
    //
    // For a closed solid with the face's normal pointing outward,
    // every non-input vertex has d_v ≤ 0 (interior + opposite face are
    // "below"). After translating the face by `distance * normal`, the
    // face's new plane has shifted by `distance` along the normal. A
    // non-input vertex v's NEW signed distance to the plane is
    // `d_v − distance`. For the post-translation mesh to be valid, every
    // non-input vertex with d_v < 0 must remain on the same side, i.e.,
    // d_v − distance < 0, i.e., distance > d_v. For inward translation
    // this becomes |distance| < |d_v| over all below-vertices.
    //
    // Outward translation (distance > 0) has no analogous constraint
    // on a convex solid — non-input vertices stay below.
    if (distance < 0) {
        const inputVertIds = new Set(verts.map(v => v.id));
        const referencePoint = verts[0].position;
        // ADR-083 Wave 2: the two plane bands below are lengths, so they
        // are `OFFSET_PLANE_REL` of the face's extent (1e-9 at unit).
        const planeBand = OFFSET_PLANE_REL * scaleFor(verts.map((v) => v.position));
        let minSafeAbsDistance = Infinity;
        for (const v of mesh.vertices.values()) {
            if (inputVertIds.has(v.id)) continue;
            const d = v.position.clone().sub(referencePoint).dot(normal);
            // Vertex strictly below the input plane (interior of solid
            // along the normal direction).
            if (d < -planeBand) {
                const absD = -d;
                if (absD < minSafeAbsDistance) minSafeAbsDistance = absD;
            }
        }
        // Use a tight tolerance: at-the-limit translations (|distance|
        // == |d_v|) collapse a side face to zero area, which the
        // post-translation validator would catch anyway, but the
        // earlier-throw path is cheaper.
        if (
            minSafeAbsDistance < Infinity
            && Math.abs(distance) >= minSafeAbsDistance - planeBand
        ) {
            throw new OffsetSurgeryFallback(
                /* internal */ `inward distance ${Math.abs(distance).toFixed(6)} reaches ` +
                `or exceeds the closest opposing vertex's depth ` +
                `(${minSafeAbsDistance.toFixed(6)}) — through-cut routing not in Phase 2a's scope`,
                'through-cut',
            );
        }
    }

    // Apply the translation — vertices, then the boundary curves'
    // positional metadata (a fresh translated curve object per original,
    // so nothing else holding the old object is disturbed). The plan
    // keeps the starting positions and curves: a rollback is exact and
    // leaves every face / half-edge / vertex reference valid (no
    // `fromJSON`).
    plan.moveTo(displacement);

    // Post-translation validation as the second line of defense. The
    // pre-flight check above handles the common "translate past the
    // back face" case; this catches anything else (twisted ruled-quad
    // descriptors, non-manifold topology if the input was already
    // borderline-degenerate, etc.). With `expectClosed` it additionally
    // asserts the Euler–Poincaré invariant (rule 14) so a closed-solid
    // caller can treat this as the sole postcondition. The volume (rule
    // 10) is measured last, and only on a mesh the other rules passed: a
    // freeform face whose corners were moved off it can take minutes to
    // measure (ABC 0007 00071608: 370 s, on a mesh with 24 errors).
    const sign = opts?.componentSign;
    const errors = validateMesh(
        mesh,
        sign === '+1' ? undefined : sign,
        opts?.expectClosed ? { expectClosed: true } : undefined,
    );
    if (sign === '+1' && errors.length === 0) {
        const inverted = signedVolumeViolation(mesh, sign);
        if (inverted) errors.push(inverted);
    }
    if (errors.length > 0) {
        // Position-only rollback. Mesh topology was never mutated, so
        // restoring the boundary returns the mesh exactly to its
        // pre-call state.
        plan.restore();
        throw new OffsetSurgeryFallback(
            /* internal */ `post-translation mesh-validity failed (${errors.length} errors): ${errors[0]}`,
            'post-validation',
        );
    }
}

/**
 * A Tangent Developable slab's top pushed to or past its base: the slab
 * goes, as a box does when its top is pushed through its bottom (the
 * footprint's prism takes all of it). Removes the slab and returns
 * `true` only when `face` is the top of a whole slab on its own: it
 * stands on straight walls along its normal
 * (`tangentDevelopableStandsOnWalls`), the walls' far ends are the
 * corners of one face (the base), and nothing else is joined to them.
 * Otherwise returns `false` with the mesh untouched; the composer cannot
 * carve the strip's surface without faceting it, so the caller refuses.
 * @internal
 */
export function removeSlabPushedThrough(mesh: HalfEdgeMesh, face: Face): boolean {
    const normal = offsetFaceNormal(mesh, face);
    if (!tangentDevelopableStandsOnWalls(mesh, face, normal)) return false;
    const walls = wallsAlongNormal(mesh, face, normal);
    if (!walls) return false;
    const feet = new Set(walls.map((w) => w.vertex));
    const sides = new Set<Face>();
    for (const he of mesh.getFaceHalfEdges(face, 'outer')) sides.add(he.twin!.face!);
    let base: Face | null = null;
    // The base: the one face around the feet that is neither the top nor a wall.
    const bound = mesh.loopWalkBound();
    for (const foot of feet) {
        for (const h of collectVertexRing(foot, bound, 'removeSlabPushedThrough')) {
            for (const f of [h.face, h.twin?.face]) {
                if (!f || f === face || sides.has(f)) continue;
                if (base && base !== f) return false;
                base = f;
            }
        }
    }
    if (!base || base.innerLoops.length > 0) return false;
    const baseCorners = mesh.getFaceVertices(base, 'outer');
    if (baseCorners.length !== feet.size || !baseCorners.every((v) => feet.has(v))) return false;
    const component = mesh.getConnectedComponent(face.id);
    let faces = 0;
    for (const id of component) if (mesh.faces.has(id)) faces++;
    if (faces !== sides.size + 2) return false;
    mesh.deleteEntities(component);
    return true;
}

/**
 * A face's in-place translation, planned once: every static check
 * {@link offsetSurface} makes (surface kind, holes, a curved boundary that
 * lies in one plane and carries no surface trim, enough corners, a real
 * normal, not a sub-region) has passed, and the boundary's vertices and
 * curve metadata can be set to any displacement from where they started
 * — rigidly, with no topology change — and put back.
 *
 * `offsetSurface` is plan → through-cut check → `moveTo` → validate. The
 * Offset tool's live drag previews an in-place push with the SAME
 * `moveTo`, so the preview is the commit's own translation (a cylinder's
 * circular cap included: its arc moves with its vertex).
 * @internal
 */
export interface FaceTranslation {
    /** The face's outer-loop vertices. */
    readonly verts: readonly Vertex[];
    /** The face's outward normal (unit), as `offsetSurface` moves along it. */
    readonly normal: Vector3;
    /** Set the boundary to its starting place plus `displacement` (not cumulative). */
    moveTo(displacement: Vector3): void;
    /** Put the boundary back exactly where it started. */
    restore(): void;
}

/**
 * Plan {@link FaceTranslation} for `face`, or throw
 * {@link OffsetSurgeryFallback} (mesh untouched) when an in-place
 * translate cannot offset it.
 * @internal
 */
export function planFaceTranslation(mesh: HalfEdgeMesh, face: Face): FaceTranslation {
    if (face.surface.kind === 'developable-bezier') {
        throw new OffsetSurgeryFallback(
            /* internal */ 'curved-host (developable-bezier) faces require (u, v)-trim work',
            'curved-host',
        );
    }
    // A Tangent Developable strip moves in place only on straight walls
    // along its normal (a slab's top): its directrix moves with its
    // corners, below. Anything else would strand the surface relative to
    // the corners; the composer-substrate fallback takes it.
    const strip = face.surface.kind === 'tangent-developable' ? face.surface : null;
    if (strip && !tangentDevelopableStandsOnWalls(mesh, face, offsetFaceNormal(mesh, face))) {
        throw new OffsetSurgeryFallback(
            /* internal */ 'curved-host (tangent-developable) faces move in place only on straight walls along their normal',
            'curved-host',
        );
    }
    if (face.surface.kind === 'rational-bezier-bicubic-patch') {
        // ADR-009 F5a Phase 3d-kernel — offset on a rational bicubic
        // Bezier patch face would require translating all 16 controls
        // (or deriving an offset surface in `(u, v)` space) and
        // rederiving the four boundary curves. Same family of deferral
        // as developable-bezier and tangent-developable — composer-
        // substrate fallback is the right route. The patch is a doubly-
        // curved face, NOT a candidate for vertex-only translation.
        throw new OffsetSurgeryFallback(
            /* internal */ 'curved-host (rational-bezier-bicubic-patch) faces require (u, v)-trim work',
            'curved-host',
        );
    }
    if (face.surface.kind === 'nurbs-surface-bicubic') {
        // ADR-035 Phase 1 — NURBS surface extrude is a follow-up slice —
        // translate the entire control net by the extrude vector. Not
        // yet wired. Offset on a NURBS surface face would require
        // translating the entire countU × countV control net (or
        // deriving an offset surface in (u, v) space) and rederiving
        // the boundary NURBS curves' sub-edge decomposition. Same
        // family of deferral as the rational-bezier-bicubic-patch case
        // above; composer-substrate fallback is the right route for
        // doubly-curved hosts.
        throw new OffsetSurgeryFallback(
            /* internal */ 'curved-host (nurbs-surface-bicubic) faces require (u, v)-trim work',
            'curved-host',
        );
    }

    // ADR-006 holes: reject faces with
    // inner loops in Phase 2a. Translating only outer-loop vertices
    // would leave hole boundaries stuck in their old position; translating
    // all loops requires per-loop displacement reasoning that's not in
    // Phase 2a's scope. The composer-substrate fallback path handles
    // faces with holes via the swept-prism + Boolean path.
    if (face.innerLoops.length > 0) {
        throw new OffsetSurgeryFallback(
            /* internal */ `face has ${face.innerLoops.length} inner loop(s); ` +
            `Phase 2a does not yet handle faces with holes (defer to composer-substrate)`,
            'has-holes',
        );
    }

    const verts = mesh.getFaceVertices(face, 'outer');
    const curved = hasCurvedEdges(mesh, face);

    // Lines drawn on the face from its outline move with it, as the
    // extrusion carries them to its cap (`FaceWires`). Straight ones
    // only: a curved wire's positional metadata is not in the translate.
    const wireScan = collectFaceWires(mesh, face);
    if (wireScan.kind === 'unsupported') {
        throw new OffsetSurgeryFallback(/* internal */ `the face carries wires a translate cannot move: ${wireScan.reason}`, 'face-wires');
    }
    const carried = wireScan.kind === 'wires' ? [...wireScan.vertices] : [];
    if (wireScan.kind === 'wires' && wireScan.runs.some(({ run }) => run.some((h) => h.curve.type !== 'line'))) {
        throw new OffsetSurgeryFallback(/* internal */ 'the face carries a curved wire, which a translate does not move', 'face-wires');
    }

    // Curved boundary edges. ArcCurve / Bézier variants carry positional
    // metadata (center, control points) that does NOT live on the vertex
    // graph, so the translate below moves it WITH the vertices — the
    // whole boundary shifts rigidly, which is exactly the offset of a
    // planar face. Refused here only when that is not honest:
    //  - a boundary that does not lie in one plane (a ruled wall between
    //    two arcs is not a translate candidate — its normal varies), or
    //  - a `surface-trim` edge, whose `(u, v)` curve lives in ANOTHER
    //    face's parameter domain and cannot be rigidly shifted.
    // A monogon / digon cap (1 or 2 corners) is admitted here: its
    // densified boundary is a genuine polygon even though its corner
    // list is not. A Tangent Developable strip on its walls needs no
    // plane: its surface moves with it, and the walls were checked above.
    if (curved && !strip) {
        if (!planarCurvedBoundary(mesh, face)) {
            throw new OffsetSurgeryFallback(
                /* internal */ `face's curved outer boundary does not lie in one plane (or carries a surface trim); ` +
                `a translate cannot offset it. Composer-substrate fallback handles it via tessellation.`,
                'curved-edges',
            );
        }
    } else if (!curved && verts.length < 3) {
        throw new OffsetSurgeryFallback(
            /* internal */ `face has only ${verts.length} vertices on its outer loop`,
            'few-vertices',
        );
    }

    // The boundary's curves, each with a translated replacement. Keyed by
    // object IDENTITY across every outer half-edge AND its twin: twins
    // conventionally share one curve object, which must move exactly
    // once; a twin carrying its own copy moves too. Built before any
    // mutation so a refusal leaves the mesh untouched.
    const curveMoves = curved ? planCurveTranslation(mesh, face) : null;

    // Compute the face normal from its outer-loop winding (ADR-006:
    // outer loop is CCW from the host's outward direction; normal
    // points away from solid interior). Densified-boundary Newell for a
    // curved face (shared with `planOffset` and the tool's live drag);
    // byte-identical to the corner Newell for a straight-edged one.
    const normal = offsetFaceNormal(mesh, face);
    // Unit or not (ADR-083 Note S): a degenerate loop's raw Newell vector
    // can be far above 1e-12 on a large face.
    if (!isUnitLengthNormal(normal.lengthSq())) {
        throw new OffsetSurgeryFallback(
            /* internal */ 'face is degenerate (zero-area or collinear corners)',
            'face-degenerate',
        );
    }

    // ADR-014 Phase 2b — sub-region detection.
    //
    // Sub-region cases route through `isSubRegionFace` below and
    // throw `kind: 'sub-region'`. The extrude tool's catch handles the
    // routing: the kernel-native path (Phase 2b.2) accepts the
    // drag-time topology when valid; the composer-substrate
    // fallback handles through-cut and other complex cases.
    if (isSubRegionFace(mesh, face)) {
        throw new OffsetSurgeryFallback(
            /* internal */ `face's outer loop is shared with a coplanar parent face — ` +
            `sub-region surgery routes through the sub-region extrude path ` +
            `or the composer fallback`,
            'sub-region',
        );
    }

    const moved = [...verts, ...carried];
    const originalPositions = moved.map((v) => v.position.clone());
    const originalCurves = curveMoves ? curveMoves.holders.map((h) => ({ he: h, curve: h.curve })) : [];
    const restore = (): void => {
        for (let i = 0; i < moved.length; i++) moved[i].position.copy(originalPositions[i]);
        for (const { he, curve } of originalCurves) he.curve = curve;
        if (strip) face.surface = strip;
    };
    return {
        verts,
        normal: normal.clone(),
        moveTo(displacement: Vector3): void {
            restore();
            for (const v of moved) v.position.add(displacement);
            if (curveMoves) applyCurveTranslation(curveMoves, displacement);
            if (strip) {
                face.surface = {
                    ...strip,
                    directrix: cloneTangentDevelopableDirectrixTranslated(strip.directrix, displacement),
                };
            }
        },
        restore,
    };
}

/**
 * Surface kinds that store their OWN boundary geometry (control nets,
 * directrix samples) rather than referencing boundary half-edges. A
 * translate that moves one of their boundary curves would leave the
 * surface behind, so a curved-edge translate refuses when one borders
 * the face. `ruled` / `developable-bezier` reference their rails as
 * half-edges and follow the moved curves automatically.
 */
const SELF_CONTAINED_SURFACE_KINDS = new Set([
    'tangent-developable',
    'rational-bezier-bicubic-patch',
    'nurbs-surface-bicubic',
]);

/**
 * Collect the curve objects on `face`'s outer boundary (each half-edge
 * and its twin), by identity, and refuse via {@link OffsetSurgeryFallback}
 * anything a rigid translate cannot carry honestly. Pure — no mutation.
 */
function planCurveTranslation(
    mesh: HalfEdgeMesh,
    face: Face,
): { holders: HalfEdge[]; curves: Set<EdgeCurve> } {
    const holders: HalfEdge[] = [];
    const curves = new Set<EdgeCurve>();
    for (const he of mesh.getFaceEdges(face, 'outer')) {
        // Every half of every use (ADR-110 D6: one curve, carried once).
        for (const h of halfEdgesOfEdge(he)) {
            const c = h.curve;
            if (!c || c.type === 'line') continue;
            if (c.type === 'surface-trim') {
                throw new OffsetSurgeryFallback(
                    /* internal */ `face's outer loop has a 'surface-trim' edge; its (u, v) curve belongs to ` +
                    `face ${c.hostFaceId} and cannot be translated`,
                    'curved-edges',
                );
            }
            if (c.type === 'trim-rim') {
                // A row is a curve on its host surface: a rigid
                // translate leaves it off the face it bounds.
                throw new OffsetSurgeryFallback(
                    /* internal */ `face's outer loop has a 'trim-rim' row edge; it lies on its host surface and cannot be translated`,
                    'curved-edges',
                );
            }
            if (c.type === 'surface-intersection') {
                throw new OffsetSurgeryFallback(
                    /* internal */ `face's outer loop has a 'surface-intersection' edge; it is the curve two ` +
                    `surfaces share and does not survive one of them moving`,
                    'curved-edges',
                );
            }
            const neighbor = h.face;
            if (neighbor && neighbor !== face && SELF_CONTAINED_SURFACE_KINDS.has(neighbor.surface.kind)) {
                throw new OffsetSurgeryFallback(
                    /* internal */ `a curved boundary edge borders a '${neighbor.surface.kind}' face whose ` +
                    `surface stores its own boundary geometry; a translate would strand it`,
                    'curved-edges',
                );
            }
            holders.push(h);
            curves.add(c);
        }
    }
    return { holders, curves };
}

/**
 * A copy of `curve` rigidly translated by `d`. Covers every positional
 * {@link EdgeCurve} variant; `surface-trim` and `surface-intersection`
 * are refused upstream by {@link planCurveTranslation} and `line` carries
 * no geometry.
 */
function translateEdgeCurve(curve: EdgeCurve, d: Vector3): EdgeCurve {
    switch (curve.type) {
        case 'line':
        case 'surface-trim':
        case 'surface-intersection':
        case 'patch-intersection':
        case 'trim-rim':
            return curve;
        case 'arc':
            return {
                ...curve,
                center: curve.center.clone().add(d),
                normal: curve.normal.clone(),
                refAxis: curve.refAxis.clone(),
            };
        case 'ellipse':
            return {
                ...curve,
                center: curve.center.clone().add(d),
                axisU: curve.axisU.clone(),
                axisV: curve.axisV.clone(),
            };
        case 'bezier-cubic': {
            const [a, b, c, e] = curve.controls;
            return {
                type: 'bezier-cubic',
                controls: [a.clone().add(d), b.clone().add(d), c.clone().add(d), e.clone().add(d)],
            };
        }
        case 'rational-bezier-cubic': {
            const [a, b, c, e] = curve.controls;
            return {
                type: 'rational-bezier-cubic',
                controls: [a.clone().add(d), b.clone().add(d), c.clone().add(d), e.clone().add(d)],
                weights: [...curve.weights] as [number, number, number, number],
            };
        }
        case 'bezier-general':
            return {
                type: 'bezier-general',
                controls: curve.controls.map((p) => p.clone().add(d)),
            };
        case 'rational-bezier-general':
            return {
                type: 'rational-bezier-general',
                controls: curve.controls.map((p) => p.clone().add(d)),
                weights: [...curve.weights],
            };
    }
}

/**
 * Swap every collected curve for its translated copy (one copy per
 * original object, so twins that shared a curve still share one).
 * Returns the `(half-edge, original curve)` pairs for rollback.
 */
function applyCurveTranslation(
    moves: { holders: HalfEdge[]; curves: Set<EdgeCurve> },
    d: Vector3,
): Array<{ he: HalfEdge; curve: EdgeCurve }> {
    const moved = new Map<EdgeCurve, EdgeCurve>();
    for (const c of moves.curves) moved.set(c, translateEdgeCurve(c, d));
    const undo: Array<{ he: HalfEdge; curve: EdgeCurve }> = [];
    for (const h of moves.holders) {
        const next = moved.get(h.curve);
        if (!next) continue; // already swapped (a holder listed twice)
        undo.push({ he: h, curve: h.curve });
        h.curve = next;
    }
    return undo;
}

/**
 * True when `err` is a {@link OffsetSurgeryFallback} — convenience
 * for the extrude tool's catch block. Avoids the awkward
 * `err instanceof OffsetSurgeryFallback` cross-module instanceof
 * check (which can fail under bundler chunk-splitting).
 * @internal
 */
export function isOffsetSurgeryFallback(err: unknown): err is OffsetSurgeryFallback {
    return err instanceof Error && err.name === 'OffsetSurgeryFallback';
}

/**
 * ADR-014 Phase 2b / 2b.2 — sub-region detector.
 *
 * Returns `true` when `face`'s outer loop is shared with ANOTHER
 * COPLANAR face — typically an annulus surrounding the sub-region
 * on the same plane (e.g., the user drew a smaller rectangle on
 * top of a box; the line tool split the box's top face into the
 * inscribed sub-rectangle and the surrounding annulus).
 *
 * Detection algorithm: for each outer-loop half-edge, examine the
 * twin's face. If the twin face's normal is parallel (within
 * `1e-6` tolerance) to the source's normal, the twin is coplanar
 * — sub-region case. Returns `false` for free 2D sheets (twins are
 * boundary), full-face on a 3D solid (twins are perpendicular
 * side faces), and faces with `< 3` outer-loop vertices.
 *
 * Used by:
 *  - `offsetSurface` (kernel) — throws `kind: 'sub-region'` when
 *    detected so the extrude tool can route to the appropriate path.
 *  - The extrude tool (Phase 2b.2) — recorded at gesture start so the
 *    commit-time orientation pass knows to short-
 *    circuit through the kernel-native sub-region path.
 * @internal
 */
export function isSubRegionFace(mesh: HalfEdgeMesh, face: Face): boolean {
    const verts = mesh.getFaceVertices(face, 'outer');
    if (verts.length < 3) return false;
    const normal = mesh.computePathNormal(verts);
    // Unit or not (ADR-083 Note S), here and for the twin below.
    if (!isUnitLengthNormal(normal.lengthSq())) return false;
    const halfEdges = mesh.getFaceHalfEdges(face, 'outer');
    for (const he of halfEdges) {
        if (he.twin && he.twin.face && he.twin.face !== face) {
            const twinVerts = mesh.getFaceVertices(he.twin.face, 'outer');
            if (twinVerts.length < 3) continue;
            let twinNormal = mesh.computePathNormal(twinVerts);
            const twin = he.twin.face;
            if (!isUnitLengthNormal(twinNormal.lengthSq()) && hasCurvedEdges(mesh, twin)
                && isUnitLengthNormal(offsetFaceNormal(mesh, twin).lengthSq())) {
                // A neighbor with curved edges can have its corners on one
                // line and still bound an area (a ruled half annulus between
                // two half circles, DeepCAD 0080-00807373): its plane, if it
                // is flat, is its boundary's; one that is not flat is
                // coplanar with nothing.
                const flat = flatFaceNormal(mesh, twin);
                if (!flat) continue;
                twinNormal = flat;
            }
            // A neighbor with no plane and no area cannot vote; dropping its
            // vote answered "not a sub-region" and the gesture ran as a
            // whole-face translate.
            if (!isUnitLengthNormal(twinNormal.lengthSq())) throw new DegenerateFaceNormal('isSubRegionFace', twin.id);
            // |dot| ≈ 1 → twin is coplanar with the source (same
            // plane, possibly opposite winding). Sub-region case.
            if (Math.abs(twinNormal.dot(normal)) > 1 - TANGENT_PARALLELISM) {
                return true;
            }
        }
    }
    return false;
}
