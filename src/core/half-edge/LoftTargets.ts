/**
 * ADR-027 L1b / L2 / E4 — the Loft profile predicate and the target
 * building around `loftFaceToProfile` / `loftFaceThroughProfiles`: which
 * faces can be profiles, how the corners of two profiles pair up from
 * their anchors, and the Phase L2 resampling for unequal corner counts
 * (densify the source with `splitEdge`, or sample positions along the
 * target). Moved here from a host tool,
 * which re-exports the names other modules import; the Loft tool and the
 * core Loft verb (`src/core/verbs/loftVerb.ts`) both build their targets
 * here, so a loft built headlessly is the loft the gesture builds.
 * @internal
 */
import type { Vector3 } from '../math/linear';
import type { EdgeCurve } from './EdgeCurve';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { toleranceContext } from '../ToleranceContext';
import { ZERO_LENGTH_REL } from '../math/tolerances/halfEdge';

/**
 * Thrown by a Phase L2 correspondence builder when the two picked profiles
 * cannot be auto-corresponded without collapsing a side strip — e.g. two
 * source corners sampling onto the same target point (the `S > T` sampling
 * arm with a source feature finer than the target can resolve). Carries a
 * user-facing message the Loft commit surfaces verbatim, so the user sees
 * a specific, actionable rejection instead of the raw kernel "coincident
 * target positions" error. ADR-027 §L2.
 * @internal
 */
export class LoftCorrespondenceError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'LoftCorrespondenceError';
    }
}

/**
 * Why a face cannot be a Loft profile. `'inner-loops'` and
 * `'too-few-corners'` disqualify either end (a face with a curved edge
 * needs one corner: a disc); `'non-line-edge'` is an edge that cannot be a
 * loft rail (the curve two surfaces share, ADR-106).
 * @internal
 */
export type LoftProfileRejection = 'inner-loops' | 'non-line-edge' | 'too-few-corners';

/**
 * True if any outer-loop half-edge of `face` is a non-line curve.
 * @internal
 */
export function loftFaceHasCurvedEdge(mesh: HalfEdgeMesh, face: Face): boolean {
    for (const he of mesh.getFaceHalfEdges(face, 'outer')) {
        if (he.curve.type !== 'line') return true;
    }
    return false;
}

const LOFT_RAIL_CURVES: ReadonlySet<EdgeCurve['type']> = new Set<EdgeCurve['type']>([
    'line', 'arc', 'ellipse', 'bezier-cubic', 'rational-bezier-cubic', 'bezier-general', 'rational-bezier-general',
]);

/**
 * The one profile predicate both ends share: no
 * inner loops, every outer edge a curve a ruled side can take as its rail
 * (lines, arcs, ellipses, Béziers; not the curve two surfaces share), and
 * at least 3 corners, or 1 when an edge is curved (a disc).
 */
function loftProfileRejection(mesh: HalfEdgeMesh, face: Face): LoftProfileRejection | null {
    if (face.innerLoops.length > 0) return 'inner-loops';
    const edges = mesh.getFaceHalfEdges(face, 'outer');
    if (edges.some((he) => !LOFT_RAIL_CURVES.has(he.curve.type))) return 'non-line-edge';
    const curved = edges.some((he) => he.curve.type !== 'line');
    if (mesh.getFaceVertices(face).length < (curved ? 1 : 3)) return 'too-few-corners';
    return null;
}

/**
 * The SOURCE-profile predicate ({@link loftProfileRejection}). `null`
 * when the face qualifies. The first click, the selection resolver
 * ({@link resolveLoftOperands}) and the Loft verb share it.
 * @internal
 */
export function loftSourceRejection(mesh: HalfEdgeMesh, face: Face): LoftProfileRejection | null {
    return loftProfileRejection(mesh, face);
}

/**
 * The TARGET-profile predicate ({@link loftProfileRejection}). `null`
 * when the face qualifies.
 * @internal
 */
export function loftTargetRejection(mesh: HalfEdgeMesh, face: Face): LoftProfileRejection | null {
    return loftProfileRejection(mesh, face);
}

/**
 * The error a loft with a curved profile edge
 * gives where the profiles do not pair edge for edge (unequal counts,
 * a chain, guide rails): resampling would read the curve as its chord.
 * @internal
 */
export const LOFT_CURVED_UNPAIRED =
    'a profile with a curved edge lofts to one with the same number of edges, without guide rails; add or remove corners so the edges pair up.';

