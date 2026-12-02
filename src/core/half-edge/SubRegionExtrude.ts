/**
 * ADR-026 Phase 2 — sub-region offset on ruled hosts.
 *
 * This module owns the three layers of the Phase 2 capability:
 *
 *  1. {@link carveSubRegionThroughHost} — the composer-substrate
 *     *through-cut* (Phase 2 MVP). Sweeps an arbitrary polygon's corners
 *     and Boolean-subtracts to punch a window through a wall.
 *  2. {@link extrudeFaceSubRegionBump} — the kernel-native sub-thickness
 *     *bump* (Phase 2 (a) planar + (a-curved)). Translates an inscribed
 *     face along the host's per-vertex surface normal (curvature-
 *     following on curved hosts; the planar Newell fast-path on faceted
 *     ones), building ruled side strips — no Boolean.
 *  3. {@link subRegionOffset} — Phase 2 **(b)**, the unifying
 *     dispatcher. ONE user-facing operation that measures the inward
 *     wall depth at the sub-region ({@link measureSubRegionWallDepth})
 *     and routes to the bump (sweep stays inside the wall) or the
 *     through-cut (sweep crosses the opposite wall) automatically.
 *
 * `carveSubRegionThroughHost` is also the companion to
 * the extrude tool: that one sweeps a face's OUTER loop
 * and Boolean-subtracts to pocket a solid. This one sweeps an arbitrary
 * polygon's corners and Boolean-subtracts to punch a through-cut window —
 * the user-facing capability ADR-026 captures as "cut a window through a
 * curved wall".
 *
 * ## MVP scope
 *
 * - **Through-cut only.** The sub-thickness "outward bump" case (a
 *   shallow bump on the inner loop without piercing the opposite
 *   wall) is deferred to a follow-up sub-phase that needs per-vertex
 *   normal computation on a ruled host. Phase 2 MVP routes everything
 *   through the composer-substrate `composePolyhedral`, the same path
 *   `carvePocketIntoSolid` already uses for the outer-loop case.
 * - **Faceted hosts (chord-line accuracy).** Phase 1 verified that
 *   inscribing a window on a faceted-prism cylinder wall works via
 *   `detectFace` + ADR-006 H2 hole-routing. This MVP closes the loop
 *   by punching the window through. Geometric fidelity is chord-line —
 *   the faceted-prism quads stay straight, which ADR-026 §"Decision 1"
 *   marks as acceptable for the MVP.
 * - **Decoupled from inner-loop authoring.** The function takes the
 *   window's corner positions directly. Callers compose this with
 *   Phase 1's authoring step in either order: author the inner loop
 *   first to visualize the cut, OR feed the corners straight to the
 *   carve. The composer-substrate's `halfEdgeToMeshGL` converter
 *   doesn't yet handle hosts that already carry inner loops — using
 *   the corners-directly API sidesteps that limitation. (The
 *   converter's inner-loop earcut pass is a separate sub-phase; see
 *   the ADR-026 Phase 2 follow-up note.)
 *
 * The Phase 3 `SurfaceTrim` edge variant (ADR-026 §3) lifts the
 * fidelity from chord-line to UV-space trim curves; until then the
 * window's edges are straight segments on each quad sub-face. That's
 * acceptable for typical window-sized features.
 *
 * ## Geometric direction convention
 *
 * The corner array's Newell normal determines the sweep direction.
 * `addPolygonPrismShell` extrudes along the corner array's natural
 * Newell normal × `sign(depth)`. For a window that should carve
 * INWARD into a faceted cylinder wall:
 *
 *   - Pass corners in CW order from outside the host (matching how
 *     ADR-006 orients inner loops), and a POSITIVE `depth`. The
 *     CW corners' Newell normal points INWARD; the prism extends
 *     INWARD; the Boolean subtraction punches inward.
 *   - Equivalently, pass corners in CCW order (matching how the host's
 *     outer loops are oriented) with a NEGATIVE `depth`. Either form
 *     gives the same swept prism.
 *
 * The function does not infer the direction from the host's geometry
 * — it trusts the caller to pass the right winding + sign. Tools
 * wiring this in should compute the host face's outward normal,
 * compare with the corner array's Newell normal, and pass the right
 * sign accordingly.
 */

import { Matrix4, Ray, Vector3 } from 'three';
import { toVector3, type Vec3Like, type Vec3Out } from '../math/Vec3Like';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { HalfEdgeMesh as HalfEdgeMeshClass } from './HalfEdgeMesh';
import { addCurvedPolygonPrismShell, addPolygonPrismShell } from './CuboidBuilder';
import type { EdgeCurveJSON } from './EdgeCurve';
import { TOLERANCES } from '../math/KernelTolerances';
import { composePolyhedralSyncIfReady, liveComposerReady } from './LiveComposer';
import { cutterSpanInAir } from './OffsetPlan';
import { detectSubRegionDispatch } from './SubRegionDispatch';
import { isEffectivelyPlanar, normalAt, raycastFace } from './RuledSurface';
import { densifyLoop, isAdmissibleLoopLength, isShortLoop } from './ShortCurvedLoop';
import { DevelopedTrimRejection, developedArcImplOrNull } from './DevelopedArcCore';
import { isIntrinsicDiscFace } from './HostPatchCore';
import { railHostOf } from './RailHostView';
import { ruleTrimStrips } from './SubRegionBumpStrips';
import { ringNext } from './VertexRing';
import { loopOperandScale } from './PointLocation';
import { onSurfaceUV } from './OnSurfaceUV';
import { degenerateDistanceFloor, scaleFor } from '../math/ScaleRelativeTolerance';
import { MAX_BOUNDARY_WALK_STEPS } from './FaceBounds';
import { ANGULAR_RESOLUTION_SQ, RESOLUTION_REL } from '../math/tolerances/basis';
import { FACE_NORMAL_AREA_REL, WINDOW_RAY_NUDGE_REL } from '../math/tolerances/halfEdge';
// Registers the face builders `HalfEdgeMesh`'s facade calls (`CurvedSurfaceBuildersCore.ts`).
import './CurvedSurfaceBuilders';
import { DegenerateFaceNormal } from './DegeneracyErrors';

/**
 * The extent of the loop `start` is on (its `.next` chain), a circle's
 * diameter counted: what a sub-region's degenerate-distance gate scales
 * with (ADR-083 D2).
 */
function subRegionLoopScale(start: HalfEdge): number {
    const loop: HalfEdge[] = [];
    let h: HalfEdge | null = start;
    do {
        loop.push(h);
        h = h.next;
    } while (h && h !== start && loop.length < MAX_BOUNDARY_WALK_STEPS);
    return loopOperandScale(loop);
}

