/**
 * ADR-004 Phase 2 — Local grain propagation.
 *
 * Phase 1 (`FlipFaceGrain.ts`) lets the user flip a single
 * face's rail assignment. Phase 2 sweeps that change across the
 * adjacent region via BFS: starting from a seed face whose grain has
 * just been set, walk the mesh's quad-neighbor graph, flip every
 * adjacent ruled quad whose grain is within `maxMisalignmentRadians`
 * of being 90° off (so a flip rotates it into alignment with the
 * seed), and stop at faces whose grain is too ambiguous ("singularities").
 *
 * ## Ruling direction semantics
 *
 * A ruled quad's "ruling direction" is the line (not vector — line,
 * direction-agnostic) along which the ruling edges run. Concretely, we
 * take a unit vector from the midpoint of `railA` to the midpoint of
 * `railB`; flipping the sign (swap endpoints) gives the same line.
 *
 * Phase 1's flip **rotates this line by 90°** (swaps which opposite-
 * edge pair is rails vs. rulings). So when we compare F's grain to its
 * neighbor N's grain, the three outcomes are:
 *
 * - Parallel lines (absolute angle close to 0): already aligned → no flip.
 * - Perpendicular lines (absolute angle close to π/2): a 90° rotation
 *   aligns them → call `flipFaceGrain(mesh, {N})`.
 * - Otherwise (absolute angle roughly 45° with wobble): singularity —
 *   the grain assignment is ambiguous here, so we stop propagating and
 *   hand the face back to the caller for visual flagging.
 *
 * The `maxMisalignmentRadians` option is the half-width of both the
 * parallel and the perpendicular bins. At the default π/4 (45°) the
 * two bins just meet at 45° in line-angle space, so every neighbor is
 * either aligned, perpendicular-aligned, or singular. A smaller value
 * carves a larger singularity band out of the middle.
 *
 * ## BFS topology
 *
 * Two faces are neighbors if they share a half-edge (`he.twin.face`).
 * We only recurse through **ruled quads** — triangles, n-gons, and
 * planar-descriptor quads are collected in `skippedFaceIds` so callers
 * can report them, but we don't walk their neighbor sets.
 *
 * @see ADR-004
 * @see plan 004
 * @see packages/kernel/src/core/half-edge/FlipFaceGrain.ts (Phase 1)
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { isRuledSurface, type RuledFaceSurface } from './FaceSurface';
import { flipFaceGrain, railsCanBeRulings } from './FlipFaceGrain';
import { facesAroundEdge } from './RadialRingCore';
import { scaleFor } from '../math/ScaleRelativeTolerance';
import { RESOLUTION_REL } from '../math/tolerances/basis';
import { GRAIN_MIN_MISALIGNMENT } from '../math/tolerances/halfEdge';
import * as libm from '../math/fdlibm';

/** @internal */
export interface PropagateGrainOptions {
    /**
     * Half-width (radians) of the "parallel" and "perpendicular" bins
     * used to classify a neighbor's ruling direction relative to its
     * parent's. Beyond this, the neighbor is a singularity and
     * propagation stops.
     *
     * Default `Math.PI / 4` (45°): the parallel bin covers
     * `[0, π/4)`, the perpendicular bin covers `(π/4, π/2]`, and the
     * two meet at 45° in *line*-angle space (i.e. `acos(|dot|)`). A
     * smaller value leaves a singularity band in the middle.
     *
     * Must be in `(0, π/4]`. Values outside that range are clamped.
     */
    maxMisalignmentRadians?: number;
}

/** @internal */
export interface PropagateGrainResult {
    /**
     * Every ruled quad that ended up in the aligned region around the
     * seed, including the seed itself. Members either started aligned
     * (no flip) or were flipped into alignment by this call.
     */
    propagatedFaceIds: Set<string>;

    /**
     * Faces reached by the BFS whose grain was too ambiguous to
     * classify as either parallel or perpendicular. Not flipped. Not
     * recursed past. Exposed so the caller can render them as warning
     * markers (future UX — see ADR-004 Phase 3).
     */
    singularityFaceIds: Set<string>;