/**
 * What a list of profile faces resolves to for Loft (ADR-095 D3): N ≥ 2
 * profile faces → `complete` (source first, then the targets in order);
 * one → `partial` (pick the target); anything else → `none`, with the
 * reason the hint names.
 * @internal
 */
export type LoftResolution =
    | { kind: 'complete'; source: Face; targets: Face[] }
    | { kind: 'partial'; source: Face }
    | { kind: 'none'; reason: 'empty' | 'chain-unequal-counts' | 'chain-curved' | LoftProfileRejection };

/**
 * ADR-095 D2 — the pure Loft resolver: `(mesh, selection) → operands |
 * partial | none`. Reads only the FACE ids in the selection (edges and
 * vertices are ignored — a face selected together with its own boundary
 * edges, the double-click selection, resolves as the face), in insertion
 * order: the first selected face is the source (the kept bottom cap),
 * the rest are the targets, lofted through in that order. Each is
 * checked against the profile predicate ({@link loftSourceRejection} /
 * {@link loftTargetRejection}); a face that fails it makes the whole
 * selection unusable rather than being silently dropped, so the hint can
 * say why.
 *
 * **Two profiles** run the pairwise `loftFaceToProfile` with the Phase
 * L2 auto-correspondence (unequal corner counts are resampled). **Three
 * or more** run the ADR-027 L5 chain op `loftFaceThroughProfiles`, which
 * REQUIRES every profile to have the source's corner count (resampling is
 * pairwise today), so a chain with mixed counts resolves to
 * `'chain-unequal-counts'` rather than approximating.
 * @internal
 */
export function resolveLoftOperands(
    mesh: HalfEdgeMesh,
    selection: ReadonlySet<string>,
): LoftResolution {
    const faces: Face[] = [];
    for (const id of selection) {
        const face = mesh.faces.get(id);
        if (face) faces.push(face);
    }
    if (faces.length === 0) return { kind: 'none', reason: 'empty' };
    const sourceRejection = loftSourceRejection(mesh, faces[0]);
    if (sourceRejection) return { kind: 'none', reason: sourceRejection };
    if (faces.length === 1) return { kind: 'partial', source: faces[0] };
    const targets = faces.slice(1);
    for (const target of targets) {
        const targetRejection = loftTargetRejection(mesh, target);
        if (targetRejection) return { kind: 'none', reason: targetRejection };
    }
    if (targets.length > 1) {
        if (faces.some((f) => loftFaceHasCurvedEdge(mesh, f))) return { kind: 'none', reason: 'chain-curved' };
        const n = mesh.getFaceVertices(faces[0]).length;
        if (targets.some((t) => mesh.getFaceVertices(t).length !== n)) {
            return { kind: 'none', reason: 'chain-unequal-counts' };
        }
    }
    return { kind: 'complete', source: faces[0], targets };
}

/**
 * Target corners with the target's edge curves, both in the source loop's
 * order.
 * @internal
 */
export interface LoftTargets {
    positions: Vector3[];
    curves: (EdgeCurve | null)[];
}

/**
 * The target edge each source edge lofts to, in
 * the source loop's order: walk position `w` of each loop from its anchor
 * pairs (as {@link buildLoftTargetPositions} pairs the corners), so the
 * source edge leaving corner `w` meets the target edge leaving corner
 * `w`. Entry `i` is the curve of the target edge from the corner paired
 * with `sv[i]` to the one paired with `sv[i + 1]`.
 * @internal
 */
export function pairedLoftTargetCurves(
    mesh: HalfEdgeMesh,
    sv: ReadonlyArray<Vertex>,
    sa: number,
    targetFace: Face,
    tv: ReadonlyArray<Vertex>,
    ta: number,
): (EdgeCurve | null)[] {
    const leaving = (face: Face, v: Vertex): HalfEdge => {
        const h = mesh.getFaceHalfEdges(face, 'outer').find((x) => x.twin?.vertex === v);
        if (!h) throw new Error('Loft: a profile corner has no edge leaving it.');
        return h;
    };
    const n = sv.length;
    const curves: (EdgeCurve | null)[] = new Array(n);
    for (let w = 0; w < n; w++) curves[(sa + w) % n] = leaving(targetFace, tv[(ta + w) % n]).curve;
    return curves;
}

/**
 * Index of the outer-loop vertex nearest `point`. The clicked corner
 * anchors the arclength correspondence so the user controls rotational
 * alignment between the two profiles.
 * @internal
 */