/**
 * The frame a prism cutter over `corners` is square to (frame → model):
 * origin at the first corner, z along the outline's Newell normal (the
 * sweep), x along its longest edge. `undefined` for a degenerate outline.
 * Pass it to `composePolyhedralSyncIfReady`.
 * @internal
 */
export function cutterFrame(corners: ReadonlyArray<Vector3>): Matrix4 | undefined {
    const z = new Vector3();
    let x = new Vector3();
    for (let i = 0; i < corners.length; i++) {
        const a = corners[i];
        const b = corners[(i + 1) % corners.length];
        z.x += (a.y - b.y) * (a.z + b.z);
        z.y += (a.z - b.z) * (a.x + b.x);
        z.z += (a.x - b.x) * (a.y + b.y);
        const edge = b.clone().sub(a);
        if (edge.lengthSq() > x.lengthSq()) x = edge;
    }
    // Twice the outline's area against its longest edge squared: an
    // outline with no area to speak of has no normal to square a frame to.
    if (!(z.length() > TOLERANCES.sinThetaDegeneracy * x.lengthSq())) return undefined;
    z.normalize();
    x.addScaledVector(z, -x.dot(z)).normalize();
    const y = new Vector3().crossVectors(z, x);
    return new Matrix4().makeBasis(x, y, z).setPosition(corners[0]);
}

/**
 * Cut a through-window in a host mesh, given the window's outline as
 * an array of corner positions.
 *
 * Preconditions:
 *  - `corners.length >= 3` (degenerate-polygon throw otherwise).
 *  - The corners form a non-degenerate planar polygon (Newell normal
 *    of non-zero magnitude — checked by `addPolygonPrismShell`).
 *  - `|depth| > 1e-9` — the absolute through-cut depth.
 *  - `host` has no inner loops on any face (the composer-substrate's
 *    converter doesn't yet handle holed input; see scope note above).
 *
 * Side-effect contract: success mutates `host` in place by replacing
 * its topology with the composed `host − sweptPrism` result. Failure
 * leaves `host` untouched (validation throws before any mutation; a
 * composer-bridge-not-ready response returns `false` without mutation).
 *
 * @param host - The mesh the window is being punched into. Must not
 *        carry any inner loops at call time; if Phase 1's authoring
 *        step has been used to inscribe a loop, the caller should
 *        either pass a pre-authoring snapshot or accept that the
 *        composer will reject the holed input.
 * @param corners - The window outline. See "Geometric direction
 *        convention" above for winding requirements.
 * @param depth - Signed through-cut depth along the corners' Newell
 *        normal. The sign chooses inward vs. outward sweep; the
 *        magnitude is the depth.
 * @param composeIn - `'cutter-frame'` (the default) composes in the frame
 *        the prism is square to ({@link cutterFrame}), which is what keeps
 *        a cutter whose caps or walls lie in the host's own faces exact
 *        off-axis. `'model-frame'` is for a cutter already in general
 *        position (the disc drill starts clear of its wall and ends past
 *        it): it has no such planes to keep, and the model's frame keeps
 *        whatever its outline shares with the model's axes.
 * @returns `true` on successful carve. Returns `false` only when the
 *        polyhedral composer's WASM bridge isn't loaded yet (the
 *        caller can retry after a few ms).
 * @throws If preconditions fail (degenerate depth, fewer than 3
 *        corners, degenerate corner polygon, composer rejection).
 *
 * @since 2026-Q2
 * @stability experimental
 * @experimental — stable-by target: 2027-Q1
 */
export function carveSubRegionThroughHost(
    host: HalfEdgeMesh,
    cornersIn: ReadonlyArray<Vec3Like>,
    depth: number,
    composeIn: 'cutter-frame' | 'model-frame' = 'cutter-frame',
    curves?: ReadonlyArray<EdgeCurveJSON>,
): boolean {
    const corners = cornersIn.map(toVector3);
    const depthFloor = degenerateDistanceFloor(scaleFor(corners));
    if (!(Math.abs(depth) > depthFloor)) {
        throw new Error(
            `carveSubRegionThroughHost: degenerate depth ${depth} (must be > ${depthFloor})`,
        );
    }
    if (corners.length < 3) throw new Error(`carveSubRegionThroughHost: need at least 3 corners, got ${corners.length}`);

    // Build the swept-prism on a fresh mesh. addPolygonPrismShell
    // checks the Newell-normal magnitude internally and throws on
    // degenerate (collinear) corners. The corners' Newell normal +
    // sign(depth) decides the sweep direction; see the doc comment.
    const sweptMesh = new HalfEdgeMeshClass();
    // A densified outline can have well over 50 corners (loop walks are
    // bounded by the half-edge count); `curves` make it smooth.
    try {
        if (curves) addCurvedPolygonPrismShell(sweptMesh, corners.map((c) => c.clone()), curves, depth);
        else addPolygonPrismShell(sweptMesh, corners.map((c) => c.clone()), depth);
    } catch (err) {
        throw new Error(
            'carveSubRegionThroughHost: failed to build swept-prism volume: ' +
            (err instanceof Error ? err.message : String(err)),
        );
    }

    // Compose: result = host − sweptMesh, in the frame the prism is
    // square to, so its caps and walls and the host faces they lie in
    // keep their planes through manifold's float32 rounding. Same
    // substrate pattern as the offset tool.
    let result;
    try {
        result = composePolyhedralSyncIfReady(
            host,
            sweptMesh,
            undefined,
            composeIn === 'cutter-frame' ? cutterFrame(corners) : undefined,
        );
    } catch (err) {
        throw new Error(
            'carveSubRegionThroughHost: polyhedral composer threw: ' +
            (err instanceof Error ? err.message : String(err)),
        );
    }
    if (!result?.mesh) {
        // WASM bridge not ready yet — caller can retry after a few ms.
        // We don't mutate host in this case (matches the extrude tool's
        // contract for the same not-ready path).
        return false;
    }

    // Strip any `kind: 'interior'` tags on the composed result — same
    // reason as the extrude tool: the
    // composer always tags faces from the negative input as interior,
    // which is wrong for offset-into-self (the new walls are
    // exterior of the resulting through-cut tunnel, not cavity walls).
    for (const f of result.mesh.faces.values()) {
        if (f.kind === 'interior') f.kind = undefined;
    }

    // Replace host's contents with the composed result. JSON round-
    // trip matches the existing pattern in the extrude tool and
    // `offsetSurface`'s post-compose paths.
    host.fromJSON(result.mesh.toJSON());
    return true;
}