    /**
     * Faces reached by the BFS that weren't eligible for propagation
     * at all (triangles, n-gons, planar-descriptor quads). Not flipped,
     * not recursed past, but surfaced so callers can distinguish
     * "stopped because ambiguous" (singularity) from "stopped because
     * the face isn't a ruled quad" (skipped).
     */
    skippedFaceIds: Set<string>;

    /**
     * Subset of `propagatedFaceIds` that `propagateGrain` actively
     * flipped via `flipFaceGrain` (as opposed to finding already
     * aligned). `flippedFaceIds.size` is the minimum number of mesh
     * mutations this call produced — callers use this to decide
     * whether the result is worth wrapping in an undo command.
     */
    flippedFaceIds: Set<string>;
}

const DEFAULT_MAX_MISALIGNMENT = Math.PI / 4;

/**
 * BFS the ruled-quad neighborhood of `seedFaceId`, flipping grain
 * where a 90° rotation aligns a neighbor with its parent, and stopping
 * at singular/ineligible faces.
 *
 * Mutates the mesh in place (via `flipFaceGrain`). Returns which faces
 * ended up where so the caller can push a command and/or highlight
 * singularities.
 *
 * Behavior at the edges of the problem:
 *
 * - `seedFaceId` is missing, or refers to a non-ruled-quad face:
 *   returns an empty result (no propagated, no singularity, seed goes
 *   in `skippedFaceIds` if it resolves to a face but isn't eligible).
 *   The kernel op is total — callers don't need a try/catch.
 *
 * - The seed itself is always in `propagatedFaceIds` when eligible,
 *   and never in `flippedFaceIds` (the caller flipped it via Phase 1
 *   first; this call treats it as the "source of truth").
 *
 * - Non-ruled quads (triangles, n-gons, planar faces) adjacent to the
 *   region are not recursed past. The aligned region is, by
 *   construction, a connected sub-graph of ruled quads around the seed.
 * @internal
 */
