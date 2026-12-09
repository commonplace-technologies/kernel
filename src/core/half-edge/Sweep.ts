/**
 * ADR-029 Phase S1 + S2 + S3 — `sweepProfileAlongPath`.
 *
 * Faceted path-sweep KERNEL op: a profile face is transported along an
 * ordered chain of path half-edges, placed at N evenly-arclength-spaced
 * stations, producing a series of ruled-quad strip faces (the swept tube).
 * This is the path-generalization of {@link revolveProfileFaceted}
 * (ADR-028) — Revolve is exactly this op with the per-station transform
 * pinned to a circular path; Sweep swaps the rotation for a per-station
 * placement frame.
 *
 * ## Frame mode (ADR-029 Phase S2 + S3)
 *
 * The per-station ORIENTATION is selected by {@link FrameMode}:
 *
 *  - **`'fixed-up'`** (the **default**, ADR-029 S1) — each station's `up`
 *    is the fixed world-Z reference (world-X fallback at the vertical-tangent
 *    singularity), `forward` is the path tangent. Each frame is built
 *    INDEPENDENTLY from its own `(point, tangent)` ({@link fixedUpFrame}).
 *    Right for handrails / moldings where "twist" is undesired — but on a
 *    NON-PLANAR path the fixed reference forces the profile to roll about the
 *    tangent (visible twist on a helix).
 *  - **`'parallel-transport'`** (ADR-029 S2, Bishop 1975) — the frame is
 *    transported station-to-station by the MINIMAL **single** rotation
 *    carrying `tangent_i` onto `tangent_{i+1}` (axis `tangent_i × tangent_{i+1}`,
 *    {@link parallelTransportFrames}). The `up` vector accumulates ZERO roll
 *    about the tangent, so a non-planar path no longer twists the profile. On
 *    a PLANAR path with a constant up the modes coincide (the transport
 *    rotation axis is the plane normal, so `up` is never rolled). This is a
 *    first-order (`O(h²)`) discrete RMF.
 *  - **`'rotation-minimizing'`** (ADR-029 S3, Wang et al. 2008) — the
 *    reference direction is transported by the **double-reflection** RMF
 *    method ({@link rotationMinimizingFrames}): one reflection across the
 *    SEGMENT bisector, one across the TANGENT bisector. Provably the most
 *    accurate closed-form discrete rotation-minimizing frame (`O(h⁴)` per
 *    step vs S2's `O(h²)`), with no quaternion / trig / curvature estimate.
 *    Also accumulates zero roll about the tangent, so it AGREES with the other
 *    two modes on a planar path; on a sharply-turning 3D path it tracks the
 *    exact RMF more closely than S2 (less residual torsion on the swept tube).
 *
 * S2 / S3 change ONLY the per-station frame construction — the
 * topology-construction path (extrudeFace strip rings, the closed-path weld,
 * the start/end caps, every guard) is byte-identical to S1. `'fixed-up'`
 * stays the default so the S1 regression suite is unchanged.
 *
 * ## Governance
 *
 * S1 ships the KERNEL op ONLY — there is no
 * standalone palette sweep tool. The unified-Sweep manipulation grammar
 * would orphan a bespoke tool; the op is reached through the
 * `+Copy +Trace` "Sweep along path" grammar modifier (a later change). The op is
 * named `sweepProfileAlongPath` (not `Sweep`) to resolve the name
 * collision with the host's sweep dispatch.
 *
 * ## Implementation strategy (clone of the proven Revolve template)
 *
 * Each station is one application of `extrudeFace(face, 1e-9)` — which
 * authors a strip ring + migrates the profile to a new position — followed
 * by repositioning the migrated vertices to the next path station's placed
 * profile. Same trick as {@link revolveProfileFaceted} / `loftFaceToProfile`
 * (ADR-027 Phase L1a). Going through `extrudeFace` (rather than looping the
 * naive `makeFaceEdge` path) is what avoids the `sortEdgesAtVertex`
 * corruption — the strip ring is minted atomically and every side quad is
 * tagged `ruled` via `makeQuadRuledSurface` inside `extrudeFace` (ADR-003,
 * no new surface-kind work).
 *
 * After N stations, a null-face loop sits at the START profile placement;
 * `closeBottomFromNullFaceLoop` materializes the start cap. The MIGRATED
 * (now-placed-at-the-path-end) profile face is the end cap. For a CLOSED
 * path (first station ≈ last station) the start + end rings are WELDED into
 * a torus-class solid via {@link HalfEdgeMesh.weldSeamRingsToTube} — no
 * caps — mirroring Revolve's 2π branch (including its seam-correspondence-
 * by-identity fix).
 *
 * ## Phase scope (S1 + S2 + S3; deferred to S4)
 *
 * - **Fixed-up + parallel-transport + rotation-minimizing frames.**
 *   `'fixed-up'` (S1), `'parallel-transport'` (S2, Bishop 1975, single
 *   rotation), and `'rotation-minimizing'` (S3, Wang et al. 2008,
 *   double-reflection RMF) are selectable per call. The analytic `'swept'`
 *   surface kind is S4.
 * - **Line profile edges only.** Arc / Bezier profile-edge clones go stale
 *   after the per-station reposition (same as Revolve/Loft); rejected.
 * - **No inner-loop (hollow) profiles.**
 * - **No mitered corners here.** Stations are sampled by arc length; a
 *   hard path corner is faceted as a single placement, not a miter. With
 *   no station count or frame asked for, a polygon along a polyline is
 *   swept exact instead (`SweepExact.ts`, mitered), unless a corner is too
 *   tight for the profile to miter.
 * - **Faceted output only** — chord-line approximation. The analytic
 *   `'swept'` surface kind (ADR-029 Phase S4, the ADR-031 §6 dependency) is
 *   deferred.
 *
 * ## Self-intersection guard (mirrors the Shell lesson)
 *
 * `validateMesh` is purely TOPOLOGICAL — it green-lights a self-
 * intersecting-but-closed shell (the bowtie, documented in `Revolve.ts`).
 * So an over-tight path silently produces tangled geometry. Before emitting
 * any strip, {@link assertPathNotTooTightForProfile} runs a conservative
 * detect-and-reject preflight: at each interior path vertex it compares the
 * local turning radius against the profile's max extent perpendicular to
 * the path. If the turning radius is smaller than that extent the inner
 * strips would overlap → THROW. Erring toward rejection is the safe failure
 * (a rejected valid-but-tight sweep is recoverable; a silent tangle is not).
 * Cleanup of self-intersecting sweeps is deferred (S2+).
 */

import { Matrix4, Quaternion, Vector3 } from '../math/linear';
import { invertMatrix4 } from '../math/PinnedThreeMath';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { reindexMovedVertices } from './ReindexMovedVertices';
import { closeBottomFromNullFaceLoop } from './CuboidBuilder';
import { topVerticesInProfileOrder } from './ExtrudeCorrespondence';
import { sampleHalfEdgeUniform } from './EdgeTessellation';
import { arcLength, arcLengthAtParameter } from '../math/ArcMath';
import { ellipseLength, ellipseTangentAt, pointOnEllipse } from '../math/EllipseMath';
import { ellipseMinRadiusOfCurvature, ellipseParameterAtLength } from '../math/EllipseMetric';
import { toleranceContext } from '../ToleranceContext';
import { TOLERANCES } from '../math/KernelTolerances';
import { scaleFor } from '../math/ScaleRelativeTolerance';
import { planExactSweep, profileBasisOf, sweepExact } from './SweepExact';
import { planTranslationSweep } from './SweepTranslation';
import { SweepRefusal, assertPathDoesNotFoldBack, curvedProfileRefusal, profileHasCurve } from './SweepRefusal';
export { assertSweptWallsDoNotFoldFlat } from './SweepRefusal';
import { recordSweep } from './RecordSweep';
import { computeProfileBasis, fixedUpFrame, type ProfileBasis } from './SweepFrame';
import { PATH_DIFF_STEP_FLOOR, PATH_DIFF_STEP_REL, PATH_STATION_COINCIDENT_REL } from '../math/tolerances/halfEdge';
// Registers the face builders `HalfEdgeMesh`'s facade calls (`CurvedSurfaceBuildersCore.ts`).
import './CurvedSurfaceBuilders';
import { isByValueSurfaceBorne } from './CurveCarrier';
import { bezierMinRadiusOfCurvature, bezierPathLength, bezierPathPointAt } from './SweepPathBezier';
import { isBezierKind } from './EdgeCurve';
import { sweepPastTightTurns } from './SweepTightTurn';

