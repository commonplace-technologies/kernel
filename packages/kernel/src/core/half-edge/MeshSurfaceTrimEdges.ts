/**
 * MeshSurfaceTrimEdges — surface-trim chords, digon edges and the circle edge.
 *
 * Plan 122 H7: moved out of `HalfEdgeMesh.ts` unchanged, as free functions
 * over the mesh. The class keeps a delegating method for each one that
 * was public, for one release.
 */
import { turnLooseRingsToLens } from './LooseRingTurn';
import { editLane } from './EditLane';
import { newEntityId } from './EntityId';
import { Vector3 } from '../math/linear';
import type { EdgeCurve, ArcCurve, SurfaceTrim } from './EdgeCurve';
import { LINE_CURVE, normalizeArcBasis, bindSurfaceTrimHost } from './EdgeCurve';
import { newFace, newHalfEdge } from './KernelJournal';
import { hasRails } from './FaceSurface';
import { railHostOf } from './RailHostView';
import { isFlatRuledFace, isFlatTrimmedRail } from './FlatRailPair';
import { coordinateFloor, scaleFor } from '../math/ScaleRelativeTolerance';
import { TOLERANCES } from '../math/KernelTolerances';
import { tessellateSurfaceTrim } from './EdgeTessellation';
import { storeSelfLoopSense } from './SelfLoopSense';
import { densifyLoop } from './ShortCurvedLoop';
import { collectVertexFans, setEdgeCurve } from './RadialRingCore';
import { attachWiresAt, detachFreeWires, writeRingFromThreading } from './VertexRing';
import { APPROXIMATION_REL } from '../math/tolerances/basis';
import { TRIM_ON_SURFACE_REL, UV_ZERO_SQ, ZERO_LENGTH_REL } from '../math/tolerances/halfEdge';
import type { HalfEdgeMesh, Vertex, HalfEdge, Face } from './HalfEdgeMesh';

/**
 * ADR-026 Phase 4 — sag tolerance (world units) below which a
 * straight chord between two surface-snapped points is treated as
 * lying *on* a ruled host surface (i.e. the chord IS a ruling, so an
 * edge along it stays an exact {@link LINE_CURVE} rather than
 * becoming a {@link SurfaceTrim}).
 *
 * The decision tessellates the candidate `uv-line` trim on the host
 * and measures the on-surface samples' perpendicular deviation from
 * the straight chord. A vertical edge on a vertical-ruling cylinder
 * is a ruling: its chord lies exactly on the surface, so the
 * deviation is ~0 and it stays a line. A horizontal edge spans an
 * angular `u` range, so its chord cuts under the surface and the
 * deviation is the cylinder's sagitta — well above this floor for
 * any architecturally-visible curvature, so it becomes a
 * `SurfaceTrim`. The floor sits at the kernel's general geometric
 * epsilon (1e-6) so genuine rulings — whose residual is pure
 * floating-point inversion noise — are not mis-promoted to trims.
 *
 * ADR-083 D1/D2: a sag is a length, so this is a dimensionless ratio
 * of the host's own extent ({@link surfaceTrimHostScale}); `1e-6` at
 * unit extent, as before. On a 2 mm cylinder the absolute floor kept
 * a short horizontal chord (sag < 1e-6) a straight line.
 */
const SURFACE_TRIM_RULING_REL = APPROXIMATION_REL;

/**
 * ADR-026 Phase 4 — maximum residual distance (world units) from a
 * chord endpoint to the host patch for that endpoint to count as
 * lying *on* the surface. Authoring snaps vertices onto the raycast
 * hit so the genuine residual is ~0; this generous sub-centimeter
 * floor guards {@link surfaceTrimForChord} against a stray endpoint
 * that does not actually lie on the named host (in which case the
 * UV inversion is meaningless and no trim should be emitted).
 *
 * ADR-083 D1/D2: a ratio of the host's extent, `1e-3` at unit extent;
 * the absolute band was half of a 2 mm model.
 */