/**
 * G3 — kernel-native sub-thickness bump of an inscribed sub-region
 * on a host face.
 *
 * Companion to `carveSubRegionThroughHost` (the Boolean-substrate
 * through-cut). When the user wants to offset an inscribed window
 * by a distance LESS than the host's wall thickness, the result
 * shouldn't punch through — it should produce a step / bump / recess.
 * That's a kernel-native operation: translate the inscribed face's
 * vertices, build side strips between the original and translated
 * positions, leave everything else alone.
 *
 * The inscribed face is identified via `innerLoopHalfEdge.twin.face`
 * — every inner loop on `hostFace` has a corresponding inscribed
 * face on the other side of the inner-loop boundary (it's that
 * inscribed face's outer loop). The user's gesture conceptually
 * targets the inscribed face; the kernel API takes the inner-loop
 * half-edge for symmetry with `carveSubRegionThroughHost`.
 *
 * ## Implementation — planar vs. curved dispatch (ADR-026 Phase 2 a/a-curved)
 *
 * Both paths delegate to `mesh.extrudeFace(inscribedFace, distance)` to
 * build the TOPOLOGY (pillar vertices, side-strip authoring, top/bottom
 * cap relinking). They differ only in the final vertex GEOMETRY:
 *
 * - **Planar host (faceted-prism wall — `isEffectivelyPlanar(host,
 *   hostFace)`).** `extrudeFace`'s single Newell-method normal IS the
 *   host's local normal at every inner-loop vertex (a planar inscribed
 *   loop has a constant normal), so the delegated result is already
 *   geometrically exact. The fast-path returns it untouched — this is
 *   the original G3 behavior, preserved verbatim and un-regressed.
 *
 * - **Genuinely-curved host (ruled surface with non-line rails — e.g. a
 *   monogon-cylinder side face).** The true surface normal varies
 *   **per vertex** along the inner loop, so a single Newell normal
 *   produces a flat-wedge sweep instead of a curvature-following one.
 *   This path (a-curved) computes each inscribed-loop vertex's host
 *   `(u, v)` via `host.projectPointToRuledUV` (the inverse ruled
 *   parameterization, which already resolves the G2 monogon self-loop
 *   ambiguity), asks `RuledSurface.normalAt(host, hostFace, u, v)` for
 *   the **per-vertex** outward surface normal there, and then
 *   repositions each translated (top) vertex to
 *   `basePosition + distance · n̂_vertex`. The side strips are ruled
 *   surfaces between the original inner loop and the per-vertex offset
 *   loop (the topology `extrudeFace` already built; only the endpoint
 *   positions move). The result follows the host's curvature: bumping a
 *   small inscribed rectangle outward on a small-radius cylinder lands
 *   the offset boundary on the expected larger-radius cylinder, not on
 *   a flat plane.
 *
 *   **Why post-reposition rather than a bespoke extrude.** For a
 *   window-sized inscription the inner-loop edges are `LineCurve`
 *   chords (ADR-026 §1 chord-line accuracy), so `extrudeFace`'s top
 *   loop carries no arc / Bezier curves to re-derive — the side faces'
 *   ruled descriptors derive their geometry purely from the (now
 *   per-vertex repositioned) endpoint vertices, so moving the top
 *   vertices is sufficient and keeps the mesh watertight + valid. The
 *   per-vertex `(u, v)` is read from the HOST's rails, which the bump
 *   never mutates, so the projection is captured before the delegated
 *   extrude migrates the inscribed face.
 *
 * @param host - The host mesh.
 * @param hostFace - The face carrying the inner loop. Must have at
 *        least one inner loop.
 * @param innerLoopHalfEdge - A half-edge on the inner loop that
 *        outlines the inscribed sub-region. Its `.face` must equal
 *        `hostFace` (sanity check).
 * @param distance - Signed translation distance. Positive bumps the
 *        inscribed face outward (along the host's outward surface
 *        normal for a curved host, or the inscribed face's Newell
 *        normal for a planar host); negative bumps inward.
 * @returns `{ translatedFace }` — the inscribed face after its
 *          vertices have been translated by `distance`. Callers wanting
 *          the new outer-loop vertices can query
 *          `mesh.getFaceVertices(translatedFace)`.
 * @throws If preconditions fail.
 *
 * @since 2026-Q2
 * @stability experimental
 * @experimental — stable-by target: 2027-Q1
 */