// The station frame and profile basis live in SweepFrame.ts so the exact
// sweep reads them without importing this module (plan 132 W1: no runtime
// import cycles).
export { computeProfileBasis, fixedUpFrame } from './SweepFrame';
export type { ProfileBasis } from './SweepFrame';

const WORLD_X = new Vector3(1, 0, 0);

/**
 * An orthonormal placement frame at a path station: an origin plus a
 * right/up/forward basis. `forward` is the path tangent; `right`/`up`
 * span the plane the profile is placed in. How `up` is chosen depends on
 * the {@link FrameMode}: `'fixed-up'` pins it to a world reference (world-Z,
 * or world-X near a vertical tangent); `'parallel-transport'` carries it
 * from the previous station by the minimal tangent-aligning rotation;
 * `'rotation-minimizing'` carries it by the Wang-2008 double reflection. The
 * triad is always right-handed (`right = up × forward`, re-orthonormalized).
 *
 * Exported so the S2 / S3 frame-mode regressions can assert the per-station
 * orientation (e.g. that parallel-transport / RMF accumulates zero roll about
 * the tangent) at the frame level, not only via the resulting mesh geometry.
 * @internal
 */
export interface Frame {
    origin: Vector3;
    right: Vector3;
    up: Vector3;
    forward: Vector3;
}

/**
 * Per-station frame-transport rule for {@link sweepProfileAlongPath}.
 *
 *  - `'fixed-up'` — ADR-029 S1 default. `up` stays the fixed world-Z
 *    reference (world-X near a vertical tangent); each station's frame is
 *    built independently. No twist on planar paths, but rolls the profile
 *    about the tangent on non-planar paths.
 *  - `'parallel-transport'` — ADR-029 S2 (Bishop 1975). The frame is
 *    transported station-to-station by the minimal **single rotation**
 *    aligning consecutive tangents, accumulating ZERO roll about the tangent —
 *    twist-free on arbitrary 3D paths (helices, space curves). Degenerates
 *    to `'fixed-up'` on a planar path with constant up.
 *  - `'rotation-minimizing'` — ADR-029 S3 (Wang et al. 2008). The reference
 *    direction is transported by the **double-reflection** RMF method — the
 *    provably most-accurate discrete rotation-minimizing frame (one curvature
 *    order more accurate than the S2 single-rotation step, O(h⁴) vs O(h²) per
 *    step). It also accumulates zero roll about the tangent, so on a planar
 *    path it agrees with both other modes; on a sharply-turning 3D path it
 *    produces a smoother frame (less per-step torsion / accumulated deviation
 *    from the exact RMF) than single-rotation parallel transport.
 *  - `'translation'` — the profile keeps its
 *    orientation and every point of it follows a copy of the path
 *    (`SweepTranslation.ts`). Always exact, along lines, arcs, ellipses and
 *    cubic Béziers: a straight profile edge sweeps a general cylinder
 *    (paper). The path must cross the profile's plane one way all along
 *    it, or the sweep is refused (`sweep.translation-path`); `segments` is
 *    not read.
 * @internal
 */
export type FrameMode = 'fixed-up' | 'parallel-transport' | 'rotation-minimizing' | 'translation';

/**
 * Options for {@link sweepProfileAlongPath}.
 *
 * @internal
 */
export interface SweepOptions {
    /**
     * Number of along-path subdivisions (stations = `segments + 1` for an
     * open path, `segments` for a closed path). ≥ 1. Defaults to one station
     * per path edge (min 1) — see {@link sweepProfileAlongPath}.
     */
    segments?: number;
    /**
     * Per-station frame-transport rule. Defaults to `'fixed-up'` (ADR-029
     * S1), so an options-free call is byte-identical to the S1 behavior.
     * `'parallel-transport'` is the S2 single-rotation Bishop transport;
     * `'rotation-minimizing'` is the S3 Wang-2008 double-reflection RMF.
     */
    frameMode?: FrameMode;
    /**
     * ADR-108 Layer 4: `'keep'` builds a sweep round a turn tighter than the
     * profile instead of refusing it, in pieces that cross nothing where it
     * can (`SweepTightTurn.ts`); else the caller checks the result exactly
     * (`SelfCrossing.ts`) and says where it crosses. Default `'refuse'`.
     */
    tightPath?: 'refuse' | 'keep';
}

/**
 * Arc length of a single path half-edge. Line edges use the chord length
 * (origin → dest); arc edges use the analytic arc length. Bezier / other
 * curve kinds are NOT supported as path edges: `sweepProfileAlongPath`
 * refuses them before it builds anything, so the chord fallback below
 * is never read for one of them through the public op.
 */
function halfEdgeArcLength(he: HalfEdge): number {
    if (he.curve.type === 'arc') return arcLength(he.curve);
    // ADR-107 slice 3 — an ellipse's length is an elliptic integral, by
    // quadrature.
    if (he.curve.type === 'ellipse') return ellipseLength(he.curve);
    const bezier = bezierPathLength(he);
    if (bezier !== null) return bezier;
    const origin = he.twin ? he.twin.vertex.position : he.vertex.position;
    return origin.distanceTo(he.vertex.position);
}

/**
 * Point + unit tangent at fractional parameter `t ∈ [0, 1]` along the
 * ORDERED `pathHalfEdges` chain, parameterized by cumulative arc length.
 *
 * The caller passes `pathHalfEdges` already ordered head-to-tail (each
 * edge's destination is the next edge's origin); this helper does NOT do
 * selection or ordering (that is PR2's tool-layer responsibility). It
 * builds a cumulative arc-length table over the chain, binary-searches for
 * the edge containing the target length `t · total`, evaluates the point
 * within that edge via {@link sampleHalfEdgeUniform}, and derives the
 * tangent from a short central difference in arc-length parameter (robust
 * for line + arc edges without needing a per-curve-kind tangent formula).
 *
 * @param pathHalfEdges - Ordered path chain (length ≥ 1).
 * @param t - Fractional arc-length parameter in `[0, 1]`.
 * @returns `{ point, tangent }` — `tangent` is a unit vector pointing in
 *          the direction of increasing `t`.
 * @internal
 */