const SURFACE_TRIM_ON_SURFACE_REL = TRIM_ON_SURFACE_REL;

/**
 * ADR-083 D2 (operand-first) — the length scale the two surface-trim
 * bands above are relative to: the AABB diagonal of the host face's
 * densified boundary (an arc rim contributes its whole ring), or `1`
 * (today's absolute bands) when the host has no extent. Validator
 * rule 15 reads it too.
 * @internal
 */
export function surfaceTrimHostScale(mesh: HalfEdgeMesh, host: Face): number {
    const scale = scaleFor(densifyLoop(mesh.getFaceHalfEdges(host)));
    return scale > 0 && Number.isFinite(scale) ? scale : 1;
}

/**
 * The sag below which {@link surfaceTrimForChord} keeps a chord on
 * `host` a straight line ({@link SURFACE_TRIM_RULING_REL} × the host's
 * extent). Validator rule 18 reads it, so a line authoring kept is a
 * line the validator accepts at every scale.
 * @internal
 */
export function surfaceTrimRulingTolerance(mesh: HalfEdgeMesh, host: Face): number {
    return SURFACE_TRIM_RULING_REL * surfaceTrimHostScale(mesh, host);
}

/**
 * ADR-026 Phase 4 — decide whether the straight chord `originPos →
 * destPos` across an explicit ruled host face should be carried as a
 * curvature-following {@link SurfaceTrim} (`uv-line`) or left as an
 * exact straight {@link LINE_CURVE}, and return the trim to attach
 * when it should curve.
 *
 * The host is passed in explicitly (rather than discovered via
 * {@link findCommonFace}) because the authoring tools know the host
 * from the host's snapping face hit, and the window-authoring
 * gesture draws **wire** edges that are not yet on the host's
 * boundary loop at creation time (they become an inner loop via
 * ADR-006 H2 only when the loop closes) — so `findCommonFace` would
 * return `null` mid-gesture. A position-based, explicit-host
 * decision is robust to that ordering and to the trims being
 * attached as a post-pass.
 *
 * Both endpoints are projected into the host's `(u, v)` parameter
 * space via {@link projectPointToRuledUV}. The candidate `uv-line`
 * trim is tessellated on the host (the same rail-pair evaluation
 * `tessellateSurfaceTrim` uses for rendering) and the maximum
 * perpendicular deviation of those on-surface samples from the
 * straight chord is measured:
 *
 *  - **Chord lies on the surface** (deviation ≤
 *    {@link SURFACE_TRIM_RULING_REL}): the edge is effectively a
 *    ruling (`Δu ≈ 0` on a cylinder — a vertical window edge). The
 *    straight `LineCurve` is geometrically exact, so we return
 *    `null` and the caller keeps the line. This is the §Decision-3
 *    carve-out: "vertical edges ARE surface rulings → already
 *    straight in 3D → keep LineCurve."
 *  - **Chord deviates** (the horizontal window edge that bends
 *    across the cylinder): return a `SurfaceTrim` whose `uvCurve`
 *    interpolates `uvA → uvB` in parameter space, so rendering /
 *    selection follow the host curvature.
 *
 * Returns `null` (keep the straight line) when:
 *  - the host is not a ruled-with-rails surface (planar faces, etc.
 *    — no false-positive trims on flat geometry), or a `ruled` face
 *    that is flat (`isEffectivelyPlanar`),
 *  - either endpoint's UV inversion fails (degenerate rulings),
 *  - the two endpoints project to the same `(u, v)` (degenerate), or
 *  - the candidate trim cannot be tessellated on the host.
 *
 * Pure decision helper — performs no topology mutation.
 *
 * @param originPos - Chord origin world position (on the host surface).
 * @param destPos - Chord destination world position (on the host surface).
 * @param host - The ruled host face the chord lies on.
 * @returns The `SurfaceTrim` to attach (curving edge), or `null`
 *          to keep an exact straight `LINE_CURVE`.
 *
 * @internal
 */
