/**
 * ADR-034 Phase 1 + 2 — non-manifold input sanitizer.
 *
 * The kernel was strict manifold;
 * since ADR-110 an edge may carry more than two faces, each pair of them a
 * use of the edge (see "ADR-110" below). What the sanitizer still refuses
 * is a vertex two shells share without an edge, and corrupt input.
 * The sanitizer returns a `SanitizerResult`: `{ ok: true }` to
 * proceed, or `{ ok: false, ... }` carrying a tagged reason that the
 * caller wraps in a {@link NonManifoldRejection} for typed throwing.
 *
 * ## Actual coverage (verified 2026-07-26)
 *
 * Two kernel entry points route through {@link checkManifoldInput}.
 * That is the whole list — the sanitizer is a *targeted* guard on
 * two authoring paths, NOT a mesh-wide admission gate:
 *
 *  1. `HalfEdgeMesh.makeFaceEdge` (wire-bridge path only — after the
 *     hole bridge, the `findCommonFace` / `splitFace` branch, and
 *     skipped entirely when `skipFaceDetection` is set) →
 *     `make-face-edge`.
 *  2. `HalfEdgeMesh.assertFilletEdgePair` → `fillet-edge-pair`.
 *
 * The `cuboid-base-polygon` arm (a shell whose every base
 * corner coincides with an existing vertex) was removed 2026-10-04 under
 * ADR-108 K9 row 4. The shell builders add fresh vertices, so a second
 * shell placed exactly on or in another is a second closed shell, and the
 * live compositor welds the two (ADR-090: the solids of a Context are
 * shown as their union). Its tag stays in {@link SanitizerTag} for log
 * scanning, as the retired tags do.
 *
 * Two clarifications against the pre-2026-07-26 wording of this
 * comment, which overstated the reach:
 *
 *  - **JSON import does NOT run through the sanitizer.** No module
 *    under `src/core/io/` references it; `fromJSON` reconstructs
 *    whatever topology the payload describes. Import-time manifold
 *    admission is unbuilt, not merely undocumented.
 *  - **The `generic-shell-attach` arm is never constructed.** It is
 *    reachable only by a caller that builds the candidate by hand;
 *    no such caller exists in `src/`. It is retained as the intended
 *    extension point for multi-shell attach admission, but nothing
 *    is guarded by it today.
 *
 * ## ADR-110 (phase 4, 2026-10-15): an edge may have more than two faces
 *
 * ADR-110 D8 amends ADR-034: an edge is one or more USES (twin pairs),
 * so a face closing along an edge that already has two faces takes a new
 * use of it, and two shells may share an edge. What that retired here:
 *
 *  - the `face-split-chord` arm (tag `manifold-edge`), which refused a
 *    chord whose ends shared a flat face only through a wire off it as
 *    "the closing side of a fin, a third face on a solid's edge". A fin's
 *    closing side no longer reaches it (since ADR-109 phase 4 the lines
 *    from a closed corner are detached wires and share no face), and the
 *    loop it closes is joined to the solid's edge as a new use
 *    (`SheetOnSharedEdge.ts`, `RadialEdgeOps.addEdgeUse`). The predicate
 *    stays ({@link chordLeavesFlatFace}): `makeFaceEdge` still refuses the
 *    chord it describes, which the wire path would thread into the face
 *    and corrupt, but as what it is (a line run off its face along a
 *    slit, `unspecified-non-manifold`), not as an edge with three faces;
 *  - the shared-edge branch of `generic-shell-attach`: a shared edge and
 *    its ends are allowed; a vertex shared with no edge is still refused.
 *
 * What stays: `manifold-vertex-fan` for a vertex shared without an edge
 * (ADR-034 property 4); `corrupt-vertex-rotation` and
 * `sortEdges-cycle-conflict` (corrupt input); the `fillet-edge-pair`
 * guard (a guard on the sketch corner surgery, which shares the
 * `manifold-edge` tag). The `manifold-edge` tag stays in
 * {@link SanitizerTag} for log scanning.
 *
 * The {@link NonManifoldRejection.message} is suitable for surfacing
 * directly in a toast — host code's command manager already forwards
 * thrown error messages through the app store hook. The `tag`
 * field gives a grep-able stable identifier for log-spelunking.
 *
 * ## Consolidation of prior workarounds
 *
 * Before this ADR the kernel carried three independent guards that
 * each rejected a slice of non-manifold input:
 *
 *  1. `CuboidBuilder.assertNoCoincidentBasePolygon`.
 *  2. `CuboidBuilder.detachH2HoleIfRouted` (retired
 *     once the kernel learned the routing; tag preserved for
 *     backward-compat log scanning).
 *  3. `HalfEdgeMesh.propagateFaceAlongWireChain` (same
 *     status — retired but tag preserved).
 *
 * Each was a one-off check. ADR-034 reframes them as instances of a
 * single policy: **reject non-manifold input at the kernel boundary**.
 * The same sanitizer is the routing point for the two remaining open
 * bugs (cross-face contamination on `makeFaceEdge` cuboid-corner
 * bridges; dangling wall-face loops on `filletEdgePair` over closed
 * shells) — those convert from `it.fails`-annotated reproducers to
 * passing tests because the sanitizer rejects the input cleanly
 * rather than letting the kernel corrupt itself.
 *
 * @see ADR-034
 */

import { projectToRailPair } from '../math/RailPairEval';
import { railPairScale } from '../math/RailPairScale';
import { TRIM_EDGE_SAG_REL } from '../math/tolerances/halfEdge';
import { Box3, type Vector3 } from 'three';
import { isUnitLengthNormal } from './FaceDetection';
import { planarityBand } from '../math/ScaleRelativeTolerance';
import { hasRails } from './FaceSurface';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { pointInFaceTrimmedTriState } from './PointLocation';
import { distanceToRailSurface } from './RailSurfaceDistance';
import { getPlanarityRel } from './useExactTopology';
import { collectVertexFans, edgeStoresRadialRing, facesAroundEdge, isRingCorruption } from './RadialRingCore';
import { collectVertexRing, isDetachedWire } from './VertexRing';
import { TOLERANCES } from '../math/KernelTolerances';
import { outgoingEdgeDirection } from './FanGeometry';

