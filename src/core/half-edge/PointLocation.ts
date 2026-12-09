/**
 * PointLocation — the point-location / containment family for
 * {@link HalfEdgeMesh}.
 *
 * Stage 4 (final) of the carve-up: a pure mechanical
 * extraction of the planar / ruled / trimmed containment queries out
 * of the god-class. The class facades
 * (`HalfEdgeMesh.pointInFaceTrimmedTriState`, `.isFaceOuterLoopPlanar`,
 * `.projectPointToRuledUV`) delegate here; signatures and semantics
 * are byte-identical to the pre-extraction implementations.
 *
 * What lives here:
 * - {@link pointInFaceTrimmedTriState} — the R2 tri-state dispatcher
 *   (planar vs ruled branch selection). The boolean front
 *   (`HalfEdgeMesh.pointInFaceTrimmed`) stays on the class and keeps
 *   dispatching through `this.pointInFaceTrimmedTriState` so
 *   instance-level overrides keep intercepting (see
 *   `PointInFace.triState.test.ts`).
 * - {@link isFaceOuterLoopPlanar} — the Newell-plane planarity gate
 *   with the G2 monogon self-loop short-circuit.
 * - `pointInPlanarFaceTriState` / `pointInRuledFaceTriState` — the
 *   2D-tangent-frame ray-cast branch (inner-loop trim,
 *   ADR-026 Phase 3 monogon/digon frames) and the bilinear-inversion
 *   branch (ADR-008 H4 UV-space trim); containment is their sole
 *   caller, so they move with the family per the call-graph rule.
 * - {@link projectPointToRuledUV} (ADR-026 Phase 2(a-curved)) +
 *   `invertRuledBilinear` (coarse sweep + golden-section refinement,
 *   G2 monogon flip resolution) + `sampleHalfEdgeAtParameter` (the
 *   curve-type-dispatching rail sampler — `invertRuledBilinear` is
 *   its sole caller post-stage-3, so it moves per the call-graph
 *   rule). These three never read mesh state beyond their arguments
 *   and carry no `mesh` parameter (the stage-3
 *   `intersectLinesInPlane` precedent).
 *
 * What deliberately does NOT live here (the plan boundary):
 * - Topology mutation, the fan-sort family (ADR-053), slit /
 *   inner-loop machinery (ADR-058 Path Y), and `splitFace` — they
 *   ARE the topology kernel.
 * - The spatial-index structure and its query glue — `raycast` is
 *   the `IGeometryKernel` interface wrapper and `findEdgeAtPoint` is
 *   the tools' edge pick; neither is called by containment. This
 *   module reads topology only through the mesh reference.
 * - Loop traversal (`getFaceVertices`, `getFaceHalfEdges`) and shared
 *   geometry (`computePathNormal`) — public class methods with many
 *   non-containment callers; called through the mesh reference.
 * - `raycastFace` (the host's on-face snapping) —
 *   already lives in `RuledSurface.ts`; tessellation used by
 *   rendering stays in `EdgeTessellation.ts`.
 */
import { Vector3 } from '../math/linear';
import { isArc, isConic } from './EdgeCurve';
import { conicFrameOf, pointOnEllipse } from '../math/EllipseMath';
import { pointOnArc, tessellateArcAdaptive } from '../math/ArcMath';
import { pointInLoop2D, type Point2D } from './PointInLoop2D';
import { inProjectedLoop, projectLoop, type ProjectedLoop } from './ConicCaps';
import { developedArcImplOrNull } from './DevelopedArcCore';
import { tessellateHalfEdge, sampleHalfEdgeUniform, sampleHalfEdgeAtParameters } from './EdgeTessellation';
import { hasRails, type RuledFaceSurface } from './FaceSurface';
import { closedArcRailsSameSense } from './ClosedRailSense';
import type { HalfEdgeMesh, HalfEdge, Face, ContainmentResult, Vertex } from './HalfEdgeMesh';
import { trimmedRailImplOrNull } from './TrimmedRailCore';
import { gridPatchImplOrNull } from './TrimmedPatchCore';
import { orient3d } from '../math/ExactPredicates';
import { scaleFor, facePlanarityBand, containmentChordDeviation, degenerateDistanceFloor, residualBandSq } from '../math/ScaleRelativeTolerance';
import { newellNormal } from './ShortCurvedLoop';
import { selectExactPlaneTriple } from '../math/NonDegenerateTriple';
import { TOLERANCES } from '../math/KernelTolerances';
import { degenerateLoopAreaFloorSq, PATH_NORMAL_AREA_CALIBRATION } from './DegenerateLoopFloor';
import { UNIT_ZERO, UNIT_ZERO_SQ } from '../math/tolerances/basis';
import { CLOSING_POINT_REL, FACE_PLANARITY, LEGACY_CHORD_DEVIATION_FLOOR, PATCH_INTERIOR_UV_MARGIN, UV_ZERO_SQ, ZERO_LENGTH_REL } from '../math/tolerances/halfEdge';
import { editLane } from './EditLane';
import { cornersAt, type CornerPositions } from './CornerPositions';
import { looseFaceBand } from './FaceFlatness';
import { isByValueSurfaceBorne } from './CurveCarrier';

/**
 * The historical ABSOLUTE containment chord-deviation budget —
 * `max(planarTolerance · 0.1, 1e-5)`. Still the budget for an operand with
 * no extent (a zero budget would make adaptive tessellation subdivide
 * without bound).
 *
 * Note the `max`: for every caller that took the default `planarTolerance`
 * (`1e-6`) the first term was `1e-7`, so the budget was pinned at the `1e-5`
 * floor. `CHORD_DEV_REL` is calibrated against that pinned value at unit
 * extent.
 * @internal
 */