export function surfaceTrimForChord(
    mesh: HalfEdgeMesh,
    originPos: Vector3,
    destPos: Vector3,
    host: Face,
): SurfaceTrim | null {
    // ADR-026 §G slice 3 — a `trimmed-rail` face is read on its rail
    // view (same id, the surface by value); a rail pair on itself.
    const rails = railHostOf(host);
    if (!rails || !hasRails(rails.surface)) return null;
    // A flat quad tagged `ruled` (ADR-003) is a plane: the chord is
    // the line drawn on it. Its bilinear `(u, v)` is not affine unless
    // the quad is a parallelogram, so a `uv-line` there would bow off
    // the chord and be kept as a trim, on a face the next split of its
    // outline re-tags `planar` (rule 15; found by the tool fuzzer).
    if (rails === host && editLane().isEffectivelyPlanar(mesh, host)) return null;
    // The same holds where a rail is curved but both lie in one plane: a
    // flat region of a sheet cut by a circle, ruled from a line to an
    // arc. A line drawn there is straight, and the next split of the
    // face re-tags it `planar`, leaving the trim with a host that has no
    // rails (found by the tool fuzzer).
    if (rails === host ? isFlatRuledFace(mesh, host) : isFlatTrimmedRail(host)) return null;

    const uvA = mesh.projectPointToRuledUV(originPos, rails);
    const uvB = mesh.projectPointToRuledUV(destPos, rails);
    if (!uvA || !uvB) return null;

    // On-surface gate: both endpoints must actually lie on the named
    // host patch, else the UV inversion is meaningless (the chord
    // belongs to a different face). `distSq` is the squared residual
    // to the patch returned by the inversion.
    const hostScale = surfaceTrimHostScale(mesh, host);
    const onSurfTol = SURFACE_TRIM_ON_SURFACE_REL * hostScale;
    if (uvA.distSq > onSurfTol * onSurfTol) return null;
    if (uvB.distSq > onSurfTol * onSurfTol) return null;

    // Degenerate: both endpoints project to the same parameter point
    // (zero-length trim). Keep the line.
    const du = uvA.u - uvB.u;
    const dv = uvA.v - uvB.v;
    if (du * du + dv * dv < UV_ZERO_SQ) return null;

    // On a closed band (both rails self-loops: a
    // full-circle wall) `u = 0` and `u = 1` are the same ruling, and
    // each endpoint projects independently into `[0, 1)`. A chord
    // straddling the seam would then be stored the LONG way round.
    // Store it continuous across the seam instead (`|Δu| ≤ ½`, the
    // ADR-026 S-b reading): the destination's `u` may leave
    // `[0, 1)`, which every trim consumer already evaluates the
    // short way (the rails wrap).
    let uEnd = uvB.u;
    const { railA, railB } = rails.surface;
    if (railA.twin?.vertex === railA.vertex && railB.twin?.vertex === railB.vertex) {
        if (uEnd - uvA.u > 0.5) uEnd -= 1;
        else if (uvA.u - uEnd > 0.5) uEnd += 1;
    }

    const candidate: SurfaceTrim = {
        type: 'surface-trim',
        hostFaceId: host.id,
        uvCurve: {
            type: 'uv-line',
            start: [uvA.u, uvA.v],
            end: [uEnd, uvB.v],
        },
    };

    // Tessellate the candidate trim ON the host and measure how far
    // its on-surface samples stray from the straight chord. A ruling
    // (vertical edge) hugs the chord (deviation ~0); a curving edge
    // (horizontal edge) bulges out to the surface sagitta.
    const onSurface = tessellateSurfaceTrim(candidate, rails, mesh);
    if (!onSurface || onSurface.length < 2) return null;

    const chord = new Vector3().subVectors(destPos, originPos);
    const chordLen2 = chord.lengthSq();
    // Zero sentinel relative to the ends' magnitude — guards the division below.
    const chordZero = ZERO_LENGTH_REL * Math.max(
        Math.abs(originPos.x), Math.abs(originPos.y), Math.abs(originPos.z),
        Math.abs(destPos.x), Math.abs(destPos.y), Math.abs(destPos.z),
    );
    const chordIsZero = chordLen2 <= chordZero * chordZero;
    let maxDevSq = 0;
    for (const p of onSurface) {
        // Perpendicular distance from sample `p` to the infinite line
        // through originPos→destPos.
        if (chordIsZero) {
            maxDevSq = Math.max(maxDevSq, p.distanceToSquared(originPos));
            continue;
        }
        const t =
            new Vector3().subVectors(p, originPos).dot(chord) / chordLen2;
        const proj = originPos.clone().addScaledVector(chord, t);
        maxDevSq = Math.max(maxDevSq, p.distanceToSquared(proj));
    }

    const tol = surfaceTrimRulingTolerance(mesh, host);
    if (maxDevSq <= tol * tol) return null; // chord on surface → keep line
    return candidate;
}