export function nearestLoftCornerIndex(verts: ReadonlyArray<Vertex>, point: Vector3): number {
    let best = 0;
    let bestDist = Infinity;
    for (let i = 0; i < verts.length; i++) {
        const d = verts[i].position.distanceToSquared(point);
        if (d < bestDist) {
            bestDist = d;
            best = i;
        }
    }
    return best;
}

/**
 * The largest coordinate magnitude of a loop's points: the size its zero
 * sentinels are relative to (float noise in a length scales with it).
 */
function loopMagnitude(points: ReadonlyArray<Vector3>): number {
    let m = 0;
    for (const p of points) m = Math.max(m, Math.abs(p.x), Math.abs(p.y), Math.abs(p.z));
    return m;
}

/**
 * Cumulative-arclength fraction `[0, 1)` of each corner, walking the loop
 * in `verts` order **starting at `anchorIndex`**. Entry 0 is the anchor
 * itself (fraction 0). Returns `null` for a zero-perimeter (degenerate)
 * loop — the caller surfaces an error rather than dividing by zero.
 */
function arclengthFractions(
    verts: ReadonlyArray<Vertex>,
    anchorIndex: number,
): number[] | null {
    const n = verts.length;
    const ordered: Vector3[] = [];
    for (let k = 0; k < n; k++) {
        ordered.push(verts[(anchorIndex + k) % n].position);
    }
    // Segment lengths around the closed loop (last → first closes it).
    const cumulative: number[] = new Array(n).fill(0);
    let total = 0;
    for (let k = 1; k < n; k++) {
        total += ordered[k].distanceTo(ordered[k - 1]);
        cumulative[k] = total;
    }
    const closing = ordered[0].distanceTo(ordered[n - 1]);
    const perimeter = total + closing;
    if (perimeter <= ZERO_LENGTH_REL * loopMagnitude(ordered)) return null;
    return cumulative.map((c) => c / perimeter);
}

/**
 * Build the target-position array, in the SOURCE face's outer-loop
 * order, by an **order-preserving 1:1** corner pairing from each anchor.
 *
 * Both loops have the same corner count `n` and are walked from their
 * respective anchors; the loft pairs **walk-position `w` of the source
 * to walk-position `w` of the target**. Returns positions indexed to
 * match `sourceVerts` order so `loftFaceToProfile(mesh, sourceFace,
 * positions)` pairs them up directly.
 *
 * **Why identity-in-walk-order, not nearest-arclength-fraction.** The
 * user-chosen anchors fix the rotational alignment (corner-0 ↔
 * corner-0), and the pairing then advances monotonically around both
 * loops so no two ruling lines cross and **every target corner is used
 * exactly once**. The earlier nearest-fraction heuristic was not a
 * bijection: for a lopsided source upsampled to `n` corners (Phase L2
 * `S < T`), {@link distributeLoftInserts} clusters the inserts on the
 * long edge, so several source fractions fell nearest the *same* target
 * corner, collapsing a top-ring edge and tripping `loftFaceToProfile`'s
 * coincident-target guard. The identity pairing makes that collision
 * structurally impossible (ADR-027 §L2 correspondence; regression in
 * a host test).
 *
 * **Requires equal corner counts** — the `S == T` path, or `S < T` after
 * {@link upsampleLoftSourceFace}. The `S > T` mismatch routes through
 * {@link buildLoftTargetPositionsBySampling}.
 * @internal
 */
export function buildLoftTargetPositions(
    sourceVerts: ReadonlyArray<Vertex>,
    sourceAnchorIndex: number,
    targetVerts: ReadonlyArray<Vertex>,
    targetAnchorIndex: number,
): Vector3[] | null {
    const n = sourceVerts.length;
    if (targetVerts.length !== n) return null;
    // Reject a degenerate (zero-perimeter) loop on either side. The
    // fractions are not consulted for the matching (it is identity in walk
    // order), but a null is the loop-is-degenerate signal the caller
    // surfaces instead of authoring a collapsed shell. A one-corner loop
    // (a disc: its one edge is curved) has no corner perimeter to read.
    if (n > 1 && !arclengthFractions(sourceVerts, sourceAnchorIndex)) return null;
    if (n > 1 && !arclengthFractions(targetVerts, targetAnchorIndex)) return null;

    // Order-preserving 1:1 pairing: source walk-position `w` ↔ target
    // walk-position `w`. Bijective by construction.
    const result: Vector3[] = new Array(n);
    for (let w = 0; w < n; w++) {
        const srcLoopIndex = (sourceAnchorIndex + w) % n;
        const tgtLoopIndex = (targetAnchorIndex + w) % n;
        result[srcLoopIndex] = targetVerts[tgtLoopIndex].position.clone();
    }
    return result;
}