export function extrudeFaceSubRegionBump(
    host: HalfEdgeMesh,
    hostFace: Face,
    innerLoopHalfEdge: HalfEdge,
    distance: number,
): { translatedFace: Face } {
    const bumpFloor = degenerateDistanceFloor(subRegionLoopScale(innerLoopHalfEdge));
    if (!(Math.abs(distance) > bumpFloor)) {
        throw new Error(
            `extrudeFaceSubRegionBump: degenerate distance ${distance} ` +
            `(must be > ${bumpFloor}). For a true through-cut the kernel-native ` +
            'bump path is wrong anyway; route a SNAPSHOTTED pre-authoring ' +
            'mesh to carveSubRegionThroughHost (which requires a holed-' +
            'free host today, hence the snapshot dance).',
        );
    }
    // Face-mismatch check comes BEFORE the "no inner loops" check so a
    // caller who passes the wrong host gets the actually-helpful error
    // message rather than a misleading "this face has no inner loops"
    // (which is true, but not the root cause).
    if (innerLoopHalfEdge.face !== hostFace) {
        throw new Error(
            'extrudeFaceSubRegionBump: innerLoopHalfEdge does not belong ' +
            'to the supplied hostFace (innerLoopHalfEdge.face !== hostFace). ' +
            'Either the wrong face was passed, or the half-edge is on a ' +
            'different face\'s loop.',
        );
    }
    if (hostFace.innerLoops.length === 0) {
        throw new Error(
            'extrudeFaceSubRegionBump: hostFace has no inner loops — ' +
            'nothing to bump. Author an inner loop on the face first ' +
            '(hole-routing via detectFace), then call this ' +
            'function with the inner-loop half-edge.',
        );
    }
    // Confirm innerLoopHalfEdge is on an INNER loop, not the outer one.
    if (hostFace.outerLoop) {
        let h: HalfEdge | null = hostFace.outerLoop;
        do {
            if (h === innerLoopHalfEdge) {
                throw new Error(
                    'extrudeFaceSubRegionBump: innerLoopHalfEdge is on ' +
                    'hostFace\'s OUTER loop, not an inner loop. Pass an ' +
                    'inner-loop half-edge (the bump target is the inscribed ' +
                    'sub-region, not the host face itself).',
                );
            }
            h = h.next;
        } while (h && h !== hostFace.outerLoop);
    }

    // The inscribed face is on the OTHER side of the inner-loop edge.
    // innerLoopHalfEdge.twin walks the inscribed face's outer loop.
    const inscribedFaceCandidate = innerLoopHalfEdge.twin?.face;
    if (!inscribedFaceCandidate) {
        throw new Error(
            'extrudeFaceSubRegionBump: innerLoopHalfEdge.twin has no face. ' +
            'The inner loop is bounded on only one side; expected an ' +
            'inscribed face on the other side (authored via hole-routing).',
        );
    }
    const inscribedFace = inscribedFaceCandidate;
    if (inscribedFace.innerLoops.length > 0) {
        // The inscribed face having its own inner loops is a multi-
        // level inscription. Phase 1 MVP rejects this; the recursive
        // case is a follow-up. (Per review —
        // dropped the carveSubRegionThroughHost fallback suggestion,
        // since that helper also rejects holed-host input today.)
        throw new Error(
            'extrudeFaceSubRegionBump: inscribed face itself has inner ' +
            `loops (${inscribedFace.innerLoops.length}); recursive sub-region ` +
            'bumps are not yet supported. Resolve the nested inscription ' +
            'first (delete the inner loops, or promote them to faces of ' +
            'their own).',
        );
    }

    // ADR-026 4c-7 — a developed-circle disc (a `host-patch` decal) bumps
    // along its host's normal field by DESCRIPTOR: the top rim is the same
    // ring with `offset = distance`, not moved vertices, so the per-vertex
    // reposition below does not apply (`extrudeFace` routes the disc to
    // `DevelopedDiscBump`, which also refuses an offset past the host's
    // focal distance).
    if (isIntrinsicDiscFace(inscribedFace)) {
        const out: { topFace?: Face } = {};
        host.extrudeFace(inscribedFace, distance, out);
        if (!out.topFace) throw new Error('extrudeFaceSubRegionBump: the disc bump produced no cap');
        return { translatedFace: out.topFace };
    }

    // Planar-vs-curved dispatch (ADR-026 Phase 2 a / a-curved). The
    // host face's geometry decides the path: a faceted-prism wall is
    // effectively planar (straight rails, coplanar corners) and the
    // single Newell normal is exact; a genuinely-curved ruled host
    // needs per-vertex surface normals. We capture the curved path's
    // per-vertex host (u, v) + base positions BEFORE the delegated
    // extrude, since the extrude migrates the inscribed face away from
    // the host surface (the host's own rails — which the projection
    // reads — are never mutated by the bump).
    // ADR-026 §G slice 4 — a `trimmed-rail` host is curved by construction
    // and carries its surface by value: it is read through its rail view.
    const railFace = railHostOf(hostFace) ?? hostFace;
    const hostIsCurved = hostFace.surface.kind === 'trimmed-rail' || !isEffectivelyPlanar(host, hostFace);

    // Curved path: capture each inscribed-loop vertex's host (u, v) and
    // its current (on-surface) position, in the SAME loop order that
    // `extrudeFace` returns its top vertices (1:1 after the extrude).
    type CapturedVertex = { base: Vector3; uv: { u: number; v: number } | null };
    let captured: CapturedVertex[] = [];
    if (hostIsCurved) {
        const baseVerts = host.getFaceVertices(inscribedFace, 'outer');
        captured = baseVerts.map((vtx) => ({
            base: vtx.position.clone(),
            uv: onSurfaceUV(host, railFace, vtx.position),
        }));
    }

    // Delegate to the existing whole-face extrude. This produces:
    //   - N pillar vertices + side strips between the inscribed face's
    //     original position and its translated position.
    //   - The inscribed face migrates to the translated position
    //     (now the "top" of the bump).
    //   - The hostFace's inner loop is unchanged (the bump's "rim").
    //
    // `extrudeFace` returns its top vertices in
    // `getFaceVertices(inscribedFace, 'outer')` order — the SAME order
    // we captured `captured` in above — so for the curved path we can
    // reposition each top vertex by index.
    const out: { topFace?: Face } = {};
    const topVertices: Vertex[] = host.extrudeFace(inscribedFace, distance, out);
    if (!out.topFace) {
        throw new Error(
            'extrudeFaceSubRegionBump: extrudeFace did not produce a top ' +
            'face. This is unexpected for an untapered scale=1 extrude on ' +
            'a face without inner loops.',
        );
    }

    if (hostIsCurved) {
        repositionAlongPerVertexNormal(
            host,
            railFace,
            out.topFace,
            topVertices,
            captured,
            distance,
        );
        ruleTrimStrips(host, innerLoopHalfEdge); // the strips over curved trims are ruled
    }

    return { translatedFace: out.topFace };
}

/**
 * ADR-026 Phase 2(a-curved) — reposition each top (translated) vertex of
 * a curved-host sub-region bump from its base on-surface position along
 * the **host's per-vertex outward surface normal**, replacing
 * `extrudeFace`'s single-Newell-normal translation.
 *
 * For each captured base vertex with a valid host `(u, v)`, the new
 * position is `base + distance · normalAt(host, hostFace, u, v)`. The
 * side strips `extrudeFace` already built are ruled between the original
 * inner loop (unchanged) and this offset loop; only the top vertices'
 * positions change, so the topology stays watertight + valid.
 *
 * Robustness: a vertex whose `(u, v)` projection failed, or whose
 * `normalAt` returned a degenerate (zero-length) normal, is **left at
 * the position `extrudeFace` already assigned** (the single-Newell-
 * normal offset) rather than collapsed onto its base — a graceful
 * degradation to the planar approximation for that one vertex. After
 * moving the vertices we re-index the affected faces so their spatial-
 * index centroids track the new geometry.
 *
 * @param topVertices - The top vertices returned by `extrudeFace`, in
 *        `getFaceVertices(inscribedFace, 'outer')` order.
 * @param captured - Per-vertex base position + host `(u, v)`, captured
 *        pre-extrude in the same order as `topVertices`.
 */
function repositionAlongPerVertexNormal(
    host: HalfEdgeMesh,
    hostFace: Face,
    translatedFace: Face,
    topVertices: ReadonlyArray<Vertex>,
    captured: ReadonlyArray<{ base: Vector3; uv: { u: number; v: number } | null }>,
    distance: number,
): void {
    const n = Math.min(topVertices.length, captured.length);
    for (let i = 0; i < n; i++) {
        const cap = captured[i];
        if (!cap.uv) continue; // projection failed → keep Newell offset.
        const normal = normalAt(host, hostFace, cap.uv.u, cap.uv.v);
        // `normalAt` returns a unit normal or zero: the sentinel is dimensionless.
        if (normal.lengthSq() < ANGULAR_RESOLUTION_SQ) continue; // degenerate → keep Newell offset.
        topVertices[i].position
            .copy(cap.base)
            .addScaledVector(normal, distance);
    }

    // Re-index every face touched by the moved top vertices so their
    // spatial-index centroids are recomputed at the new geometry. The
    // translated (top) face plus each side face incident to a top
    // vertex. We re-index by walking each top vertex's incident faces.
    const touched = new Set<Face>();
    touched.add(translatedFace);
    for (let i = 0; i < n; i++) {
        const start = topVertices[i].halfEdge;
        if (!start) continue;
        let h: HalfEdge | null = start;
        let safety = 0;
        do {
            if (h.face) touched.add(h.face);
            if (!h.twin) break;
            // The next outgoing half-edge at the vertex, from the stored
            // ring (ADR-109; the order of `h.twin.next`).
            h = ringNext(h);
            if (++safety > 64) break;
        } while (h && h !== start);
    }
    for (const f of touched) host.reindexFace(f);
}