export function propagateGrain(
    mesh: HalfEdgeMesh,
    seedFaceId: string,
    options?: PropagateGrainOptions,
): PropagateGrainResult {
    const propagatedFaceIds = new Set<string>();
    const singularityFaceIds = new Set<string>();
    const skippedFaceIds = new Set<string>();
    const flippedFaceIds = new Set<string>();

    const rawThresh = options?.maxMisalignmentRadians ?? DEFAULT_MAX_MISALIGNMENT;
    // Sanitize first: non-finite inputs (NaN, ±Infinity) would make
    // every `lineAngle < threshold` comparison fall through to the
    // singularity branch, which is an unhelpful failure mode. Fall
    // back to the default for non-finite input, then clamp.
    const sanitizedThresh = Number.isFinite(rawThresh) ? rawThresh : DEFAULT_MAX_MISALIGNMENT;
    // Clamp to (0, π/4]. Past π/4 the parallel and perpendicular bins
    // would overlap (one bin covers everything) and "singularity"
    // becomes meaningless; below 0 is nonsense.
    const threshold = Math.min(Math.max(sanitizedThresh, GRAIN_MIN_MISALIGNMENT), Math.PI / 4);

    const seedFace = mesh.faces.get(seedFaceId);
    if (!seedFace) {
        // Unknown face id: no-op (skippedFaceIds stays empty because
        // there's no face entity to report).
        return { propagatedFaceIds, singularityFaceIds, skippedFaceIds, flippedFaceIds };
    }

    if (!isEligibleRuledQuad(mesh, seedFace)) {
        // Seed exists but isn't a ruled quad: report it as skipped so
        // callers can surface a "not a ruled quad" message.
        skippedFaceIds.add(seedFaceId);
        return { propagatedFaceIds, singularityFaceIds, skippedFaceIds, flippedFaceIds };
    }

    // BFS queue seeded with the source face.
    //
    // Per-face classification states (review fix):
    // - `propagatedFaceIds` — accepted into the aligned region. Terminal;
    //   skip if already here (prevents infinite loops).
    // - `skippedFaceIds` — ineligible topology (triangle, n-gon, planar
    //   descriptor). Terminal; won't become ruled-quad on a later visit.
    // - `singularityFaceIds` — **tentative**. A neighbor classified as
    //   singular from one parent might still become propagated via a
    //   different parent whose ruling lands in the parallel/perpendicular
    //   bin. When that happens we upgrade by removing from this set.
    //
    // Order-independence: a face is propagated iff *any* incident parent
    // classifies it as parallel or flip-perpendicular; singular only if
    // *no* incident parent does. The `propagatedFaceIds.has(n.id)` +
    // `skippedFaceIds.has(n.id)` short-circuits below are the infinite-
    // loop guards. Re-examining a singular neighbor from a new parent
    // is cheap (a dot product) and necessary for deterministic results.
    propagatedFaceIds.add(seedFaceId);

    // Index-based queue walk — avoids the O(n) `shift()` cost on long
    // BFS frontiers (review fix).
    const queue: Face[] = [seedFace];
    let queueIndex = 0;
    while (queueIndex < queue.length) {
        const current = queue[queueIndex++]!;
        // `current` is always a ruled quad here: we only enqueue
        // faces after checking eligibility + classification.
        const currentSurface = current.surface;
        if (!isRuledSurface(currentSurface)) continue;

        const currentRuling = computeRulingDirection(mesh, current, currentSurface);
        if (!currentRuling) continue; // shouldn't happen on a ruled quad, but defensive

        for (const neighbor of iterateNeighborFaces(mesh, current)) {
            // Already-propagated and already-skipped neighbors are
            // terminal: skip outright. Singular neighbors are tentative
            // and fall through to re-classification below.
            if (propagatedFaceIds.has(neighbor.id)) continue;
            if (skippedFaceIds.has(neighbor.id)) continue;

            if (!isEligibleRuledQuad(mesh, neighbor)) {
                // Triangle, n-gon, or planar descriptor — don't flip, don't recurse.
                skippedFaceIds.add(neighbor.id);
                continue;
            }

            const neighborSurface = neighbor.surface;
            if (!isRuledSurface(neighborSurface)) {
                // Redundant with isEligibleRuledQuad, but narrows the type.
                skippedFaceIds.add(neighbor.id);
                continue;
            }

            const neighborRuling = computeRulingDirection(mesh, neighbor, neighborSurface);
            if (!neighborRuling) {
                // Ruled quad but rails are in a corrupt state — can't
                // determine the ruling direction. This is "eligible
                // topology, ambiguous geometry," which semantically
                // belongs with singularities (can't propagate through)
                // rather than with ineligible-topology skips (review fix).
                singularityFaceIds.add(neighbor.id);
                continue;
            }

            // Line-angle: treat the ruling as an unsigned direction.
            // `acos(|dot|)` lives in [0, π/2]. Parallel → 0, perpendicular → π/2.
            const cosAbs = Math.min(1, Math.abs(currentRuling.dot(neighborRuling)));
            const lineAngle = libm.acos(cosAbs);

            if (lineAngle < threshold) {
                // Parallel within tolerance — already aligned. Part of
                // the region; recurse through it. No flip.
                // Upgrade: if we'd previously tentatively flagged this
                // as singular from another parent, the parallel
                // classification wins.
                singularityFaceIds.delete(neighbor.id);
                propagatedFaceIds.add(neighbor.id);
                queue.push(neighbor);
            } else if (lineAngle > Math.PI / 2 - threshold) {
                // Perpendicular within tolerance — a 90° flip aligns it.
                const flipResult = flipFaceGrain(mesh, new Set([neighbor.id]));
                if (flipResult.flippedFaceCount === 1) {
                    // Upgrade out of singular set (see note above).
                    singularityFaceIds.delete(neighbor.id);
                    propagatedFaceIds.add(neighbor.id);
                    flippedFaceIds.add(neighbor.id);
                    queue.push(neighbor);
                } else {
                    // `flipFaceGrain` rejected the face (stale
                    // descriptor, rails not on outer loop, etc.).
                    // Tentatively singular — a different parent might
                    // still classify this face as parallel.
                    singularityFaceIds.add(neighbor.id);
                }
            } else {
                // Ambiguous from THIS parent. Tentatively singular;
                // a later parent with a different ruling may upgrade.
                singularityFaceIds.add(neighbor.id);
            }
        }
    }

    return { propagatedFaceIds, singularityFaceIds, skippedFaceIds, flippedFaceIds };
}

