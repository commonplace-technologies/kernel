/**
 * ADR-078 — `planOffset`: the single, pure offset classifier.
 *
 * One verb (**Offset**) dispatches to six geometrically-distinct
 * outcomes (ADR-014 / ADR-048). Before this module that dispatch was
 * smeared across the offset tool (loose `isSubRegionFace`, strict
 * `detectSubRegionDispatch`, a 2D/3D sniff, a sign check) AND the kernel
 * ops themselves (which re-classified by mutating, validating, and
 * throwing `OffsetSurgeryFallback`s the tool re-caught and re-routed).
 * Two classifiers meant the live preview and the commit could — and did
 * — disagree (the "preview shows a clean dent, commit carves a pocket"
 * class of surprises a review flagged).
 *
 * `planOffset` is the **single source of truth**: a PURE function (no
 * mutation, no validation side effects) that maps `(mesh, face,
 * distance)` to a discriminated {@link OffsetPlan}. The tool calls it
 * TWICE with the same arguments — once to drive the live-drag preview /
 * clamp, once at commit — so the two can no longer diverge. The kernel
 * ops (`offsetSurface`, `extrudeFace`, `extrudeFaceSubRegionBump`,
 * `carvePocketIntoSolid`) become EXECUTORS of an already-decided plan,
 * not classifiers.
 *
 * The plan is sign-agnostic on the *operand*: it answers the geometric
 * question only. The one operand-policy decision — ADR-014 Q2's "offset
 * through a `−1` void's far wall is rejected" — stays in the tool, which
 * maps a `through-cut` plan on a `−1` operand to a refusal. Keeping that
 * policy out of `planOffset` keeps the classifier purely geometric and
 * unit-testable without a scene graph.
 *
 * The union is deliberately open to growth: as more special cases
 * turn up, add a variant + a branch here and BOTH
 * preview and commit pick it up for free.
 *
 * @see ADR-014 (sign-symmetric offset), ADR-048 (unified Offset tool),
 *      ADR-026 (sub-region dispatch), ADR-030 (shell).
 */

