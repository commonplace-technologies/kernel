/**
 * ADR-028 Phase R1.0 — `revolveProfileFaceted`.
 *
 * Faceted approximation of a surface of revolution: a profile face
 * sweeps around an axis through N angular segments to produce a series
 * of ruled-quad strip faces. Consistent with the `addPolygonPrismShell`
 * paradigm: the kernel always produces a faceted approximation; an
 * analytic `'revolution'` surface kind (ADR-028 Phase R4) is a separate,
 * larger admission deferred.
 *
 * ## Implementation strategy
 *
 * Each segment is one application of `extrudeFace(face, 1e-9)` —
 * which authors a strip ring + migrates the profile to a new position
 * — followed by repositioning the migrated vertices to the next
 * rotated location around the axis. Same trick as
 * `loftFaceToProfile` (ADR-027 Phase L1a), iterated N times.
 *
 * After N iterations, a null-face loop sits at the ORIGINAL profile
 * position; `closeBottomFromNullFaceLoop` materializes the initial
 * cap. The MIGRATED (now-rotated-N-times) profile face is the final
 * cap.
 *
 * ## Phase R1.0 scope
 *
 * - Closed profile (a face) only.
 * - **Partial sweep only** — `sweepRadians < 2π`. Full-2π closure
 *   needs a weld step (identify final cap with initial cap → torus
 *   topology) which is Phase R1.1.
 * - Profile may be anywhere relative to the axis (offset, intersecting,
 *   etc.). Profiles whose vertices fall ON the axis produce degenerate
 *   pole topology — caller's responsibility for now; Phase R2 will
 *   add pole-handling.
 * - Faceted output only — chord-line approximation of the analytic
 *   surface of revolution. Acceptable for typical architectural-scale
 *   usage; an analytic `'revolution'` surface kind is Phase R4.
 *
 * ## Geometric direction convention
 *
 * Rotation is right-handed around the `axis.direction` (positive
 * sweep → CCW seen from `axis.direction`'s end). The profile face's
 * outer-loop winding determines whether the resulting strip faces
 * face inward or outward; the function does NOT auto-correct
 * orientation.
 */