/**
 * ADR-026 Phase 4 — re-tag an already-created straight edge as a
 * {@link SurfaceTrim} when its chord deviates from the ruled host
 * surface it was drawn on (a horizontal window edge bending across a
 * cylinder), leaving it an exact {@link LINE_CURVE} otherwise (a
 * vertical edge that is itself a surface ruling).
 *
 * This is the authoring post-pass for "draw a line on a curved
 * wall" (ADR-026 §Decision 3 / Phase 4). The window-authoring
 * gesture creates its edges via the normal {@link makeFaceEdge} /
 * {@link makeFaceEdgeWithCrossings} path (so ADR-006 H2 inner-loop
 * routing and edge-crossing splits are unchanged); this method then
 * upgrades the curve descriptor on the edges that share a ruled
 * host. Because the trim is *descriptor-level* metadata on the
 * half-edge pair (no topology change), re-tagging is safe whether
 * the edge is a wire, a boundary, or an inner-loop chord.
 *
 * The shared {@link SurfaceTrim} object is set on BOTH half-edges of
 * the pair (twin-sharing, same convention as arc / Bezier edges), so
 * tessellation resolves direction via the existing origin/dest
 * heuristic.
 *
 * @param he - The straight half-edge to consider (its `.curve` and
 *        its twin's `.curve` are overwritten when it curves). A
 *        non-line edge is left untouched (returns `false`).
 * @param host - The ruled host face the edge was drawn on (from the
 *        tool's snapping face hit).
 * @returns `true` iff the edge was re-tagged as a `SurfaceTrim`.
 *
 * @internal
 */
export function retagEdgeAsSurfaceTrim(mesh: HalfEdgeMesh, he: HalfEdge, host: Face): boolean {
    // Only plain straight lines are candidates — never clobber an
    // arc / Bezier / existing-trim curve.
    if (he.curve.type !== 'line') return false;
    if (!he.twin) return false;
    const originPos = he.twin.vertex.position;
    const destPos = he.vertex.position;
    const trim = mesh.surfaceTrimForChord(originPos, destPos, host);
    if (!trim) return false;
    // Twin-sharing: both halves reference the same SurfaceTrim object.
    // ADR-026 §4c.4.2 — every op that creates a trim binds its
    // resolved-host cache.
    bindSurfaceTrimHost(trim, host);
    setEdgeCurve(he, trim);
    // The edge was indexed as the straight line it was drawn as.
    mesh.reindexEdgePair(he);
    return true;
}

/**
 * ADR-109 phase 4 — makeDigonArcEdge splices `.next` by hand at `v1` and `v2`
 * and derives the ring from the threading, so the detached wires there
 * are threaded for it (`attachWiresAt`) and detached again after.
 *
 * @internal
 */