/**
 * Tagged identifier for each sanitizer rejection reason.
 *
 * Stable strings — they appear in toast messages and console logs and
 * are grep-able. `coincident-shell`,
 * `h2-hole-routing` and `slit-promotion` are
 * retired (nothing produces them) and kept for log scanning.
 * @internal
 */
export type SanitizerTag =
    | 'coincident-shell'
    | 'h2-hole-routing'
    | 'slit-promotion'
    | 'manifold-vertex-fan'
    | 'manifold-edge'
    | 'sortEdges-cycle-conflict'
    | 'corrupt-vertex-rotation'
    | 'unspecified-non-manifold';

/**
 * Result of a sanitizer check.
 *
 * `ok: true` means the candidate input is manifold and the caller may
 * proceed with the topology operation. `ok: false` means the candidate
 * would produce a non-manifold mesh — the caller must throw a
 * {@link NonManifoldRejection} and NOT mutate the mesh.
 * @internal
 */
export interface SanitizerResult {
    /** `true` if the candidate would produce a manifold mesh. */
    ok: boolean;
    /** Stable tag identifying the rejection reason. Absent when `ok`. */
    tag?: SanitizerTag;
    /**
     * Developer-facing reason string. Identifies which sanitizer arm
     * fired and what concrete topology violated the manifold invariant.
     * Goes into the thrown {@link Error.message}.
     */
    reason?: string;
    /**
     * Concrete user-facing message suitable for a toast notification.
     * Suggests a recovery action ("offset by epsilon", "use a different
     * construction") rather than describing the topology in kernel
     * terms. Falls back to `reason` if absent.
     */
    userMessage?: string;
    /**
     * ADR-109 D4 / phase 4 (ADR-108 K9 row 1) — set on an `ok` verdict
     * for `make-face-edge` when the edge joins two CLOSED fans that share
     * no face: a segment through a solid between two of its corners (or
     * through space between corners of two solids). It lies in no face's
     * sector at either end, so the caller makes it a DETACHED wire: in
     * both vertex rings and in no face loop. Before ADR-109 the kernel
     * could only thread it into some face's loop, and this verdict was a
     * `manifold-vertex-fan` refusal.
     */
    detachedWire?: boolean;
}

/**
 * Discriminated union of topology operations the sanitizer can
 * validate. Each arm pairs an operation with the minimal data needed
 * to predict whether running it would produce a non-manifold mesh.
 *
 * Extension policy: when a new kernel entry point needs sanitizing,
 * add an arm here. Adding an arm without updating
 * {@link checkManifoldInput}'s switch is a compile error (exhaustive
 * switch over the discriminant).
 * @internal
 */
export type SanitizerCandidate =
    | {
        kind: 'make-face-edge';
        /**
         * The two existing vertices the proposed new edge will bridge.
         * The sanitizer rejects iff the bridge would split a vertex
         * umbrella across disjoint face-fans (the cuboid-corner
         * cross-face contamination pattern documented in the
         * `KnownLimitations` test).
         */
        faceFromVertex: Vertex;
        faceToVertex: Vertex;
    }
    | {
        kind: 'fillet-edge-pair';
        /**
         * The two operand edges that the fillet's wing-twin trim would
         * delete. The sanitizer rejects iff at least one wing twin is
         * incident to a wall face on a closed shell whose outer loop
         * would lose a half-edge reference after trim.
         */
        edgeA: HalfEdge;
        edgeB: HalfEdge;
    }
    | {
        kind: 'generic-shell-attach';
        /**
         * Vertices the new shell would share with the existing mesh. A
         * vertex shared with no shared edge (two shells touching at a
         * point) is still refused: ADR-034 property 4, kept by ADR-110.
         */
        sharedVertices: ReadonlyArray<Vertex>;
        /**
         * Edges the new shell would share with the existing mesh. Allowed
         * since ADR-110 (D8, ADR-034 property 5 retired): each shell keeps
         * its own use of a shared edge. A shared vertex that is an end of
         * a shared edge is allowed with it (one fan per use, ADR-110 D4).
         */
        sharedEdges: ReadonlyArray<HalfEdge>;
    };

/**
 * Predicate: does the bridge from `v1` to `v2` cross independent
 * face-fans of either endpoint's umbrella?
 *
 * Detection criterion. For each endpoint `v`, collect every distinct
 * face incident to `v` (via the outgoing-edge cycle). The endpoint's
 * "manifold umbrella" is a single connected fan when those faces form
 * one chain via shared edges through `v`. When `v` is the corner of
 * a closed shell (e.g., a cuboid corner), three faces fan out around
 * `v` — that's still one umbrella because each pair shares an edge
 * through `v`.
 *
 * The cross-face-contamination bug fires when the proposed new edge's
 * two endpoints are corners of the SAME closed shell but on faces
 * that are not adjacent through the proposed bridge. Concretely the
 * KnownLimitations reproducer bridges `(0, 0.5, 0)` to `(0.5, 0, 0.5)`
 * on a unit cuboid — a diagonal across the shell's interior. The
 * resulting wire bisects the umbrella in a way `sortEdgesAtVertex`
 * can't represent: the wire's `face=null` ambiguity gets resolved
 * inconsistently at each endpoint and one face's loop ends up with
 * a half-edge tagged with a different face's id.
 *
 * Heuristic. Reject iff BOTH endpoints have ≥3 incident faces AND
 * the proposed segment is geometrically diagonal across a shell —
 * i.e., the segment vector projects with significant magnitude onto
 * three independent face normals at the endpoint. This is the strict
 * subset of `makeFaceEdge` inputs that the cuboid-corner-bridge bug
 * triggers on; non-trivial bridges (sketch-to-sketch wire, slit
 * promotion, etc.) all have at least one endpoint with fewer incident
 * faces and slip through.
 *
 * ## Fail-closed on an incomplete walk
 *
 * The verdict is a function of `faces.size`, so it is only sound when
 * the incident-face walk actually SAW every incident face. Before
 * an earlier change, the walk silently returned a truncated set on a broken
 * rotation, and every truncation biased the verdict toward *allow*:
 *
 *   - the `size < 3` early-out fired on an undercount, and
 *   - the shared-face scan could miss the shared face,
 *
 * so the guard was at its most permissive on exactly the corrupted
 * meshes it exists to catch. `collectIncidentFaces` now returns a
 * discriminated {@link IncidentFaceWalk}; an incomplete walk yields a
 * `corrupt-vertex-rotation` rejection rather than an unsound verdict.
 * See {@link collectIncidentFaces} for why "incomplete" now means
 * "genuinely broken" and not "merely large".
 */