/**
 * Relative slack on the wall-depth dispatch threshold (ADR-026 Phase
 * 2(b)). The bump-vs-through-cut boundary is `|distance| ≥ wallDepth`;
 * this tolerance pulls the boundary in by `wallDepth · WALL_DEPTH_REL_TOL`
 * so an offset whose magnitude lands *within a hair* of the opposite
 * wall routes to the through-cut rather than to a bump that would leave a
 * near-zero-thickness sliver of host material.
 *
 * **Why relative, not absolute.** Wall depth is a world-space distance
 * that scales with the model (a 0.2 m partition vs a 20 m silo). A fixed
 * absolute epsilon would be invisible on the silo and dominant on the
 * partition. A small *fraction* of the measured depth degrades uniformly
 * across scales. `1e-6` is tight enough that the bump path keeps the
 * whole supported sub-thickness range, yet wide enough to absorb the
 * floating-point noise in the raycast hit distance (`Ray.intersectTriangle`
 * over a tessellated opposite wall) so the boundary decision is stable.
 *
 * **Which side the boundary picks.** The dispatch test is
 * `|distance| >= wallDepth · (1 − WALL_DEPTH_REL_TOL)` → through-cut. So
 * `|distance| == wallDepth` (the exact crossing) routes to the
 * **through-cut**, and the bump path is reserved for strictly-shallower
 * pushes. This is the safe choice: a bump exactly to the far wall would
 * produce a degenerate zero-thickness result, whereas a through-cut at
 * that depth is well-defined (the window just barely punches through) —
 * provided the cutter does not END on the far wall: a cutter cap lying in
 * that wall's plane left the wall in place (a pocket with a zero-thickness
 * floor). `subRegionOffset` therefore carries the cutter past a wall it
 * ends on (`OffsetPlan.cutterSpanInAir`).
 *
 * The value is `TOLERANCES.wallDepthBackoffRel` (ADR-041); this name is
 * kept for the dispatch prose below.
 */
const WALL_DEPTH_REL_TOL = TOLERANCES.wallDepthBackoffRel;

/**
 * Result of {@link measureSubRegionWallDepth} — how far the inscribed
 * sub-region can be pushed INWARD before it crosses the opposite wall of
 * the host solid, plus the measurement frame used.
 *
 * @since 2026-Q2
 * @stability experimental
 * @experimental — stable-by target: 2027-Q1
 */
export interface SubRegionWallDepth {
    /**
     * World-space distance from the inscribed face to the first opposite
     * host face along the **inward** surface normal, or `+Infinity` when
     * no opposite face is hit (the inward ray escapes the solid — e.g. an
     * open sheet, or a measurement-frame degeneracy). This is a geometric
     * property of the host, measured inward regardless of the offset
     * gesture's sign. An inward through-cut is only reachable when this
     * is finite.
     */
    depth: number;
    /**
     * The inward push direction the depth was measured along (unit
     * vector): the negated outward surface normal at the inscribed face's
     * representative point. `null` when the normal could not be derived
     * (the dispatcher then treats the depth as `+Infinity` and bumps).
     */
    inwardNormal: Vec3Out | null;
    /**
     * The inscribed face the measurement originates from
     * (`innerLoopHalfEdge.twin.face`).
     */
    inscribedFace: Face;
}

/**
 * ADR-026 Phase 2(b) — measure the available INWARD wall depth at an
 * inscribed sub-region: how far the sub-region's bump can sweep before it
 * would cross the opposite wall of the host solid.
 *
 * ## Measurement
 *
 * 1. The inscribed face is `innerLoopHalfEdge.twin.face` (the same
 *    derivation {@link extrudeFaceSubRegionBump} uses). Its outer-loop
 *    vertices are the window corners; their centroid is the ray origin.
 * 2. The **outward** surface normal at that centroid is derived from the
 *    host's geometry:
 *      - **Curved host** (`!isEffectivelyPlanar(host, hostFace)`): the
 *        per-vertex–averaged `RuledSurface.normalAt(host, hostFace, u, v)`
 *        over the inscribed corners' host `(u, v)` projections — a
 *        representative outward normal of the curved patch under the
 *        window. (The bump itself follows the true *per-vertex* field;
 *        for the scalar depth a single representative direction is the
 *        right granularity — wall depth is one number.)
 *      - **Planar / faceted host**: the inscribed outer loop's Newell
 *        normal, which points outward for the CCW-from-outside winding
 *        ADR-006 gives inscribed loops. This is exact for a faceted wall
 *        (the inscribed face is coplanar with the host quad).
 * 3. The **inward** direction is the negated outward normal. A ray is
 *    cast from the centroid (nudged a hair inward to clear the origin
 *    face) along the inward normal and tested against **every host face
 *    except the inscribed face and the host wall face the loop sits on**
 *    (those are co-located with the origin and would self-hit). The
 *    nearest hit distance is the wall depth.
 *
 * ## Assumptions & ambiguity handling
 *
 * - **Nearest opposite hit wins.** A non-convex host whose inward ray
 *   pierces several faces is handled by taking the *first* (nearest)
 *   hit — the wall whose crossing first turns the bump into a
 *   through-cut. This is the conservative, correct choice for the
 *   dispatch decision (cross the nearest wall ⇒ through-cut).
 * - **No opposite face ⇒ `+Infinity`.** An open sheet (the inward ray
 *   escapes the solid), or a measurement-frame degeneracy, yields no
 *   hit. The dispatcher reads `+Infinity` as "an inward bump can never
 *   cross a wall here" and routes to the bump. This is safe: a bump that
 *   doesn't cross a wall is exactly what the kernel-native sweep handles.
 *   (Note: the depth is always measured along the INWARD normal — it is
 *   a geometric fact independent of the gesture's sign. The outward case
 *   is handled by the dispatcher's direction check, not by the depth.)
 * - **Representative-normal granularity.** The depth is one scalar along
 *   one representative inward direction. For strongly-curved hosts where
 *   the wall depth varies across the window, this is the depth at the
 *   window's centroid — the dispatch point. A window that grazes a wall
 *   at one corner but not its centroid is out of scope (it would need a
 *   per-corner depth field); the single-scalar dispatch matches the
 *   single-scalar `distance` the operation takes.
 *
 * @param host - The host mesh.
 * @param hostFace - The face carrying the inner loop.
 * @param innerLoopHalfEdge - A half-edge on the host's inner loop
 *        (`.face === hostFace`); its twin bounds the inscribed face.
 * @returns The measured {@link SubRegionWallDepth}.
 * @throws If `innerLoopHalfEdge.twin` has no face (the inner loop is
 *         one-sided — no inscribed face to measure from).
 *
 * @since 2026-Q2
 * @stability experimental
 * @experimental — stable-by target: 2027-Q1
 */