/**
 * Phase L2 (`S > T`) — build the target-position array by **sampling
 * positions** along the target loop, NOT by picking its corners.
 *
 * The target has fewer corners than the source, and it is consumed by
 * the loft anyway, so it is never split. For each of the `S` source
 * corners its arclength fraction from the source anchor reads off the
 * point at the matching fraction on the target perimeter (measured from
 * the target anchor), via {@link sampleLoftLoopAtFraction}. The result is
 * a length-`S` array in `sourceVerts` outer-loop order.
 *
 * **Adjacent-sample collision.** Sampling is not injective: when the
 * source carries a feature finer than the target can resolve, two
 * adjacent samples coincide within the linear tolerance, which would
 * collapse a top-ring edge. There is no valid distinct loft then, so it
 * is rejected here with a specific message ({@link LoftCorrespondenceError}).
 *
 * @returns positions in `sourceVerts` order, or `null` for a degenerate
 *          (zero-perimeter) loop.
 * @throws {LoftCorrespondenceError} if two adjacent source corners sample
 *          onto the same target point within the linear tolerance.
 * @internal
 */
export function buildLoftTargetPositionsBySampling(
    sourceVerts: ReadonlyArray<Vertex>,
    sourceAnchorIndex: number,
    targetVerts: ReadonlyArray<Vertex>,
    targetAnchorIndex: number,
): Vector3[] | null {
    const n = sourceVerts.length;
    const srcFrac = arclengthFractions(sourceVerts, sourceAnchorIndex);
    if (!srcFrac) return null;

    // Target loop in anchor-relative walk order (entry 0 = target anchor).
    const m = targetVerts.length;
    const targetOrdered: Vector3[] = [];
    for (let k = 0; k < m; k++) {
        targetOrdered.push(targetVerts[(targetAnchorIndex + k) % m].position);
    }

    const result: Vector3[] = new Array(n);
    for (let w = 0; w < n; w++) {
        const srcLoopIndex = (sourceAnchorIndex + w) % n;
        const sampled = sampleLoftLoopAtFraction(targetOrdered, srcFrac[w]);
        if (!sampled) return null;
        result[srcLoopIndex] = sampled;
    }
    if (result.some((p) => p === undefined)) return null;

    // Reject a sampling collision BEFORE the kernel sees it: exactly the
    // adjacent pairs the kernel's top-ring-edge guard tests, at the
    // canonical linear coincidence tolerance.
    const collision = findAdjacentCoincidence(result);
    if (collision !== null) {
        throw new LoftCorrespondenceError(
            'Loft: these profiles can\'t be auto-corresponded — the ' +
            'source has corners spaced too finely for the target to ' +
            'resolve (corners ' + collision + ' and ' +
            ((collision + 1) % n) + ' map to the same target point). ' +
            'Try profiles with closer corner counts, or coarsen the ' +
            'source near that corner.',
        );
    }
    return result;
}

/**
 * Index `i` of the first adjacent corner pair `(i, i+1)` (cyclic) in
 * `positions` coincident within the linear tolerance, or `null`.
 */
function findAdjacentCoincidence(positions: ReadonlyArray<Vector3>): number | null {
    const TOL = toleranceContext.linear;
    const n = positions.length;
    for (let i = 0; i < n; i++) {
        if (positions[i].distanceTo(positions[(i + 1) % n]) <= TOL) return i;
    }
    return null;
}

/**
 * Point on a closed loop's perimeter at arclength fraction `frac`
 * (`[0, 1)`), where the loop is given as ordered corner positions with
 * `ordered[0]` at fraction 0 (the anchor). Walks the cumulative
 * arclength and linearly interpolates within the containing segment.
 *
 * @returns the interpolated world position, or `null` for a
 *          zero-perimeter loop.
 * @internal
 */