function bridgeWouldSplitUmbrella(
    mesh: HalfEdgeMesh,
    v1: Vertex,
    v2: Vertex,
): { verdict: 'allow' } | { verdict: 'detach' } | { verdict: 'reject'; tag: SanitizerTag; detail: string; userMessage?: string } {
    const walk1 = collectIncidentFaces(mesh, v1);
    const walk2 = collectIncidentFaces(mesh, v2);

    // Fail CLOSED. A truncated walk cannot support ANY verdict — not
    // the `size < 3` allow, and not the shared-face allow. Refuse the
    // bridge and name the corruption instead of guessing.
    for (const walk of [walk1, walk2]) {
        if (!walk.complete) {
            return {
                verdict: 'reject',
                tag: 'corrupt-vertex-rotation',
                detail: walk.detail,
            };
        }
    }
    const faces1 = walk1.faces!;
    const faces2 = walk2.faces!;

    // A bridge from a CLOSED fan (every sector a face: a corner of a
    // solid, or a vertex in the middle of one of its edges) that runs
    // outside every face the two endpoints share crosses a hole and
    // leaves the solid through space (see below). Checked for any face
    // count: a vertex in the middle of a tunnel mouth's rim has two
    // faces, and a line from it across the hole to a corner of the mouth
    // left the face around the hole deleted under its outline (rule 23).
    if (walk1.closed || walk2.closed) {
        const across = runsOutsideEverySharedFace(mesh, v1, v2, faces1, faces2);
        if (across) return detachedAcrossOpening(mesh, v1, v2, walk1.closedBarWires === true && walk2.closedBarWires === true, faces1, faces2) ?? across;
    }

    // Each endpoint must be a "shell corner" — at least 3 faces.
    // Free vertices (0 faces), wire ends (0 faces), edge midpoints
    // (2 faces) are all manifold-bridge-safe — unless both ends are in
    // CLOSED fans that share no face (below).
    if (faces1.size < 3 || faces2.size < 3) {
        // Both ends in CLOSED fans that share no face (`makeFaceEdge` only
        // reaches this arm when it found no face to split): a line between
        // edge midpoints of two separate boxes, say. Threaded into a face's
        // loop at each end, the wire would join two faces' loops into one
        // cycle that bounds neither. Since ADR-109 a wire that leaves each
        // end on no face (out of each face's plane, or in it but outside
        // the face's corner) is held as a detached wire instead: in both
        // rings, in no face loop, like the corner-to-corner line below.
        // What is still refused lies on a face at an end, where a detached
        // wire would lie over the face without dividing it.
        if (walk1.closed && walk2.closed && faces1.size > 0 && faces2.size > 0) {
            let shared = false;
            for (const f of faces1) if (faces2.has(f)) shared = true;
            if (!shared && walk1.closedBarWires && walk2.closedBarWires
                && leavesOnNoFace(mesh, v1, v2, faces1)
                && leavesOnNoFace(mesh, v2, v1, faces2)) return { verdict: 'detach' };
            if (!shared) {
                return {
                    verdict: 'reject',
                    tag: 'manifold-vertex-fan',
                    detail:
                        `bridge from vertex ${v1.id} to vertex ${v2.id} joins two closed fans ` +
                        `that share no face, with fewer than three faces at an end, and runs ` +
                        `on a face at an end or leaves a curved one (non-manifold vertex).`,
                    userMessage:
                        `This edge would run from one face to another over a face it does not ` +
                        `divide, and the model can't hold an edge there. Draw it on a face, or ` +
                        `from a free point. Tag: manifold-vertex-fan`,
                };
            }
        }
        // A corner of a solid (a closed fan of three or more faces) and an
        // end with no face at all (a free point, or a wire's tip): a line
        // that leaves the corner on no face (in no face's corner, which
        // includes a line in a face's plane but outside it) runs through
        // space, so it is held as a detached wire. Threaded into a face's
        // sector, a loop it later closed was joined to that face's loop
        // through the corner (one face through the corner twice, or a face
        // that lost half-edges), depending on the frame. ADR-110 ruling 5:
        // a loop that meets a solid only at a corner stays lines.
        for (const [walkC, facesC, c, other, facesO] of [
            [walk1, faces1, v1, v2, faces2], [walk2, faces2, v2, v1, faces1],
        ] as const) {
            // Not at a corner of a provisional lid (`Face.lid`): a loop
            // drawn from there may be the face that takes the lid out (the
            // walls under a hip roof drawn first).
            if ((walkC.closed || walkC.closedBarWires === true) && facesC.size >= 3 && facesO.size === 0
                && ![...facesC].some((f) => (f as Face).lid)
                && leavesOnNoFace(mesh, c, other, facesC)) return { verdict: 'detach' };
        }
        return { verdict: 'allow' };
    }

    // If the endpoints share a face and the bridge runs inside it, the
    // bridge is an in-face edge — `splitFace` handles it correctly via
    // the DCEL face-split path, not the wire-bridge path that exhibits
    // the bug. Sharing a face is not enough: two corners of a hole's
    // ring share the face around the hole, and a bridge between them
    // across a tunnel's mouth runs through the hole — out of a closed
    // corner and through space, which the kernel can only represent by
    // threading the wire into some face's loop. That draw used to build
    // a face over the hole out of the ring's half-edges and leave the
    // holed face deleted under its own outline (validator rule 23).
    const across = runsOutsideEverySharedFace(mesh, v1, v2, faces1, faces2);
    if (across) return detachedAcrossOpening(mesh, v1, v2, walk1.closedBarWires === true && walk2.closedBarWires === true, faces1, faces2) ?? across;
    for (const f of faces1) if (faces2.has(f)) return { verdict: 'allow' };

    // Both endpoints are corners of ≥3 faces and share no face. On a
    // cuboid this is the diagonal-across-the-shell pattern: 3 faces
    // at each corner, no common face.
    //
    // ADR-109 D4 (phase 4; ADR-108 K9 row 1) — when both fans are
    // CLOSED and the segment leaves each corner on no face (out of each
    // face's plane, or in it but outside the face's corner: two boxes
    // side by side, corner to corner along their tops), the kernel holds
    // it as a wire that is in both vertex rings and in no face loop (a
    // detached wire), so no face is touched. A wire at a vertex is not a
    // second fan of faces. A segment lying on a face at an end, or at a
    // curved face, keeps the refusal, as does an open fan: such a wire
    // belongs in the open fan's gap, where a loop it closes is a face.
    if (walk1.closedBarWires && walk2.closedBarWires
        && leavesOnNoFace(mesh, v1, v2, faces1)
        && leavesOnNoFace(mesh, v2, v1, faces2)) return { verdict: 'detach' };
    return {
        verdict: 'reject',
        tag: 'manifold-vertex-fan',
        detail:
            `bridge from vertex ${v1.id} to vertex ${v2.id} would split a ` +
            `closed-shell umbrella across disjoint face fans (non-manifold vertex).`,
    };
}