export function measureSubRegionWallDepth(
    host: HalfEdgeMesh,
    hostFace: Face,
    innerLoopHalfEdge: HalfEdge,
): SubRegionWallDepth {
    const inscribedFace = innerLoopHalfEdge.twin?.face;
    if (!inscribedFace) {
        throw new Error(
            'measureSubRegionWallDepth: innerLoopHalfEdge.twin has no face — ' +
            'the inner loop is bounded on only one side, so there is no ' +
            'inscribed face to measure wall depth from.',
        );
    }

    // ADR-026 4c-7 — a developed-circle disc has one corner, so its
    // centroid and Newell normal are chords of the ring. Its probe is
    // analytic (ADR §4c.8): origin `S(centre)`, direction `−N(centre)`,
    // skipping the disc, its host and its own bump stack.
    if (isIntrinsicDiscFace(inscribedFace)) {
        const probe = developedArcImplOrNull()?.bump.wallDepth(host, inscribedFace);
        if (probe) return { depth: probe.depth, inwardNormal: probe.inward, inscribedFace };
    }

    const corners = inscribedOutline(host, inscribedFace);
    if (corners.length < 3) {
        // Degenerate inscribed face — can't form a centroid / Newell
        // normal. Report an unbounded depth so the caller bumps (the
        // bump path will surface the real degeneracy with a precise
        // error if the geometry is truly broken).
        return { depth: Infinity, inwardNormal: null, inscribedFace };
    }

    const centroid = corners
        .reduce((s, c) => s.add(c), new Vector3())
        .divideScalar(corners.length);

    // Outward surface normal at the inscribed window's representative
    // point. Curved hosts: average the per-vertex ruled normal; planar /
    // faceted hosts: the inscribed outer loop's (outward) Newell normal.
    const outward = host.faces.has(hostFace.id) && !isEffectivelyPlanar(host, hostFace)
        ? representativeCurvedOutwardNormal(host, hostFace, corners)
        : outwardNewellNormal(corners);

    if (!outward || outward.lengthSq() < ANGULAR_RESOLUTION_SQ) {
        // No normal to aim the ray; Infinity sent every push to a bump.
        throw new DegenerateFaceNormal('measureSubRegionWallDepth', inscribedFace.id);
    }

    const inwardNormal = outward.clone().negate();

    // Nudge the origin a hair inward so the ray clears the origin /
    // host-wall faces it is co-planar with, then raycast every OTHER
    // face. The nudge is scaled to the geometry so it is invisible at
    // any model scale but always lifts the origin off the coincident
    // faces. ADR-083 D2: the floor is relative to the window's extent
    // (the old absolute 1e-7 at unit extent); the second term keeps it
    // above the float noise of coordinates far from the origin.
    const nudge = Math.max(WINDOW_RAY_NUDGE_REL * (scaleFor(corners) || 1), centroid.length() * RESOLUTION_REL);
    const origin = centroid.clone().addScaledVector(inwardNormal, nudge);
    const ray = new Ray(origin, inwardNormal.clone());

    let nearest = Infinity;
    const hit = new Vector3();
    for (const f of host.faces.values()) {
        // Skip the inscribed face (the origin face) and the host wall
        // face the inscribed loop sits on — both are co-located with the
        // origin and would register a spurious ~0 self-hit.
        if (f === inscribedFace || f === hostFace) continue;
        const fverts = host.getFaceVertices(f);
        if (raycastFace(f, fverts, ray, hit)) {
            const d = hit.distanceTo(origin);
            if (d < nearest) nearest = d;
        }
    }

    // Add the nudge back so `depth` is measured from the true inscribed
    // surface, not the nudged origin (keeps the threshold honest at the
    // sub-nudge scale, which only matters for absurdly tiny models).
    const depth = nearest === Infinity ? Infinity : nearest + nudge;
    return { depth, inwardNormal, inscribedFace };
}

/**
 * The inscribed window's outline as a polygon: its corner positions, or —
 * for a SHORT curved loop (ADR-026 4c-0: an imprinted monogon circle has
 * one corner) — its densified boundary, in the same CCW-from-outside
 * walk. The through-cut prism is then the ring's inscribed polygon, which
 * departs from the true circle by the render chord budget.
 */
function inscribedOutline(host: HalfEdgeMesh, inscribedFace: Face): Vector3[] {
    const edges = host.getFaceHalfEdges(inscribedFace, 'outer');
    if (isShortLoop(edges) && isAdmissibleLoopLength(edges)) return densifyLoop(edges);
    return host.getFaceVertices(inscribedFace, 'outer').map((v) => v.position.clone());
}

/**
 * Outward Newell normal of the inscribed window's corner polygon,
 * normalized. For the CCW-from-outside winding ADR-006 gives inscribed
 * outer loops, this points away from the host material (outward) — the
 * exact host normal for a faceted (planar) wall, where the inscribed
 * face is coplanar with the host quad. Returns `null` if the corners are
 * degenerate (collinear / zero-area).
 */
function outwardNewellNormal(corners: ReadonlyArray<Vector3>): Vector3 | null {
    const n = new Vector3();
    for (let i = 0; i < corners.length; i++) {
        const a = corners[i];
        const b = corners[(i + 1) % corners.length];
        n.x += (a.y - b.y) * (a.z + b.z);
        n.y += (a.z - b.z) * (a.x + b.x);
        n.z += (a.x - b.x) * (a.y + b.y);
    }
    // ADR-083 D2: |Newell| is twice the area, so "zero area" is relative
    // to the corners' extent² (the old 1e-12 at unit extent).
    const extent = scaleFor(corners);
    const len = n.length();
    if (len < FACE_NORMAL_AREA_REL * extent * extent || len === 0) return null;
    return n.divideScalar(len);
}

/**
 * Representative outward surface normal of a CURVED host under the
 * inscribed window: the normalized average of the host's per-vertex
 * ruled normal (`RuledSurface.normalAt`) at each inscribed corner's host
 * `(u, v)` projection. Corners whose projection or `normalAt` fails are
 * skipped. Falls back to the corners' Newell normal when no per-vertex
 * normal could be evaluated (e.g. every projection failed). Returns
 * `null` only when even that fallback is degenerate.
 */