export function legacyChordDeviation(planarTolerance: number): number {
    return Math.max(planarTolerance * 0.1, LEGACY_CHORD_DEVIATION_FLOOR);
}

/**
 * The operand length scale `L` for a face's containment predicates (ADR-083
 * D2, operand-first): the AABB diagonal of the face's own topological corners,
 * widened by any arc boundary's diameter.
 *
 * WHY THE ARC WIDENING. A monogon (1 corner) or digon (2 corners) arc boundary
 * — the ADR-026 Phase 3 disk / lens / cylinder-wall hosts — collapses its
 * corner AABB to a point or a chord, so `scaleFor(corners)` alone would return
 * `0` (monogon) or the chord length (digon), both of which grossly
 * under-represent the region the containment test actually covers. An arc
 * carries its `radius` explicitly, and `2·radius` is the honest extent of the
 * disk it bounds, so the widened maximum is the correct operand for both the
 * ordinary polygon case (no arcs ⇒ unchanged) and the arc-boundary cases.
 *
 * Returns `0` only when the face has no extent at all AND no arc boundary (all
 * corners coincident, all edges straight) — a genuinely degenerate face. Call
 * sites fall back to the legacy absolute constants there rather than deriving a
 * zero tolerance.
 */
function containmentOperandScale(
    positions: readonly Vector3[],
    halfEdges: readonly HalfEdge[],
): number {
    let scale = scaleFor(positions);
    for (const he of halfEdges) {
        if (isConic(he.curve)) scale = Math.max(scale, 2 * (conicFrameOf(he.curve)?.radius ?? 0));
    }
    return scale;
}

/**
 * A face's extent as its outer loop gives it, a circle's diameter counted
 * (so a disc bounded by one circle edge has its size, not zero): the length
 * a degenerate-distance gate on the face scales with (ADR-083 D2).
 * @internal
 */
export function faceOuterScale(mesh: HalfEdgeMesh, face: Face): number {
    return loopOperandScale(mesh.getFaceHalfEdges(face, 'outer'));
}

/**
 * {@link faceOuterScale} for one loop's half-edges.
 * @internal
 */
export function loopOperandScale(halfEdges: readonly HalfEdge[]): number {
    return containmentOperandScale(halfEdges.map((h) => h.vertex.position), halfEdges);
}

/**
 * The plane frame of the first conic edge (an arc, or an ADR-107 ellipse)
 * on a loop: what a monogon or digon face builds its 2D frame from.
 */
function firstConicFrame(halfEdges: readonly HalfEdge[]): { center: Vector3; normal: Vector3; refAxis: Vector3 } | null {
    for (const he of halfEdges) {
        if (isConic(he.curve)) return conicFrameOf(he.curve);
    }
    return null;
}

/**
 * R2 — tri-state containment predicate.
 *
 * Returns one of:
 *   - `'inside'`     — point is on the face's trimmed region
 *                      (within outer loop, NOT in any inner loop).
 *   - `'outside'`    — definitively on the OPPOSITE side of some
 *                      boundary (outer loop ray cast misses, or
 *                      the point lies inside a definitively-traced
 *                      inner loop).
 *   - `'indeterminate'` — couldn't fully resolve. Specifically:
 *                      (a) an inner loop's UV inversion didn't
 *                      converge, or (b) an inner loop projected
 *                      to fewer than 3 distinct 2D points. The
 *                      face's outer loop accepted the point but
 *                      we can't confirm it's not in a hole.
 *
 * Callers that need a strict `inside` (the default for hole-
 * routing and H2 enclosing-face search) should treat
 * `'indeterminate'` as `'outside'`. Callers that want maximum
 * recall (e.g., validation passes that warn-and-proceed) can
 * treat `'indeterminate'` as `'inside'` with explicit awareness
 * of the uncertainty.
 *
 * Replaces the prior "warn and silently continue" smell where an
 * inner-loop inversion failure was hidden and the function
 * defaulted to `true` (in-face) without surfacing the uncertainty.
 *
 * @param mesh - The mesh whose face topology is read.
 * @internal
 */
export function pointInFaceTrimmedTriState(
    mesh: HalfEdgeMesh,
    point: Vector3,
    face: Face,
    planarTolerance = FACE_PLANARITY,
): ContainmentResult {
    if (face.surface.kind === 'trimmed-rail') {
        // ADR-026 §G slice 3 — inside the outer `(u, v)` ring, outside every
        // inner one. The rings live in the lazy chunk; a face of this kind
        // exists only after that chunk has validated it, so "not loaded"
        // is a transient and reads as "cannot say".
        const impl = trimmedRailImplOrNull();
        return impl ? impl.contains(face, point) : 'indeterminate';
    }
    if (face.surface.kind === 'trimmed-patch') {
        // ADR-108 K4 — the same for a region of a grid surface.
        const impl = gridPatchImplOrNull();
        return impl ? impl.contains(face, point) : 'indeterminate';
    }
    if (face.surface.kind === 'host-patch' && face.surface.offset === 0) {
        // ADR-026 4c-X — a patch on a curved wall (a decal, a window pane,
        // a piece of either) is located in its wall's `(u, v)`, as the
        // pick reads it. The reader rides in the lazy chunk; a patch can
        // exist only once it has loaded, so "not loaded" cannot say.
        const pick = developedArcImplOrNull()?.pick;
        if (pick) {
            const r = pick.patchContains(face, point);
            if (r !== 'indeterminate') return r;
        }
    }
    if (hasRails(face.surface) && !isFaceOuterLoopPlanar(mesh, face, planarTolerance)) {
        return pointInRuledFaceTriState(mesh, point, face, planarTolerance);
    }
    return pointInPlanarFaceTriState(mesh, point, face, planarTolerance);
}