/**
 * Iterate every face that shares a boundary half-edge with `face`.
 * Yields at most one entry per neighbor face even when the two faces
 * share multiple half-edges (e.g. a quad with a ruled quad pocket).
 *
 * Only walks the outer loop — inner-loop neighbors are reachable by
 * other paths and the ruled-surface descriptor is defined on the outer
 * loop anyway.
 */
function* iterateNeighborFaces(mesh: HalfEdgeMesh, face: Face): Generator<Face> {
    const seen = new Set<string>();
    const edges = mesh.getFaceHalfEdges(face);
    for (const he of edges) {
        // Every face across the edge (ADR-110 phase 2: of every use).
        for (const across of facesAroundEdge(he)) {
            if (across === face) continue; // the face itself; or a slit, defensive
            if (seen.has(across.id)) continue;
            seen.add(across.id);
            yield across;
        }
    }
}

/**
 * Eligibility gate shared by the seed check and the per-neighbor
 * check: the face must have a ruled-surface descriptor, an outer loop
 * of exactly four half-edges, and straight rails. Mirrors `flipFaceGrain`'s per-face
 * eligibility test.
 */
function isEligibleRuledQuad(mesh: HalfEdgeMesh, face: Face): boolean {
    if (!isRuledSurface(face.surface)) return false;
    const edges = mesh.getFaceHalfEdges(face);
    return edges.length === 4 && railsCanBeRulings(face);
}

/**
 * World-space unit vector from the midpoint of `railA` to the midpoint
 * of `railB`, accounting for railB's u=1→0 orientation convention
 * (so index `N/2` on the reversed B sample lines up with index `N/2`
 * on A — same `u`, matching ruling).
 *
 * Returns `null` if the rails are degenerate or the midpoints coincide
 * (shouldn't happen on a valid ruled quad — defensive).
 */
function computeRulingDirection(
    _mesh: HalfEdgeMesh,
    face: Face,
    surface: RuledFaceSurface,
): Vector3 | null {
    const { railA, railB } = surface;
    if (railA.face !== face || railB.face !== face) return null;

    const aMid = halfEdgeMidpoint(railA);
    const bMid = halfEdgeMidpoint(railB);
    if (!aMid || !bMid) return null;

    // railA at its midpoint corresponds to u=0.5; railB at its
    // midpoint also corresponds to u=0.5 (railB walks u=1→0, but the
    // midpoint of the traversal is still u=0.5). So aMid→bMid is the
    // ruling at u=0.5 — a representative sample.
    const ruling = new Vector3().subVectors(bMid, aMid);
    const len = ruling.length();
    // ADR-083 D2: a collapsed ruling is relative to the rails' extent (the
    // old absolute 1e-9 at unit extent).
    const railScale = scaleFor([aMid, bMid, railA.vertex.position, railB.vertex.position]);
    if (len < RESOLUTION_REL * railScale || len === 0) return null;
    return ruling.divideScalar(len);
}

/**
 * Midpoint of a half-edge. Handles arc curves by averaging endpoints
 * for now — the ruling direction comparison is scale-invariant and
 * coarse (±45° default), so a chord midpoint is a fine proxy for a
 * true arc midpoint. Returns `null` for isolated half-edges with no
 * origin vertex (shouldn't exist on a face boundary).
 */
function halfEdgeMidpoint(he: HalfEdge): Vector3 | null {
    const origin = he.twin?.vertex?.position;
    const dest = he.vertex?.position;
    if (!origin || !dest) return null;
    return new Vector3().addVectors(origin, dest).multiplyScalar(0.5);
}