/**
 * ADR-108 §8 (re-tested after ADR-109) — a line across an opening between
 * two CLOSED corners that leaves every face at both of them runs through
 * space (a chord of a curved face across a window in it, through the
 * solid or the recess): it is a detached wire, in both rings and in no
 * face loop, like the corner-to-corner line of K9 row 1. A line lying in
 * a flat face's plane across its opening is the bridge's
 * (`HoleBridge.planHoleBridge`), which runs first; when the bridge
 * declines it, this keeps the refusal.
 */
function detachedAcrossOpening(
    mesh: HalfEdgeMesh,
    v1: Vertex,
    v2: Vertex,
    bothClosed: boolean,
    faces1: Set<unknown>,
    faces2: Set<unknown>,
): { verdict: 'detach' } | null {
    if (!bothClosed || faces1.size === 0 || faces2.size === 0) return null;
    return leavesEveryFaceAt(mesh, v1, v2, faces1) && leavesEveryFaceAt(mesh, v2, v1, faces2)
        ? { verdict: 'detach' }
        : null;
}


/**
 * {@link leavesOnNoFace} for faces that need not be flat: a flat
 * face is judged by its plane, a curved one with rails by whether the
 * segment's midpoint is off its surface (a straight segment lying on a
 * ruled surface is a ruling; any other meets it in at most two points)
 * and it leaves the plane the face's boundary edges at `v` span.
 * `false` for a curved face whose surface cannot be read here.
 * @internal
 */
export function leavesEveryFaceAt(mesh: HalfEdgeMesh, v: Vertex, to: Vertex, faces: Set<unknown>): boolean {
    const d = to.position.clone().sub(v.position);
    const len = d.length();
    if (!(len > 0)) return false;
    d.divideScalar(len);
    let ring: HalfEdge[];
    try {
        ring = collectVertexRing(v, mesh.loopWalkBound(), 'leavesEveryFaceAt');
    } catch {
        return false;
    }
    for (const f of faces as Set<Face>) {
        // A `planar` face is judged by its plane even where its sides bend
        // off it (the side of a window raised on a wall that tapers).
        const flat = f.surface.kind === 'planar'
            || (f.surface.kind === 'ruled' && mesh.isFaceOuterLoopPlanar(f, TOLERANCES.facePlanarity));
        if (flat) {
            const n = mesh.computePathNormal(mesh.getFaceVertices(f));
            if (Math.abs(n.lengthSq() - 1) > TOLERANCES.tangentParallelism) return false;
            if (Math.abs(d.dot(n)) < TOLERANCES.tangentParallelism) return false;
            continue;
        }
        // A curved face: the segment's midpoint off the surface (a chord,
        // not a ruling). A surface that cannot be read is not judged.
        const off = distanceToRailSurface(mesh, f, v.position.clone().add(to.position).multiplyScalar(0.5));
        if (off === null || off <= planarityBand(len, getPlanarityRel())) return false;
        // And not along the face's own boundary at `v`: out of the plane
        // its two loop edges leave `v` in, where they span one (an opening
        // whose sides were drawn straight is a flat polygon, and a line
        // across it lies along it, where a face may be found).
        for (const out of ring) {
            if (out.face !== f || !out.prev) continue;
            // The face's other side at this corner: the ring member whose
            // twin arrives at `v` along the face's loop.
            const back = ring.find((e) => e.twin === out.prev);
            if (!back) continue;
            const n = outgoingEdgeDirection(mesh, v, out).normalize()
                .cross(outgoingEdgeDirection(mesh, v, back).normalize());
            const sin = n.length();
            if (sin <= TOLERANCES.tangentParallelism) continue;
            if (Math.abs(d.dot(n.divideScalar(sin))) < TOLERANCES.tangentParallelism) return false;
        }
    }
    return true;
}

/**
 * Does the segment from `v` toward `to` leave `v` on none of the flat
 * faces around it (out of each face's plane, or in its plane but outside
 * the face's corner at `v`), and end off all of them? A face that is not
 * flat cannot be judged, and keeps the old answer (`false`), as does an
 * end lying on one of the faces (a raw end on a hole's rim: the line runs
 * over the opening, and the threaded path is what the ADR-080 corpus pins
 * there).
 */