function representativeCurvedOutwardNormal(
    host: HalfEdgeMesh,
    hostFace: Face,
    corners: ReadonlyArray<Vector3>,
): Vector3 | null {
    const acc = new Vector3();
    let count = 0;
    for (const c of corners) {
        const uv = onSurfaceUV(host, hostFace, c);
        if (!uv) continue;
        const n = normalAt(host, hostFace, uv.u, uv.v);
        if (n.lengthSq() < ANGULAR_RESOLUTION_SQ) continue;
        acc.add(n);
        count++;
    }
    if (count > 0 && acc.lengthSq() >= ANGULAR_RESOLUTION_SQ) {
        return acc.normalize();
    }
    // Fallback: the chord-plane Newell normal (still outward for the
    // CCW-from-outside inscribed winding).
    return outwardNewellNormal(corners);
}

/**
 * ADR-026 Phase 2(b) — **the one unified sub-region offset
 * operation.** Automatically dispatches an offset of an inscribed
 * sub-region to either the kernel-native sub-thickness *bump*
 * ({@link extrudeFaceSubRegionBump}) or the composer-substrate
 * *through-cut* ({@link carveSubRegionThroughHost}), by measuring how far
 * the sub-region can sweep inward before it crosses the host's opposite
 * wall.
 *
 * This collapses the two Phase 2 entry points into the single
 * user-facing operation ADR-026 §Status sub-phase (b) describes:
 * *"automatic distance-vs-thickness dispatch — picking bump vs
 * through-cut based on inscribed-radius wall depth."*
 *
 * ## Dispatch rule
 *
 * Let `wallDepth = measureSubRegionWallDepth(...).depth` (the inward
 * distance to the first opposite face; `+Infinity` when none).
 *
 * - **Outward offset (`distance >= 0`)** → always **bump**. An
 *   outward sweep moves into open air; there is no opposite wall in the
 *   outward direction to cross, so the kernel-native curvature-following
 *   sweep is always correct. The measured `wallDepth` (the geometry's
 *   *inward* depth) is not consulted for outward gestures — the dispatch
 *   is direction-aware, so a deep outward push past the far wall's
 *   distance still bumps.
 * - **Inward offset (`distance < 0`)**:
 *     - `|distance| < wallDepth · (1 − {@link WALL_DEPTH_REL_TOL})` →
 *       **bump** (a recess that does not reach the far wall — exact,
 *       curvature-following).
 *     - `|distance| >= wallDepth · (1 − {@link WALL_DEPTH_REL_TOL})` →
 *       **through-cut** (the window punches through; the back wall gains
 *       an inner loop per ADR-006, so the host's hole count `H`
 *       increments).
 *
 * The boundary `|distance| == wallDepth` resolves to the **through-cut**
 * (see {@link WALL_DEPTH_REL_TOL}) — the safe side, since a bump exactly
 * to the far wall would leave a degenerate zero-thickness sliver.
 *
 * ## Sign convention
 *
 * Matches {@link extrudeFaceSubRegionBump} and ADR-014: `distance > 0`
 * bumps the inscribed face **outward** (along the host outward normal);
 * `distance < 0` pushes it **inward**. The through-cut is reached only by
 * an inward gesture; its `carveSubRegionThroughHost` `depth` is derived
 * from `-|distance|` over the inscribed face's outer-loop corners (CCW
 * from outside), which extends the carve prism inward.
 *
 * ## Through-cut substrate note
 *
 * The window is healed out of its wall first ({@link healInscribedFace})
 * and the cutter's two caps are placed in open air
 * (`OffsetPlan.cutterSpanInAir`): it starts a margin above the window
 * and, when the push ends on the far wall, runs a margin past it. A cap
 * lying in a host face's plane, or a cutter wall running along the
 * window's own edges, is where the composer left a zero-thickness floor
 * (exact depth, axis-aligned) or a zero-volume second shell (any frame
 * that is not axis-aligned). A window the heal declines (it carries a
 * hole, or other geometry is attached to its corners) is carved with its
 * loop in place and the flush start, as before. Verified: the result is
 * a single closed shell of genus 1 (one tunnel) — `V − E + F − H = 0`,
 * `validateMesh` clean.
 *
 * @param host - The host mesh. Mutated in place on success (bump: side
 *        strips + translated face; through-cut: replaced topology).
 * @param hostFace - The face carrying the inner loop that outlines the
 *        inscribed sub-region.
 * @param innerLoopHalfEdge - A half-edge on the host's inner loop;
 *        `.face` must equal `hostFace`. Its twin bounds the inscribed
 *        face (the offset target).
 * @param distance - Signed offset distance (see sign convention).
 * @returns A discriminated result reporting which path ran:
 *          `{ path: 'bump', translatedFace }` or
 *          `{ path: 'through-cut', carved }` (`carved` is `false` only
 *          when the composer's WASM bridge wasn't ready — the host is
 *          left untouched and the caller may retry). The measured
 *          `wallDepth` is included for callers that want to surface it.
 * @throws If preconditions fail (the underlying bump / carve / measure
 *         functions throw — degenerate distance, wrong host face, no
 *         inner loops, one-sided inner loop, …).
 *
 * @since 2026-Q2
 * @stability experimental
 * @experimental — stable-by target: 2027-Q1
 */