export function sampleLoftLoopAtFraction(
    ordered: ReadonlyArray<Vector3>,
    frac: number,
): Vector3 | null {
    const m = ordered.length;
    if (m < 2) return null;
    const segLen: number[] = new Array(m);
    let perimeter = 0;
    for (let k = 0; k < m; k++) {
        const len = ordered[(k + 1) % m].distanceTo(ordered[k]);
        segLen[k] = len;
        perimeter += len;
    }
    const zero = ZERO_LENGTH_REL * loopMagnitude(ordered);
    if (perimeter <= zero) return null;
    // Normalize the fraction into [0, 1) so frac === 1 wraps to 0.
    const f = ((frac % 1) + 1) % 1;
    const targetDist = f * perimeter;
    let acc = 0;
    for (let k = 0; k < m; k++) {
        if (targetDist <= acc + segLen[k] || k === m - 1) {
            const within = segLen[k] > zero ? (targetDist - acc) / segLen[k] : 0;
            const a = ordered[k];
            const b = ordered[(k + 1) % m];
            return a.clone().lerp(b, Math.max(0, Math.min(1, within)));
        }
        acc += segLen[k];
    }
    // Unreachable (the `k === m - 1` branch above always returns).
    return ordered[0].clone();
}

/**
 * Phase L2 (`S < T`) — how many virtual vertices to insert on **each**
 * source outer-loop edge so that adding `extra = T − S` of them spaces
 * the upsampled loop as evenly as possible by arclength. Greedy
 * largest-gap subdivision (ties toward the lower edge index),
 * deterministic.
 *
 * **Tracked refinement (ADR-027 §L2).** This spaces the upsampled source
 * evenly *by source arclength*, which is collision-safe with the 1:1
 * correspondence but not arclength-faithful to an irregular target's
 * corner grid (a target-grid-aligned densification is deferred).
 *
 * @returns per-edge insert counts (same length / order as `edgeLengths`),
 *          summing to `extra`.
 * @internal
 */
export function distributeLoftInserts(edgeLengths: ReadonlyArray<number>, extra: number): number[] {
    const counts = new Array(edgeLengths.length).fill(0);
    for (let placed = 0; placed < extra; placed++) {
        let bestEdge = 0;
        let bestSub = -Infinity;
        for (let e = 0; e < edgeLengths.length; e++) {
            const sub = edgeLengths[e] / (counts[e] + 1);
            if (sub > bestSub) {
                bestSub = sub;
                bestEdge = e;
            }
        }
        counts[bestEdge]++;
    }
    return counts;
}

/**
 * Phase L2 (`S < T`) — densify `sourceFace`'s outer loop from its `S`
 * corners to exactly `targetCount` by inserting `T − S` vertices with
 * {@link HalfEdgeMesh.splitEdge}, spaced arclength-uniformly
 * ({@link distributeLoftInserts}).
 *
 * **Per-edge insertion order matters.** `splitEdge(edge, M)` rewrites
 * `edge` in place to span origin→M, so several points on one edge are
 * inserted **farthest from the origin first**: each split trims the far
 * end and the nearer points stay on the surviving handle.
 *
 * Inserts are collinear on a straight edge, so the face's shape is
 * unchanged. The caller runs this inside the loft's undo step.
 *
 * @returns `true` on success; `false` if the loop is degenerate (fewer
 *          than 3 corners or a zero-length edge).
 * @internal
 */
export function upsampleLoftSourceFace(
    mesh: HalfEdgeMesh,
    sourceFace: Face,
    targetCount: number,
): boolean {
    // Snapshot the outer-loop half-edges and their endpoints BEFORE any split.
    const edges = mesh.getFaceHalfEdges(sourceFace, 'outer');
    const S = edges.length;
    if (S < 3) return false;
    const extra = targetCount - S;
    if (extra <= 0) return true; // nothing to do (defensive; caller gates S < T)

    const origins: Vector3[] = [];
    const dests: Vector3[] = [];
    const lengths: number[] = [];
    for (const he of edges) {
        if (!he.twin) return false; // splitEdge requires a twin
        const origin = he.twin.vertex.position.clone();
        const dest = he.vertex.position.clone();
        const len = origin.distanceTo(dest);
        const mag = Math.max(
            Math.abs(origin.x), Math.abs(origin.y), Math.abs(origin.z),
            Math.abs(dest.x), Math.abs(dest.y), Math.abs(dest.z),
        );
        if (len <= ZERO_LENGTH_REL * mag) return false; // zero-length edge → degenerate loop
        origins.push(origin);
        dests.push(dest);
        lengths.push(len);
    }

    const perEdgeInserts = distributeLoftInserts(lengths, extra);

    for (let e = 0; e < S; e++) {
        const k = perEdgeInserts[e];
        if (k === 0) continue;
        const origin = origins[e];
        const dest = dests[e];
        // Interior parameters m/(k+1), farthest-first.
        for (let m = k; m >= 1; m--) {
            const t = m / (k + 1);
            const position = origin.clone().lerp(dest, t);
            mesh.splitEdge(edges[e], position);
        }
    }
    return true;
}