export function makeDigonArcEdge(
    mesh: HalfEdgeMesh,
    v1: Vertex,
    v2: Vertex,
    existing: HalfEdge,
    curve: EdgeCurve,
): HalfEdge {
    if (curve.type === 'arc' && v1 !== v2) turnLooseRingsToLens(mesh, existing, curve);
    const bound = mesh.loopWalkBound();
    const wires = attachWiresAt(v1 === v2 ? [v1] : [v1, v2], bound, 'makeDigonArcEdge');
    const out = makeDigonArcEdgeThreaded(mesh, v1, v2, existing, curve);
    detachFreeWires(wires, (h) => mesh.halfEdges.has(h.id), bound, 'makeDigonArcEdge');
    return out;
}

/**
 * Builds a digon face from an existing wire edge and a new parallel
 * arc edge between the same two vertices.
 *
 * Topology produced (existing edge = b1/b2; new arc edge = a1/a2):
 *
 *   - Inside cycle (the new face):  a1 → b2 → a1
 *   - Outside cycle (no face):      b1 → a2 → b1
 *
 * The existing wire edge is folded into the inside loop on one side
 * and the outside loop on the other. The new arc lives in the same
 * plane as the resulting face — its `arc.normal` becomes the face
 * normal for shading.
 *
 * @param v1 - First vertex (origin of edgeA).
 * @param v2 - Second vertex (destination of edgeA).
 * @param existing - The pre-existing wire half-edge from v1 → v2.
 * @param curve - Arc curve for the new parallel edge.
 * @returns The new arc half-edge (a1, oriented v1 → v2).
 *
 * @internal
 */
function makeDigonArcEdgeThreaded(
    mesh: HalfEdgeMesh,
    v1: Vertex,
    v2: Vertex,
    existing: HalfEdge,
    curve: EdgeCurve,
): HalfEdge {
    // The existing edge: b1 = existing (v1→v2), b2 = its twin (v2→v1).
    // b1 is intentionally NOT modified post-fix — its outer-cycle
    // pointers were already set by `sortEdgesAtVertex` at the OTHER
    // endpoint and must survive the digon. We name it here only for
    // the symmetric reference in the comment block below.
    void existing;
    const b2 = existing.twin;
    if (!b2) throw new Error('makeDigonArcEdge: existing edge has no twin');

    // Capture b2's pre-digon outer-cycle neighbors BEFORE clobbering.
    //
    // Rotation-closure family fix (the root cause). When v1/v2 have
    // degree > 1 on the pre-existing wire (e.g. the middle sub-arc
    // of an arc-arc lens after `splitEdgesByCutter` partitioned arc
    // A at two crossings — the reproducer for all four prior changes),
    // the previous hard-wired "outside loop"
    // (`b1.next = a2; a2.next = b1`) assumed the wire was an isolated
    // degree-2 pair. At higher degree, b2's `.next` pointer carried
    // the rotation's link to b1's CCW-predecessor at v1; overwriting
    // it to `a1` (per F's inside loop) without rerouting that link
    // through a2 left the vertex rotation in a 2-cycle (`b1 ↔ a1`)
    // that excluded the rest of the fan. The bounded walkers in
    // `findHalfEdge` / `findCommonFace` / `getFaceHalfEdges` /
    // `getFaceVertices` / `getConnectedComponent` papered over mesh
    // by capping the walk, but the underlying rotation was still
    // corrupt — `validateMesh` rule 11 catches it.
    //
    // The fix: a2 inherits b2's outer-cycle slot. b2 leaves the
    // outer cycle (joins F), and the predecessors/successors that
    // used to point to b2 in the outer-face .next chain now point
    // to a2. b1 stays in the outer cycle untouched (its .next and
    // .prev were already set by `sortEdgesAtVertex` at the OTHER
    // endpoint, so we must not overwrite them here).
    const oldB2Next = b2.next!;
    const oldB2Prev = b2.prev!;

    // Create the new parallel arc edge pair: a1 = v1→v2, a2 = v2→v1.
    const { h1: a1, h2: a2 } = mesh.createHalfEdgePair(v1, v2, curve);

    // Wire the inside loop: a1 → b2 → a1
    a1.next = b2;
    b2.prev = a1;
    b2.next = a1;
    a1.prev = b2;

    // Splice a2 into the outer cycle at b2's old slot. (At degree 2,
    // oldB2Next === b1 and oldB2Prev === b1, so mesh degenerates to
    // the original `b1 ↔ a2` cycle — degree-2 behavior is unchanged.)
    a2.next = oldB2Next;
    oldB2Next.prev = a2;
    a2.prev = oldB2Prev;
    oldB2Prev.next = a2;
    writeRingFromThreading([a1, b2, a2, oldB2Prev]); // ADR-109 phase 1

    // Make sure the vertex pointers reference an outgoing half-edge
    // that still exists (the existing wire pointers may have been
    // reset by the wiring above, but they're still valid since we
    // only changed next/prev, not which edges originate at v).
    if (!v1.halfEdge || !mesh.halfEdges.has(v1.halfEdge.id)) v1.halfEdge = a1;
    if (!v2.halfEdge || !mesh.halfEdges.has(v2.halfEdge.id)) v2.halfEdge = a2;

    // Build the digon face on the inside loop.
    const face: Face = newFace({ id: newEntityId(), outerLoop: a1, innerLoops: [], surface: { kind: 'planar' } });
    a1.face = face;
    b2.face = face;
    mesh.faces.set(face.id, face);
    mesh.indexFace(face);

    return a1;
}