function leavesOnNoFace(mesh: HalfEdgeMesh, v: Vertex, to: Vertex, faces: Set<unknown>): boolean {
    const d = to.position.clone().sub(v.position);
    const len = d.length();
    if (!(len > 0)) return false;
    d.divideScalar(len);
    for (const f of faces as Set<Face>) {
        if (f.surface.kind !== 'planar' && f.surface.kind !== 'ruled') return false;
        if (!mesh.isFaceOuterLoopPlanar(f, TOLERANCES.facePlanarity)) return false;
        const n = mesh.computePathNormal(mesh.getFaceVertices(f));
        if (!isUnitLengthNormal(n.lengthSq())) return false;
        if (Math.abs(d.dot(n)) >= TOLERANCES.facePlanarity) continue; // off its plane
        // In its plane: inside the face's corner at `v`? The corner runs
        // counter-clockwise about `n` from the edge leaving `v` to the
        // edge arriving at it.
        const corners = mesh.getFaceVertices(f);
        const i = corners.indexOf(v);
        if (i < 0 || corners.length < 3) return false;
        const a = corners[(i + 1) % corners.length].position.clone().sub(v.position);
        const b = corners[(i - 1 + corners.length) % corners.length].position.clone().sub(v.position);
        const turn = (x: Vector3): number => {
            const t = Math.atan2(n.dot(a.clone().cross(x)), a.dot(x));
            return t < 0 ? t + 2 * Math.PI : t;
        };
        const at = turn(d);
        const tie = TOLERANCES.tangentParallelism;
        if (at < turn(b) + tie || at > 2 * Math.PI - tie) return false; // on the face
    }
    // The far end must be off the surface too: a point on one of these
    // faces (a raw end on a hole's rim) keeps the old answer.
    for (const f of faces as Set<Face>) {
        if (pointInFaceTrimmedTriState(mesh, to.position, f) !== 'outside') return false;
    }
    return true;
}

/**
 * The hole-crossing refusal of {@link bridgeWouldSplitUmbrella}: `null`
 * when the endpoints share no face, or when the bridge's midpoint is not
 * outside some face they share (it runs on that face); otherwise the
 * rejection.
 *
 * Since ADR-108 K9 row 2 (2026-10-04) a straight line across an opening
 * of a FLAT face never reaches here: `HoleBridge.planHoleBridge` divides
 * the opening first (`HalfEdgeMesh.makeFaceEdge` step 2). Since the
 * re-test after ADR-109 (2026-10-16) a line that leaves every face at
 * both closed corners is a detached wire instead ({@link detachedAcrossOpening}).
 * What is left runs along a face: a line across an opening in a curved
 * face that lies along the opening (its sides drawn straight between
 * points of the wall make a flat polygon) or on a surface that cannot be
 * read here, and an opening the bridge declines (its outline touches
 * itself).
 */
function runsOutsideEverySharedFace(
    mesh: HalfEdgeMesh,
    v1: Vertex,
    v2: Vertex,
    faces1: Set<unknown>,
    faces2: Set<unknown>,
): { verdict: 'reject'; tag: SanitizerTag; detail: string; userMessage: string } | null {
    const mid = v1.position.clone().add(v2.position).multiplyScalar(0.5);
    let sharesAFace = false;
    for (const f of faces1) {
        if (!faces2.has(f)) continue;
        sharesAFace = true;
        if (pointInFaceTrimmedTriState(mesh, mid, f as Face) !== 'outside') return null;
    }
    if (!sharesAFace) return null;
    return {
        verdict: 'reject',
        tag: 'manifold-vertex-fan',
        detail:
            `bridge from vertex ${v1.id} to vertex ${v2.id} runs outside every face ` +
            `the two share (across a hole), leaving closed corners through space ` +
            `(non-manifold vertex).`,
        userMessage:
            `This line would cross an opening from one of its corners to another, along ` +
            `the surface around it, and the model can't divide this opening yet (it is in ` +
            `a curved face, or its outline touches itself). Draw it on the face instead. ` +
            `Tag: manifold-vertex-fan`,
    };
}

/**
 * Discriminated outcome of an incident-face walk.
 *
 * `complete: true` means the rotation closed back on itself and
 * `faces` is the FULL incident set — the only state in which a
 * cardinality test on it is sound. `complete: false` means the walk
 * hit a broken pointer or failed to close; `faces` is deliberately
 * absent so a consumer cannot read a partial set by accident.
 */
type IncidentFaceWalk =
    | {
        complete: true;
        faces: Set<unknown>;
        /**
         * Every half-edge leaving `v` in one of its fans, and its twin,
         * has a face: that fan has no gap, so anything linked at `v` in
         * it lands in a face's sector. At a vertex with more than one fan
         * (ADR-110 D4) one closed fan is enough. `false` for a free
         * vertex (nothing to land in).
         */
        closed: boolean;
        /** `closed`, with detached wires at `v` read as opening no gap. */
        closedBarWires: boolean;
        detail?: undefined;
    }
    | { complete: false; faces?: undefined; closed?: undefined; closedBarWires?: undefined; detail: string };

/**
 * Collect every distinct face incident to `v` by walking the outgoing-
 * edge (vertex rotation) cycle `h → h.twin.next`.
 *
 * Returns `{ complete: true, faces }` only when the rotation closed
 * back to `v.halfEdge`. A free vertex (`v.halfEdge === null`) is a
 * complete walk over an empty set — it genuinely has no incident
 * faces.
 *
 * ## Why the step bound is `mesh.halfEdges.size + 1`, not 64
 *
 * The earlier implementation capped the walk at 64 steps. That
 * number corresponds to no kernel invariant, and vertices of degree
 * > 64 are constructible by supported operations — `revolveOpenProfile`
 * (`Revolve.ts`) accepts an unbounded `segments` count and collapses
 * an axis-touching profile endpoint to a POLE whose incident-face
 * count equals `segments`, so an 80-segment sphere has two
 * degree-80 vertices; the circle tool likewise accepts an unbounded
 * segment count from the value box (`"100s"`). Under the old cap such a
 * vertex was silently misread as having ≤ 64 incident faces.
 *
 * `mesh.halfEdges.size + 1` is the same bound `HalfEdgeMesh`'s own
 * bounded walkers use (`findHalfEdge`, `findCommonFace`).
 * A well-formed rotation visits each half-edge at most once, so
 * exceeding it proves a cycle that does not close — i.e. genuine
 * corruption, never legitimate size. That is what makes the
 * fail-closed decision in {@link bridgeWouldSplitUmbrella} safe: the
 * only inputs it newly refuses are meshes whose vertex rotation is
 * already broken.
 *
 * Cost: O(deg(v)) on a well-formed rotation.
 */