export function pathArclengthAt(
    pathHalfEdges: HalfEdge[],
    t: number,
): { point: Vector3; tangent: Vector3 } {
    if (pathHalfEdges.length === 0) {
        throw new Error('pathArclengthAt: empty path chain.');
    }

    // Cumulative arc-length table: cum[i] = length up to the END of edge i.
    const lengths = pathHalfEdges.map(halfEdgeArcLength);
    const cum: number[] = [];
    let running = 0;
    for (const len of lengths) {
        running += len;
        cum.push(running);
    }
    const total = running;
    if (total < TOLERANCES.zeroVectorLength) {
        throw new Error('pathArclengthAt: degenerate path (total length ≈ 0).');
    }

    const clampedT = Math.max(0, Math.min(1, t));
    const targetLen = clampedT * total;

    // Binary-search for the first edge whose cumulative end-length ≥ target.
    let lo = 0;
    let hi = cum.length - 1;
    while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (cum[mid] < targetLen - TOLERANCES.zeroVectorLength) lo = mid + 1;
        else hi = mid;
    }
    const edgeIdx = lo;
    const he = pathHalfEdges[edgeIdx];
    const edgeStartLen = edgeIdx === 0 ? 0 : cum[edgeIdx - 1];
    const edgeLen = lengths[edgeIdx];

    // Local parameter within this edge, by arc length.
    const localLen = targetLen - edgeStartLen;
    const localT =
        edgeLen > TOLERANCES.zeroVectorLength
            ? Math.max(0, Math.min(1, localLen / edgeLen))
            : 0;

    const point = pointOnHalfEdgeByArcLength(he, localT);

    // Tangent via a short central difference in GLOBAL arc-length parameter,
    // so the tangent is continuous across edge joins (it samples the actual
    // neighboring geometry rather than a per-edge formula that would be
    // discontinuous at a corner). Step is a small fraction of total length.
    // NOTE: the step's scale and floor are a finite-difference STEP —
    // a numerical-method constant, not a kernel-decision *tolerance*, so they
    // are named outside the TOLERANCES table (as `RuledSurface`'s
    // central-difference `H` is); they gate no degeneracy verdict.
    const h = Math.max(total * PATH_DIFF_STEP_REL, PATH_DIFF_STEP_FLOOR);
    const before = pointAtGlobalLength(pathHalfEdges, cum, lengths, total, targetLen - h);
    const after = pointAtGlobalLength(pathHalfEdges, cum, lengths, total, targetLen + h);
    const tangent = after.clone().sub(before);
    if (tangent.lengthSq() < TOLERANCES.minWeight) {
        // Degenerate central difference (e.g. exactly at a cusp). Fall back
        // to the chord direction of the containing edge.
        const origin = he.twin ? he.twin.vertex.position : he.vertex.position;
        tangent.copy(he.vertex.position).sub(origin);
    }
    if (tangent.lengthSq() < TOLERANCES.minWeight) {
        throw new Error(
            `pathArclengthAt: cannot derive a tangent at t=${t} (edge ${edgeIdx}).`,
        );
    }
    tangent.normalize();

    return { point, tangent };
}

/**
 * Evaluate a half-edge at a local arc-length-fraction `localT ∈ [0, 1]`.
 * For a line edge this is a plain lerp; for an arc edge it converts the
 * arc-length fraction to the arc's parameter (uniform-speed for a circular
 * arc, so the conversion is the identity) and samples. Uses
 * {@link sampleHalfEdgeUniform} for direction-correct evaluation.
 */
function pointOnHalfEdgeByArcLength(he: HalfEdge, localT: number): Vector3 {
    // A line or an arc is uniform-speed: its length fraction is its parameter.
    if (localT <= 0) {
        const origin = he.twin ? he.twin.vertex.position : he.vertex.position;
        return origin.clone();
    }
    if (localT >= 1) return he.vertex.position.clone();

    // Per-arc arclength sanity: arcLengthAtParameter is linear in t for a
    // circular arc, so localT (an arclength fraction) maps to parameter
    // localT directly. We assert that mapping by checking the helper agrees
    // at the endpoints (defense against a non-circular arc kind slipping in).
    if (he.curve.type === 'arc') {
        const full = arcLength(he.curve);
        if (full > TOLERANCES.zeroVectorLength) {
            // arcLengthAtParameter(arc, localT) / full === localT for a
            // circular arc; this is the identity we rely on.
            const frac = arcLengthAtParameter(he.curve, localT) / full;
            // Sample at the arclength-consistent parameter.
            return sampleArcParameter(he, frac);
        }
    }

    // ADR-107 slice 3 — an ellipse is not uniform-speed in its parameter:
    // the length fraction is turned into the parameter by inverting the
    // length along the curve, and the point read on the curve itself.
    if (he.curve.type === 'ellipse') {
        const e = he.curve;
        const origin = he.twin ? he.twin.vertex.position : he.vertex.position;
        const p0 = pointOnEllipse(e, 0);
        const forward = p0.distanceToSquared(origin) <= p0.distanceToSquared(he.vertex.position);
        const total = ellipseLength(e);
        // Walked backward, a fraction f from the origin is 1 − f from t = 0.
        const t = ellipseParameterAtLength(e, (forward ? localT : 1 - localT) * total);
        return pointOnEllipse(e, t);
    }

    // A Bézier: its length inverted on a dense polyline (`SweepPathBezier.ts`).
    const bezier = bezierPathPointAt(he, localT);
    if (bezier) return bezier;
    // Line: a lerp between the snapped ends.
    const samples = sampleHalfEdgeUniform(he, 2);
    return samples[0].clone().lerp(samples[1], localT);
}

/**
 * Sample an arc half-edge at parameter `frac ∈ [0, 1]` (the arc's own
 * curve parameter, direction-corrected for the half-edge's traversal).
 * Built on {@link sampleHalfEdgeUniform} by requesting a fine uniform grid
 * and picking the bracketing lerp — keeps a single direction-resolution
 * code path rather than re-deriving the arc frame here.
 */
function sampleArcParameter(he: HalfEdge, frac: number): Vector3 {
    const N = 64;
    const grid = sampleHalfEdgeUniform(he, N + 1);
    const x = frac * N;
    const i = Math.min(N - 1, Math.floor(x));
    const localFrac = x - i;
    return grid[i].clone().lerp(grid[i + 1], localFrac);
}

/**
 * Point at a GLOBAL arc length along the path chain. Used by the central-
 * difference tangent estimate in {@link pathArclengthAt}. Clamps the length
 * to `[0, total]`.
 */
function pointAtGlobalLength(
    pathHalfEdges: HalfEdge[],
    cum: number[],
    lengths: number[],
    total: number,
    len: number,
): Vector3 {
    const L = Math.max(0, Math.min(total, len));
    let lo = 0;
    let hi = cum.length - 1;
    while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (cum[mid] < L - TOLERANCES.zeroVectorLength) lo = mid + 1;
        else hi = mid;
    }
    const he = pathHalfEdges[lo];
    const edgeStartLen = lo === 0 ? 0 : cum[lo - 1];
    const edgeLen = lengths[lo];
    const localT =
        edgeLen > TOLERANCES.zeroVectorLength ? (L - edgeStartLen) / edgeLen : 0;
    return pointOnHalfEdgeByArcLength(he, Math.max(0, Math.min(1, localT)));
}

/**
 * Re-orthonormalize an `(up, forward)` pair into a right-handed
 * {@link Frame}, given the station origin. `forward` is taken as the
 * authoritative axis (the path tangent), `up` is the proposed up direction;
 * `right = up × forward` then `up = forward × right` removes any residual
 * non-perpendicularity / drift, exactly as {@link fixedUpFrame}'s tail does.
 * Falls back to a world-axis cross only if `up` collapsed onto `forward`
 * (should not happen for a transported up, which stays ⟂ to the tangent).
 */
function frameFromUpForward(origin: Vector3, up: Vector3, forward: Vector3): Frame {
    const f = forward.clone().normalize();
    const right = new Vector3().crossVectors(up, f);
    if (right.lengthSq() < TOLERANCES.minWeight) {
        // Defensive: the proposed up is (near-)parallel to forward. Pick any
        // perpendicular so the triad stays well-formed.
        right.crossVectors(WORLD_X, f);
        if (right.lengthSq() < TOLERANCES.minWeight) right.crossVectors(new Vector3(0, 1, 0), f);
    }
    right.normalize();
    const u = new Vector3().crossVectors(f, right).normalize();
    return { origin: origin.clone(), right, up: u, forward: f };
}