export function subRegionOffset(
    host: HalfEdgeMesh,
    hostFace: Face,
    innerLoopHalfEdge: HalfEdge,
    distance: number,
):
    | { path: 'bump'; translatedFace: Face; wallDepth: number }
    | { path: 'through-cut'; carved: boolean; wallDepth: number } {
    const offsetFloor = degenerateDistanceFloor(subRegionLoopScale(innerLoopHalfEdge));
    if (!(Math.abs(distance) > offsetFloor)) {
        throw new Error(
            `subRegionOffset: degenerate distance ${distance} (must be > ${offsetFloor}).`,
        );
    }
    // Validate the host-face / inner-loop relationship up front so a
    // misrouted call fails with the same precise message the bump path
    // gives, before any measurement work.
    if (innerLoopHalfEdge.face !== hostFace) {
        throw new Error(
            'subRegionOffset: innerLoopHalfEdge does not belong to the ' +
            'supplied hostFace (innerLoopHalfEdge.face !== hostFace).',
        );
    }

    // ADR-108 D7 — a circle whose geodesic ring has been split.
    const pane = innerLoopHalfEdge.twin?.face;
    const splitRim = pane?.surface.kind === 'host-patch' ? developedArcImplOrNull()?.geodesic.splitRimRefusal(pane) : null;
    if (splitRim) throw new DevelopedTrimRejection('bump-unsupported', splitRim);

    const { depth: wallDepth } = measureSubRegionWallDepth(
        host,
        hostFace,
        innerLoopHalfEdge,
    );

    // ADR-026 4c-8 — a developed-circle disc dispatches through its own
    // classifier: the through-cut threshold is the far wall OR the focal
    // distance (past which no recess exists), and the drill is straight
    // along the center normal ("heal then carve").
    const disc = innerLoopHalfEdge.twin?.face;
    if (disc && isIntrinsicDiscFace(disc)) {
        const plan = developedArcImplOrNull()?.bump.planDisc(host, disc, distance);
        if (plan?.kind === 'through-cut') {
            const { carved } = carveDevelopedDiscThroughHost(host, disc);
            return { path: 'through-cut', carved, wallDepth };
        }
        if (plan?.kind === 'reject') {
            throw new DevelopedTrimRejection(
                plan.code === 'reaches-far-wall' ? 'bump-unsupported' : plan.code,
                plan.reason,
            );
        }
    }

    // Outward gestures never cross a wall → always bump. Inward gestures
    // bump while shallower than the (tolerance-pulled) wall depth.
    const crossesWall =
        distance < 0 &&
        Math.abs(distance) >= wallDepth * (1 - WALL_DEPTH_REL_TOL);

    if (!crossesWall) {
        const { translatedFace } = extrudeFaceSubRegionBump(
            host,
            hostFace,
            innerLoopHalfEdge,
            distance,
        );
        return { path: 'bump', translatedFace, wallDepth };
    }

    // Through-cut: punch the window through. The carve prism is built on
    // the inscribed face's outer-loop corners (CCW from outside); a
    // NEGATIVE depth extends it inward, matching the inward gesture.
    const inscribedFace = innerLoopHalfEdge.twin?.face;
    if (!inscribedFace) {
        // measureSubRegionWallDepth already guarantees this, but the
        // narrowing keeps TS happy and the message precise.
        throw new Error(
            'subRegionOffset: innerLoopHalfEdge.twin has no face — cannot ' +
            'extract the inscribed window corners for the through-cut.',
        );
    }
    const corners = inscribedOutline(host, inscribedFace);
    const outward = outwardNewellNormal(corners);
    if (!outward) {
        // No plane to lift the cutter off (a degenerate outline): the
        // carve reports it.
        const carved = carveSubRegionThroughHost(host, corners, -Math.abs(distance));
        return { path: 'through-cut', carved, wallDepth };
    }
    if (!liveComposerReady()) return { path: 'through-cut', carved: false, wallDepth };

    // The cutter in general position (see `cutterSpanInAir`): when the
    // push ends on the far wall it comes out past it; and the window is
    // healed out of its wall, so no cutter wall runs along an edge the
    // wall already has, and the cutter starts above it. A window the heal
    // declines keeps its loop and the flush start, as before.
    const span = cutterSpanInAir(host, inscribedFace, outward, distance);
    const before = host.toJSON();
    if (!healInscribedFace(host, inscribedFace)) span.lift = 0;
    const lifted = corners.map((c) => c.clone().addScaledVector(outward, span.lift));
    let carved: boolean;
    try {
        carved = carveSubRegionThroughHost(host, lifted, -(span.lift + span.depth));
    } catch (err) {
        host.fromJSON(before);
        throw err;
    }
    if (!carved) host.fromJSON(before);
    return { path: 'through-cut', carved, wallDepth };
}

/**
 * Heal an inscribed face out of its host: delete the face, its boundary
 * edges and its corners, and fill the hole it sat in. The inverse of
 * drawing the loop, so the solid is unchanged; only the host face loses
 * the vertices and edges a cutter with the same outline would otherwise
 * run along.
 *
 * Declines (returns `false`, mesh untouched) unless `face` is a strict
 * inscribed sub-region (`detectSubRegionDispatch`) with no holes of its
 * own and nothing else attached to its corners.
 * @internal
 */
export function healInscribedFace(mesh: HalfEdgeMesh, face: Face): boolean {
    const dispatch = detectSubRegionDispatch(mesh, face);
    if (!dispatch) return false;
    const { hostFace } = dispatch;
    const rim = new Set<HalfEdge>();
    const corners = new Set<Vertex>();
    for (const h of mesh.getFaceHalfEdges(face, 'outer')) {
        if (!h.twin) return false;
        rim.add(h);
        rim.add(h.twin);
        corners.add(h.vertex);
    }
    // Every edge of the mesh has a half-edge keyed on each of its ends,
    // so an edge at a corner that is not the rim's shows up here.
    for (const h of mesh.halfEdges.values()) {
        if (corners.has(h.vertex) && !rim.has(h)) return false;
    }
    let holeIndex = -1;
    for (let li = 0; li < hostFace.innerLoops.length && holeIndex < 0; li++) {
        if (mesh.getFaceHalfEdges(hostFace, li).includes(dispatch.innerLoopHalfEdge)) holeIndex = li;
    }
    if (holeIndex < 0) return false;

    mesh.fillHole(hostFace, holeIndex);
    mesh.faces.delete(face.id);
    mesh.spatialIndex.remove(face.id);
    for (const h of rim) {
        mesh.halfEdges.delete(h.id);
        mesh.spatialIndex.remove(h.id);
    }
    for (const v of corners) {
        mesh.vertices.delete(v.id);
        mesh.spatialIndex.remove(v.id);
    }
    return true;
}

/**
 * ADR-026 4c-8 — drill a developed-circle disc (a circle drawn on a curved
 * wall, or a recess's cap) straight through its wall: heal the imprint,
 * then {@link carveSubRegionThroughHost} with the ring projected along the
 * center normal (`DevelopedDiscThroughCut`, in the developed-arc chunk).
 * This eager wrapper exists so that chunk never imports the composer.
 *
 * @returns `{ carved: false }` only when the composer's WASM bridge was not
 *   ready (the mesh is untouched; retry).
 * @throws {DevelopedTrimRejection} `decal-too-wide-for-straight-cut` /
 *   `through-cut-unsupported`; the mesh is untouched.
 * @internal
 */
export function carveDevelopedDiscThroughHost(host: HalfEdgeMesh, disc: Face): { carved: boolean } {
    const impl = developedArcImplOrNull();
    if (!impl) {
        throw new DevelopedTrimRejection('through-cut-unsupported', 'The curved-wall tools are still loading. Try again in a moment.');
    }
    const res = impl.throughCut.throughCut(
        host,
        disc,
        (mesh, corners, depth, curves) => carveSubRegionThroughHost(mesh, corners, depth, 'model-frame', curves),
    );
    return { carved: res.carved };
}