function collectIncidentFaces(mesh: HalfEdgeMesh, v: Vertex): IncidentFaceWalk {
    const faces = new Set<unknown>();
    if (!v.halfEdge) return { complete: true, faces, closed: false, closedBarWires: false };
    // ADR-110 phase 2 — every fan at `v` (D4) and every face on each of
    // its edges. A ring that does not close (no twin, no successor, a
    // walk past the bound) is the incomplete walk.
    let fans: HalfEdge[][];
    try {
        fans = collectVertexFans(v, mesh.loopWalkBound(), 'collectIncidentFaces');
    } catch (e) {
        if (!isRingCorruption(e)) throw e;
        return {
            complete: false,
            detail:
                `vertex ${v.id}: the rotation does not close (${(e as Error).message}), ` +
                `so the incident-face set is incomplete.`,
        };
    }
    // `closed`: some fan at `v` has a face in every sector. A sector is
    // open where a fan edge's use has a free side (per use: a fin's fan
    // is open while the box's is closed).
    //
    // ADR-110 phase 3 — at a vertex with more than one fan (a box corner
    // a fin stands on) it is enough that one is closed. Each fan is its
    // own cycle (D4): the fin's gap is not a gap in the box's corner, so a
    // line leaving that corner out of every face still leaves a closed
    // corner. That is what both callers ask: the line across a hole runs
    // out of a closed corner (and is refused only where it runs outside
    // every face the ends share), and a line through space between two
    // closed corners is held as a detached wire (allowed). Reading "every
    // fan closed" instead would refuse that line at every corner a fin
    // touches.
    //
    // `closedBarWires` reads a detached wire at `v` (a post from a solid's
    // corner; ADR-109 phase 4) as opening no gap: it is in the ring and in
    // no sector. Only the detached-wire verdicts read it; a wire still
    // being drawn into a face is detached until the face closes, so the
    // other arms keep `closed`.
    let closed = false;
    let closedBarWires = false;
    for (const fan of fans) {
        let fanClosed = true;
        let barWires = true;
        let faced = false;
        for (const h of fan) {
            for (const f of facesAroundEdge(h)) faces.add(f);
            const gap = !h.face || !h.twin?.face;
            if (gap) fanClosed = false;
            if (isDetachedWire(h)) continue;
            faced = true;
            if (gap) barWires = false;
        }
        if (fanClosed) closed = true;
        if (barWires && faced) closedBarWires = true;
    }
    return { complete: true, faces, closed, closedBarWires };
}

/**
 * The curved form of {@link chordLeavesFlatFace}, for a face on a rail
 * pair (or a trimmed piece of one): an end of the chord that is not a vertex of the face's loops and
 * lies off the face's surface (a slit's tip standing off a wall). A chord
 * of a curved face may leave every plane, never the surface its ends are
 * on: the split would put a boundary vertex off the face.
 * @internal
 */
export function chordEndOffRailSurface(mesh: HalfEdgeMesh, face: Face, v1: Vertex, v2: Vertex): boolean {
    const onLoops = new Set(mesh.getFaceVertices(face, 'all'));
    const verts = mesh.getFaceVertices(face, 'outer');
    if (verts.length < 2) return false;
    const box = new Box3();
    for (const v of verts) box.expandByPoint(v.position);
    const band = planarityBand(box.max.distanceTo(box.min), getPlanarityRel());
    for (const v of [v1, v2]) {
        if (onLoops.has(v)) continue;
        const s = face.surface;
        const off = s.kind === 'trimmed-rail'
            ? projectToRailPair(s.rails, v.position).dist
            : distanceToRailSurface(mesh, face, v.position) ?? 0;
        if (off > band) return true;
    }
    return false;
}

/**
 * Predicate: would splitting the flat face `face` along the chord
 * `v1 → v2` run the chord off the face? `makeFaceEdge` refuses such a
 * chord (`unspecified-non-manifold`). Until ADR-110 phase 4 the refusal
 * was this module's `face-split-chord` arm, tagged `manifold-edge` as a
 * third face on a solid's edge; that arm is retired (see the module note).
 * @internal
 *
 * `makeFaceEdge` splits a face whenever the chord's two ends share it.
 * Two ends share a face through its loop, and a loop can reach a vertex
 * that is not on the face: a wire drawn from a corner of a closed solid
 * has no gap in the corner's fan to go in, so it is threaded into one
 * face's sector as a slit wherever it points (ADR-058 Path Y). A chord
 * from the tip of such a wire back to the face splits the face into two
 * loops, one of them running out along the wire. When the wire leaves
 * the face's plane, neither loop is flat: the face keeps its `planar`
 * kind with corners a wire's length off its plane, and every validator
 * rule passes it. When the wire stays in the plane but outside the face
 * (a flange beyond the face's edge), the face grows over the flange and
 * the flange's own face lies on it, facing the other way: a coplanar fold
 * (validator rule 20). Which of the two a gesture gets depends on which
 * sector the wire happened to be threaded into.
 *
 * The gesture behind both is a face closing on an edge of the solid out
 * of the solid: a rectangle with one side on a box's upright edge and
 * the rest standing out of the box. That face is not a piece of `face`;
 * since ADR-110 it is a face of its own on a new use of the solid's edge
 * (`SheetOnSharedEdge.ts`), and since ADR-109 phase 4 its closing side no
 * longer shares a face through its lines (they are detached wires), so
 * that gesture no longer reaches this test. What does is a line run off a
 * face along a slit, which `makeFaceEdge` refuses.
 *
 * The test: each end of the chord is a vertex of the face's simple
 * loops (outer or inner), or lies within the kernel's planarity band
 * of the face's plane and not outside its outline. A wire drawn INSIDE
 * the face (a slit) passes, which is the split the op exists for.
 *
 * Only a FLAT face is tested: one whose kind is `planar` or a rail pair
 * of straight rails, whose simple outer loop lies within the planarity
 * band of its Newell plane. A curved face is split along chords off any
 * plane by design (a window on a wall), so it is never refused here.
 * The band is `planarityBand(extent, getPlanarityRel())` over the face's
 * loop and the chord together, so "off the plane" is what the kernel calls not planar.
 * An end on a straight side of the face, between its corners, is off
 * it: the split needs a corner there. An outline test that cannot decide
 * (`indeterminate`) does not refuse.
 *
 * Cost: O(|loops|), plus one point-in-face test per end that is not on
 * the face's loops.
 */