/**
 * Whether an edge at `v` has a face on either side. A two-edge face is not
 * spliced in there by hand: the face at the corner can stand between the
 * two edges in the ring. The second edge is drawn as a wire, and the loop
 * is filled from its plane's arrangement.
 *
 * @internal
 */
export function atFace(mesh: HalfEdgeMesh, v: Vertex): boolean {
    return collectVertexFans(v, mesh.loopWalkBound(), 'atFace').flat().some((h) => h.face !== null || h.twin?.face != null);
}

/**
 * ADR-109 phase 4 — makeDigonLineEdge splices `.next` by hand at `v1` and `v2`
 * and derives the ring from the threading, so the detached wires there
 * are threaded for it (`attachWiresAt`) and detached again after.
 *
 * @internal
 */
export function makeDigonLineEdge(
    mesh: HalfEdgeMesh,
    v1: Vertex,
    v2: Vertex,
    existing: HalfEdge,
): HalfEdge {
    const bound = mesh.loopWalkBound();
    const wires = attachWiresAt(v1 === v2 ? [v1] : [v1, v2], bound, 'makeDigonLineEdge');
    const out = makeDigonLineEdgeThreaded(mesh, v1, v2, existing);
    detachFreeWires(wires, (h) => mesh.halfEdges.has(h.id), bound, 'makeDigonLineEdge');
    return out;
}

/**
 * Builds a digon face from an existing CURVED wire edge and a new
 * parallel LINE edge between the same two vertices. Line-edge
 * sibling of {@link makeDigonArcEdge} — closes an earlier bug.
 *
 * Topology produced (existing curved edge = b1/b2; new line edge =
 * a1/a2):
 *
 *   - Inside cycle (the new face):  a1 → b2 → a1
 *   - Outside cycle (no face):      b1 → a2 → b1
 *
 * The existing curved wire is folded into the inside loop on one
 * side and the outside loop on the other; the new line becomes the
 * chord of the digon. Surface kind is `planar` — the curved edge
 * and its chord lie in a common plane by construction (line + arc
 * are coplanar; line + Bezier is coplanar iff the Bezier is, which
 * is the only case `makeFaceEdgeWithCrossings` will reach here).
 *
 * @param v1 - First vertex (origin of the new line edge a1).
 * @param v2 - Second vertex (destination of a1).
 * @param existing - The pre-existing curved wire half-edge from
 *        v1 → v2 (`isArc` or `isBezier` curve).
 * @returns The new line half-edge (a1, oriented v1 → v2).
 *
 * @internal
 */