/**
 * Build a **parallel-transport (rotation-minimizing / Bishop) frame** for
 * EVERY station in one pass (ADR-029 Phase S2, Bishop 1975).
 *
 * The frame at station `i+1` is station `i`'s frame rotated by the MINIMAL
 * rotation `R_i` that carries `tangent_i` onto `tangent_{i+1}` — the discrete
 * double-reflection rotation-minimizing step. `R_i`'s axis is
 * `tangent_i × tangent_{i+1}` (the plane those two tangents span) and its
 * angle is the angle between them, so `R_i` introduces NO rotation about
 * either tangent. Applying it to the up-vector transports `up` with zero
 * accumulated roll about the tangent — the defining property of the Bishop
 * frame, and why the profile no longer twists on a non-planar path.
 *
 * **Seed (station 0):** the initial frame reuses {@link fixedUpFrame} (its
 * degenerate-up handling picks world-Z, or world-X at a vertical tangent) —
 * the seed only, so the FIRST station matches `'fixed-up'` exactly; all
 * subsequent stations are transported, not re-pinned to world-Z.
 *
 * **Degenerate "tangent unchanged" step:** when consecutive tangents are
 * (near-)parallel — `sin θ = |t_i × t_{i+1}| < {@link TOLERANCES.tangentParallelism}`
 * — the minimal rotation is the IDENTITY, so `up` is carried over unchanged
 * (no spurious roll injected from a near-zero rotation axis). This is the
 * case for every interior station of a STRAIGHT or single-segment path, which
 * is precisely why parallel-transport coincides with fixed-up there. After
 * each step the transported `up` is re-orthonormalized against the exact
 * station tangent via {@link frameFromUpForward} to shed FP drift.
 *
 * @param origins - Per-station origins (the path-station points).
 * @param tangents - Per-station unit tangents (same length as `origins`).
 * @returns One {@link Frame} per station.
 * @internal
 */
export function parallelTransportFrames(origins: Vector3[], tangents: Vector3[]): Frame[] {
    if (origins.length !== tangents.length) {
        throw new Error(
            'parallelTransportFrames: origins / tangents length mismatch ' +
            `(${origins.length} vs ${tangents.length}).`,
        );
    }
    const frames: Frame[] = [];
    if (origins.length === 0) return frames;

    // Seed station 0 from the first tangent + a sensible world up (reuses the
    // fixed-up degenerate-up handling for the SEED only).
    let prev = fixedUpFrame(origins[0], tangents[0]);
    frames.push(prev);

    const rotationAxis = new Vector3();
    const quat = new Quaternion();
    for (let i = 1; i < origins.length; i++) {
        const tPrev = frames[i - 1].forward; // already-normalized station tangent
        const tNext = tangents[i].clone().normalize();

        // Minimal rotation carrying tPrev → tNext. The axis is tPrev × tNext
        // (perpendicular to BOTH tangents, so no roll about either) and the
        // angle is the angle between them. |axis| = sin θ.
        rotationAxis.crossVectors(tPrev, tNext);
        const sinTheta = rotationAxis.length();

        let transportedUp: Vector3;
        if (sinTheta < TOLERANCES.tangentParallelism) {
            // Tangent effectively unchanged (a straight/colinear step, or an
            // exact reversal — see below): identity rotation, carry up over.
            // For the antiparallel edge case (tNext ≈ −tPrev) the rotation is
            // genuinely ambiguous (any axis ⟂ tPrev by π); a 180° turn is far
            // outside the path-too-tight guard's reach, so the carry-over is a
            // safe, twist-free choice here.
            transportedUp = frames[i - 1].up.clone();
        } else {
            rotationAxis.divideScalar(sinTheta); // normalize the rotation axis
            const cosTheta = Math.max(-1, Math.min(1, tPrev.dot(tNext)));
            const theta = Math.atan2(sinTheta, cosTheta);
            quat.setFromAxisAngle(rotationAxis, theta);
            transportedUp = frames[i - 1].up.clone().applyQuaternion(quat);
        }

        prev = frameFromUpForward(origins[i], transportedUp, tNext);
        frames.push(prev);
    }
    return frames;
}

/**
 * Two path stations closer than this fraction of the path's extent are
 * coincident in {@link rotationMinimizingFrames} (ADR-083 D2).
 */
const STATION_COINCIDENT_REL = PATH_STATION_COINCIDENT_REL;

/**
 * Build a **rotation-minimizing frame (RMF)** for EVERY station in one pass
 * via the Wang et al. 2008 **double-reflection** method (ADR-029 Phase S3).
 *
 * ## Why a third option distinct from S2's parallel-transport
 *
 * S2's {@link parallelTransportFrames} transports `up` by a SINGLE rotation
 * per step (the minimal quaternion carrying `tangent_i → tangent_{i+1}`).
 * That is a valid discrete rotation-minimizing step, but its accuracy is only
 * `O(h²)` per step relative to the exact (continuous) RMF. Wang, Jüttler,
 * Zheng & Liu (2008, *ACM TOG* 27(1), "Computation of Rotation Minimizing
 * Frames") prove that transporting the reference direction by TWO reflections
 * — first across the bisecting plane of the SEGMENT, then across the bisecting
 * plane of the TANGENTS — is `O(h⁴)` accurate and is the most accurate known
 * closed-form discrete RMF, while costing only a handful of dot products (no
 * quaternion, no trig, no curvature/torsion estimate). On a sharply-turning
 * 3D path the double-reflection frame deviates LESS from the true RMF than the
 * single-rotation frame, so the swept surface shows less residual torsion.
 *
 * ## The double-reflection step (one reference vector `r` carried along)
 *
 * We transport a reference direction `r_i ⟂ t_i` (seeded from station 0's
 * fixed-up `up`). Given `(x_i, t_i, r_i)` and the next `(x_{i+1}, t_{i+1})`:
 *
 *  1. **Reflect across the segment's bisecting plane.** `v1 = x_{i+1} − x_i`,
 *     `c1 = v1·v1`. The reflection across the plane ⟂ `v1` maps
 *     `r_i → r_i − (2/c1)(v1·r_i)·v1` and `t_i → t_i − (2/c1)(v1·t_i)·v1`,
 *     yielding the half-transported `(t_L, r_L)`.
 *  2. **Reflect across the tangents' bisecting plane.** `v2 = t_{i+1} − t_L`,
 *     `c2 = v2·v2`. Reflecting `r_L` across the plane ⟂ `v2` gives
 *     `r_{i+1} = r_L − (2/c2)(v2·r_L)·v2`, which is ⟂ `t_{i+1}` by
 *     construction.
 *
 * The composition of the two reflections is the rotation that carries `t_i`
 * exactly onto `t_{i+1}` AND minimizes the rotation of `r` about the tangent —
 * the defining RMF property — to fourth order.
 *
 * **Degenerate "no advance / no turn" steps** are handled by a floor on
 * each squared reflection denominator ({@link TOLERANCES.zeroVectorLength}
 * for the dimensionless `c2`, its scale-relative form for the squared
 * length `c1`, ADR-083): when `c1` or `c2` underflows
 * (coincident stations — already rejected upstream — or an unchanged tangent),
 * that reflection is the identity and `r` is carried over unchanged, so a
 * straight / single-segment path injects no spurious roll and the result
 * coincides with `'fixed-up'` (exactly as S2 does at a straight step).
 *
 * **Seed (station 0):** identical to {@link parallelTransportFrames} — the
 * first frame is {@link fixedUpFrame} (world-Z up, world-X at a vertical
 * tangent), so station 0 matches the other two modes byte-for-byte and the
 * planar-equivalence proof holds. Each transported `r` is re-orthonormalized
 * against the exact station tangent via {@link frameFromUpForward} to shed FP
 * drift (the double reflection keeps `r ⟂ t` analytically, but the cleanup is
 * free insurance and matches S2's discipline).
 *
 * @param origins - Per-station origins (the path-station points).
 * @param tangents - Per-station unit tangents (same length as `origins`).
 * @returns One {@link Frame} per station.
 * @internal
 */