/**
 * {@link pointInFaceTrimmedTriState} for many points of an unchanging face:
 * planar faces prepared once ({@link preparePlanarFaceTriState}), a curved
 * ruled face's kind read once, others per point.
 * @internal
 */
export function prepareFaceTrimmedTriState(
    mesh: HalfEdgeMesh,
    face: Face,
    planarTolerance = FACE_PLANARITY,
): (point: Vector3) => ContainmentResult {
    const s = face.surface.kind;
    if (s === 'trimmed-patch') {
        const impl = gridPatchImplOrNull(); // its surface and rings read once
        return impl ? impl.prepareContains(face) : () => 'indeterminate';
    }
    if (s === 'trimmed-rail' || (s === 'host-patch' && face.surface.offset === 0)) {
        return (point) => pointInFaceTrimmedTriState(mesh, point, face, planarTolerance);
    }
    // A curved ruled face: its loop's planarity read once, not per point
    // (a carve's walls clipping the curves of patches they lie on, ABC 00060833).
    if (hasRails(face.surface) && !isFaceOuterLoopPlanar(mesh, face, planarTolerance)) {
        return (point) => pointInRuledFaceTriState(mesh, point, face, planarTolerance);
    }
    return preparePlanarFaceTriState(mesh, face, planarTolerance);
}

/**
 * Did `HalfEdgeMesh.computePathNormal` give up on this loop? The same test
 * it makes (the Newell sum of `calculateNewellVector`, recomputed here): the
 * raw Newell vector's `|N|²` ([L⁴]) below the scale-relative
 * floor `degenerateLoopAreaFloorSq(…, PATH_NORMAL_AREA_CALIBRATION)` (ADR-083
 * Family 5). Read off the RAW vector because `computePathNormal` returns a
 * UNIT vector once the floor is cleared, and a unit `|n|² = 1` measured
 * against an [L⁴] floor is a dimensional error that fires once the loop's
 * extent passes ~1000 units.
 */
function isPathNormalDegenerate(verts: readonly Vertex[]): boolean {
    const positions = verts.map((v) => v.position);
    let nx = 0, ny = 0, nz = 0;
    for (let i = 0; i < positions.length; i++) {
        const a = positions[i];
        const b = positions[(i + 1) % positions.length];
        nx += (a.y - b.y) * (a.z + b.z);
        ny += (a.z - b.z) * (a.x + b.x);
        nz += (a.x - b.x) * (a.y + b.y);
    }
    return nx * nx + ny * ny + nz * nz < degenerateLoopAreaFloorSq(positions, PATH_NORMAL_AREA_CALIBRATION);
}

/**
 * Planarity check on a face's outer-loop vertices: do they all lie
 * within the planarity band of the Newell plane (a `tol` looser than the
 * default widens it; see `facePlanarityBand`)? Called by `pointInFaceTrimmed`
 * to pick between the planar ray-cast branch and the ruled UV-space
 * branch.
 *
 * Also used by the offset tool as the geometric planarity
 * gate for the offset gesture (ADR-003 quad invariant — every quad
 * carries a `ruled` descriptor, even when its four corners are
 * coplanar; the descriptor alone is not a reliable curvature signal
 * post-ADR-003). The offset tool needs a single face plane to offset
 * perpendicular to; a face whose outer loop is geometrically planar
 * has one, regardless of whether its surface descriptor is `planar`
 * or `ruled`. Twisted ruled surfaces (cylinder sides, half-disk
 * extrude sides) fail this test and are correctly refused.
 *
 * @param mesh - The mesh whose face topology is read.
 * @internal
 */