import { trimmedRailImplOrNull } from './TrimmedRailCore';
import { Ray, Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { raycastFace, isEffectivelyPlanar } from './RuledSurface';
import { detectSubRegionDispatch } from './SubRegionDispatch';
import { subRegionReach } from './SubRegionReach';
import { tessellateHalfEdge } from './EdgeTessellation';
import { degenerateDistanceFloor, scaleFor } from '../math/ScaleRelativeTolerance';
import { TOLERANCES } from '../math/KernelTolerances';
import { MAX_BOUNDARY_WALK_STEPS } from './FaceBounds';
import { walkWallCandidates, wallCandidates, type WallCandidate } from './WallRayBroadPhase';
import { insetBoundary } from './OutlineInset';
import { developedArcImplOrNull } from './DevelopedArcCore';
import { isIntrinsicPatchFace, isTrimRailWall } from './HostPatchCore';
import { collectVertexRing } from './VertexRing';
import { collectVertexFans, facesAroundEdge, isRingCorruption } from './RadialRingCore';
import { patchPushLimit, pushablePatchFrame } from './PatchPush';
import { isLooseFreeformSheet, isShiftableFreeform } from './FreeformShift';
import { faceOuterScale } from './PointLocation';
import { RESOLUTION_REL } from '../math/tolerances/basis';
import { RAY_ORIGIN_NUDGE_REL } from '../math/tolerances/halfEdge';
import { deviationOf, deviationOfSurface } from './RenderDeviation';
import { isPlaneResolveRejection, planPlaneMove } from './PlaneResolve';
import { railsOf } from './PlaneResolveFrames';
import { ellipticWallOf, isRoundWall } from './PlaneResolveEllipse';
import { holdingFaceModels } from '../math/FaceModelHold';
import { hasCurvedEdges, offsetFaceNormal, planarCurvedBoundary, usableNormal } from './OffsetFaceBoundary';
import { say, sentences } from '../messages/say';

/**
 * Back-off from the measured wall depth at which an inward offset stops
 * being a clean vertex-translate and becomes a through-cut, as a fraction
 * of the face's footprint ({@link footprintScale}). Translating a face to
 * within this band of the opposing wall would leave a zero-thickness
 * sliver, so we route to the composer (through-cut) instead. Also the
 * floor under a wall-ray hit. ADR-083 Wave 2: `1e-9` at unit extent, the
 * absolute value it was (the legacy `OffsetSurface` through-cut band).
 */
const WALL_BACKOFF_REL = RESOLUTION_REL;
/**
 * Inward nudge applied to each sample-ray origin so the feasibility cast
 * doesn't immediately hit the source face it starts on, as a fraction of
 * the footprint: `1e-6` at unit extent, as before (ADR-083 Wave 2). Far
 * below any perceivable geometric scale, well above float noise.
 */
const SAMPLE_NUDGE_REL = RAY_ORIGIN_NUDGE_REL;

/** The extent of a face's wall samples: the length its offset bands scale with (ADR-083 D2). */
function footprintScale(samples: readonly WallSample[]): number {
    return scaleFor(samples.map((s) => s.origin));
}

/**
 * The band below the measured wall depth at which an inward push of
 * `face` is a through-cut ({@link WALL_BACKOFF_REL} of its footprint).
 * @internal
 */
export function wallBackoff(mesh: HalfEdgeMesh, face: Face): number {
    return WALL_BACKOFF_REL * footprintScale(wallSamples(mesh, face));
}
/** {@link cutterSpanInAir}: the cap margin as a fraction of the footprint's extent. */
const CUTTER_MARGIN_REL = 0.05;
/**
 * Upper bound on the boundary samples {@link maxInwardOffset} casts from.
 * A densified arc boundary can carry hundreds of points at building
 * scale, and every sample raycasts every face; beyond this the samples
 * are decimated evenly (corners are always kept). Straight-edged faces
 * never reach it — they cast from their corners exactly as before.
 */
const MAX_WALL_SAMPLES = 64;

/**
 * Reject codes for {@link OffsetPlan} of kind `'reject'`. A superset of
 * the legacy `OffsetSurgeryFallbackKind` plus the operand-policy codes,
 * so a caller can produce a precise toast / console line.
 * @internal
 */
export type OffsetRejectCode =
    | 'degenerate-distance'   // |distance| below tolerance
    | 'face-degenerate'       // zero-area / collinear corners
    | 'few-vertices'          // fewer than 3 outer-loop vertices
    // ADR-026 4c-7 — a circle drawn on a curved wall (a `host-patch` disc):
    | 'past-center'     // deeper than the wall's curvature allows (no far wall to drill out of)
    | 'reaches-far-wall'      // an OUTWARD push running into another face
    | 'decal-too-wide-for-straight-cut' // 4c-8: the wall turns > 80° across the disc
    | 'patch-unsupported'     // not a single developed disc, or its cap pushed through its base
    // ADR-026 §G slice 2 — a `trimmed-rail` face (a curved wall a Boolean trimmed):
    | 'surface-cannot-offset' // its normal offset is not a surface between two rails
    | 'boundary-would-change'  // its outline would have to change shape at that distance
    | 'boundary-unsupported';  // an edge the offset cannot carry

/**
 * The classified outcome of an offset gesture. Every variant names the
 * executor the commit will run and carries exactly what that executor
 * needs — no executor re-derives the classification.
 * @internal
 */
export type OffsetPlan =
    /**
     * Translate the single face's outer loop along its normal — its
     * vertices AND its edges' curve metadata (arc centers, Bézier
     * controls) — stretching the existing side faces. ΔF = 0,
     * topology-preserving.
     * The clean shorten/grow-within-thickness case → executor
     * `offsetSurface(mesh, face, distance)`.
     */
    | { kind: 'translate'; distance: number }
    /**
     * Outward push of a face on a closed solid → executor
     * `extrudeFace(face, distance)` (grows the shell with fresh walls).
     */
    | { kind: 'grow'; distance: number }
    /**
     * The source is a free 2D sketch (every outer edge's twin is a
     * boundary). Extrude in the dragged direction and backfill the
     * bottom cap → executor `extrudeFace` + `closeBottomFromNullFaceLoop`.
     */
    | { kind: 'sketch-cap'; distance: number }
    /**
     * The picked face is the inscribed face of a host's hole → executor
     * `extrudeFaceSubRegionBump(host, hostFace, innerLoopHE, distance)`.
     */
    | {
        kind: 'sub-region-bump';
        hostFaceId: string;
        innerLoopHalfEdgeId: string;
        distance: number;
      }
    /**
     * A planar inward offset (straight or arc / Bézier edged) that reaches/crosses the
     * nearest opposing wall — a genuine punch-through. Carve via the
     * polyhedral composer → executor `carvePocketIntoSolid`. `depth` is
     * the measured perpendicular distance to that wall (also the live-drag
     * dent clamp). THIS is the only ADR-014-Q2-rejectable case: a `−1`
     * void operand refuses it (offset through a void's far wall is not
     * supported); a `+1` solid carves the through-hole.
     */
    | { kind: 'through-cut'; distance: number; depth: number }
    /**
     * An inward offset whose face geometry (curved host, holes, a curved
     * boundary that is not one plane or carries a surface trim) can't be
     * expressed as a translate — carve a pocket via
     * the composer → executor `carvePocketIntoSolid`. Distinct from
     * `through-cut`: this is NOT a wall-crossing classification, so it is
     * NOT subject to the Q2 void reject — it is sign-agnostic (mirrors the
     * legacy `offsetSurface` non-`through-cut` fallbacks, which routed to
     * the composer for either sign).
     */
    | { kind: 'composer-carve'; distance: number }
    /**
     * ADR-026 4c-7 — the cap of a bump raised from a circle on a curved
     * wall, pushed back toward its base: its offset changes in place
     * (ΔF = 0, the disc's analog of `translate`) → executor
     * `DEVELOPED_ARC_IMPL.bump.reoffsetCap(mesh, face, distance)`.
     */
    | { kind: 'disc-reoffset'; distance: number }
    /**
     * ADR-026 4c-8 — a circle on a curved wall (or a recess's cap) pushed
     * inward to the far side of its wall, or past the focal distance with
     * a far side behind it: drilled straight along the center normal
     * ("heal then carve") → executor
     * `SubRegionExtrude.carveDevelopedDiscThroughHost(mesh, face)`. Like
     * `through-cut`, it is ADR-014-Q2-rejectable on a `−1` void.
     */
    | { kind: 'disc-through-cut'; distance: number; depth: number }
    /**
     * ADR-026 §G slice 2 — a `trimmed-rail` face (a curved wall a Boolean
     * trimmed) pushed along its own surface's normal field, either way:
     * the cap is the same `(u, v)` region of the offset surface, the walls
     * run along the normals → executor
     * `TRIMMED_RAIL_IMPL.offset.offset(mesh, face, distance)`.
     */
    | { kind: 'rail-offset'; distance: number }
    /**
     * ADR-026 §G slice 4 — a `trimmed-rail` face pushed past where its
     * outline keeps its shape: re-derived by a Boolean with the swept
     * shell (`core/bsp/TrimmedRailSweep`, run by the tool).
     */
    | { kind: 'rail-sweep'; distance: number }
    /**
     * One piece of a sphere or torus pushed or
     * pulled on its own: it becomes the same piece of the offset surface,
     * with a flat or conical wall along each edge; with `by`, a freeform
     * face shifted by it → executor `pushPatch(mesh, face, distance, by)`.
     * With `sheet`, a loose freeform face (nothing behind it) pushed into
     * a slab → executor `freeformSheetSlab(mesh, face, by)`.
     */
    | { kind: 'patch-push'; distance: number; by?: Vector3; sheet?: true }
    /** The gesture can't proceed; `reason` is toast-ready. */
    | { kind: 'reject'; code: OffsetRejectCode; reason: string };

/**
 * True when `face` is a free 2D sketch: every outer-loop edge's twin
 * exists but borders no face (an open boundary). The same predicate the
 * extrude tool's legacy orientation pass inlined — extracted here so the
 * classifier and any executor agree on "is this a sketch."
 * @internal
 */
export function isSketchFace(mesh: HalfEdgeMesh, face: Face): boolean {
    if (face.innerLoops.length > 0) {
        // A holed sketch is a sketch when no face lies across any of its
        // edges, holes included (a loose holed sheet, NIST CTC 02): there
        // is no solid to carve, and the cap executor closes the bottom
        // around its holes. A face with an island in a hole is not one.
        const all = mesh.getFaceHalfEdges(face, 'all');
        return all.every((e) => e.twin !== null && e.twin.face === null);
    }
    const outerEdges = mesh.getFaceEdges(face, 'outer');
    // No vertex-count floor here: a monogon arc-disk sketch (one closed
    // arc edge) is a valid 2D sketch whose offset is the sketch-cap
    // extrude (ADR-026 monogon hosts). The cap executor (`extrudeFace` +
    // `closeBottomFromNullFaceLoop`) handles any edge count ≥ 1.
    if (outerEdges.length === 0) return false;
    return outerEdges.every((e) => e.twin !== null && e.twin.face === null);
}

/**
 * True when the face carries a doubly-curved or developable surface whose
 * offset is no vertex-translate: an inward offset goes to the composer.
 */
function isCurvedHost(face: Face): boolean {
    const k = face.surface.kind;
    return (
        k === 'developable-bezier' ||
        k === 'tangent-developable' ||
        k === 'rational-bezier-bicubic-patch' ||
        k === 'nurbs-surface-bicubic'
    );
}

/**
 * The walls `face` stands on, if it stands on straight walls along
 * `normal`: one half-edge per outer-loop corner (in loop order, each
 * leaving its corner), when every corner meets exactly one edge off the
 * face, straight and parallel to `normal`, and every boundary edge
 * borders another face. `null` otherwise.
 * @internal
 */
export function wallsAlongNormal(mesh: HalfEdgeMesh, face: Face, normal: Vector3): HalfEdge[] | null {
    if (face.innerLoops.length > 0 || !usableNormal(normal)) return null;
    const loop = mesh.getFaceHalfEdges(face, 'outer');
    if (loop.length === 0) return null;
    const onFace = new Set<HalfEdge>();
    for (const he of loop) {
        // Every boundary edge borders a wall (a sketch is not a slab).
        if (!he.twin?.face || he.twin.face === face) return null;
        onFace.add(he);
        onFace.add(he.twin);
    }
    const n = normal.clone().normalize();
    const along = new Vector3();
    const bound = mesh.loopWalkBound();
    const walls: HalfEdge[] = [];
    for (const he of loop) {
        const corner = he.vertex;
        const off = collectVertexRing(corner, bound, 'wallsAlongNormal').filter((h) => !onFace.has(h));
        if (off.length !== 1) return null;
        const wall = off[0];
        if (wall.curve.type !== 'line') return null;
        along.subVectors(wall.vertex.position, corner.position);
        const len = along.length();
        if (!(len > 0)) return null;
        if (along.cross(n).length() > TOLERANCES.tangentParallelism * len) return null;
        walls.push(wall);
    }
    return walls;
}

/**
 * True when `face` is a Tangent Developable strip standing on straight
 * walls along its offset normal ({@link wallsAlongNormal}): the top of a
 * slab its sketch-cap extrusion raised (`extrudeFaceTangentDevelopable`),
 * or anything shaped like one. A rigid translate along `normal` then
 * carries the strip honestly: its directrix and its Bézier edges move
 * with its corners (`planFaceTranslation`), and every wall keeps its
 * kind, since the edge it shares with the face slides along the wall's
 * own straight sides (a ruled wall between the two rails stays one; a
 * flat wall stays in its plane). Any other strip keeps the composer
 * route: a wall that meets the face at a slant, or a corner with more
 * than one edge off it, would bend or tear under the move.
 * @internal
 */
export function tangentDevelopableStandsOnWalls(mesh: HalfEdgeMesh, face: Face, normal: Vector3): boolean {
    if (face.surface.kind !== 'tangent-developable') return false;
    for (const he of mesh.getFaceHalfEdges(face, 'outer')) {
        if (he.curve.type === 'surface-trim' || he.curve.type === 'surface-intersection') return false;
    }
    return wallsAlongNormal(mesh, face, normal) !== null;
}

export {
    densifiedOuterBoundary,
    hasCurvedEdges,
    offsetFaceNormal,
    planarCurvedBoundary,
} from './OffsetFaceBoundary';

/** One {@link maxInwardOffset} ray origin and the faces it must not count. */
interface WallSample {
    origin: Vector3;
    /**
     * Faces the sample lies ON (the face across its boundary edge; every
     * face around its corner vertex). A ray cast from a point on a face's
     * boundary can only meet that face at `t > 0` by running along it — a
     * straight ruling of the wall under an arc, or the plane of a flat
     * wall — and the triangle test then returns an arbitrary `t` (it is
     * dividing two roundoff-sized numbers). That is grazing, not an
     * opposing wall: a ruled or planar neighbor cannot fold back under
     * the edge it shares. `null` for the interior centroid, which lies on
     * no other face.
     */
    skip: ReadonlySet<Face> | null;
}

/**
 * Every face incident to `v` (bounded rotation walk, plus the two loop
 * neighbors): every fan at `v` and every face on each of its edges
 * (ADR-110 phase 2). A ring that does not close adds nothing.
 */
function facesAroundVertex(v: Vertex, into: Set<Face>): void {
    if (!v.halfEdge) return;
    let fans: HalfEdge[][];
    try {
        fans = collectVertexFans(v, MAX_BOUNDARY_WALK_STEPS, 'OffsetPlan.facesAroundVertex');
    } catch (e) {
        if (isRingCorruption(e)) return;
        throw e;
    }
    for (const fan of fans) for (const h of fan) for (const f of facesAroundEdge(h)) into.add(f);
}

/** The faces across `h`'s edge from `h` (ADR-110 phase 2: of every use). */
function facesAcross(h: HalfEdge): Face[] {
    const around = facesAroundEdge(h);
    return h.face ? around.slice(1) : around;
}

/**
 * The ray origins {@link maxInwardOffset} casts from: the boundary's
 * vertex-average plus the boundary itself — the corners of a
 * straight-edged face, the densified boundary of a curved one (the same
 * points {@link densifiedOuterBoundary} yields), with arc / Bézier
 * interior samples decimated to {@link MAX_WALL_SAMPLES} (corners are
 * always kept).
 *
 * Each boundary sample is moved a hair INTO the face ({@link insetBoundary}).
 * A ray cast from the outline itself runs along the plane of every face
 * beside that outline, so it meets any wall that is flush with one of
 * them exactly on that wall's edge, where hit or miss is decided by the
 * last bit of the coordinates: the same part found its wall at one scale
 * and missed it at another. Off the outline the answer is the wall's
 * interior, or a clean miss.
 */
function wallSamples(mesh: HalfEdgeMesh, face: Face): WallSample[] {
    const loop: { origin: Vector3; skip: ReadonlySet<Face>; corner: boolean }[] = [];
    for (const he of mesh.getFaceEdges(face, 'outer')) {
        if (he.curve && he.curve.type !== 'line') {
            const samples = tessellateHalfEdge(he, deviationOf(he), mesh);
            const across = new Set<Face>(facesAcross(he));
            for (let i = 1; i < samples.length - 1; i++) {
                loop.push({ origin: samples[i], skip: across, corner: false });
            }
        }
        const skip = new Set<Face>();
        facesAroundVertex(he.vertex, skip);
        for (const f of facesAcross(he)) skip.add(f);
        const next = he.next;
        if (next) for (const f of facesAcross(next)) skip.add(f);
        loop.push({ origin: he.vertex.position, skip, corner: true });
    }
    if (loop.length === 0) return [];
    const points = loop.map((s) => s.origin);
    const centroid = new Vector3();
    for (const p of points) centroid.add(p);
    centroid.divideScalar(points.length);
    const inset = insetBoundary(points, SAMPLE_NUDGE_REL * scaleFor(points));
    const corners: WallSample[] = [];
    const interior: WallSample[] = [];
    loop.forEach((s, i) => (s.corner ? corners : interior).push({ origin: inset[i], skip: s.skip }));
    const out: WallSample[] = [{ origin: centroid, skip: null }, ...corners];
    const stride = Math.max(1, Math.ceil(interior.length / MAX_WALL_SAMPLES));
    for (let i = 0; i < interior.length; i += stride) out.push(interior[i]);
    return out;
}

/**
 * Measure the perpendicular distance from `face` inward (against its
 * normal) to the nearest OPPOSING wall the face's footprint actually
 * hits. This single scalar is BOTH the live-drag inward-dent clamp AND
 * the `translate`-vs-`through-cut` threshold — replacing the two
 * disagreeing legacy criteria (the tool's single centroid raycast and
 * the kernel's min-over-all-below-vertices proxy), which is exactly why
 * the old preview and commit diverged on non-convex solids.
 *
 * Robustness over the single centroid ray: we cast from the centroid
 * AND from each boundary point (nudged a hair inward so the cast
 * clears the source face), and take the MINIMUM hit. Sampling the
 * boundary catches a near opposing wall under a corner that a
 * centroid-only ray misses on a non-convex or slanted-wall solid. A
 * boundary sample never counts the faces it lies on (see
 * {@link WallSample}): its ray runs ALONG them. For a
 * straight-edged face the boundary points are its corners; a face with
 * arc / Bézier edges samples its DENSIFIED boundary (a monogon cap has a
 * single corner, and a corner set misses whatever sits under an arc's
 * bulge). Every other face is a candidate wall, including monogon /
 * digon faces — a cylinder's bottom cap is its top cap's wall. (The
 * exact footprint-sweep — a true swept-polygon vs. opposing-face overlap
 * — is the documented future hardening; multi-sample is a strict, cheap
 * improvement that unifies the two criteria today.)
 *
 * Returns `Infinity` when no opposing wall is hit (free sketch — though
 * those are classified before this runs — or open shell): the
 * caller treats `Infinity` as "no reliable wall, move freely."
 *
 * @param normal Pre-computed outward face normal (unit length).
 * @param within Only a wall nearer than this matters: `within` comes back
 *        when none is, and no face farther is picked (a cutter's lift).
 * @param walls The faces to cast at (`wallCandidates`), when the caller has them.
 * @internal
 */
export function maxInwardOffset(
    mesh: HalfEdgeMesh,
    face: Face,
    normal: Vector3,
    within = Infinity,
    walls: readonly WallCandidate[] = wallCandidates(mesh, face),
): number {
    const inward = normal.clone().negate();
    const samples = wallSamples(mesh, face);
    if (samples.length === 0) return Infinity;
    const foot = footprintScale(samples);
    const nudge = SAMPLE_NUDGE_REL * foot;
    const floor = WALL_BACKOFF_REL * foot;

    const ray = new Ray();
    const hit = new Vector3();
    let best = within;
    // Faces nearest box first (`WallRayBroadPhase`): a hit at ray parameter `t`
    // is `(t + nudge)·|inward|` away, so a box entered past `best` is not nearer.
    const unit = inward.length();

    for (const { origin, skip } of samples) {
        // Nudge inward so the ray clears the source face plane.
        ray.origin.copy(origin).addScaledVector(inward, nudge);
        ray.direction.copy(inward);
        walkWallCandidates(walls, ray, skip, ({ face: other, verts }, enter) => {
            if ((enter + nudge) * unit > best) return false;
            if (!raycastFace(other, verts, ray, hit)) return true;
            // Distance back along the true normal from the un-nudged
            // sample origin (add back the nudge we subtracted).
            const d = hit.distanceTo(origin);
            if (d > floor && d < best) best = d;
            return true;
        });
    }
    return best;
}

/**
 * Where a composer cutter swept from `face` starts and ends
 * ({@link cutterSpanInAir}).
 * @internal
 */
export interface CutterSpan {
    /** How far OUTSIDE the face (along its outward normal) the cutter starts. */
    lift: number;
    /** How far INSIDE the face (against its outward normal) the cutter ends. */
    depth: number;
}

/**
 * Place the two caps of a cutter swept inward from `face` in open air.
 *
 * A cutter cap lying in the plane of a host face is the one position the
 * compositor cannot be trusted with. Its positions are float32, so in a
 * frame that is not axis-aligned the two "coplanar" faces round apart and
 * a sliver of zero volume survives between them (a second shell). In an
 * axis-aligned frame they stay exactly coplanar and the tie is broken
 * symbolically, which for a cap ending exactly on the far wall leaves the
 * far wall in place: a pocket with a zero-thickness floor instead of a
 * hole. Both results pass every validator rule.
 *
 *  - **Near cap.** Lifted off the face by a margin, at most half the
 *    clearance to whatever stands in front of the face.
 *  - **Far cap.** Moved only when it lies in the plane of a host face under every sample of the
 *    footprint: past a wall it comes OUT of (at most half-way to the next thing behind it), or back
 *    from a wall it would only touch (at most half-way back to the previous one). A cap that ends
 *    inside material (a pocket), even under part of the footprint, or in air stays where asked.
 *
 * Neither move changes the solid that is cut: both happen in air.
 * `distance` is the signed inward offset (its magnitude is used); the
 * footprint is sampled as {@link maxInwardOffset} samples it.
 *
 * @param normal Outward face normal (unit length).
 * @internal
 */
export function cutterSpanInAir(mesh: HalfEdgeMesh, face: Face, normal: Vector3, distance: number): CutterSpan {
    // Every ray reads faces that stand still: each face's model is read once.
    return holdingFaceModels(() => spanInAir(mesh, face, normal, distance, true));
}

/**
 * The far cap of {@link cutterSpanInAir} alone, for a cutter that starts
 * flush with its face: the rays in front of the face are not cast.
 * @internal
 */
export function cutterDepthInAir(mesh: HalfEdgeMesh, face: Face, normal: Vector3, distance: number): number {
    return holdingFaceModels(() => spanInAir(mesh, face, normal, distance, false).depth);
}

function spanInAir(mesh: HalfEdgeMesh, face: Face, normal: Vector3, distance: number, lifted: boolean): CutterSpan {
    const reach = Math.abs(distance);
    const samples = wallSamples(mesh, face);
    if (samples.length === 0) return { lift: 0, depth: reach };

    const lo = new Vector3(Infinity, Infinity, Infinity);
    const hi = new Vector3(-Infinity, -Infinity, -Infinity);
    let scale = reach;
    for (const { origin } of samples) {
        lo.min(origin);
        hi.max(origin);
        scale = Math.max(scale, Math.abs(origin.x), Math.abs(origin.y), Math.abs(origin.z));
    }
    // Small against the footprint, well clear of the composer's chord
    // budget (the face's own render deviation) and of float32 rounding at
    // this distance from the origin.
    const margin = Math.max(
        CUTTER_MARGIN_REL * hi.distanceTo(lo),
        4 * deviationOfSurface(face),
        TOLERANCES.cutterCapMarginRel * scale,
    );
    // Two planes closer than this are one plane to a float32 Boolean.
    const foot = hi.distanceTo(lo);
    const floor = WALL_BACKOFF_REL * foot;
    const nudge = SAMPLE_NUDGE_REL * foot;
    const band = Math.max(floor, TOLERANCES.cutterCapFlushRel * scale);

    // Only crossings within `2·margin` of the face or of `reach` change the
    // span (each is used as `min(margin, gap / 2)`), so no face past them
    // is picked (ABC 0007 00076995: a thread's exact picks, 29 minutes).
    const walls = wallCandidates(mesh, face);
    const lift = lifted ? Math.min(margin, 0.5 * maxInwardOffset(mesh, face, normal.clone().negate(), 2 * margin, walls)) : 0;
    const far = reach + 2 * margin + band;

    const inward = normal.clone().negate();
    const ray = new Ray();
    const [hit, along, crossings] = [new Vector3(), new Map<Face, number>(), [] as number[]];
    let [leaving, touching] = [0, 0]; // samples whose ray leaves material, or touches a wall across air, where the far cap lies
    for (const { origin, skip } of samples) {
        let [leaves, touches] = [false, false];
        ray.origin.copy(origin).addScaledVector(inward, nudge);
        ray.direction.copy(inward);
        walkWallCandidates(walls, ray, skip, ({ face: other, verts }, enter) => {
            if ((enter + nudge) * inward.length() > far) return false;
            if (!raycastFace(other, verts, ray, hit)) return true;
            const d = hit.distanceTo(origin);
            if (!(d > floor)) return true;
            let a = along.get(other);
            if (a === undefined) {
                const n = offsetFaceNormal(mesh, other);
                // A face with no one normal (a closed curved wall) is
                // crossed, never lain in.
                a = !usableNormal(n) ? NaN : n.normalize().dot(normal);
                along.set(other, a);
            }
            // The ray runs along this face: a graze, not a crossing.
            if (Math.abs(a) < TOLERANCES.cutterRayGraze) return true;
            crossings.push(d);
            if (Math.abs(d - reach) <= band && Math.abs(a) > 1 - TOLERANCES.cutterCapParallel) {
                // The far wall of the material the cutter is in faces
                // away from the pushed face; a wall it reaches across air
                // faces toward it.
                if (a < 0) leaves = true;
                else touches = true;
            }
            return true;
        });
        [leaving, touching] = [leaving + Number(leaves), touching + Number(touches)];
        // The cap moves only where every sample says so, all the same way: one that does not settles it (ABC 00069097: 70 rays, minutes).
        if (leaves === touches || (leaving > 0 && touching > 0)) return { lift, depth: reach };
    }
    // In air under EVERY sample: one seeing neither wall ends in material, which a move cuts or leaves as a slab.
    const n = samples.length;
    let depth = reach;
    if (leaving === n && touching === 0) {
        let next = Infinity;
        for (const d of crossings) if (d > reach + band && d < next) next = d;
        depth = reach + Math.min(margin, 0.5 * (next - reach));
    } else if (touching === n && leaving === 0) {
        let prev = 0;
        for (const d of crossings) if (d < reach - band && d > prev) prev = d;
        depth = reach - Math.min(margin, 0.5 * (reach - prev));
    }
    return { lift, depth };
}

/** A piece of a swept Bézier: a solid's patch, no sphere or torus piece. */
function sweptPiece(mesh: HalfEdgeMesh, face: Face): boolean {
    return face.surface.kind === 'rational-bezier-bicubic-patch' && !pushablePatchFrame(mesh, face) && !isSketchFace(mesh, face);
}

/**
 * ADR-028 R4 slice 6 — why one face cannot be pushed or pulled on its own,
 * or `null`: a `rational-bezier-bicubic-patch` that is no piece of a
 * sphere or torus and no piece of a solid (a sphere or torus piece is
 * pushed with walls since the exactness work, `PatchPush`). A cone's tip
 * (a `trimmed-rail` face with a point rail) and a piece of a swept Bézier
 * (a patch of a solid, no sphere or torus) are pushed as a freeform face
 * is (`FreeformShift`): shifted rigidly out, carved under in.
 *
 * A `trimmed-patch` (a region of a Bézier, NURBS or developable surface
 * bounded by its loops: a Boolean's re-fit, ADR-108 K4, or a trimmed
 * NURBS face imported with its trim curves, "Sew and trim" part 2) is
 * refused too (2026-10-18): a push grew an invalid solid that was rolled
 * back, and a pull carved it into facets, the surface lost.
 * @internal
 */
export function curvedPushRefusal(mesh: HalfEdgeMesh, face: Face): string | null {
    // A loose freeform sheet is pushed into a slab (`planOffset`, `freeformSheetSlab`).
    if (isLooseFreeformSheet(face) && isSketchFace(mesh, face)) return null;
    const s = face.surface;
    if (s.kind === 'trimmed-patch' && !isShiftableFreeform(face)) {
        return 'This trimmed curved face cannot be pushed or pulled in this build.';
    }
    if (s.kind === 'rational-bezier-bicubic-patch' && !pushablePatchFrame(mesh, face) && !sweptPiece(mesh, face)) {
        return 'This curved face cannot be pushed or pulled on its own. Select the whole solid to offset all of it.';
    }
    const elliptic = ellipticWallOf(mesh, face);
    if (elliptic && !isRoundWall(elliptic)) return 'An elliptic wall cannot be offset exactly: the curve parallel to an ellipse is not an ellipse. Move the faces beside it instead.';
    return null;
}

/**
 * Classify an offset gesture. PURE — never mutates `mesh`. Drives both
 * the live preview and the commit; see the module docstring.
 *
 * Decision order (first match wins):
 *  1. degenerate distance → `reject`
 *  1a. a patch that is no sphere or torus piece (ADR-028 R4 slice 6)
 *     → `reject` (`patch-unsupported`,
 *     {@link curvedPushRefusal}); a sphere or torus piece → `patch-push`
 * or `reject` (`past-center`) pushed in
 *     to its center
 *  1b. a `host-patch` disc (ADR-026 4c-7 / 4c-8) → `sub-region-bump` (a
 *     disc on its wall), `grow` (a bump's cap, further out),
 *     `disc-reoffset` (the cap back toward its base), `disc-through-cut`
 *     (an inward push to the far side), or `reject` (`past-center`,
 *     `reaches-far-wall`, `decal-too-wide-for-straight-cut`,
 *     `patch-unsupported`)
 *  2. inscribed sub-region (strict `detectSubRegionDispatch`) → `sub-region-bump`,
 *     except a flat inward push that reaches the opposing wall →
 *     `through-cut`
 *  2′. a freeform face (ADR-035) pulled out → `patch-push` with `by`, a
 *     shift; a loose one (checked before 1b′) → `patch-push` with
 *     `sheet`, a slab either way
 *  3. free 2D sketch (any edge count, incl. monogon arc-disk) → `sketch-cap`
 *  4. outward (distance ≥ 0) on a solid → `grow`
 *  5. inward on a solid:
 *       - a Tangent Developable strip on straight walls along its normal
 *         (`tangentDevelopableStandsOnWalls`, a slab's top) → `translate`
 *         within the wall depth, `through-cut` at or past it
 *       - curved host / holed / non-planar or trimmed curved boundary →
 *         `composer-carve` (pocket, sign-agnostic — NOT the
 *         Q2-rejectable wall-cross)
 *       - planar (straight OR arc / Bézier edged), |distance| < wall
 *         depth → `translate`
 *       - planar, |distance| ≥ wall depth → `through-cut`
 *
 * The vertex-count floor lives in the EXECUTORS, not here: a monogon
 * arc-disk sketch (1 outer edge) is a valid `sketch-cap`, a monogon /
 * digon CAP on a solid is a valid `translate`, and a straight-edged face
 * with < 3 vertices is exotic enough to hand to the composer; the
 * executors reject what they genuinely can't build. This is why step 3
 * precedes any `< 3` check.
 *
 * NOTE (ADR-078): the legacy loose `isSubRegionFace` "accept the live
 * drag topology as-is" branch is intentionally GONE. A merely
 * coplanar-adjacent (not strictly inscribed) face now falls through to
 * the solid/sketch branches instead of freezing a transient drag mesh.
 * A genuine inscribed sub-region is caught by `detectSubRegionDispatch`
 * (step 2). This substitution was reviewed and cleared (validity ≠
 * intent); see the ADR.
 * @internal
 */
export function planOffset(
    mesh: HalfEdgeMesh,
    face: Face,
    distance: number,
): OffsetPlan {
    // Below `DEGENERATE_DISTANCE_REL` of the face's extent an offset is a
    // no-op (ADR-083 D2; the old absolute 1e-9 at unit extent).
    const faceScale = faceOuterScale(mesh, face);
    if (!(Math.abs(distance) > degenerateDistanceFloor(faceScale))) {
        return {
            kind: 'reject',
            code: 'degenerate-distance',
            reason: sentences(say('plan.distance-too-small', { distance })),
        };
    }

    // (ADR-107 slice 2: a face with an elliptical edge takes the routes
    // below like one with an arc. Each executor raises its wall on the
    // ellipse as a rail, translates the ellipse's center, or carves along
    // its densified outline; the in-plane offsets refuse it, Q2.)

    // 1a — ADR-108 D7: a circle on a wall that does not unroll whose ring
    // has been split (an open geodesic arc on its rim). Neither the disc
    // bump (one ring) nor the pane path (it lifts corners off the arcs)
    // takes it.
    const splitRim = face.surface.kind === 'host-patch' && !isIntrinsicPatchFace(face) ? developedArcImplOrNull()?.geodesic.splitRimRefusal(face) : null;
    if (splitRim) return { kind: 'reject', code: 'patch-unsupported', reason: splitRim };

    // 1b — ADR-026 4c-7: a circle drawn on a curved wall (a `host-patch`
    // disc bounded by one developed-arc ring — or, ADR-108 D7, one
    // geodesic-circle ring on a wall that does not unroll), or the cap of a
    // bump raised from one. Its offset follows the wall's normal field (a
    // bump, or a re-offset of the cap), subject to the focal guard; nothing
    // below applies to it. Any OTHER host-patch — a window pane (Q8) — is
    // an ordinary inscribed face and takes step 2 as before.
    if (isIntrinsicPatchFace(face)) {
        const disc = developedArcImplOrNull()?.bump.planDisc(mesh, face, distance);
        if (!disc) {
            return {
                kind: 'reject',
                code: 'patch-unsupported',
                reason: sentences(say('plan.circle-on-circle')),
            };
        }
        if (disc.kind === 'reject') {
            return {
                kind: 'reject',
                code: disc.code === 'bump-unsupported' ? 'patch-unsupported' : disc.code,
                reason: disc.reason,
            };
        }
        if (disc.kind === 'reoffset') return { kind: 'disc-reoffset', distance };
        if (disc.kind === 'through-cut') return { kind: 'disc-through-cut', distance, depth: disc.depth };
        const sub = detectSubRegionDispatch(mesh, face);
        return sub
            ? {
                kind: 'sub-region-bump',
                hostFaceId: sub.hostFace.id,
                innerLoopHalfEdgeId: sub.innerLoopHalfEdge.id,
                distance,
            }
            // A bump's cap raised again: `extrudeFace` stacks a new wall.
            : { kind: 'grow', distance };
    }

    // The side wall of a raised or recessed circle, or a piece of one (it used to fail in the extrude).
    if (isTrimRailWall(face)) return { kind: 'reject', code: 'patch-unsupported', reason: sentences(say('plan.circle-side')) };

    // 1b′ — ADR-028 R4 slice 6: a patch that is no sphere or torus piece (a
    // swept Bézier). Pushed on its own its neighbors would
    // have to bend; the whole solid offsets exactly (Offset with every face
    // selected: `planPlaneMove` / `planOffsetWall`).
    // A loose freeform sheet (nothing behind it) is pushed into a slab, either way: the face and a
    // copy of it moved straight out along its facing direction, a wall along each edge (owner
    // decision 2026-12-21: the rigid shift of 2′ on a face with no solid behind it).
    if (isLooseFreeformSheet(face) && isSketchFace(mesh, face)) {
        return { kind: 'patch-push', distance, by: offsetFaceNormal(mesh, face).normalize().multiplyScalar(distance), sheet: true };
    }
    const curvedRefusal = curvedPushRefusal(mesh, face);
    if (curvedRefusal) return { kind: 'reject', code: 'patch-unsupported', reason: curvedRefusal };
    // A cone's tip, or a piece of a swept Bézier, pushed in is carved under by the solid its shift sweeps; pulled out it is shifted rigidly,
    // walled as a freeform face is, or, seamed round its whole axis (no wall can stand there), slid along its own cone.
    const tip = (face.surface.kind === 'trimmed-rail' && isShiftableFreeform(face) || sweptPiece(mesh, face)) && !isSketchFace(mesh, face);
    if (tip && (distance < 0 || mesh.getFaceHalfEdges(face, 'outer').some((h) => h.twin?.face === face))) return { kind: 'composer-carve', distance };
    if (tip) return { kind: 'patch-push', distance, by: offsetFaceNormal(mesh, face).normalize().multiplyScalar(distance) };
    // A sphere or torus piece moves along its own
    // normals, with a wall along each edge; inward, no further than its
    // center line.
    const tube = pushablePatchFrame(mesh, face);
    if (tube) {
        if (distance <= -patchPushLimit(tube) * (1 - TOLERANCES.revolvedHollowRel)) {
            return { kind: 'reject', code: 'past-center', reason: sentences(say('plan.past-center')) };
        }
        return { kind: 'patch-push', distance };
    }

    // 1c — ADR-026 §G slice 2: a `trimmed-rail` face, a region of a curved
    // surface by value, offsets along its normals (no straight sweep or
    // planar measure below applies). So does a developable face held by its edges or a directrix, and a ruled wall with an opening.
    const holed = face.surface.kind === 'ruled' && face.innerLoops.length > 0 && !isEffectivelyPlanar(mesh, face) && !isSketchFace(mesh, face);
    const held = face.surface.kind === 'developable-bezier' || face.surface.kind === 'tangent-developable';
    if (held && trimmedRailImplOrNull()?.offset.plan(mesh, face, distance).kind === 'offset') return { kind: 'rail-offset', distance };
    if (face.surface.kind === 'trimmed-rail' || holed) {
        // Part of a turn a Boolean left goes as the wall it came from does, the faces beside it holding their surfaces.
        if (!holed && railsOf(mesh, face) && !mesh.getFaceHalfEdges(face, 'outer').some((h) => h.twin?.face === face) && !isSketchFace(mesh, face) && slides(mesh, face)) return { kind: distance < 0 ? 'composer-carve' : 'grow', distance };
        const rail = trimmedRailImplOrNull()?.offset.plan(mesh, face, distance);
        if (rail && rail.kind !== 'reject') return { kind: rail.kind === 'sweep' ? 'rail-sweep' : 'rail-offset', distance };
        if (!rail && !holed) return { kind: 'reject', code: 'patch-unsupported', reason: sentences(say('plan.loading')) };
        if (rail && (!holed || rail.code === 'past-center')) return { kind: 'reject', code: rail.code, reason: rail.reason };
    }

    // 2 — strict inscribed sub-region.
    const dispatch = detectSubRegionDispatch(mesh, face);
    if (dispatch && (dispatch.hostFace.surface.kind === 'trimmed-rail' || !isEffectivelyPlanar(mesh, dispatch.hostFace))) {
        // A window drawn on a curved wall is recessed along the wall's
        // normals while every point of its floor stays in the material:
        // short of the far wall everywhere under it (the wall it lies on
        // counts: on a one-face wall its far side is that face), and short
        // of the focal distance, where the normals under it meet. Past the
        // far wall anywhere it is a through-cut, past the focal distance a
        // straight pocket: both carved by a Boolean along the window's
        // normal (the BSP re-fitted on a rail wall, so the wall stays on
        // its surface), which also makes the cut that comes out of the far
        // wall under part of the window only. Raised past the focal
        // distance of a wall curving away (a bore's), the raise would turn
        // inside out: refused.
        const reach = subRegionReach(mesh, dispatch.hostFace, face);
        const near = 1 - TOLERANCES.paneThroughDepthRel;
        if (distance < 0 && Number.isFinite(reach.depth) && -distance >= reach.depth * near) {
            return { kind: 'through-cut', distance, depth: reach.depth };
        }
        if (distance < 0 && -distance >= reach.focalIn * near) return { kind: 'composer-carve', distance };
        if (distance > 0 && distance >= reach.focalOut * near) {
            return {
                kind: 'reject',
                code: 'past-center',
                reason: sentences(say('plan.past-curve')),
            };
        }
    } else if (dispatch) {
        // An inward push on a flat inscribed face that reaches the
        // opposing wall is a through-hole, not a bump: the bump would
        // sweep its floor onto (or past) the far wall — a zero-thickness
        // or self-intersecting result that every topological rule passes.
        // Same wall measurement and threshold as the planar solid branch
        // below. Applies to every flat inscribed face (found driving
        // Offset through an imprinted circle, ADR-026 4c-0).
        if (distance < 0) {
            const curvedEdges = hasCurvedEdges(mesh, face);
            if (!curvedEdges || planarCurvedBoundary(mesh, face)) {
                const n = offsetFaceNormal(mesh, face);
                if (usableNormal(n)) {
                    const depth = maxInwardOffset(mesh, face, n);
                    if (Number.isFinite(depth) && Math.abs(distance) >= depth - wallBackoff(mesh, face)) {
                        return { kind: 'through-cut', distance, depth };
                    }
                }
            }
        }
    }
    if (dispatch) {
        return {
            kind: 'sub-region-bump',
            hostFaceId: dispatch.hostFace.id,
            innerLoopHalfEdgeId: dispatch.innerLoopHalfEdge.id,
            distance,
        };
    }

    // 2′ — ADR-035: a freeform face is shifted out as it is (FreeformShift); pushed
    // in it is carved under (step 5), as every curved host is. A loose one is a slab (above 1b′).
    const sketch = isSketchFace(mesh, face);
    if (distance > 0 && isShiftableFreeform(face)) return { kind: 'patch-push', distance, by: offsetFaceNormal(mesh, face).normalize().multiplyScalar(distance) };

    // 3 — free 2D sketch (checked BEFORE any vertex-count gate so the
    // monogon arc-disk reaches the sketch-cap executor).
    if (sketch) {
        return { kind: 'sketch-cap', distance };
    }

    // 4 — outward grow on a solid. extrudeFace handles ruled / monogon /
    // holed outward faces; the difference-composer would be WRONG for an
    // outward push (it carves, not adds), so `grow` is the correct route
    // for every outward face (the precondition is stated, and
    // the outward-on-cube / outward-on-void tests exercise it).
    if (distance >= 0) {
        return { kind: 'grow', distance };
    }

    // 5 — inward on a solid. A curved HOST surface or a holed face can't
    // be expressed as a translate → composer pocket (sign-agnostic; NOT
    // the Q2-rejectable wall-cross).
    // A Tangent Developable strip on straight walls along its normal (a
    // slab's top) moves in place like a flat face: translate within the
    // slab, through-cut past it.
    if (face.surface.kind === 'tangent-developable') {
        const n = offsetFaceNormal(mesh, face);
        if (tangentDevelopableStandsOnWalls(mesh, face, n)) {
            const depth = maxInwardOffset(mesh, face, n);
            if (Number.isFinite(depth) && Math.abs(distance) >= depth - wallBackoff(mesh, face)) {
                return { kind: 'through-cut', distance, depth };
            }
            return { kind: 'translate', distance };
        }
    }
    if (isCurvedHost(face) || face.innerLoops.length > 0) {
        return { kind: 'composer-carve', distance };
    }

    // Curved boundary EDGES on a flat face are not a curved host: the
    // translate carries each edge's positional metadata (arc center,
    // control points) with the vertices, so a disk / D-shape / rounded
    // cap shortens exactly like a polygon. Only a boundary that is not
    // one plane (a cylinder's ruled wall) or carries a surface trim
    // keeps the composer route.
    const curved = hasCurvedEdges(mesh, face);
    if (curved && !planarCurvedBoundary(mesh, face)) {
        return { kind: 'composer-carve', distance };
    }
    if (!curved && mesh.getFaceVertices(face, 'outer').length < 3) {
        // Exotic (e.g. a 2-vertex straight sliver) — let the composer try.
        return { kind: 'composer-carve', distance };
    }

    // Planar inward. Measure the wall; translate if it stays clear of the
    // opposing wall, else it's a genuine through-cut.
    const normal = offsetFaceNormal(mesh, face);
    if (!usableNormal(normal)) {
        return {
            kind: 'reject',
            code: 'face-degenerate',
            reason: sentences(say('plan.degenerate-face')),
        };
    }

    const depth = maxInwardOffset(mesh, face, normal);
    if (Number.isFinite(depth) && Math.abs(distance) >= depth - wallBackoff(mesh, face)) {
        return { kind: 'through-cut', distance, depth };
    }
    return { kind: 'translate', distance };
}

/** Has the slide a plan for `face`, every face beside it holding its surface? */
function slides(mesh: HalfEdgeMesh, face: Face): boolean {
    try {
        return planPlaneMove(mesh, new Map([[face.id, 1]])).splits.length === 0;
    } catch (err) {
        if (isPlaneResolveRejection(err)) return false;
        throw err;
    }
}

/**
 * A curved wall the BSP Boolean's re-fit puts back on
 * its surface after a cut: a `trimmed-rail` face, or a ruled face between two
 * coaxial circles (a cylinder, a cone). A twisted quad, a band between
 * tilted circles or a patch is not taken, and is cut faceted by the
 * compositor.
 * @internal
 */
export function isRefittableRailWall(f: Face): boolean {
    const s = f.surface;
    if (s.kind === 'trimmed-rail') return true;
    if (s.kind !== 'ruled') return false;
    const a = s.railA.curve;
    const b = s.railB.curve;
    if (a.type !== 'arc' || b.type !== 'arc') return false;
    // Coaxial: parallel planes, centers on one line along their normal.
    if (1 - Math.abs(a.normal.dot(b.normal)) > TOLERANCES.coaxialRailRel) return false;
    const off = b.center.clone().sub(a.center);
    const across = off.addScaledVector(a.normal, -off.dot(a.normal)).length();
    return across <= TOLERANCES.coaxialRailRel * Math.max(a.radius, b.radius, 1);
}