import { Vector3, Matrix4 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { reindexMovedVertices } from './ReindexMovedVertices';
import { closeBottomFromNullFaceLoop } from './CuboidBuilder';
import { topVerticesInProfileOrder } from './ExtrudeCorrespondence';
import { turnFacesOver } from './MirrorPlacement';
import { toleranceContext } from '../ToleranceContext';
import { PARAM_RESOLUTION } from '../math/tolerances/basis';
import { EXTRUDE_SEED_DISTANCE, ZERO_LENGTH_REL } from '../math/tolerances/halfEdge';
// Registers the face builders `HalfEdgeMesh`'s facade calls (`CurvedSurfaceBuildersCore.ts`).
import './CurvedSurfaceBuilders';

/**
 * True when a revolve axis has no direction: its vector is shorter than
 * resolution of its ends' coordinate magnitude (`<=` so an exact zero at
 * the origin is refused too). Read by `revolveProfileFaceted`,
 * `revolveOpenProfile` and `planRevolve`.
 * @internal
 */
export function isDegenerateAxis(axis: { origin: Vector3; direction: Vector3 }): boolean {
    const { origin: o, direction: d } = axis;
    const zero = ZERO_LENGTH_REL * Math.max(
        Math.abs(o.x), Math.abs(o.y), Math.abs(o.z),
        Math.abs(d.x), Math.abs(d.y), Math.abs(d.z),
    );
    return d.lengthSq() <= zero * zero;
}

/**
 * Rotate a point around an axis by a given angle (right-hand rule).
 * The axis direction is assumed normalized.
 */
function rotateAroundAxis(
    point: Vector3,
    axisOrigin: Vector3,
    axisDirection: Vector3,
    angle: number,
): Vector3 {
    // Use Three.js Matrix4's makeRotationAxis for correctness;
    // translate-rotate-translate.
    const m = new Matrix4().makeTranslation(-axisOrigin.x, -axisOrigin.y, -axisOrigin.z);
    const r = new Matrix4().makeRotationAxis(axisDirection, angle);
    const back = new Matrix4().makeTranslation(axisOrigin.x, axisOrigin.y, axisOrigin.z);
    const full = back.multiply(r).multiply(m);
    return point.clone().applyMatrix4(full);
}

/**
 * Perpendicular distance from `point` to the infinite line through
 * `axisOrigin` along (already-normalized) `axisDirection`. Used to decide
 * whether a profile endpoint lies ON the axis (→ collapses to a pole).
 */
function distanceToAxis(
    point: Vector3,
    axisOrigin: Vector3,
    axisDirection: Vector3,
): number {
    const rel = point.clone().sub(axisOrigin);
    const along = rel.dot(axisDirection);
    const perp = rel.sub(axisDirection.clone().multiplyScalar(along));
    return perp.length();
}

/**
 * Revolve a profile face around an axis through N angular segments,
 * sweeping through `sweepRadians` total.
 *
 * ## Partial sweep (Phase R1.0 / R3)
 *
 * For `sweepRadians ∈ (0, 2π)` the result is an OPEN ruled patch capped
 * at both angular ends (`initialCap` + `finalCap`) — a quarter / half /
 * 3/4 ring etc.
 *
 * ## Full-2π closure (Phase R1.1)
 *
 * When `sweepRadians` is a full turn (within tolerance), the result is a
 * CLOSED surface of revolution — a torus-class solid for a profile that
 * does not touch the axis. There are then NO caps: the start and end
 * profile rings are WELDED together so the tube closes on itself. The
 * implementation runs `segments − 1` extrude steps (producing the ring
 * at angle `(N−1)·2π/N`), discards the migrated final-cap face, and
 * bridges that ring back to the ORIGINAL profile ring via
 * {@link HalfEdgeMesh.weldSeamRingsToTube} — creating the last `M`
 * ruled-quad side faces with **no duplicate seam vertices**. The output
 * is `validateMesh`-clean and satisfies the Euler–Poincaré invariant
 * `V − E + F − H = 2(C − G)` with genus 1 (`V = E/2 = F = M·N`).
 *
 * @param mesh - The host mesh. Mutated in place on success.
 * @param face - The profile face. Must have no inner loops; outer-
 *        loop walk order determines vertex correspondence between
 *        segments.
 * @param axis - The axis of revolution. `direction` does not need to
 *        be pre-normalized; the function normalizes it internally.
 * @param segments - Number of angular sub-divisions. ≥ 3 required.
 * @param sweepRadians - Total sweep angle, in `(0, 2π]`. A value within
 *        tolerance of `2π` triggers the full-2π weld closure; anything
 *        strictly less is a partial open patch; anything beyond `2π` is
 *        rejected (multi-wrap revolves self-overlap).
 * @returns An object with:
 *           - `finalCap` — the face at the swept-to position (the
 *             migrated profile after N rotations) for a PARTIAL sweep;
 *             `null` for a full-2π revolve (the tube has no end cap).
 *           - `initialCap` — the freshly-authored face at the original
 *             profile position for a PARTIAL sweep; `null` for a full-2π
 *             revolve (the tube has no start cap).
 *           - `sideFaces` — the N×M ruled-strip side faces (where
 *             M = profile vertex count). For a full revolve this includes
 *             the `M` welded seam faces.
 * @throws If preconditions fail (zero/negative/over-2π sweep, < 3
 *         segments, inner-loop profile, < 3 profile vertices).
 * @internal
 */
export function revolveProfileFaceted(
    mesh: HalfEdgeMesh,
    face: Face,
    axis: { origin: Vector3; direction: Vector3 },
    segments: number,
    sweepRadians: number,
): { finalCap: Face | null; initialCap: Face | null; sideFaces: Face[] } {
    // The side the profile's faces sweep towards decides which way the
    // solid faces: read before the build moves the profile.
    const inward = !isDegenerateAxis(axis) && sweptFlux(mesh.getFaceVertices(face).map((v) => v.position), axis) < 0;
    const built = revolveAsWound(mesh, face, axis, segments, sweepRadians);
    if (inward) {
        // Turned over whole: the solid is the side faces and the caps (a closed set).
        const solid = [...built.sideFaces, ...(built.initialCap ? [built.initialCap] : []), ...(built.finalCap ? [built.finalCap] : [])];
        turnFacesOver(solid, solid.flatMap((f) => mesh.getFaceHalfEdges(f)));
    }
    return built;
}

/**
 * The rate at which `points` (a planar profile, wound as its face is)
 * sweeps volume turning about `axis`: `∬ n · (â × (p − o)) dA`, its
 * vector area against the turn's velocity, exact over a fan of
 * triangles (the integrand is linear in `p`). Positive when the face's
 * front leads the turn, so the solid it sweeps faces out.
 */
function sweptFlux(points: readonly Vector3[], axis: { origin: Vector3; direction: Vector3 }): number {
    const a = axis.direction.clone().normalize();
    const p0 = points[0];
    let flux = 0;
    const e1 = new Vector3(), e2 = new Vector3(), area = new Vector3(), c = new Vector3(), v = new Vector3();
    for (let i = 1; i + 1 < points.length; i++) {
        area.crossVectors(e1.subVectors(points[i], p0), e2.subVectors(points[i + 1], p0)).multiplyScalar(0.5);
        c.copy(p0).add(points[i]).add(points[i + 1]).multiplyScalar(1 / 3).sub(axis.origin);
        flux += area.dot(v.crossVectors(a, c));
    }
    return flux;
}

/** {@link revolveProfileFaceted} as the profile is wound: the solid faces whichever way the profile's front leads it. */
function revolveAsWound(
    mesh: HalfEdgeMesh,
    face: Face,
    axis: { origin: Vector3; direction: Vector3 },
    segments: number,
    sweepRadians: number,
): { finalCap: Face | null; initialCap: Face | null; sideFaces: Face[] } {
    // Axis direction must be non-degenerate. `Matrix4.makeRotationAxis`
    // assumes a unit vector; passing (0,0,0) produces a non-rotation
    // and yields a non-orthonormal matrix — silently incorrect output.
    // Validate before normalizing. (Per review.)
    if (isDegenerateAxis(axis)) {
        throw new Error(
            'revolveProfileFaceted: axis.direction must be non-zero. Got ' +
            `(${axis.direction.x}, ${axis.direction.y}, ${axis.direction.z}).`,
        );
    }
    if (face.innerLoops.length > 0) {
        throw new Error(
            'revolveProfileFaceted: profile face has ' +
            `${face.innerLoops.length} inner loops; Phase R1.0 MVP does ` +
            'not handle inscribed-hole profiles. Inscribed lofts are a ' +
            'Phase R3+ refinement.',
        );
    }
    // Profile outer-loop edges must be line edges — extrudeFace clones
    // arc/Bezier curve descriptors onto the top loop, and the
    // per-segment vertex reposition below leaves those clones
    // inconsistent with the rotated endpoints. Phase R1.1 will re-
    // derive the top-loop curve metadata against the rotated positions;
    // for now, reject non-line profile edges explicitly. (Per review.)
    for (const he of mesh.getFaceHalfEdges(face, 'outer')) {
        if (he.curve.type !== 'line') {
            throw new Error(
                'revolveProfileFaceted: Phase R1.0 profile must have line ' +
                `edges only (got '${he.curve.type}' edge). Arc / Bezier ` +
                'profile-edge support is Phase R1.1 — the top-loop curve ' +
                'clones from extrudeFace need re-derivation against the ' +
                'rotated positions before the reposition step, which the ' +
                'current MVP does not yet do.',
            );
        }
    }
    if (segments < 3) {
        throw new Error(
            `revolveProfileFaceted: need at least 3 segments, got ${segments}.`,
        );
    }
    if (!(sweepRadians > PARAM_RESOLUTION)) {
        throw new Error(
            `revolveProfileFaceted: sweep must be positive (got ${sweepRadians}). ` +
            'For an open partial revolve, pass (0, 2π); for a closed solid, ' +
            'pass 2π (full-2π weld closure, Phase R1.1).',
        );
    }
    // ADR-028 Phase R1.1 — a full turn (within tolerance) closes the tube
    // by welding the start + end profile rings (torus topology), so there
    // are no caps. Anything strictly between (0, 2π) is the partial-sweep
    // open patch (Phase R1.0 / R3). Sweeps beyond 2π are rejected (a
    // multi-wrap revolve would self-overlap).
    const FULL_TURN = 2 * Math.PI;
    const fullRevolve = Math.abs(sweepRadians - FULL_TURN) < PARAM_RESOLUTION;
    if (sweepRadians > FULL_TURN + PARAM_RESOLUTION) {
        throw new Error(
            `revolveProfileFaceted: sweep ${sweepRadians} exceeds a full ` +
            'turn (2π). Multi-wrap revolves self-overlap and are not ' +
            'supported; pass a value in (0, 2π].',
        );
    }

    const outerVerts = mesh.getFaceVertices(face);
    if (outerVerts.length < 3) {
        throw new Error(
            `revolveProfileFaceted: profile has only ${outerVerts.length} corners; ` +
            'need at least 3 for a non-degenerate revolve.',
        );
    }
    const M = outerVerts.length;
    const initialPositions = outerVerts.map((v) => v.position.clone());
    if (!face.outerLoop) {
        throw new Error('revolveProfileFaceted: profile has no outerLoop.');
    }
    const baseOuterTwin = face.outerLoop.twin;
    if (!baseOuterTwin) {
        throw new Error('revolveProfileFaceted: profile outer-loop has no twin.');
    }

    const axisDir = axis.direction.clone().normalize();
    // For a full revolve we run only `segments − 1` extrude steps and let
    // the seam weld supply the final segment, so the angular step must
    // still divide the FULL turn into `segments` equal parts.
    const stepAngle = sweepRadians / segments;
    const lastExtrudeStep = fullRevolve ? segments - 1 : segments;
    // ADR-083: a seed, not a tolerance — it only has to clear extrudeFace's absolute zero sentinel.
    const SEED = EXTRUDE_SEED_DISTANCE;
    const allSideFaces: Face[] = [];

    let currentFace = face;
    // The migrated profile vertices of the LAST extrude, in PROFILE order
    // (`topVertices[j]` ↔ original `outerVerts[j]` rotated). Captured so
    // the 2π weld can establish the seam correspondence by identity
    // instead of re-deriving it from `getFaceVertices(currentFace)` — the
    // latter walks the migrated cap loop from an arbitrary starting
    // half-edge, so its order is a cyclic ROTATION of profile order, and
    // welding `ringB[j] ↔ profile[j]` under that rotated order twisted
    // the seam into self-intersecting (bowtie) bridge faces. Those faces
    // are topologically closed (so `validateMesh` passed) but cannot
    // tessellate to a manifold soup, leaving the converted torus with
    // open boundary edges → manifold-3d rejects it → a void on the torus
    // silently fails to carve (ADR-028).
    let lastTopVertices: Vertex[] = [];
    let currentProfile: Vertex[] = outerVerts;
    for (let i = 1; i <= lastExtrudeStep; i++) {
        const targetAngle = i * stepAngle;
        const targetPositions = initialPositions.map((p) =>
            rotateAroundAxis(p, axis.origin, axisDir, targetAngle),
        );

        // Snapshot face IDs to identify newly-added side faces this iter.
        const beforeIds = new Set(mesh.faces.keys());

        const out: { topFace?: Face } = {};
        const sourceVerts = mesh.getFaceVertices(currentFace, 'outer');
        const rawTop = mesh.extrudeFace(currentFace, SEED, out);
        if (!out.topFace) {
            throw new Error(
                `revolveProfileFaceted: extrudeFace failed at segment ${i}.`,
            );
        }
        if (rawTop.length !== M) {
            throw new Error(
                `revolveProfileFaceted: segment ${i} extrudeFace returned ` +
                `${rawTop.length} top vertices but profile has ${M} ` +
                'corners. Topology drifted unexpectedly.',
            );
        }
        // In PROFILE order: `extrudeFace` returns them in the cap's loop
        // order, which starts one corner further on at every segment.
        const topVertices = topVerticesInProfileOrder(currentProfile, sourceVerts, rawTop, 'revolveProfileFaceted');
        currentProfile = topVertices;

        // Reposition the migrated top vertices to the target rotation.
        for (let j = 0; j < M; j++) {
            topVertices[j].position.copy(targetPositions[j]);
        }
        // The moved vertices and their edges too, not only the faces.
        reindexMovedVertices(mesh, new Set(topVertices.map((v) => v.id)));
        lastTopVertices = topVertices;

        // Collect this segment's new side faces (everything that wasn't
        // there before, minus the migrated top cap). Reindex each one
        // so the spatial-index entries reflect the new centroids
        // (per review — extrudeFace indexed them
        // with the SEED-displaced positions; reindex after we move).
        for (const f of mesh.faces.values()) {
            if (!beforeIds.has(f.id) && f !== out.topFace) {
                allSideFaces.push(f);
                mesh.reindexFace(f);
            }
        }
        mesh.reindexFace(out.topFace);

        currentFace = out.topFace;
    }

    if (fullRevolve) {
        // ── Phase R1.1: weld the final ring back to the original profile
        // ring, closing the tube into a torus-class solid. No caps.
        //
        // ringB = the ring at angle (N−1)·step, currently capped by
        // `currentFace` (the last migrated profile face). Capture its
        // boundary correspondence, then DELETE that cap to free its
        // boundary so the weld can consume it.
        const rawRingBInnerEdges = mesh.getFaceEdges(currentFace, 'outer');
        if (lastTopVertices.length !== M || rawRingBInnerEdges.length !== M) {
            throw new Error(
                'revolveProfileFaceted: final ring drifted to ' +
                `${lastTopVertices.length} verts / ${rawRingBInnerEdges.length} edges ` +
                `(expected ${M}). Cannot weld the 2π seam.`,
            );
        }

        // ── Seam correspondence by IDENTITY (not by loop-walk index) ──────
        // `ringA[j] = outerVerts[j]` is the angle-0 profile; `ringB[j] =
        // lastTopVertices[j]` is the station-(N−1) migrated profile, which
        // corresponds to `ringA[j]` rotated (the extrude returns the top
        // ring in profile order and we reposition `topVertices[j]` from
        // `outerVerts[j]`). We must NOT derive the ring/free arrays from
        // `getFaceVertices` / `getFaceEdges`: those walk a loop from an
        // arbitrary half-edge, and — critically — `getFaceEdges[j]` ends
        // at `getFaceVertices[j]` (edge j is v[j−1]→v[j]), an off-by-one
        // against the weld's `ringAFree[j] = ringA[j+1]→ringA[j]` contract.
        // The original code paired `ringAFree[j]` with the angle-0
        // boundary edge at the SAME loop index under that skew, welding
        // `ringA[j]` to a NON-correspondent `ringB` vertex →
        // self-intersecting (bowtie) seam bridge faces.
        // Those faces are topologically closed (so `validateMesh` passed)
        // but tessellate to a non-manifold soup, so a void on the torus
        // silently failed to carve (ADR-028). Deriving every free edge by
        // `findHalfEdge` over the identity-correspondent vertices is exact
        // and ordering-independent.
        const ringA = outerVerts;
        const ringB = lastTopVertices;

        // Free the final cap's boundary so its ring edges become free
        // (face === null) for the weld to consume.
        for (const e of rawRingBInnerEdges) e.face = null;
        mesh.faces.delete(currentFace.id);
        mesh.spatialIndex.remove(currentFace.id);

        const freeDirected = (from: Vertex, to: Vertex, label: string): HalfEdge => {
            const he = mesh.findHalfEdge(from, to);
            if (!he) {
                throw new Error(
                    `revolveProfileFaceted: 2π seam ${label} edge not found ` +
                    `(${from.id.slice(0, 6)} → ${to.id.slice(0, 6)}); cannot weld.`,
                );
            }
            if (he.face !== null) {
                throw new Error(
                    `revolveProfileFaceted: 2π seam ${label} edge is not free ` +
                    `(face !== null); cannot weld.`,
                );
            }
            return he;
        };

        // ringAFree[j] : free half-edge ringA[(j+1)%M] → ringA[j].
        // ringBFree[j] : free half-edge ringB[j] → ringB[(j+1)%M].
        const ringAFree: HalfEdge[] = [];
        const ringBFree: HalfEdge[] = [];
        for (let j = 0; j < M; j++) {
            const jn = (j + 1) % M;
            ringAFree.push(freeDirected(ringA[jn], ringA[j], `ringA[${j}]`));
            ringBFree.push(freeDirected(ringB[j], ringB[jn], `ringB[${j}]`));
        }

        const seamFaces = mesh.weldSeamRingsToTube(
            ringA,
            ringAFree,
            ringB,
            ringBFree,
        );
        for (const f of seamFaces) allSideFaces.push(f);

        // Torus-class solid: no start or end cap.
        return { finalCap: null, initialCap: null, sideFaces: allSideFaces };
    }

    // ── Partial sweep (Phase R1.0 / R3): a null-face loop sits at the
    // ORIGINAL profile position. Close it to author the initial cap.
    closeBottomFromNullFaceLoop(mesh, baseOuterTwin);

    // The initial cap is the face that now contains baseOuterTwin (the
    // closing pass tags it).
    const initialCap = baseOuterTwin.face;
    if (!initialCap) {
        throw new Error(
            'revolveProfileFaceted: closeBottomFromNullFaceLoop did not ' +
            'assign a face to the base outer twin. Topology corrupted.',
        );
    }

    return { finalCap: currentFace, initialCap, sideFaces: allSideFaces };
}

/**
 * ADR-028 Phase R2 — revolve an OPEN profile (a wire chain) around an
 * axis, collapsing axis-touching endpoints to pole apexes.
 *
 * This is the open-profile sibling of {@link revolveProfileFaceted}. A
 * closed profile is a `Face` whose cap can be extruded N times; an open
 * profile is an ordered run of vertices `P[0..M-1]` with no cap. When an
 * endpoint lies on the axis it sweeps to zero radius and must collapse to
 * a **single apex** (a triangle fan), not an `N`-fold ring of coincident
 * vertices (which would be a non-manifold zero-radius spike). The standard
 * surfaces this authors:
 *
 * - **Sphere** — both endpoints on the axis, full 2π. A closed genus-0
 *   solid (`χ = 2`): a triangle fan at each pole + quad bands between.
 * - **Dome** — one endpoint on the axis. Full 2π → a hemisphere-bowl open
 *   shell (disk topology, the off-axis end is a free boundary ring);
 *   partial sweep → an open wedge capped at both angular ends.
 *
 * ## Axis-touch detection
 *
 * Each profile vertex's perpendicular distance to the axis line is
 * compared against `axisTolerance` (default `toleranceContext.linear` —
 * the kernel's canonical model-unit point-coincidence threshold; no new
 * epsilon is introduced). Only the two ENDPOINTS may be poles: an interior
 * vertex on the axis would pinch the surface into two lobes and is
 * rejected. A wholly-on-axis profile (every vertex within tolerance) has
 * no radius to sweep and is rejected.
 *
 * ## Seam / cap handling
 *
 * The topology engine ({@link HalfEdgeMesh.revolveOpenProfileRings}) reuses
 * station 0's ring for the wrap-around band of a full revolve, so the 2π
 * seam carries **no duplicate vertices** — the same guarantee the R1.1
 * closed-profile path gets from {@link HalfEdgeMesh.weldSeamRingsToTube},
 * achieved here structurally (an open build has no pre-existing free rings
 * to weld). A partial sweep gets planar end caps at both angular stations.
 *
 * @param mesh - Host mesh. Mutated in place on success. The profile
 *        vertices must already exist in it.
 * @param profileVerts - The open profile vertices in walk order (M ≥ 2).
 *        Treated as an open chain (no segment closes `P[M-1]` to `P[0]`).
 * @param axis - Axis of revolution. `direction` is normalized internally.
 * @param segments - Angular subdivisions (≥ 3).
 * @param sweepRadians - Total sweep in `(0, 2π]`. Within tolerance of `2π`
 *        triggers the full closure; strictly less is a partial wedge;
 *        beyond `2π` is rejected.
 * @param axisTolerance - Optional model-unit threshold for the axis-touch
 *        test. Defaults to the canonical point-coincidence tolerance.
 * @returns `sideFaces` (band quads + fan triangles), `capFaces` (the two
 *          angular end caps for a partial sweep; `[]` for full 2π), and
 *          `poleVertices` (the apex vertices actually created: 0, 1, or 2).
 * @throws On bad inputs (sweep / segment / vertex-count violations,
 *         interior pole, wholly-on-axis profile).
 * @internal
 */
export function revolveOpenProfile(
    mesh: HalfEdgeMesh,
    profileVerts: Vertex[],
    axis: { origin: Vector3; direction: Vector3 },
    segments: number,
    sweepRadians: number,
    axisTolerance: number = toleranceContext.linear,
): { sideFaces: Face[]; capFaces: Face[]; poleVertices: Vertex[] } {
    if (isDegenerateAxis(axis)) {
        throw new Error(
            'revolveOpenProfile: axis.direction must be non-zero. Got ' +
            `(${axis.direction.x}, ${axis.direction.y}, ${axis.direction.z}).`,
        );
    }
    const M = profileVerts.length;
    if (M < 2) {
        throw new Error(
            `revolveOpenProfile: open profile needs ≥ 2 vertices, got ${M}.`,
        );
    }
    if (segments < 3) {
        throw new Error(
            `revolveOpenProfile: need at least 3 segments, got ${segments}.`,
        );
    }
    if (!(sweepRadians > PARAM_RESOLUTION)) {
        throw new Error(
            `revolveOpenProfile: sweep must be positive (got ${sweepRadians}).`,
        );
    }
    const FULL_TURN = 2 * Math.PI;
    const fullRevolve = Math.abs(sweepRadians - FULL_TURN) < PARAM_RESOLUTION;
    if (sweepRadians > FULL_TURN + PARAM_RESOLUTION) {
        throw new Error(
            `revolveOpenProfile: sweep ${sweepRadians} exceeds a full turn ` +
            '(2π). Multi-wrap revolves self-overlap; pass a value in (0, 2π].',
        );
    }

    // Coincident-consecutive guard. A zero-length profile segment —
    // duplicate consecutive vertices, whether the SAME `Vertex` object or
    // two distinct objects within `axisTolerance` of each other — sweeps to
    // a zero-area quad band per angular station (and, for a repeated object,
    // mints self-loop half-edges `directedEdge(v, v)` with origin ===
    // destination — a malformed DCEL). `validateMesh` has no zero-area /
    // coincidence rule, so neither is caught downstream; both poison
    // normals, tessellation, area, and the BSP Booleans. We REJECT rather
    // than silently de-duplicate: dedup would change the user's vertex count
    // behind their back (ADR-028 Phase R2). Reuses the
    // canonical `axisTolerance` (no new epsilon — ADR-041).
    for (let j = 0; j < M - 1; j++) {
        const here = profileVerts[j];
        const next = profileVerts[j + 1];
        if (
            here === next ||
            here.position.distanceTo(next.position) <= axisTolerance
        ) {
            throw new Error(
                `revolveOpenProfile: profile vertices ${j} and ${j + 1} are ` +
                'coincident (zero-length segment, within tolerance). A ' +
                'degenerate segment sweeps to zero-area faces (and self-loop ' +
                'half-edges when the same vertex is repeated); fix the profile ' +
                'so consecutive vertices are distinct.',
            );
        }
    }

    const axisDir = axis.direction.clone().normalize();

    // Axis-touch detection per vertex. Only endpoints may be poles.
    const poleFlags = profileVerts.map(
        (v) => distanceToAxis(v.position, axis.origin, axisDir) <= axisTolerance,
    );
    for (let j = 1; j < M - 1; j++) {
        if (poleFlags[j]) {
            throw new Error(
                `revolveOpenProfile: interior profile vertex ${j} lies on the ` +
                'axis (within tolerance). Only the two endpoints may touch ' +
                'the axis; an interior axis-touch would pinch the surface ' +
                'into two lobes (unsupported).',
            );
        }
    }
    if (poleFlags.every((f) => f)) {
        throw new Error(
            'revolveOpenProfile: every profile vertex lies on the axis — the ' +
            'profile has no radius to sweep (degenerate).',
        );
    }

    // ADR-028 Phase R2 — snap a near-axis
    // pole apex exactly onto the axis. A pole endpoint is flagged when it is
    // within `axisTolerance` of the axis, but `revolveOpenProfileRings`
    // reuses the input vertex itself as the shared apex, so an endpoint at a
    // sub-tolerance NONZERO radius would leave the apex sitting ~tol off-axis
    // and break the "pole ⇒ exactly zero radius" invariant. Project each
    // pole endpoint onto the axis line (`origin + dot(rel, dir)·dir`) before
    // the build so the apex is genuinely at radius 0.
    for (let j = 0; j < M; j++) {
        if (!poleFlags[j]) continue;
        const rel = profileVerts[j].position.clone().sub(axis.origin);
        const foot = axis.origin
            .clone()
            .addScaledVector(axisDir, rel.dot(axisDir));
        profileVerts[j].position.copy(foot);
    }
    reindexMovedVertices(mesh, new Set(profileVerts.filter((_v, j) => poleFlags[j]).map((v) => v.id)));

    // The kernel owns topology; this closure owns the axis rotation. The
    // angular step divides the full sweep into `segments` equal parts; for
    // a full revolve the engine reuses station 0 for the wrap-around band,
    // so the same step still applies.
    const stepAngle = sweepRadians / segments;
    const rotate = (position: Vector3, station: number): Vector3 =>
        rotateAroundAxis(position, axis.origin, axisDir, station * stepAngle);

    const { sideFaces, capFaces, apexVertices } = mesh.revolveOpenProfileRings(
        profileVerts,
        poleFlags,
        rotate,
        segments,
        fullRevolve,
    );

    return { sideFaces, capFaces, poleVertices: apexVertices };
}