export function chordLeavesFlatFace(mesh: HalfEdgeMesh, face: Face, v1: Vertex, v2: Vertex): boolean {
    const surface = face.surface;
    if (surface.kind === 'trimmed-rail') return chordEndOffRailSurface(mesh, face, v1, v2);
    if (surface.kind !== 'planar') {
        if (!hasRails(surface)) return false;
        if (surface.railA.curve.type !== 'line' || surface.railB.curve.type !== 'line') {
            return chordEndOffRailSurface(mesh, face, v1, v2);
        }
    }
    const verts = mesh.getFaceVertices(face, 'outer');
    if (verts.length < 3) return false;
    const onLoops = new Set(mesh.getFaceVertices(face, 'all'));
    if (onLoops.has(v1) && onLoops.has(v2)) return false;
    const normal = mesh.computePathNormal(verts);
    if (normal.lengthSq() === 0) return false;
    normal.normalize();
    const box = new Box3();
    for (const v of verts) box.expandByPoint(v.position);
    box.expandByPoint(v1.position);
    box.expandByPoint(v2.position);
    const band = planarityBand(box.max.distanceTo(box.min), getPlanarityRel());
    const origin = verts[0].position;
    const offPlane = (p: Vector3): number => Math.abs(normal.x * (p.x - origin.x)
        + normal.y * (p.y - origin.y) + normal.z * (p.z - origin.z));
    for (const v of verts) if (offPlane(v.position) > band) return false; // not flat
    const straight = mesh.getFaceHalfEdges(face, 'all').filter((h) => h.curve.type === 'line');
    for (const v of [v1, v2]) {
        if (onLoops.has(v)) continue;
        if (offPlane(v.position) > band) return true;
        // An end on a side of the face, between its corners, is not a
        // corner the split can start from. The point-in-face test cannot
        // say which side of the boundary it is on: its answer there
        // turned on where the loop starts.
        if (straight.some((h) => onSegment(v.position, h.twin!.vertex.position, h.vertex.position, band))) return true;
        if (pointInFaceTrimmedTriState(mesh, v.position, face, band) === 'outside') return true;
    }
    return false;
}

/**
 * Does a chord of the twisted quad `face` (a rail pair of two straight
 * rails whose corners are not in one plane: a hyperbolic paraboloid) have
 * an end off its surface? Such an end is a wire's tip the face shares only
 * through the wire lying in its region; the chord is not on the face, and
 * splitting along it would leave a `planar` face that is not flat (a
 * hand-drawn octahedron's spokes and equator, drawn in some orders).
 * `makeFaceEdge` draws it as a line, not a split. {@link chordLeavesFlatFace}
 * does not judge a face that is not flat.
 * @internal
 */
export function chordLeavesTwistedRailFace(mesh: HalfEdgeMesh, face: Face, v1: Vertex, v2: Vertex): boolean {
    const surface = face.surface;
    if (surface.kind === 'planar' || surface.kind === 'trimmed-rail' || !hasRails(surface)) return false;
    if (surface.railA.curve.type !== 'line' || surface.railB.curve.type !== 'line') return false;
    const verts = mesh.getFaceVertices(face, 'outer');
    if (verts.length < 4) return false;
    const normal = mesh.computePathNormal(verts);
    if (normal.lengthSq() === 0) return false;
    normal.normalize();
    const box = new Box3();
    for (const v of verts) box.expandByPoint(v.position);
    const band = planarityBand(box.max.distanceTo(box.min), getPlanarityRel());
    const origin = verts[0].position;
    const flat = verts.every((v) => Math.abs(v.position.clone().sub(origin).dot(normal)) <= band);
    return !flat && chordEndOffRailSurface(mesh, face, v1, v2);
}

/**
 * Does the straight chord between `v1` and `v2` leave the surface of the
 * `trimmed-rail` face `face` (a curved wall: two arcs ruled together)?
 * Two points of such a face's boundary are joined on the surface only
 * along a ruling or a curve; a straight chord between two points of an
 * arc runs under the wall, and splitting the face along it left a piece
 * whose boundary is off its surface (validator rule 21). `makeFaceEdge`
 * draws it as a line, not a split.
 * @internal
 */
export function chordLeavesTrimmedRailSurface(face: Face, v1: Vertex, v2: Vertex): boolean {
    const surface = face.surface;
    if (surface.kind !== 'trimmed-rail') return false;
    const tol = TRIM_EDGE_SAG_REL * railPairScale(surface.rails);
    if (!(tol > 0)) return false;
    const a = v1.position, b = v2.position;
    for (const t of [0.25, 0.5, 0.75]) {
        const p = a.clone().lerp(b, t);
        if (projectToRailPair(surface.rails, p).dist > tol) return true;
    }
    return false;
}

/** `p` lies on the segment `a`–`b`, within `band` of it. */
function onSegment(p: Vector3, a: Vector3, b: Vector3, band: number): boolean {
    const abx = b.x - a.x, aby = b.y - a.y, abz = b.z - a.z;
    const len2 = abx * abx + aby * aby + abz * abz;
    if (len2 === 0) return false;
    const t = ((p.x - a.x) * abx + (p.y - a.y) * aby + (p.z - a.z) * abz) / len2;
    if (t < 0 || t > 1) return false;
    const dx = a.x + t * abx - p.x, dy = a.y + t * aby - p.y, dz = a.z + t * abz - p.z;
    return dx * dx + dy * dy + dz * dz <= band * band;
}

/**
 * Predicate: does the wing-twin trim of `eA`/`eB` leave wall-face
 * outer loops dangling?
 *
 * Detection criterion. The fillet surgery deletes the wing twins
 * (one half-edge at the corner per operand edge, plus its twin). On
 * a free 2D sketch face, the face is on ONE side of each operand
 * edge — the other side is null-face (the 2D exterior). Deleting
 * the wing's twin (which is null-faced) is harmless; only the face
 * being filleted references the wings, and its outer loop gets
 * stitched through the new arc.
 *
 * On a closed shell, each operand edge has a face on BOTH sides:
 * the filleted face (e.g., the cuboid's top) AND an adjacent wall
 * face. The wall face's outer loop walks INTO the wing-twin
 * because that twin is part of the wall face. After the fillet
 * deletes the wing-twin, the wall face's outer loop holds a
 * reference to a deleted half-edge, and the next mutation that
 * walks the loop sees a broken pointer chain.
 *
 * Reject iff EITHER operand edge has a face on both sides — i.e.,
 * `e.face !== null && e.twin.face !== null`. That's the signature
 * of a closed-shell operand. A 2D sketch operand has exactly one
 * null face among the two sides; my heuristic preserves it.
 */