export function rotationMinimizingFrames(origins: Vector3[], tangents: Vector3[]): Frame[] {
    if (origins.length !== tangents.length) {
        throw new Error(
            'rotationMinimizingFrames: origins / tangents length mismatch ' +
            `(${origins.length} vs ${tangents.length}).`,
        );
    }
    const frames: Frame[] = [];
    if (origins.length === 0) return frames;

    // Seed station 0 from the first tangent + a sensible world up (reuses the
    // fixed-up degenerate-up handling) — IDENTICAL seed to parallel-transport,
    // so station 0 matches all three modes exactly.
    let prev = fixedUpFrame(origins[0], tangents[0]);
    frames.push(prev);

    // `r` is the rotation-minimizing REFERENCE direction (⟂ the tangent). Seed
    // it from station 0's up; the double reflection carries it forward.
    const r = prev.up.clone();

    // Scratch vectors reused across the loop (no per-step allocation churn).
    const v1 = new Vector3();
    const v2 = new Vector3();
    const tL = new Vector3();
    const rL = new Vector3();
    // Coincident stations: `c1` is a squared length, so its floor is
    // `(STATION_COINCIDENT_REL · L)²`, `L` the path's extent — 1e-12 at
    // unit extent, as `zeroVectorLength` was (ADR-083 Wave 2). `c2` is the
    // squared difference of unit tangents (dimensionless) and keeps it.
    const stationFloor = STATION_COINCIDENT_REL * scaleFor(origins);
    const stationFloorSq = stationFloor * stationFloor;

    for (let i = 1; i < origins.length; i++) {
        const xPrev = frames[i - 1].origin;
        const xNext = origins[i];
        const tPrev = frames[i - 1].forward; // already-normalized station tangent
        const tNext = tangents[i].clone().normalize();

        // ── Reflection 1: across the bisecting plane of the segment v1 ──────
        v1.subVectors(xNext, xPrev);
        const c1 = v1.dot(v1);
        if (c1 < stationFloorSq) {
            // Coincident stations (rejected upstream as a zero-length segment,
            // but stay robust): no segment direction → identity reflection.
            rL.copy(r);
            tL.copy(tPrev);
        } else {
            const inv1 = 2 / c1;
            // r_L = r − (2/c1)(v1·r) v1
            rL.copy(r).addScaledVector(v1, -inv1 * v1.dot(r));
            // t_L = t_prev − (2/c1)(v1·t_prev) v1
            tL.copy(tPrev).addScaledVector(v1, -inv1 * v1.dot(tPrev));
        }

        // ── Reflection 2: across the bisecting plane of the tangents v2 ─────
        v2.subVectors(tNext, tL);
        const c2 = v2.dot(v2);
        if (c2 < TOLERANCES.zeroVectorLength) {
            // tL already aligned with tNext (a straight / no-turn step): the
            // second reflection is the identity, so r is simply rL.
            r.copy(rL);
        } else {
            const inv2 = 2 / c2;
            // r_{i+1} = r_L − (2/c2)(v2·r_L) v2
            r.copy(rL).addScaledVector(v2, -inv2 * v2.dot(rL));
        }

        // r is now the RMF reference at station i (⟂ tNext to fourth order).
        // Re-orthonormalize against the exact tangent to shed FP drift and
        // build the right-handed triad (same cleanup as parallel-transport).
        prev = frameFromUpForward(xNext, r, tNext);
        frames.push(prev);
        // Carry the CLEANED, exactly-perpendicular up forward as the next r so
        // drift cannot accumulate across many stations.
        r.copy(prev.up);
    }
    return frames;
}

/**
 * Place a profile point into a station frame: map its profile-local 2D
 * coordinates into the station's `(right, up)` plane, anchored at the
 * station origin.
 */
function placeProfilePoint(
    p: Vector3,
    basis: ProfileBasis,
    frame: Frame,
): Vector3 {
    const rel = p.clone().sub(basis.centroid);
    const a = rel.dot(basis.u);
    const b = rel.dot(basis.v);
    return frame.origin
        .clone()
        .addScaledVector(frame.right, a)
        .addScaledVector(frame.up, b);
}

/**
 * Conservative self-intersection preflight: reject an over-tight path.
 *
 * `validateMesh` is purely topological and green-lights a self-
 * intersecting-but-closed shell, so a path whose turning radius is smaller
 * than the profile's perpendicular extent (the inner strips overlap)
 * silently produces tangled geometry. This helper computes the profile's
 * max extent perpendicular to the path, then at every INTERIOR path vertex
 * estimates the local turning radius from the two adjacent edge directions
 * (`R = halfChord / tan(θ/2)` where `θ` is the turn angle). If `R` is
 * smaller than the profile extent it THROWS.
 *
 * Erring toward rejection is the safe failure: a rejected valid-but-tight
 * sweep is recoverable; a silent tangle is not. Cleanup of legitimately
 * self-intersecting sweeps is deferred (S2+).
 *
 * @param pathHalfEdges - Ordered path chain.
 * @param profileExtent - Max profile extent perpendicular to the path
 *        (the inscribed-strip overlap radius). Pass the value from
 *        {@link profilePerpendicularExtent}.
 * @throws If any interior corner's turning radius < `profileExtent`.
 * @internal
 */
export function assertPathNotTooTightForProfile(
    pathHalfEdges: HalfEdge[],
    profileExtent: number,
): void {
    if (profileExtent <= 0) return;

    // ADR-107 slice 3 — inside an ellipse path edge the path turns
    // tightest at the ends of the major axis (radius `b²/a`), a Bézier where
    // it bends most; a profile reaching further folds the strips there.
    for (let i = 0; i < pathHalfEdges.length; i++) {
        const c = pathHalfEdges[i].curve;
        const rho = c.type === 'ellipse' ? ellipseMinRadiusOfCurvature(c) : bezierMinRadiusOfCurvature(c);
        if (rho < profileExtent) {
            throw new Error(
                `sweepProfileAlongPath: path too tight for the profile along ` +
                `segment ${i} (the curve's smallest radius of curvature ` +
                `R=${rho.toFixed(4)} < profile extent E=${profileExtent.toFixed(4)}). ` +
                `The inner strips would self-intersect; bend the curve less ` +
                `or shrink the profile.`,
            );
        }
    }

    // Build the ordered vertex polyline of the path: origin of edge 0, then
    // the destination of each edge.
    const pts: Vector3[] = [];
    const first = pathHalfEdges[0];
    pts.push((first.twin ? first.twin.vertex.position : first.vertex.position).clone());
    for (const he of pathHalfEdges) pts.push(he.vertex.position.clone());

    // At each interior vertex i (1..n-1), estimate the turning radius from
    // the incoming + outgoing chord directions.
    for (let i = 1; i < pts.length - 1; i++) {
        const prev = pts[i - 1];
        const here = pts[i];
        const next = pts[i + 1];
        const dIn = here.clone().sub(prev);
        const dOut = next.clone().sub(here);
        const lenIn = dIn.length();
        const lenOut = dOut.length();
        if (
            lenIn < TOLERANCES.zeroVectorLength ||
            lenOut < TOLERANCES.zeroVectorLength
        )
            continue;
        dIn.normalize();
        dOut.normalize();
        // ADR-107 slice 3 — at an end of an ellipse the path leaves along
        // the curve's tangent, not its chord: a chain of ellipse pieces
        // joined smoothly does not turn there (its curvature is checked
        // above).
        const inEdge = pathHalfEdges[i - 1];
        const outEdge = pathHalfEdges[i];
        if (inEdge.curve.type === 'ellipse') dIn.copy(ellipseEndTangent(inEdge, true));
        if (outEdge.curve.type === 'ellipse') dOut.copy(ellipseEndTangent(outEdge, false));

        // Turn angle θ between consecutive tangents.
        const cosTheta = Math.max(-1, Math.min(1, dIn.dot(dOut)));
        const theta = Math.acos(cosTheta);
        // A straight join (θ ≈ 0) has infinite radius — never too tight.
        if (theta < TOLERANCES.tangentParallelism) continue;

        // Local turning radius approximated as the inscribed-circle radius of
        // the corner: R = halfChord / tan(θ/2), using the shorter adjacent
        // segment as the chord scale (the binding constraint). This is a
        // conservative under-estimate of the true fillet radius, so it errs
        // toward rejection — exactly the safe direction.
        const halfMinSeg = Math.min(lenIn, lenOut) / 2;
        const turningRadius = halfMinSeg / Math.tan(theta / 2);

        if (turningRadius < profileExtent) {
            throw new Error(
                `sweepProfileAlongPath: path too tight for the profile at ` +
                `segment ${i} (turning radius R=${turningRadius.toFixed(4)} < ` +
                `profile extent E=${profileExtent.toFixed(4)}). The inner ` +
                `strips would self-intersect; widen the corner or shrink the ` +
                `profile.`,
            );
        }
    }
}