function makeDigonLineEdgeThreaded(
    mesh: HalfEdgeMesh,
    v1: Vertex,
    v2: Vertex,
    existing: HalfEdge,
): HalfEdge {
    // The existing edge: b1 = existing (v1→v2), b2 = its twin (v2→v1).
    // b1 is intentionally NOT modified post-fix (see `makeDigonArcEdge`).
    void existing;
    const b2 = existing.twin;
    if (!b2) throw new Error('makeDigonLineEdge: existing edge has no twin');

    // Capture b2's pre-digon outer-cycle neighbors BEFORE clobbering.
    // See `makeDigonArcEdge` for the full explanation — same bug,
    // same fix. The original hard-wired `b1.next = a2; a2.next = b1`
    // assumed degree-2; at higher degree it broke the rotation by
    // overwriting b2's pointer to b1's CCW-predecessor.
    const oldB2Next = b2.next!;
    const oldB2Prev = b2.prev!;

    // Create the new parallel LINE edge pair: a1 = v1→v2, a2 = v2→v1.
    // No `curve` argument — `createHalfEdgePair` defaults to the
    // shared `LINE_CURVE` sentinel.
    const { h1: a1, h2: a2 } = mesh.createHalfEdgePair(v1, v2);

    // Wire the inside loop: a1 → b2 → a1
    a1.next = b2;
    b2.prev = a1;
    b2.next = a1;
    a1.prev = b2;

    // Splice a2 into the outer cycle at b2's old slot. (At degree 2,
    // oldB2Next === b1 and oldB2Prev === b1, so mesh degenerates to
    // the original `b1 ↔ a2` cycle — degree-2 behavior is unchanged.)
    a2.next = oldB2Next;
    oldB2Next.prev = a2;
    a2.prev = oldB2Prev;
    oldB2Prev.next = a2;
    writeRingFromThreading([a1, b2, a2, oldB2Prev]); // ADR-109 phase 1

    // Make sure the vertex pointers reference an outgoing half-edge
    // that still exists.
    if (!v1.halfEdge || !mesh.halfEdges.has(v1.halfEdge.id)) v1.halfEdge = a1;
    if (!v2.halfEdge || !mesh.halfEdges.has(v2.halfEdge.id)) v2.halfEdge = a2;

    // Build the digon face on the inside loop.
    const face: Face = newFace({ id: newEntityId(), outerLoop: a1, innerLoops: [], surface: { kind: 'planar' } });
    a1.face = face;
    b2.face = face;
    mesh.faces.set(face.id, face);
    mesh.indexFace(face);

    return a1;
}

/**
 * Creates a closed circular arc edge as a single-vertex monogon and
 * builds the enclosed disk face directly.
 *
 * Topology produced:
 *   - 1 new vertex at center + radius * refAxis (the t=0 point of the arc)
 *   - 1 half-edge pair (h1, h2), both pointing from the vertex to itself
 *   - h1.next = h1, h1.prev = h1  (length-1 inside-face cycle)
 *   - h2.next = h2, h2.prev = h2  (length-1 outside cycle, no face)
 *   - 1 disk face with halfEdge = h1
 *
 * The full ArcCurve has sweepAngle = 2π and is shared by both halves
 * of the pair (same convention as ordinary arc edges).
 *
 * Bypasses {@link detectFace} entirely — the face is constructed
 * directly because length-1 cycles are otherwise rejected as
 * degenerate by the generic detector.
 *
 * @param center - World-space center of the circle.
 * @param radius - Radius (must be > 0).
 * @param normal - Plane normal (will be normalized).
 * @param seamAxis - Optional direction from the center to the circle's
 *        one vertex (its t=0 point). Projected into the plane; when it
 *        is absent or along the normal a stable axis is picked.
 * @returns The new vertex, edge, and face.
 *
 * @internal
 */