function filletWouldDangleWallLoops(eA: HalfEdge, eB: HalfEdge): boolean {
    // Closed-shell-operand check. For a 2D sketch face's operand,
    // one of {e.face, e.twin.face} is null (the outside / null-face
    // is on the non-face side). For a closed-shell-face operand,
    // both sides have a face — and deleting the wing-twin would
    // tear the wall face's loop.
    if (eA.face !== null && eA.twin !== null && eA.twin.face !== null) return true;
    if (eB.face !== null && eB.twin !== null && eB.twin.face !== null) return true;
    // ADR-110 phase 3 — an operand that is one use of an edge carrying
    // another face (a fin's corner on a box's edge) is on a solid too: the
    // wing surgery would split and cut the box's use with the fin's.
    if (edgeStoresRadialRing(eA) || edgeStoresRadialRing(eB)) return true;
    return false;
}

/**
 * The sanitizer entry point. Returns `{ ok: true }` when the
 * candidate operation is safe to run, `{ ok: false, ... }` otherwise.
 *
 * The caller is responsible for throwing a {@link NonManifoldRejection}
 * when `ok` is `false`; this function never throws on its own
 * (rejection-by-return-value keeps the API uniform and lets callers
 * choose between throwing and converting to a softer warning).
 *
 * Cost: bounded by the candidate kind. Make-face-edge: O(deg(v1) + deg(v2)).
 * Fillet edge pair: O(1) — just check the twin's face. Generic shell
 * attach: O(|sharedVertices| + |sharedEdges|).
 * @internal
 */
export function checkManifoldInput(
    mesh: HalfEdgeMesh,
    candidate: SanitizerCandidate,
): SanitizerResult {
    switch (candidate.kind) {
        case 'make-face-edge': {
            // ADR-034 Phase 2 — reject cuboid-corner cross-face
            // contamination. See `bridgeWouldSplitUmbrella` for the
            // heuristic; the limitation regression's reproducer is
            // exactly the pattern this arm catches.
            const umbrella = bridgeWouldSplitUmbrella(
                mesh,
                candidate.faceFromVertex,
                candidate.faceToVertex,
            );
            if (umbrella.verdict === 'allow') return { ok: true };
            if (umbrella.verdict === 'detach') return { ok: true, detachedWire: true };
            if (umbrella.tag === 'corrupt-vertex-rotation') {
                // Fail CLOSED. The incident-face walk did
                // not complete, so the umbrella verdict is unsupported.
                // Refusing here is a deliberate behavior change: the earlier code allowed the bridge on exactly this
                // input, which is a corrupted mesh.
                return {
                    ok: false,
                    tag: 'corrupt-vertex-rotation',
                    reason:
                        `makeFaceEdge: cannot decide manifold admissibility — ` +
                        `${umbrella.detail} Refusing the bridge rather than ` +
                        `deciding on a partial incident-face set.`,
                    userMessage:
                        `Can't draw this edge — the shape's topology around one of ` +
                        `its endpoints is damaged, so the edge can't be placed safely. ` +
                        `Undo the last operation and try again. ` +
                        `Tag: corrupt-vertex-rotation`,
                };
            }
            return {
                ok: false,
                tag: 'manifold-vertex-fan',
                reason: `makeFaceEdge: ${umbrella.detail}`,
                userMessage: umbrella.userMessage ??
                    `This edge would leave two shapes touching at a single point. ` +
                    `Move one end slightly ` +
                    `and try again. Tag: manifold-vertex-fan`,
            };
        }
        case 'fillet-edge-pair': {
            // ADR-034 Phase 2 — reject the SKETCH corner surgery on
            // closed-shell faces. See `filletWouldDangleWallLoops`. A solid's
            // corner is rounded by `SolidEdgeFillet` instead (ADR-108 K9
            // row 3); the Fillet tool routes there before reaching this.
            if (filletWouldDangleWallLoops(candidate.edgeA, candidate.edgeB)) {
                return {
                    ok: false,
                    tag: 'manifold-edge',
                    reason:
                        `filletEdgePair: wing-twin deletion would leave wall-face ` +
                        `outer loops referencing deleted half-edges on a closed shell.`,
                    userMessage:
                        `This corner belongs to a solid, so trimming it in one face ` +
                        `would break the faces beside it. To round it, select the ` +
                        `solid's edge there and give the radius. Tag: manifold-edge`,
                };
            }
            return { ok: true };
        }
        case 'generic-shell-attach': {
            // ADR-034 §"Pattern table" rows 4–6, as amended by ADR-110 D8.
            // Two shells may share an edge, each keeping its own use
            // (property 5 retired); the ends of a shared edge are shared
            // with it (one fan per use, D4). A vertex shared with NO shared
            // edge is two shells touching at a point, which stays refused
            // (property 4).
            const ends = new Set<Vertex>();
            for (const e of candidate.sharedEdges) {
                ends.add(e.vertex);
                if (e.twin) ends.add(e.twin.vertex);
            }
            const alone = candidate.sharedVertices.filter((v) => !ends.has(v));
            if (alone.length >= 1) {
                return {
                    ok: false,
                    tag: 'manifold-vertex-fan',
                    reason:
                        `shell-attach: ${alone.length} vertex(es) ` +
                        `shared with existing mesh and no edge; manifold vertices admit only a ` +
                        `single connected face fan per use.`,
                    userMessage:
                        `Can't attach two shapes that touch at a vertex. Move one ` +
                        `of them slightly and try again. Tag: manifold-vertex-fan`,
                };
            }
            return { ok: true };
        }
    }
}

export { NonManifoldRejection } from './NonManifoldRejection';