/**
 * The unit tangent of an ellipse half-edge at its destination
 * (`atEnd`) or origin, in the direction the half-edge walks.
 */
function ellipseEndTangent(he: HalfEdge, atEnd: boolean): Vector3 {
    if (he.curve.type !== 'ellipse') throw new Error('ellipseEndTangent: not an ellipse');
    const e = he.curve;
    const origin = he.twin ? he.twin.vertex.position : he.vertex.position;
    const p0 = pointOnEllipse(e, 0);
    const forward = p0.distanceToSquared(origin) <= p0.distanceToSquared(he.vertex.position);
    // The curve's parameter at the walk's start / end.
    const t = forward === atEnd ? 1 : 0;
    const d = ellipseTangentAt(e, t);
    return forward ? d : d.negate();
}

/**
 * Reject a path with a **zero-length segment** (coincident consecutive
 * vertices) BEFORE any strip is emitted.
 *
 * Each path segment advances the swept profile to the next station; a
 * zero-advance segment places two stations at the same point, so the strip
 * ring joining them is a degenerate **zero-area** band (coincident top + bottom
 * rings). `validateMesh` is purely topological and would not flag the collapsed
 * geometry, so — exactly like {@link assertPathNotTooTightForProfile} — the
 * safe failure is to detect-and-reject up front rather than emit tangled output.
 *
 * Walks the ordered path polyline (origin of edge 0, then each edge's
 * destination) and throws if any consecutive pair is closer than the
 * kernel's squared zero-length floor.
 *
 * @param pathHalfEdges - Ordered path chain (head-to-tail).
 * @throws If any consecutive path-vertex pair is coincident (zero-length
 *         segment).
 * @internal
 */
export function assertPathHasNoZeroLengthSegments(
    pathHalfEdges: HalfEdge[],
): void {
    // Ordered vertex polyline of the path: origin of edge 0, then the
    // destination of each edge (same walk as assertPathNotTooTightForProfile).
    const pts: Vector3[] = [];
    const first = pathHalfEdges[0];
    pts.push((first.twin ? first.twin.vertex.position : first.vertex.position).clone());
    for (const he of pathHalfEdges) pts.push(he.vertex.position.clone());

    for (let i = 1; i < pts.length; i++) {
        if (
            pts[i].distanceToSquared(pts[i - 1]) <
            TOLERANCES.coincidentPathVertexLengthSq
        ) {
            throw new Error(
                `sweepProfileAlongPath: path segment ${i - 1} has zero length ` +
                `(coincident consecutive vertices). A zero-advance station ` +
                `would emit a degenerate zero-area strip; remove the duplicate ` +
                `path point before sweeping.`,
            );
        }
    }
}

/**
 * The profile's intrinsic **cross-section radius** — the max in-plane distance
 * from the profile centroid to any outer vertex, measured in the profile's own
 * `(u, v)` plane. This is INDEPENDENT of the path tangent: because the sweep
 * places the profile so its plane lands perpendicular to the path (the profile
 * NORMAL rides the path tangent), the profile's in-plane radius IS its reach
 * perpendicular to the path at every station. Measuring it intrinsically (drop
 * the profile-NORMAL component, keep the in-plane radius) makes the value
 * always ≥ the true per-corner inner reach — robustly conservative — whereas
 * projecting against a single path tangent could collapse for a flat profile
 * whose wide axis happens to align with that tangent (the old bug: a flat board
 * swept around a corner self-intersected because its width projected to ≈ 0).
 *
 * Takes the profile's already-computed authoring basis (the same `(centroid,
 * u, v)` from {@link computeProfileBasis}), so `rel·u` and `rel·v` are the
 * profile-local 2D coordinates and `sqrt((rel·u)² + (rel·v)²)` is the in-plane
 * radius.
 *
 * (A conservative scalar; the true per-corner extent would project against each
 * corner's bisector, deferred to S2+.)
 * @internal
 */
export function profilePerpendicularExtent(
    profileVerts: Vertex[],
    basis: ProfileBasis,
): number {
    let maxExtent = 0;
    for (const vtx of profileVerts) {
        const rel = vtx.position.clone().sub(basis.centroid);
        const a = rel.dot(basis.u);
        const b = rel.dot(basis.v);
        maxExtent = Math.max(maxExtent, Math.hypot(a, b)); // eslint-disable-line no-restricted-syntax -- file at its size entry; hypot2/hypot3 once it is split
    }
    return maxExtent;
}

/**
 * ADR-029 Phase S1 + S2 + S3 — sweep a profile face along an ordered path
 * chain, placing the profile at `segments + 1` arclength-spaced stations with
 * the selected {@link FrameMode} (default `'fixed-up'`; `'parallel-transport'`
 * = S2 single-rotation Bishop, `'rotation-minimizing'` = S3 Wang-2008
 * double-reflection RMF), joining consecutive placements with ruled-quad
 * strips.
 *
 * Mirrors {@link revolveProfileFaceted}: each station is an `extrudeFace`
 * strip ring whose migrated top is repositioned to the placed profile. For
 * a CLOSED path (first ≈ last station within tolerance) the rings weld into
 * a torus-class solid (no caps); for an OPEN path the start gets a cap
 * (`closeBottomFromNullFaceLoop`) and the final placed profile is the end
 * cap. An OPEN PROFILE (a face is always closed, so "open profile" here
 * means the caller passes a profile face that is itself an open ruled patch)
 * is out of scope — the profile must be a closed face.
 *
 * The {@link FrameMode} changes ONLY the per-station orientation — the
 * topology-construction path (strip rings, weld, caps, every guard) is
 * identical across modes.
 *
 * @param mesh - Host mesh. Mutated in place on success.
 * @param profileFace - The profile face. No inner loops; line edges only.
 *        Its outer-loop walk order defines per-station vertex correspondence.
 * @param pathHalfEdges - The ORDERED path chain (head-to-tail; each edge's
 *        destination is the next edge's origin). The caller owns selection /
 *        ordering (PR2's tool layer); this op does not reorder.
 * @param options - Either a bare `segments` number (back-compat with S1) or a
 *        {@link SweepOptions} object: `{ segments?, frameMode? }`. `segments`
 *        is the number of along-path subdivisions, ≥ 1 (the minimal sweep is a
 *        single strip = a plain extrude); defaults to a per-edge count (one
 *        station per path edge, min 1). `frameMode` defaults to `'fixed-up'`,
 *        so an options-free / bare-number call is byte-identical to S1.
 * @returns `{ finalCap, startCap, sideFaces }`:
 *           - `finalCap` — the face at the path end (the migrated profile)
 *             for an OPEN path; `null` for a CLOSED-path weld.
 *           - `startCap` — the freshly-authored face at the path start for
 *             an OPEN path; `null` for a CLOSED-path weld.
 *           - `sideFaces` — the ruled-quad strip side faces (M × segments;
 *             includes the M welded seam faces for a closed path).
 * @throws On precondition violations (empty/degenerate path, zero-length
 *         path segment, < 1 segment, inner-loop profile, < 3 profile
 *         corners, path-too-tight self-intersection); a typed
 *         `SweepRefusal` (`SweepRefusal.ts`).
 * @internal
 */