export function isFaceOuterLoopPlanar(mesh: HalfEdgeMesh, face: Face, tol: number, at?: CornerPositions): boolean {
    // ADR-026 §G — a `trimmed-rail` face is a piece of a curved rail-pair
    // surface by construction (a flat region is never given the kind).
    if (face.surface.kind === 'trimmed-rail' || face.surface.kind === 'trimmed-patch') return false;
    const verts = cornersAt(mesh.getFaceVertices(face, 'outer'), at);
    if (verts.length < 3) return true;
    // G2 — monogon arc-boundary handling. The cylinder side face
    // (from `extrudeFace` on a monogon disk) has 4 outer-loop
    // vertices that are ALL collinear: only 2 unique positions
    // (the single base vertex and the single top vertex), each
    // visited twice in the loop. The Newell normal degenerates
    // and this method would return `true`, sending the geometry
    // through the planar ray-cast branch even though the actual
    // surface is a cylindrical bilinear patch.
    //
    // Short-circuit to "not planar" specifically when the face has
    // rail metadata AND at least one rail is a self-loop with a
    // non-line curve — the monogon-cylinder signature. Faces with
    // non-line rails whose endpoints are DIFFERENT vertices (e.g.,
    // a `loftBetweenEdges` between two arcs sharing a plane) still
    // fall through to the Newell-normal check, which correctly
    // classifies them as planar if their corners are coplanar.
    // (Per review — narrowed to the self-loop
    // case so we don't over-classify non-monogon arc rails.)
    if (hasRails(face.surface)) {
        const railA = face.surface.railA;
        const railB = face.surface.railB;
        const railASelfLoop = railA.twin?.vertex === railA.vertex;
        const railBSelfLoop = railB.twin?.vertex === railB.vertex;
        const railANonLine = railA.curve.type !== 'line';
        const railBNonLine = railB.curve.type !== 'line';
        if (
            (railASelfLoop && railANonLine) ||
            (railBSelfLoop && railBNonLine)
        ) {
            return false;
        }
    }
    const normal = mesh.computePathNormal(verts);
    // ADR-083 (Family 5 relay). This is not an independent gate — it
    // asks "did `computePathNormal` give up?", so it reads the SAME quantity
    // against the SAME floor: the RAW Newell vector (`|N|²`, [L⁴]), not the
    // normal `computePathNormal` hands back. That one is normalized whenever
    // it clears the floor (`|n|² = 1`, dimensionless), and the floor is
    // `1e-12 · L⁴`, so comparing the two called every loop past ~1000 units
    // across degenerate — a twisted ruled quad at site scale read as planar.
    if (isPathNormalDegenerate(verts)) return true;
    const planePoint = verts[0].position;

    // ADR-083 (Family 1): exact-sign + scale-relative band.
    // A loop whose corners are ALL exactly coplanar with a
    // non-degenerate reference triple (orient3d === 0) is definitely
    // planar; otherwise every corner must sit within a band
    // proportional to the loop's OWN extent (operand-first, D2) of
    // the Newell plane (the same plane the 2D projection uses).
    //
    // The exact verdict is all-or-nothing on purpose. The triple only
    // has to clear the `sin(θ)` degeneracy walk, so a NEAR-collinear
    // leading triple (a T-vertex nudged off its edge) spans a plane
    // that can be steep against the face; skipping the band per
    // corner on an exact zero against THAT plane admits corners far
    // off the face's plane. Only when every corner is on it is the
    // triple's plane the face's plane. See `selectExactPlaneTriple`.
    const positions = verts.map((v) => v.position);
    const band = facePlanarityBand(scaleFor(positions), tol, TOLERANCES.facePlanarity);
    if (selectExactPlaneTriple(positions) === null) {
        for (let i = 1; i < verts.length; i++) {
            const d = Math.abs(verts[i].position.clone().sub(planePoint).dot(normal));
            if (d > band) return false;
        }
    }
    return curvedBoundaryLiesInPlane(face, planePoint, normal, band);
}

/**
 * Number of interior samples taken per curved boundary edge by
 * {@link curvedBoundaryLiesInPlane}. An arc's peak deviation from its
 * own chord is at the midpoint, so 3 interior samples already catch it
 * with margin; the extra two cover a Bezier whose peak sits off-center.
 * Cheap because the walk only runs at all when the loop HAS a curved
 * edge — a polyhedron pays nothing.
 */
const CURVED_BOUNDARY_PLANARITY_SAMPLES = 3;

/**
 * Do the CURVED boundary edges of `face`'s outer loop lie in the plane
 * `(planePoint, normal)` its corners define?
 *
 * The corner-vertex check above answers "are the loop's corners
 * coplanar?", which is not the same question as "does this face have a
 * single plane" whenever a boundary edge bows out of the corner plane.
 * The canonical offender is a **digon cylinder band** — a half-disk
 * extruded, whose four corners are the two arcs' endpoints and are
 * therefore EXACTLY coplanar (they all sit on the seam plane) while the
 * wall itself bulges a full radius away from it. The corner check calls
 * that planar, so `pointInFaceTrimmedTriState` sent it down the planar
 * ray-cast branch, which then finds every genuinely-on-surface point
 * "off plane" and reports it outside the face.
 *
 * Two things were broken by that, both of which this closes:
 *
 *  - `detectFace` could not route a loop drawn on a curved band as an
 *    inner loop (its containment test failed for every vertex), so a
 *    user could not author a window on a cylinder wall by drawing —
 *    the loop had to be punched explicitly with `punchHole`;
 *  - the offset tool used the same predicate as its planarity
 *    gate, and this function's own docstring already claimed that
 *    "half-disk extrude sides fail this test and are correctly refused"
 *    — which was not true before this check existed.
 *
 * The pre-existing monogon short-circuit above (a self-loop rail with a
 * non-line curve) stays: it catches the case where the corner loop is
 * degenerate enough that no usable Newell plane exists at all, before we
 * ever get here.
 *
 * A loft between two arcs that genuinely lie IN the corner plane still
 * classifies as planar — its samples do not deviate — so the carve-out
 * the monogon comment reserved for that case is preserved by geometry
 * rather than by exempting it.
 *
 * @param face - The face whose outer loop is walked.
 * @param planePoint - A point on the corner plane.
 * @param normal - The corner plane's (unnormalized) Newell normal.
 * @param tolerance - Maximum admissible deviation, in world units, in
 *        whatever calibration the caller's branch is using.
 */
function curvedBoundaryLiesInPlane(
    face: Face,
    planePoint: Vector3,
    normal: Vector3,
    tolerance: number,
): boolean {
    const nLen = Math.sqrt(normal.lengthSq());
    if (nLen === 0) return true; // no usable plane — caller's degenerate path
    let h: HalfEdge | null = face.outerLoop;
    if (!h) return true;
    const start = h;
    let steps = 0;
    do {
        // The loop is walked directly rather than through a mesh
        // accessor: this predicate is called with stub faces in the
        // planarity unit tests, and the `.next` chain is the one thing
        // every such stub provides.
        if (h.curve && h.curve.type !== 'line') {
            // `mesh` is deliberately not threaded through: the only
            // curve kind that needs it is `surface-trim`, which resolves
            // to its host's rails, and a trim edge's host is curved by
            // construction — the rails check above has already spoken.
            // Without it the trim degrades to its chord, the same
            // documented fallback `tessellateHalfEdge` takes.
            const samples = sampleHalfEdgeUniform(
                h, CURVED_BOUNDARY_PLANARITY_SAMPLES + 2,
            );
            // Endpoints are corners — already checked by the caller.
            for (let i = 1; i < samples.length - 1; i++) {
                const d = Math.abs(
                    samples[i].clone().sub(planePoint).dot(normal),
                ) / nLen;
                if (d > tolerance) return false;
            }
        }
        if (!h.next) return true; // broken loop — validator's job
        h = h.next;
        steps++;
    } while (h !== start && steps <= MAX_PLANARITY_LOOP_STEPS);
    return true;
}