export function makeCircleEdge(
    mesh: HalfEdgeMesh,
    center: Vector3,
    radius: number,
    normal: Vector3,
    seamAxis?: Vector3,
): { vertex: Vertex; edge: HalfEdge; face: Face } {
    // Zero sentinel: a radius within the center's rounding puts the circle's
    // one vertex on its center. Measured against the rounding, not the
    // distance from the origin (a 1 circle at 1e9 is a circle).
    const centerMag = Math.max(Math.abs(center.x), Math.abs(center.y), Math.abs(center.z));
    if (!(radius > coordinateFloor(centerMag))) {
        throw new Error('makeCircleEdge: radius must be > 0');
    }

    // Build the local frame: refAxis is any unit vector perpendicular
    // to the normal. We pick a stable choice via the canonical
    // up-vector cross-product (with a fallback for the degenerate
    // axis-aligned case).
    const n = normal.clone().normalize();
    let up = new Vector3(0, 0, 1);
    if (Math.abs(n.dot(up)) > 0.99) up = new Vector3(0, 1, 0);
    let refAxis = new Vector3().crossVectors(up, n).normalize();
    if (seamAxis) {
        const inPlane = seamAxis.clone().addScaledVector(n, -seamAxis.dot(n));
        if (inPlane.lengthSq() > TOLERANCES.inPlaneProjectionLengthSq) refAxis = inPlane.normalize();
    }

    // Re-normalize the (normal, refAxis) basis on construction —
    // the cross-product yields a unit vector by definition, but
    // chained Vector3.normalize() calls in floating-point can drift
    // the orthogonality at the ULP boundary. This guarantees the
    // arc invariants hold.
    const arc: ArcCurve = normalizeArcBasis({
        type: 'arc',
        center: center.clone(),
        normal: n,
        radius,
        startAngle: 0,
        sweepAngle: Math.PI * 2,
        refAxis,
    });

    // The single vertex sits at the t=0 point on the arc. Use the
    // arc's stored refAxis (post-normalization) so the vertex stays
    // on-circle in the case where Gram–Schmidt nudged refAxis.
    const startPos = center.clone().addScaledVector(arc.refAxis, radius);
    const v = mesh.addVertex(startPos);

    // Build the self-loop half-edge pair.
    const h1: HalfEdge = newHalfEdge({
        id: newEntityId(),
        vertex: v,
        twin: null,
        next: null,
        prev: null,
        rotationNext: null,
        radialNext: null,
        face: null,
        curve: arc,
    });
    const h2: HalfEdge = newHalfEdge({
        id: newEntityId(),
        vertex: v,
        twin: null,
        next: null,
        prev: null,
        rotationNext: null,
        radialNext: null,
        face: null,
        curve: arc,
    });
    h1.twin = h2;
    h2.twin = h1;
    // Curve sense (plan 2026-11-25): the disc's half walks the circle
    // forward, counterclockwise about `normal`; the loose rim's back.
    storeSelfLoopSense(h1, h2);
    // Each half-edge is its own length-1 face cycle.
    h1.next = h1;
    h1.prev = h1;
    h2.next = h2;
    h2.prev = h2;
    writeRingFromThreading([h1]); // ADR-109 phase 1: ring h1 → h2 → h1

    mesh.halfEdges.set(h1.id, h1);
    mesh.halfEdges.set(h2.id, h2);
    v.halfEdge = h1;

    // Spatial index entries for both halves (use the vertex position
    // — for a closed loop the start/end coincide).
    mesh.spatialIndex.insert({
        id: h1.id,
        position: v.position,
        type: 'edge',
        start: v.position,
        end: v.position,
    });
    mesh.spatialIndex.insert({
        id: h2.id,
        position: v.position,
        type: 'edge',
        start: v.position,
        end: v.position,
    });

    // Build the disk face directly. The inside loop is just h1.
    const face: Face = newFace({ id: newEntityId(), outerLoop: h1, innerLoops: [], surface: { kind: 'planar' } });
    h1.face = face;
    mesh.faces.set(face.id, face);
    // Spatial index by the true geometric center, not by a vertex
    // average (which would land on the rim for a monogon).
    mesh.spatialIndex.insert({
        id: face.id,
        position: center.clone(),
        type: 'face',
    });

    return { vertex: v, edge: h1, face };
}