export function sweepProfileAlongPath(
    mesh: HalfEdgeMesh,
    profileFace: Face,
    pathHalfEdges: HalfEdge[],
    options?: number | SweepOptions,
): { finalCap: Face | null; startCap: Face | null; sideFaces: Face[] } {
    // A bare number is the S1 `segments` positional; an object the S2
    // { segments?, frameMode?, tightPath? } form. frameMode defaults to 'fixed-up'.
    const segments = typeof options === 'number' ? options : options?.segments;
    const askedFrame = typeof options === 'object' ? options.frameMode : undefined;
    const frameMode: FrameMode = askedFrame ?? 'fixed-up';

    // ── Preconditions (mirror Revolve / Loft) ───────────────────────────
    if (pathHalfEdges.length === 0) {
        throw new Error('sweepProfileAlongPath: path chain is empty.');
    }
    // ADR-106 — a path edge is followed as a line or an arc; the curve
    // two surfaces share would be followed along its chord.
    if (pathHalfEdges.some((he) => isByValueSurfaceBorne(he.curve))) {
        throw new Error('sweepProfileAlongPath: a path edge that is the intersection of two surfaces is not supported.');
    }
    // A zero-length segment would emit a zero-area strip ring the topological
    // validator does not flag: refused before any mutation, as a fold back is.
    assertPathHasNoZeroLengthSegments(pathHalfEdges);
    assertPathDoesNotFoldBack(pathHalfEdges);
    // ADR-108 Layer 4 — past an arc turn tighter than the profile: in pieces, each tight turn a revolve.
    const pieces = typeof options === 'object' && options.tightPath === 'keep' && segments === undefined && frameMode !== 'translation' ? sweepPastTightTurns(mesh, profileFace, pathHalfEdges) : null;
    if (pieces) return pieces;
    if (profileFace.innerLoops.length > 0) {
        throw new Error(
            'sweepProfileAlongPath: profile face has ' +
            `${profileFace.innerLoops.length} inner loops; S1 does not handle ` +
            'inscribed-hole (hollow) profiles. Deferred to S2+.',
        );
    }
    // A translation sweep is exact
    // along any path it can follow, or refused.
    if (frameMode === 'translation') {
        const plan = planTranslationSweep(mesh, profileFace, pathHalfEdges, profileBasisOf(mesh, profileFace));
        if (!plan) {
            throw new SweepRefusal(
                'sweep.translation-path',
                'A sweep that keeps the profile\'s orientation needs a path of lines, arcs, ellipses or cubic Béziers that ' +
                'crosses the profile\'s plane one way all along it; this path runs along the profile or turns back through it.',
            );
        }
        return sweepExact(mesh, profileFace, plan);
    }
    // A path of lines and circular arcs whose frame
    // the pieces carry exactly (a curved profile, or a path with an arc)
    // is swept exact (`SweepExact.ts`): ruled strips along lines, revolve
    // pieces along arcs, miters at corners. An explicit station count asks
    // for the faceted sweep.
    if (segments === undefined) {
        // A fixed-up frame cannot follow an ellipse or Bézier, or carry a
        // corner, that leaves the ground plane, and the faceted sweep
        // follows no Bézier and takes no curved profile: with no frame asked
        // for, such a sweep takes the rotation-minimizing frame instead.
        // A polygon along a polyline is the same: the faceted sweep places
        // the profile by arc length, not at the corners, so a strip cuts
        // each corner, and off the ground plane the fixed-up frame rolls
        // the profile from one station to the next and the strips twist
        // (no longer paper). Carried by the least turn at each corner
        // instead, every strip is a translate, a flat wall, and each
        // corner a miter (`planPathStations`). A corner too tight for the
        // profile to miter without crossing its walls stays faceted.
        const plan = planExactSweep(mesh, profileFace, pathHalfEdges, frameMode)
            ?? (askedFrame === undefined && (pathHalfEdges.some((h) => h.curve.type !== 'line' && h.curve.type !== 'arc') || profileHasCurve(mesh, profileFace))
                ? planExactSweep(mesh, profileFace, pathHalfEdges, 'rotation-minimizing')
                : null)
            ?? (askedFrame === undefined && pathHalfEdges.every((h) => h.curve.type === 'line')
                ? planExactSweep(mesh, profileFace, pathHalfEdges, 'rotation-minimizing', { polygonOnPolyline: true })
                : null);
        if (plan) {
            const tight = (typeof options === 'object' ? options.tightPath : undefined) ?? 'refuse';
            if (tight === 'refuse') {
                assertPathNotTooTightForProfile(pathHalfEdges, profilePerpendicularExtent(mesh.getFaceVertices(profileFace), plan.basis));
            }
            return sweepExact(mesh, profileFace, plan);
        }
    }
    // The faceted sweep follows a path edge as a line, an arc, an ellipse,
    // or under an explicit station count a Bézier, by length. Any other
    // curve (a Bézier the exact plan did not take, unasked) is refused
    // before any mesh mutation.
    for (const he of pathHalfEdges) {
        if (he.curve.type !== 'line' && he.curve.type !== 'arc' && he.curve.type !== 'ellipse' && !(segments !== undefined && isBezierKind(he.curve))) {
            throw new Error(
                `sweepProfileAlongPath: a '${he.curve.type}' path edge is not supported here ` +
                '(a Bézier on a path is followed exactly where its frame can be carried, or at an explicit station count).',
            );
        }
    }
    for (const he of mesh.getFaceHalfEdges(profileFace, 'outer')) {
        // extrudeFace's top-loop curve clones are not re-derived per station.
        if (he.curve.type !== 'line') throw curvedProfileRefusal(segments !== undefined);
    }

    const outerVerts = mesh.getFaceVertices(profileFace);
    if (outerVerts.length < 3) {
        throw new Error(
            `sweepProfileAlongPath: profile has only ${outerVerts.length} ` +
            'corners; need at least 3 for a non-degenerate sweep.',
        );
    }
    const M = outerVerts.length;

    // Default station count: one per path edge (min 1). A single straight
    // path edge with the default → one strip = a plain extrude.
    const N = segments && segments > 0 ? Math.floor(segments) : Math.max(1, pathHalfEdges.length);
    if (N < 1) {
        throw new Error(`sweepProfileAlongPath: need at least 1 segment, got ${N}.`);
    }

    if (!profileFace.outerLoop) {
        throw new Error('sweepProfileAlongPath: profile has no outerLoop.');
    }
    const baseOuterTwin = profileFace.outerLoop.twin;
    if (!baseOuterTwin) {
        throw new Error('sweepProfileAlongPath: profile outer-loop has no twin.');
    }

    // ── Closed-path detection ────────────────────────────────────────────
    const start = pathHalfEdges[0];
    const pathStartPt = (start.twin ? start.twin.vertex.position : start.vertex.position).clone();
    const pathEndPt = pathHalfEdges[pathHalfEdges.length - 1].vertex.position.clone();
    const closedPath = pathStartPt.distanceTo(pathEndPt) <= toleranceContext.linear;

    // ── Profile authoring basis (frozen before we move anything) ─────────
    const basis = computeProfileBasis(mesh, outerVerts);
    const initialProfilePositions = outerVerts.map((vtx) => vtx.position.clone());

    // ── Self-intersection preflight (BEFORE any strip is emitted) ────────
    // The guard extent is the profile's intrinsic cross-section radius (in its
    // own (u, v) plane), NOT a projection against the path tangent — that's
    // robustly conservative regardless of how the profile is oriented to the
    // path (a flat board no longer collapses to ≈ 0 when its wide axis aligns
    // with the first tangent).
    const profileExtent = profilePerpendicularExtent(outerVerts, basis);
    const tightPath = (typeof options === 'object' ? options.tightPath : undefined) ?? 'refuse';
    if (tightPath === 'refuse') assertPathNotTooTightForProfile(pathHalfEdges, profileExtent);

    // Station frames: station i sits at fractional arclength i/N along the
    // path. For a closed path the last station coincides with station 0, so
    // we build N stations (0..N−1) and let the weld supply the wrap band;
    // for an open path we build N+1 stations (0..N) — station N is the end
    // cap.
    const stationCount = closedPath ? N : N + 1;

    // Sample every station's point + tangent first (shared by both frame
    // modes; the geometry of WHERE the profile sits is mode-independent —
    // only the per-station ORIENTATION differs).
    const stationPoints: Vector3[] = [];
    const stationTangents: Vector3[] = [];
    for (let i = 0; i < stationCount; i++) {
        const t = i / N;
        const { point, tangent } = pathArclengthAt(pathHalfEdges, t);
        stationPoints.push(point);
        stationTangents.push(tangent);
    }

    // Per-station ORIENTATION by frame mode. 'fixed-up' (the S1 default) builds
    // each frame independently from its own (point, tangent), so this branch is
    // behaviorally identical to S1. 'parallel-transport' (ADR-029 S2, Bishop)
    // carries the up-vector by a single tangent-aligning rotation;
    // 'rotation-minimizing' (ADR-029 S3, Wang 2008) carries it by the
    // double-reflection RMF — a smoother, higher-order rotation-minimizing
    // transport. All three accumulate zero roll about the tangent and coincide
    // on a planar path; the transports differ only on non-planar paths.
    let frames: Frame[];
    if (frameMode === 'parallel-transport') {
        frames = parallelTransportFrames(stationPoints, stationTangents);
    } else if (frameMode === 'rotation-minimizing') {
        frames = rotationMinimizingFrames(stationPoints, stationTangents);
    } else {
        frames = stationPoints.map((point, i) => fixedUpFrame(point, stationTangents[i]));
    }

    // ── Relocate the ORIGINAL profile to station 0 (mirror of Revolve's
    // "the angle-0 profile stays put" — here station 0 is a placement, so we
    // move the authored profile onto it first, then iterate). ─────────────
    for (let j = 0; j < M; j++) {
        outerVerts[j].position.copy(
            placeProfilePoint(initialProfilePositions[j], basis, frames[0]),
        );
    }
    mesh.reindexFace(profileFace);
    reindexMovedVertices(mesh, new Set(outerVerts.map((v) => v.id)));

    const SEED = TOLERANCES.minExtrudeDistance;
    const allSideFaces: Face[] = [];
    let currentFace = profileFace;
    // The migrated profile vertices of the LAST extrude, in PROFILE order
    // (captured so the closed-path weld establishes seam correspondence by
    // identity, not by loop-walk index — mirrors the Revolve 2π bowtie fix).
    let lastTopVertices: Vertex[] = [];
    // The current cap's vertices in PROFILE order. `extrudeFace` returns
    // its top vertices in the order of the cap's own loop walk, which
    // starts one corner further on at every station (the new cap's loop
    // starts at its first top edge, whose destination is the SECOND top
    // vertex): placing `topVertices[j]` at profile corner `j` turned the
    // tube a corner further at each station (every quad twisted; found
    // 2026-10-15 measuring a sweep's volume against Pappus).
    let currentProfile: Vertex[] = outerVerts;
    // ADR-091 band 4 — each station's ring, in profile order, for the record.
    const rings: Vertex[][] = [outerVerts.slice()];

    const lastStation = closedPath ? N - 1 : N;
    for (let i = 1; i <= lastStation; i++) {
        const frame = frames[i];
        const targetPositions = initialProfilePositions.map((p) =>
            placeProfilePoint(p, basis, frame),
        );

        const beforeIds = new Set(mesh.faces.keys());
        const out: { topFace?: Face } = {};
        const sourceVerts = mesh.getFaceVertices(currentFace, 'outer');
        const rawTop = mesh.extrudeFace(currentFace, SEED, out);
        if (!out.topFace) {
            throw new Error(
                `sweepProfileAlongPath: extrudeFace failed at station ${i}.`,
            );
        }
        if (rawTop.length !== M) {
            throw new Error(
                `sweepProfileAlongPath: station ${i} extrudeFace returned ` +
                `${rawTop.length} top vertices but profile has ${M} ` +
                'corners. Topology drifted unexpectedly.',
            );
        }
        const topVertices = topVerticesInProfileOrder(currentProfile, sourceVerts, rawTop, 'sweepProfileAlongPath');

        for (let j = 0; j < M; j++) {
            topVertices[j].position.copy(targetPositions[j]);
        }
        // The moved vertices and their edges too, not only the faces.
        reindexMovedVertices(mesh, new Set(topVertices.map((v) => v.id)));
        lastTopVertices = topVertices;
        currentProfile = topVertices;
        rings.push(topVertices);

        for (const f of mesh.faces.values()) {
            if (!beforeIds.has(f.id) && f !== out.topFace) {
                allSideFaces.push(f);
                mesh.reindexFace(f);
            }
        }
        mesh.reindexFace(out.topFace);
        currentFace = out.topFace;
    }

    if (closedPath) {
        // ── Weld the final ring back to the start (station-0) ring, closing
        // the tube into a torus-class solid. No caps. Mirrors Revolve's 2π
        // branch, including the seam-correspondence-by-identity fix that
        // avoids the self-intersecting (bowtie) seam.
        const rawRingBInnerEdges = mesh.getFaceEdges(currentFace, 'outer');
        if (lastTopVertices.length !== M || rawRingBInnerEdges.length !== M) {
            throw new Error(
                'sweepProfileAlongPath: final ring drifted to ' +
                `${lastTopVertices.length} verts / ${rawRingBInnerEdges.length} ` +
                `edges (expected ${M}). Cannot weld the closed-path seam.`,
            );
        }

        const ringA = outerVerts;
        const ringB = lastTopVertices;

        // Free the final cap's boundary so its ring edges become free for the
        // weld to consume.
        for (const e of rawRingBInnerEdges) e.face = null;
        mesh.faces.delete(currentFace.id);
        mesh.spatialIndex.remove(currentFace.id);

        const freeDirected = (from: Vertex, to: Vertex, label: string): HalfEdge => {
            const he = mesh.findHalfEdge(from, to);
            if (!he) {
                throw new Error(
                    `sweepProfileAlongPath: closed-path seam ${label} edge not ` +
                    `found (${from.id.slice(0, 6)} → ${to.id.slice(0, 6)}); ` +
                    'cannot weld.',
                );
            }
            if (he.face !== null) {
                throw new Error(
                    `sweepProfileAlongPath: closed-path seam ${label} edge is ` +
                    'not free (face !== null); cannot weld.',
                );
            }
            return he;
        };

        const ringAFree: HalfEdge[] = [];
        const ringBFree: HalfEdge[] = [];
        for (let j = 0; j < M; j++) {
            const jn = (j + 1) % M;
            ringAFree.push(freeDirected(ringA[jn], ringA[j], `ringA[${j}]`));
            ringBFree.push(freeDirected(ringB[j], ringB[jn], `ringB[${j}]`));
        }

        const seamFaces = mesh.weldSeamRingsToTube(ringA, ringAFree, ringB, ringBFree);
        for (const f of seamFaces) allSideFaces.push(f);
        recordSweep(mesh, rings, frames.map((f) => placementOf(f, basis)));

        return { finalCap: null, startCap: null, sideFaces: allSideFaces };
    }

    // ── Open path: a null-face loop sits at the START profile placement.
    // Close it to author the start cap.
    closeBottomFromNullFaceLoop(mesh, baseOuterTwin);
    const startCap = baseOuterTwin.face;
    if (!startCap) {
        throw new Error(
            'sweepProfileAlongPath: closeBottomFromNullFaceLoop did not assign ' +
            'a face to the base outer twin. Topology corrupted.',
        );
    }

    recordSweep(mesh, rings, frames.map((f) => placementOf(f, basis)));
    return { finalCap: currentFace, startCap, sideFaces: allSideFaces };
}

/** The map {@link placeProfilePoint} applies at `frame`, as an affine matrix. */
function placementOf(frame: Frame, basis: ProfileBasis): Matrix4 {
    const n = basis.u.clone().cross(basis.v);
    const toProfile = invertMatrix4(new Matrix4().makeBasis(basis.u, basis.v, n).setPosition(basis.centroid));
    return new Matrix4()
        .makeBasis(frame.right, frame.up, frame.right.clone().cross(frame.up))
        .setPosition(frame.origin)
        .multiply(toProfile);
}