/** Bounded-walker cap, mirroring the discipline in `getFaceEdges` /
 * `getFaceVertices`: a corrupt `.next` chain must not spin. */
const MAX_PLANARITY_LOOP_STEPS = 4096;

/**
 * Planar branch of `pointInFaceTrimmed`. Builds the outer-loop
 * polyline in the face's 2D tangent frame, densifying arc edges
 * via `tessellateArcAdaptive`, and runs `pointInLoop2D`. Then —
 * if the face has any inner loops — projects every inner-loop
 * vertex into the same 2D frame (arcs densified via
 * `tessellateHalfEdge`) and tests the sample against each loop;
 * a sample inside any inner loop is in a hole and returns false.
 *
 * Previously this branch did not check inner loops,
 * so a planar face with a hole reported "on face" for samples
 * inside the hole. This mirrors the ruled branch's fix
 * without needing a bilinear inverse — planar projection is just
 * two linear dot products against the tangent frame.
 *
 * @param mesh - The mesh whose face topology is read.
 */
function pointInPlanarFaceTriState(
    mesh: HalfEdgeMesh,
    point: Vector3,
    face: Face,
    planarTolerance: number,
): ContainmentResult {
    return preparePlanarFaceTriState(mesh, face, planarTolerance)(point);
}

/** The unit normal of a densified loop (`edgeSamples`, each edge's first sample the previous one's last), or `null` when it spans no area. */
function boundaryNormal(edgeSamples: readonly Vector3[][]): Vector3 | null {
    const ring = edgeSamples.flatMap((seq, k) => (k === 0 ? seq : seq.slice(1)));
    const n = newellNormal(ring);
    return n.lengthSq() < degenerateLoopAreaFloorSq(ring, PATH_NORMAL_AREA_CALIBRATION) ? null : n.normalize();
}

/** A face that holds no point. */
const NEVER_INSIDE = (): ContainmentResult => 'outside';

/**
 * {@link pointInPlanarFaceTriState} with what does not depend on the point
 * made once (loops, plane, frame, projected polygons): a face failing a
 * point-free check is `'outside'` everywhere. Re-densifying a face of
 * 2,221 edges per point kept one push going for most of an hour (ABC 00066881).
 */
function preparePlanarFaceTriState(
    mesh: HalfEdgeMesh,
    face: Face,
    planarTolerance: number,
): (point: Vector3) => ContainmentResult {
    const verts = mesh.getFaceVertices(face, 'outer');
    const halfEdges = mesh.getFaceHalfEdges(face, 'outer');

    // Chord deviation for PIP densification: tight enough that the
    // worst-case misclassification band is well below the planarity
    // tolerance the caller is already accepting.
    //
    // ADR-083 (Family 1) — scale-relative on the OPERAND's own
    // extent (this face's corners, widened by any arc diameter), because the
    // legacy absolute budget breaks in BOTH directions: at the ADR's ~2 mm
    // watch scale `1e-5` is ~2% of the whole model, so an arc boundary
    // collapses toward its chord and the even-odd polygon stops representing
    // the loop; at ~100 m site scale it is ~1e-7 of the model, so adaptive arc
    // tessellation subdivides far past any useful precision. `CHORD_DEV_REL`
    // reproduces the legacy `1e-5` at unit extent — and see its note for why
    // this does NOT derive from the render deviation (the sag-gate
    // precedent) despite both being fidelity quantities. A zero-extent operand
    // falls back to the legacy absolute budget (a zero deviation budget would
    // make adaptive tessellation subdivide without bound).
    const operandScale = containmentOperandScale(
        verts.map((v) => v.position),
        halfEdges,
    );
    const CHORD_DEV =
        operandScale > 0
            ? containmentChordDeviation(operandScale)
            : legacyChordDeviation(planarTolerance);
    // ADR-083 D2: the closing-point dedupes below compare plane-frame
    // LENGTHS², so "the same point" is relative to the face (1e-10 of its
    // extent; the old absolute 1e-20 squared at unit extent).
    const closeBand = degenerateDistanceFloor(operandScale, CLOSING_POINT_REL);
    const closeSq = closeBand * closeBand;

    // Densify the outer loop into a 3D polyline of boundary samples.
    // Each entry preserves the walk order; arc edges contribute their
    // adaptive samples, line edges contribute just the endpoints.
    // This pre-walks the loop BEFORE we resolve the 2D frame because
    // monogon (1 vertex) and digon (2 vertices) arc-boundary hosts
    // have too few topological corners to derive a plane from the
    // corners alone — we need the densified samples (or, for the
    // monogon case, the arc's intrinsic plane) to build the frame.
    // ADR-026 Phase 3 step 1.
    const edgeSamples: Vector3[][] = halfEdges.map((he) => {
        const originPos = he.twin ? he.twin.vertex.position : he.vertex.position;
        if (isArc(he.curve)) {
            // Adaptive samples, walked from the edge's origin.
            const samples = tessellateArcAdaptive(he.curve, CHORD_DEV);
            const p0 = pointOnArc(he.curve, 0);
            return p0.distanceToSquared(originPos) > p0.distanceToSquared(he.vertex.position) ? samples.slice().reverse() : samples;
        }
        // Every other curve densified like an arc: read as its chord, a
        // Bézier edge cut off the strip beside it (NIST CTC 02).
        if (he.curve.type !== 'line') return tessellateHalfEdge(he, CHORD_DEV, mesh);
        return [originPos, he.vertex.position];
    });
    // Each edge's first sample is the previous edge's last.
    const boundaryCount = edgeSamples.reduce((n, seq, k) => n + seq.length - (k === 0 ? 0 : 1), 0);

    // After densification: the boundary polyline must have at least
    // 3 distinct points for any meaningful planar containment test.
    // For a topological monogon arc this routinely yields ~32 arc
    // samples; for a digon (two arcs / arc + chord) it yields a
    // sample count proportional to the arcs' sweep.
    if (boundaryCount < 3) return NEVER_INSIDE;

    // Plane resolution. Prefer the Newell normal of the topological
    // corners (matches the prior behavior for `verts.length >= 3`
    // faces, so straight-edged polygons keep identical numerics).
    // When fewer than 3 corners exist, fall back to the arc's
    // intrinsic plane (an arc carries a `normal` and `center`,
    // which are exactly the plane data we need for a coplanar
    // disk / lens). ADR-026 Phase 3 step 1.
    let normal: Vector3 | null = null;
    let planePoint: Vector3;
    if (verts.length >= 3) {
        normal = mesh.computePathNormal(verts);
        // ADR-083 Family-5 relay: the raw Newell against `computePathNormal`'s own floor (see `isFaceOuterLoopPlanar`).
        // Corners in a line (an arch standing on its split base, ABC 00069286) span no plane: it is read off the boundary.
        if (isPathNormalDegenerate(verts)) {
            normal = boundaryNormal(edgeSamples);
            if (!normal) return NEVER_INSIDE;
        }
        planePoint = verts[0].position;
    } else {
        // Any arc edge's plane, anchored at its center (robust even when the
        // lone vertex sits on the rim); else, a digon of other curves (two
        // section curves of a boss, ABC 00069950), the boundary's.
        const arc = firstConicFrame(halfEdges);
        if (arc && arc.normal.lengthSq() < UNIT_ZERO) return NEVER_INSIDE;
        normal = arc ? arc.normal.clone() : boundaryNormal(edgeSamples);
        if (!normal) return NEVER_INSIDE;
        planePoint = arc ? arc.center.clone() : edgeSamples[0][0].clone();
    }

    // Vertices must lie in the plane (within tol), uniformly, to catch
    // malformed authoring. ADR-083 (Family 1): with three corners, the
    // exact sign against `selectExactPlaneTriple`'s triple (one only when
    // every corner is exactly on it, so its plane IS the face's: a merely
    // non-degenerate, near-collinear triple spans a plane steep against the
    // face, and `(0.5, 0, -500)` against a 2 × 2 pentagon led by `(0,0,0)
    // (1,0,0) (2,0,0.001)` read 'inside', 2026-09-16), else the band about
    // the Newell plane, scaled by the corners' extent. Fewer corners (the
    // ADR-026 Phase 3 monogon / digon arc-plane hosts) keep the band alone,
    // scaled by the arc's diameter (`containmentOperandScale`), never the
    // caller's absolute `planarTolerance` (0.05% of a 2 mm dial, 100% of a
    // 1 µm feature).
    let tri: ReturnType<typeof selectExactPlaneTriple> = null;
    let band: number;
    if (verts.length >= 3) {
        const positions = verts.map((v) => v.position);
        tri = selectExactPlaneTriple(positions);
        band = facePlanarityBand(scaleFor(positions), planarTolerance, TOLERANCES.facePlanarity);
        // ADR-126: an imported face is flat only to its entities' tolerance.
        band = Math.max(band, looseFaceBand(halfEdges, verts, planePoint, normal, band));
        if (tri === null) {
            for (let i = 0; i < verts.length; i++) {
                const d = Math.abs(verts[i].position.clone().sub(planePoint).dot(normal));
                if (d > band) return NEVER_INSIDE;
            }
        }
    } else {
        band =
            operandScale > 0
                ? facePlanarityBand(operandScale, planarTolerance, TOLERANCES.facePlanarity)
                : planarTolerance;
        for (let i = 0; i < verts.length; i++) {
            const d = Math.abs(verts[i].position.clone().sub(planePoint).dot(normal));
            if (d > band) return NEVER_INSIDE;
        }
    }
    const planeNormal = normal;
    const inPlane = (point: Vector3): boolean => (tri !== null && orient3d(tri[0], tri[1], tri[2], point) === 0)
        || Math.abs(point.clone().sub(planePoint).dot(planeNormal)) <= band;

    // Build a 2D frame on the plane. Prefer the v0→v1 direction for
    // straight-edged polygons (preserves prior numerics), fall back
    // to the arc's `refAxis` for monogon / digon hosts where the
    // corner-derived direction either doesn't exist or doesn't span.
    let uBasis: Vector3;
    if (verts.length >= 2) {
        // ADR-083: zero sentinel — any non-zero direction serves: to the next corner apart from the first (ABC 0007 00070634: two coincide).
        const candidate = (verts.slice(1).find((v) => v.position.distanceToSquared(verts[0].position) > UNIT_ZERO_SQ) ?? verts[1]).position.clone().sub(verts[0].position);
        if (candidate.lengthSq() > UNIT_ZERO_SQ) {
            uBasis = candidate.normalize();
        } else {
            // Coincident first two corners (degenerate) — fall back
            // to the arc's refAxis if available.
            const arcFrame = firstConicFrame(halfEdges);
            if (!arcFrame) return NEVER_INSIDE;
            uBasis = arcFrame.refAxis.clone();
            if (uBasis.lengthSq() < UNIT_ZERO_SQ) return NEVER_INSIDE;
            uBasis.normalize();
        }
    } else {
        // Monogon — there is no v0→v1 direction at all. Use the
        // arc's refAxis (a unit vector from center toward t=0).
        const arcFrame = firstConicFrame(halfEdges);
        if (!arcFrame) return NEVER_INSIDE;
        uBasis = arcFrame.refAxis.clone();
        if (uBasis.lengthSq() < UNIT_ZERO_SQ) return NEVER_INSIDE;
        uBasis.normalize();
    }
    const vBasis = normal.clone().cross(uBasis);

    // Project a world-space point onto the 2D tangent frame built
    // above (origin = planePoint, bases = uBasis/vBasis).
    const project2D = (p: Vector3): Point2D => {
        const r = p.clone().sub(planePoint);
        return [r.dot(uBasis), r.dot(vBasis)];
    };
    const frame2D = { to2D: project2D, u: uBasis, v: vBasis, n: planeNormal };

    // The densified boundary in the 2D frame, its arcs and ellipses read
    // exactly (`ConicCaps.ts`), not as their chords: a loop drawn inside a
    // disc a hair inside the rim, but outside the chord polygon, lies inside
    // the disc (the chord-sag class rule 8d had). The closing point dedupes.
    const outer = projectLoop(edgeSamples, halfEdges.map((h) => h.curve), frame2D, closeSq);
    if (!outer) return NEVER_INSIDE;

    // The holes, projected once the outer loop first accepts a point, arcs
    // densified. `null`: a loop of fewer than 3 points, which makes
    // the answer 'indeterminate', not an optimistic 'inside' (R2).
    let holes: (ProjectedLoop | null)[] | undefined;
    const holesOf = (): (ProjectedLoop | null)[] => holes ??= projectHoles();
    const projectHoles = (): (ProjectedLoop | null)[] => {
        const out: (ProjectedLoop | null)[] = [];
        for (let li = 0; li < face.innerLoops.length; li++) {
            const innerHalfEdges = mesh.getFaceHalfEdges(face, li);
            const hole = projectLoop(
                innerHalfEdges.map((h) => tessellateHalfEdge(h, CHORD_DEV)),
                innerHalfEdges.map((h) => h.curve),
                frame2D,
                closeSq,
            );
            if (!hole) {
                console.warn(`pointInFaceTrimmedTriState (planar branch): degenerate inner loop ${li} on face ${face.id} `
                    + '(fewer than 3 projected vertices); marking containment as indeterminate.');
                out.push(null);
                continue;
            }
            out.push(hole);
        }
        return out;
    };

    const rel = new Vector3();
    return (point: Vector3): ContainmentResult => {
        if (!inPlane(point)) return 'outside';
        rel.copy(point).sub(planePoint);
        const px = rel.dot(uBasis);
        const py = rel.dot(vBasis);
        if (!inProjectedLoop(px, py, outer)) return 'outside';
        let sawDegenerateInnerLoop = false;
        for (const hole of holesOf()) {
            if (!hole) { sawDegenerateInnerLoop = true; continue; }
            // Sample is inside this inner loop → it's in a hole.
            if (inProjectedLoop(px, py, hole)) return 'outside';
        }
        return sawDegenerateInnerLoop ? 'indeterminate' : 'inside';
    };
}

/**
 * Ruled branch of `pointInFaceTrimmed`. Inverts the bilinear
 * ruled parameterization `S(u, v) = (1−v)·A(u) + v·B(u)` at the
 * query point to obtain `(u, v)`, checks the sample is strictly
 * inside `[0, 1]²` with residual within tolerance, then — if the
 * face has any inner loops — projects every inner-loop vertex into
 * the same `(u, v)` space and tests whether the sample's `(u, v)`
 * falls inside any projected inner-loop polygon (which would place
 * it in a hole).
 *
 * Rail B's parameter is reversed relative to rail A per the
 * ADR-002 convention: walking the CCW boundary loop, rail A goes
 * u=0 → u=1 while rail B goes u=1 → u=0.
 *
 * ADR-008 H4 (full): inner-loop trim in UV space. Arc edges on
 * inner loops are densified via `tessellateHalfEdge` so the
 * projected polygon captures their bulge.
 *
 * @param mesh - The mesh whose face topology is read.
 */
function pointInRuledFaceTriState(
    mesh: HalfEdgeMesh,
    point: Vector3,
    face: Face,
    tolerance: number,
): ContainmentResult {
    const f = face.surface; // a developable-bezier face is the same bilinear ruling between its rails (ADR-009)
    if (f.kind !== 'ruled' && f.kind !== 'developable-bezier') return 'outside';
    const s: RuledFaceSurface = { kind: 'ruled', railA: f.railA, railB: f.railB };

    // ADR-083 (Family 1) — the operand is this face's own boundary
    // extent (corners widened by any arc rail's diameter, so a monogon
    // cylinder wall measures its diameter and not just its height).
    const operandScale = containmentOperandScale(
        mesh.getFaceVertices(face, 'outer').map((v) => v.position),
        mesh.getFaceHalfEdges(face, 'outer'),
    );
    const relativeToleranceActive = operandScale > 0;

    const sampleUV = invertRuledBilinear(point, s);
    if (!sampleUV) return 'outside';
    // Residual gate. `distSq` is a SQUARED length ([L²]), so the relative form
    // squares the BAND, not the scale — `(RESIDUAL_REL · L)²`, dimensionally
    // matched per ADR-083 D1. `RESIDUAL_REL` reproduces the legacy absolute
    // `tolerance` (default `1e-6`) at unit face extent. Absolute here is wrong
    // in both directions: on a 2 mm dial `1e-6` is a 0.05%-of-model residual a
    // point genuinely off the patch can pass, and on a 100 m wall it is 1e-8 of
    // the model — tighter than the golden-section inverse's own convergence, so
    // points ON the surface get rejected.
    const residualFloorSq = relativeToleranceActive
        ? residualBandSq(operandScale)
        : tolerance * tolerance;
    if (sampleUV.distSq > residualFloorSq) return 'outside';
    // DIMENSIONLESS — `u` / `v` are patch PARAMETERS on [0, 1], not lengths, so
    // this strict-interior margin is scale-free and is deliberately NOT routed
    // (ADR-083 D1: routing it would be a dimensional error).
    const EPS = PATCH_INTERIOR_UV_MARGIN;
    if (sampleUV.u < EPS || sampleUV.u > 1 - EPS) return 'outside';
    if (sampleUV.v < EPS || sampleUV.v > 1 - EPS) return 'outside';

    // If there are no holes, accept.
    if (face.innerLoops.length === 0) return 'inside';

    // Densify each inner loop in UV space, then even-odd test.
    // Chord deviation for inner-loop densification in WORLD units,
    // matching the planar branch's pattern (ADR-083 Family 1: scale-relative on
    // this face's own extent; legacy absolute for a zero-extent operand).
    const CHORD_DEV = relativeToleranceActive
        ? containmentChordDeviation(operandScale)
        : legacyChordDeviation(tolerance);

    // R2 — track whether any inner loop was skipped due to
    // inversion failure or degenerate projection. If so, we
    // can't confirm the point isn't in a hole; result is
    // 'indeterminate' rather than the optimistic 'inside' the
    // prior boolean version returned.
    let sawIndeterminateInnerLoop = false;
    for (let li = 0; li < face.innerLoops.length; li++) {
        const halfEdges = mesh.getFaceHalfEdges(face, li);
        const poly2D: Point2D[] = [];
        let degenerate = false;

        for (const he of halfEdges) {
            // Densify the half-edge (straight → 2 pts, arc → adaptive).
            // Walk points in origin→destination order.
            const samples = tessellateHalfEdge(he, CHORD_DEV);
            if (samples.length === 0) continue;
            // Drop the leading sample for all but the first edge
            // to avoid duplicating the shared vertex with the
            // previous edge's trailing sample.
            const start = poly2D.length === 0 ? 0 : 1;
            for (let j = start; j < samples.length; j++) {
                const uv = invertRuledBilinear(samples[j], s);
                if (!uv) {
                    degenerate = true;
                    break;
                }
                // Clamp projected UVs to [0, 1]: a well-formed inner
                // loop lies on the patch so its vertices project
                // inside this range; clamping keeps stragglers from
                // numerical drift from polluting the polygon.
                const uc = Math.max(0, Math.min(1, uv.u));
                const vc = Math.max(0, Math.min(1, uv.v));
                poly2D.push([uc, vc]);
            }
            if (degenerate) break;
        }

        if (degenerate) {
            console.warn(
                `pointInFaceTrimmedTriState (ruled branch): bilinear inverse did not converge for an ` +
                `inner-loop vertex on face ${face.id} (inner loop ${li}); ` +
                'marking containment as indeterminate.',
            );
            sawIndeterminateInnerLoop = true;
            continue;
        }

        // Dedup trailing closing vertex (last == first).
        if (poly2D.length > 1) {
            const first = poly2D[0];
            const last = poly2D[poly2D.length - 1];
            const dx = first[0] - last[0];
            const dy = first[1] - last[1];
            // ADR-083: dimensionless — (u, v) on the patch, not lengths.
            if (dx * dx + dy * dy < UV_ZERO_SQ) poly2D.pop();
        }

        if (poly2D.length < 3) {
            console.warn(
                `pointInFaceTrimmedTriState (ruled branch): degenerate inner loop ${li} on face ${face.id} ` +
                `(fewer than 3 distinct UV vertices after dedup); marking ` +
                'containment as indeterminate.',
            );
            sawIndeterminateInnerLoop = true;
            continue;
        }

        if (pointInLoop2D(sampleUV.u, sampleUV.v, poly2D)) {
            // Sample is inside this inner loop → it's in a hole.
            return 'outside';
        }
    }

    return sawIndeterminateInnerLoop ? 'indeterminate' : 'inside';
}

/**
 * Public ADR-026 Phase 2(a-curved) — project a world-space point
 * onto a ruled (or developable-bezier) face's `(u, v)` parameter
 * space, returning the parameter pair that minimizes the residual
 * distance to the patch.
 *
 * Thin wrapper over the private {@link invertRuledBilinear} so the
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
 */
function invertRuledBilinear(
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
        const sameSense = closedArcRailsSameSense(surface.railA.curve, surface.railB.curve);
        if (sameSense !== null) {
            useFlippedB = !sameSense;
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
        const reversed =
            p0.distanceToSquared(originPos) > p0.distanceToSquared(destPos);
        return pointOnArc(arc, reversed ? 1 - u : u);
    }
    if (he.curve.type === 'ellipse') {
        // ADR-107 — exactly the arc's reading above (the curve's own
        // parameter, reversed by end proximity only), so a rail pair of
        // ellipses pairs by `closedArcRailsSameSense` as two arcs do.
        const e = he.curve;
        const p0 = pointOnEllipse(e, 0);
        const reversed =
            p0.distanceToSquared(originPos) > p0.distanceToSquared(destPos);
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
