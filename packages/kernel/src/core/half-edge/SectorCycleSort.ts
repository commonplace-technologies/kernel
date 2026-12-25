/**
 * SectorCycleSort — the two general vertex sorts: the sector-cycle sort and the legacy tangent-plane sort it falls back to.
 *
 * Plan 122 H7: moved out of `HalfEdgeMesh.ts` unchanged, as free functions
 * over the mesh. The class keeps a delegating method for each one that
 * was public, for one release.
 */
import { editLane } from './EditLane';
import { Vector3 } from '../math/linear';
import { canonicalizePlaneNormal } from '../math/CanonicalPlaneOrientation';
import { lineFanNormal } from './DegeneracyErrors';
import { fanProjector } from './FanAngularOrder';
import { chainThenWires, openFanChain, openFanChains, orderKeepsChain, orderKeepsChains } from './OpenFanChain';
import { compareByAtan2, compareCcwFrom } from '../math/ExactAngularOrder';
import type { HalfEdgeMesh, Vertex, HalfEdge } from './HalfEdgeMesh';
import { computeTangentBasis, flatFaceNormalOfFan, incidentFaceCornerArea, incidentPlanarFaceNormal, isFanCoplanar, orientFanNormalByIncidentLoops, outgoingEdgeDirection, outwardConeAxis } from './FanGeometry';
import { sortNonCoplanarOpenFan, tryOpenBoundaryFanSort, type AddedEdge } from './OpenFanSort';
import { flatFaceNormal } from './FaceRegion';
import { faceSectorsOfFan, placeWiresAtSolidCorner, wireFaceSector } from './SolidCornerWires';

/**
 * Legacy tangent-plane angular sort + relink. Extracted from
 * `sortEdgesAtVertex` (step 1 of the ADR-053 implementation; see
 * ADR-053)
 * with zero behavior change.
 *
 * **Geometric limit.** The tangent-plane projection is lossy at
 * non-coplanar degree-3+ corners — a cuboid corner has three face
 * normals at 90° apart, and no choice of tangent plane preserves
 * all three sectors' orientation. The relink pattern at the bottom
 * (`next.twin.next = current`) is provably correct for any sort
 * order, so corruption only emerges when an existing face loop's
 * direction disagrees with the sort. This is exactly the
 * figure-eight trigger; ADR-053's fix replaced this function at face-bound
 * fans with a face-loop-direction-canonical splice
 * (`sectorCycleSortAndRelink`).
 *
 * After step 4 (2026-05-15) this helper is still reached, but only as
 * the fallback path inside `sectorCycleSortAndRelink` for:
 *   - **All-wire fans** — no face anchors, so there are no face
 *     loops to derive a canonical order from; the angular sort is
 *     loss-tolerant here because there are no face loops to
 *     corrupt.
 *   - **Cycle-walk failures** — transient mid-construction state
 *     from `linkEdgePairAtVertex`'s pre-splice (e.g., boundary fans
 *     on open meshes whose sector graph doesn't close).
 *
 * @internal
 */
function legacyTangentPlaneSortAndRelink(mesh: HalfEdgeMesh, v: Vertex, edges: HalfEdge[], added?: AddedEdge): void {
    // Step A: compute a reference normal for the tangent plane.
    // Try face normals first (most accurate when at least one
    // incident face exists); fall back to edge-pair cross products
    // for all-wire fans; degenerate-collinear case falls through
    // to Z-up.
    const normal = new Vector3();
    let refSet = false;

    for (const edge of edges) {
        if (edge.face) {
            if (edge.next) {
                const v1 = new Vector3().subVectors(edge.vertex.position, v.position).normalize();
                // edge.next starts at edge.vertex.
                const v2 = new Vector3().subVectors(edge.next.vertex.position, edge.vertex.position).normalize();
                const cross = new Vector3().crossVectors(v1, v2);
                if (cross.lengthSq() > 0.001) {
                    normal.add(cross);
                    refSet = true;
                }
            }
        }
    }

    let fromEdgePair = false;
    if (!refSet || normal.lengthSq() < 0.001) {
        // All-wire fan, or all face-normal contributions degenerate.
        // Find two non-collinear outgoing edges to define a plane.
        fromEdgePair = true;
        for (let i = 0; i < edges.length; i++) {
            const v1 = new Vector3().subVectors(edges[i].vertex.position, v.position).normalize();
            for (let j = i + 1; j < edges.length; j++) {
                const v2 = new Vector3().subVectors(edges[j].vertex.position, v.position).normalize();
                const cross = new Vector3().crossVectors(v1, v2);
                if (cross.lengthSq() > 0.01) {
                    normal.add(cross);
                    refSet = true;
                    break;
                }
            }
            if (refSet) break;
        }
    }

    if (!refSet) {
        // Every pair within ~6° of one line: the plane of a flat face
        // there (an arc leaving along a straight side, chord on chord),
        // else a plane through the line, not +Z, where edges near
        // vertical tie at angle 0.
        normal.copy(flatFaceNormalOfFan(mesh, v, edges) ?? lineFanNormal(edges.map((e) => outgoingEdgeDirection(mesh, v, e))));
    } else {
        normal.normalize();
        // an edge-pair normal gives the fan's PLANE,
        // but its sign is an accident of which pair the rotation
        // walk surfaced first: the two ends of a ladder rung cross
        // their edges in opposite senses, so they rotated opposite
        // ways and the rung's quad never closed. With no face to
        // inherit an orientation from, the sign has to be a
        // function of the plane alone so every wire fan in the
        // plane agrees.
        //
        // Three scope limits, all of which keep the historical choice:
        //
        //  - Only degree ≥ 3. Two edges have exactly one cyclic
        //    order, so the sign cannot change the rotation; it would
        //    only change which edge the sort lists first — and that
        //    edge becomes `v.halfEdge`, the anchor other kernel walks
        //    start from. Re-anchoring every degree-2 wire vertex
        //    buys nothing and perturbs those walks (measured: it
        //    re-anchored a cuboid's base corners and a drawn rect's
        //    corners and changed ArrangementFuzz3D seed 63971389's
        //    downstream outcome into a hang).
        //  - Only a genuinely ALL-WIRE fan. The edge-pair branch is
        //    also reached when a fan HAS faces but their per-corner
        //    crosses cancel (e.g. a pane corner, where the pane's
        //    convex corner and the host's hole-loop corner cross in
        //    opposite senses). Such a fan's orientation belongs to its
        //    faces — a pane wound clockwise wants the clockwise sense —
        //    not to a plane-wide convention; orienting it from the
        //    incident faces is a separate fix, not this one.
        //  - Only a COPLANAR fan has a plane. A non-coplanar wire fan
        //    (a ridge vertex whose rakes fall away on both sides) is a
        //    3D corner: no single plane's orientation is right for all
        //    of its future faces, so a plane-canonical sign would be
        //    as arbitrary as the edge-order one.
        if (
            fromEdgePair
            && edges.length >= 3
            && !edges.some((e) => e.face !== null || (e.twin !== null && e.twin.face !== null))
        ) {
            // Wires drawn into a curved face lie on it: they turn about its
            // front normal at `v`, in its tangent plane (their chords do
            // not: three wires meeting at the bottom of a cylinder wall
            // turned the other way, and once two of them cut the wall the
            // third was filed in the wrong part, fuzz hunt fb9ff3ce53).
            const curvedHost = added ? editLane().curvedFaceNormalAt(mesh, added.face, v.position) : null;
            if (curvedHost) {
                normal.copy(curvedHost);
            } else if (isFanCoplanar(mesh, v, edges, normal)) {
                // Wires drawn into a flat face take the face's sense, so
                // the ring agrees with the face once a cut divides it
                // (DeepCAD 0096-00965930: the canonical sense ran against
                // the face and left a wire in no face's region).
                const host = added ? flatFaceNormal(mesh, added.face) : null;
                if (host && Math.abs(host.dot(normal)) > 0.5) {
                    if (host.dot(normal) < 0) normal.negate();
                } else canonicalizePlaneNormal(normal);
            } else {
                // a NON-coplanar all-wire fan is a 3D
                // corner. Order it around its tangent cone instead of
                // the plane of whichever edge pair came first: see
                // `outwardConeAxis`. The sense mesh picks is only a
                // DEFAULT — `orientFreeWireCornersForClosure` re-reads
                // it when a face first closes through the corner.
                const axis = outwardConeAxis(mesh, v, edges);
                if (axis) normal.copy(axis);
            }
        }
    }
    // the per-corner crosses above fix the tangent
    // PLANE but not reliably its SIGN; orient it by the incident
    // planar faces' vector areas.
    orientFanNormalByIncidentLoops(mesh, v, edges, normal);

    // Step B: build tangent basis (U, V) on the plane defined by
    // `normal`. Avoid the Z-aligned degeneracy by picking a Y-up
    // fallback when normal is close to ±Z.
    const up = new Vector3(0, 0, 1);
    if (Math.abs(normal.dot(up)) > 0.99) up.set(0, 1, 0);
    const tangentU = new Vector3().crossVectors(up, normal).normalize();
    const tangentV = new Vector3().crossVectors(normal, tangentU).normalize();

    // Step C: sort edges by angle in the tangent plane. The angle is
    // measured from each dart's OUTGOING TANGENT at v, so a
    // line + arc sharing both endpoints (a lens/digon) no longer
    // ties — straight edges are unaffected (tangent === chord).
    // Decided exactly, in `atan2`'s order (`FanAngularOrder.ts`): darts `atan2` rounded to one angle tied
    // and kept their insertion order.
    const projected = fanProjector(mesh, v, tangentU, tangentV);
    edges.sort((a, b) => compareByAtan2(projected(a), projected(b)));

    // Step D (ADR-109): the order is the answer. The caller
    // (`sortEdgesAtVertex`) writes the ring from `edges` and the face
    // loops through `v` from the ring (`writeFanOrder`): for each
    // CCW-adjacent pair (e_i, e_{i+1}) the sector between them is
    // closed by `e_{i+1}.twin.next = e_i`, a detached wire stepped
    // over. This sort used to write that relink itself.
}

/**
 * ADR-053 step 2 — Sector-cycle splice (Phases 2–5 of the algorithm
 * spec in ADR-053).
 *
 * Derives the cyclic fan order of v's outgoing edges from the
 * existing face loops, rather than from a tangent-plane angular
 * sort. The tangent-plane projection is consulted only to order
 * wire-only edges within their sector (Phase 4).
 *
 * **Why mesh is the correct algorithm.** In a 2-manifold, the
 * cyclic order of outgoing edges at a vertex is fully determined
 * by the adjacency of the incident faces — each pair of CCW-
 * adjacent face-bound edges bounds one face's sector at v. The
 * tangent-plane sort is a *guess* at mesh order that happens to
 * be right when the surrounding faces are coplanar; it is wrong
 * at non-coplanar 3+ degree corners (the cuboid
 * figure-eight). The sector graph reads the order off the face
 * loops directly — it cannot disagree with itself.
 *
 * Algorithm:
 *
 *  1. Partition `edges` into face-bound (`e.face !== null ||
 *     e.twin.face !== null`) and wire-only.
 *  2. If `faceBound.length === 0`, fall back to legacy — there
 *     are no face loops to derive from.
 *  3. Build the sector graph: for each face-bound edge e, the
 *     "next CCW at v" outgoing edge is `e.prev.twin` when
 *     `e.face !== null` (because `e.prev` is the edge entering
 *     v in `e.face`'s CCW loop, and its twin starts at v one
 *     sector CCW of e). When only `e.twin.face !== null`, the
 *     "previous CCW at v" outgoing edge is `e.twin.next`; we
 *     invert the lookup to derive a forward neighbor.
 *  4. Walk the cycle starting at `faceBound[0]`, accumulating
 *     edges in CCW order. On walk failure (missing neighbor,
 *     premature revisit, or a cycle that doesn't close on
 *     `faceBound[0]`) the current step 2 implementation falls back
 *     to the legacy tangent-plane sort — see "Fallback discipline"
 *     below.
 *  5. Bucket wire-only edges by tangent-plane angle into the
 *     sector each falls into. Within a sector, multiple wires
 *     sort by their tangent-plane angle — the projection is
 *     geometrically meaningful within a single planar sector.
 *  6. Interleave the wires into the ordered face-bound list to
 *     produce the final cyclic order. Mutate `edges` in place
 *     so the caller (`sortEdgesAtVertex`) writes the ring from
 *     the same array.
 *  7. Relink (ADR-109: done by the caller, `sortEdgesAtVertex`,
 *     through `writeFanOrder`): the ring is written from the order,
 *     then for each CCW-adjacent pair (current, next) the face loop
 *     through `v` is `next.twin.next = current`, stepping over a
 *     detached wire.
 *
 * **Fallback discipline (step 2 conservatism).** When
 * `faceBound.length === 0`, we fall back to legacy because there
 * are no face loops to constrain the order. When the cycle walk
 * fails for any reason — including manifold violations, transient
 * mid-splice inconsistency (Risk #1 in ADR-053), or unclosed
 * boundary fans on open meshes (Phase 2's sector graph doesn't
 * yet close ordinary single-face-boundary fans) — we also fall back to the legacy path. The
 * legacy path produces the same result on well-formed inputs and
 * only diverges on the figure-eight signature, which doesn't
 * appear in mid-construction states.
 *
 * The tag `NonManifoldRejection({tag: 'sortEdges-cycle-conflict'})`
 * is reserved but **not emitted by this method in step 2** — it is
 * staged for step 3's strict-construction-boundary path, after the
 * splice-site audit identifies which call sites are safe to
 * hard-throw on. Until then, the tag is dead code by design.
 *
 * Returns the ordered edge array on success, or `null` when the
 * legacy fallback was taken (the legacy code has already run
 * inside this helper for the legacy path's side effects).
 *
 * @param v - The vertex whose fan to sort.
 * @param edges - The outgoing edges (mutated in place on success).
 * @returns the final ordered array on success, or null on legacy fallback.
 *
 * @internal
 */
export function sectorCycleSortAndRelink(mesh: HalfEdgeMesh, v: Vertex, edges: HalfEdge[], added?: AddedEdge): HalfEdge[] | null {
    // Phase 1 — partition.
    const faceBound: HalfEdge[] = [];
    const wireOnly: HalfEdge[] = [];
    for (const e of edges) {
        if (e.face !== null || (e.twin && e.twin.face !== null)) {
            faceBound.push(e);
        } else {
            wireOnly.push(e);
        }
    }

    // No face anchors → fall back to legacy. The all-wire case is
    // loss-tolerant because there are no face loops to corrupt.
    if (faceBound.length === 0) {
        legacyTangentPlaneSortAndRelink(mesh, v, edges, added);
        return null;
    }

    // A wire at a vertex with a CURVED face in its fan: no tangent
    // plane is shared by the faces there, so each face is asked in its
    // own tangent plane which wire lies on it (`CurvedFanSort`). Fans
    // with no curved face, and every case it cannot decide, go on to
    // the sorts below unchanged.
    if (wireOnly.length > 0) {
        const curvedOrder = editLane().curvedFanOrder({
            mesh: mesh,
            v,
            dir: (e) => outgoingEdgeDirection(mesh, v, e).normalize(),
            planeNormal: (face) => incidentPlanarFaceNormal(mesh, v, face),
            cornerArea: (face) => incidentFaceCornerArea(mesh, face),
        }, faceBound, wireOnly);
        if (curvedOrder) {
            edges.length = 0;
            edges.push(...curvedOrder);
            return edges;
        }
    }

    // Phase 2 — build the sector graph (forward edges only, "next
    // CCW at v"). For each face-bound edge e, find its
    // next-CCW-at-v neighbor by either:
    //   - e.prev.twin when e.face !== null (canonical case)
    //   - inverting an e.twin.next entry from another edge (when
    //     only e.twin.face !== null)
    //
    // **Boundary-fan limitation (step 2).** On open meshes, the
    // sector graph does not close ordinary single-face-boundary
    // fans. At a vertex incident to one face with two boundary
    // half-edges (face === null on one side), `e.prev.twin` for
    // the face-bound entry maps to a boundary half-edge whose
    // own .face is null and whose own .prev.twin re-derives the
    // same predecessor. The cwMap therefore contains only one
    // sector edge and the cycle walk fails to close. The Phase 3
    // fallback (below) catches mesh and routes to the legacy
    // tangent-plane sort, which produces correct topology for
    // planar boundary fans (the figure-eight signature
    // requires three or more non-coplanar incident faces, which
    // boundary fans don't have). Explicit boundary-sector closure
    // is staged for later. See
    // the "single open quad" regression in
    // `SortEdgesAtVertex.sectorCycle.test.ts`.
    //
    // **ADR-109: a face step, not a ring step.** `e.prev.twin` is the
    // other side of `e.face`'s sector at `v`, read off the face's
    // loop. Since ADR-109 phase 4 a face loop is the face's boundary
    // only (wires are in no `.next` chain), so mesh reads the faces,
    // which is the order ADR-053 asks for. It is deliberately not read
    // off the stored ring: the ring is mesh sort's OUTPUT, and at the
    // calls where the two differ the faces are right and the ring is
    // not yet — a shell builder wires its new faces' loops before it
    // links their edges (the ring has none of them yet), and the load
    // migration (`resortVertexRingByScan`) starts from a ring in scan
    // order. The one transient it can see, a face loop routed through
    // the edge `linkEdgePairAtVertex` is adding, sends the walk to its
    // fallback (Phase 3 below), as before.
    const cwMap = new Map<HalfEdge, HalfEdge>();    // e → next CCW at v
    const reverseSeed = new Map<HalfEdge, HalfEdge>(); // pre-CCW edge → e (from .ccw entries, for inversion)
    for (const e of faceBound) {
        if (e.face !== null && e.prev && e.prev.twin) {
            cwMap.set(e, e.prev.twin);
        }
        if (e.twin && e.twin.face !== null && e.twin.next) {
            // e.twin.next is the next outgoing edge from v in
            // e.twin.face's loop — i.e., the edge whose CCW-
            // predecessor is e. Equivalently: cwMap[that] = e.
            reverseSeed.set(e.twin.next, e);
        }
    }
    // Fill gaps in cwMap from the reverse seeds.
    for (const [predecessor, successor] of reverseSeed) {
        if (!cwMap.has(predecessor)) {
            cwMap.set(predecessor, successor);
        }
    }

    // Phase 3 — walk the cycle.
    //
    // **Transient-inconsistency fallback (step 2 conservatism).** The
    // kernel's `linkEdgePairAtVertex` (the caller of
    // `sortEdgesAtVertex`) does a *temporary* prev/next splice on
    // existing edges BEFORE calling us — by the time we read
    // `e.prev.twin`, a face loop may be transiently routed through
    // the just-inserted wire. The legacy tangent-plane sort doesn't
    // observe mesh because it ignores prev/next; the sector-cycle
    // sort does observe it because it derives order from the loop
    // structure. When the walk fails (missing neighbor, revisit,
    // or non-closing cycle), we fall back to the legacy path —
    // the legacy path produces the same result as the new path on
    // well-formed inputs; it only diverges on the figure-
    // eight signature, which doesn't appear in mid-construction
    // states. Step 3 will audit the splice sites and tighten this
    // fallback into a hard throw at construction-boundary calls.
    //
    // Risk #1 in ADR-053.
    const ordered: HalfEdge[] = [];
    const seen = new Set<HalfEdge>();
    let current: HalfEdge | undefined = faceBound[0];
    let fallback = false;
    while (current && ordered.length < faceBound.length) {
        if (seen.has(current)) {
            // Revisit before length match — transient inconsistency.
            fallback = true;
            break;
        }
        // The walker must stay inside the face-bound set; if we
        // wandered into a wire (typical sign of mid-splice state)
        // bail to legacy.
        if (current.face === null && (!current.twin || current.twin.face === null)) {
            fallback = true;
            break;
        }
        ordered.push(current);
        seen.add(current);
        current = cwMap.get(current);
    }
    if (!fallback && ordered.length !== faceBound.length) {
        // Missing .cw entry partway through the walk.
        fallback = true;
    }
    if (!fallback && cwMap.get(ordered[ordered.length - 1]) !== ordered[0]) {
        // Cycle doesn't close on faceBound[0].
        fallback = true;
    }
    if (fallback) {
        // The closed-cycle walk failed. Before delegating to the
        // lossy legacy tangent-plane sort, try the open-boundary-fan
        // path (ADR-053's deferred "boundary-sector closure", the
        // fix). It engages ONLY for a clean boundary fan that
        // carries an out-of-plane wire — the exact case the tangent-
        // plane projection cannot order (the out-of-plane dart
        // projects to a degenerate angle and ties with an in-plane
        // face-bound edge, threading the wire into the face's loop
        // and dropping the face). All other fallback cases (all-wire
        // fans, coplanar slit fans, transient mid-splice states)
        // are left to the legacy path unchanged.
        // An open fan whose sectors chain (`OpenFanChain.ts`): either
        // angular order below must keep them, or the face loops are
        // threaded into each other; where it does not, the chain
        // decides and the wires go in its gap.
        const chain = openFanChain(faceBound, cwMap);
        // Sheets that only touch here are a chain each. Their darts can
        // lie in one plane and alternate in it (a floor's corner on an
        // upright sheet's side), so the order is read off the faces.
        const chains = chain ? null : openFanChains(faceBound, cwMap);
        const ring = [...edges];
        const keepChain = () => {
            if (chain && !orderKeepsChain(edges, chain)) edges.splice(0, edges.length, ...chainThenWires(edges, chain));
            if (chains && !orderKeepsChains(edges, chains)) {
                const order = sortNonCoplanarOpenFan(mesh, v, faceBound, wireOnly, ring, added, false) ?? chainThenWires(edges, chains.flat());
                edges.splice(0, edges.length, ...order);
            }
        };
        if (tryOpenBoundaryFanSort(mesh, v, edges, faceBound, wireOnly, added)) {
            keepChain();
            return edges;
        }
        legacyTangentPlaneSortAndRelink(mesh, v, edges, added);
        keepChain();
        return null;
    }

    // Phase 4 — bucket wires into sectors by tangent-plane angle.
    // We need a tangent plane to compute angles. Use the same
    // face-normal-driven normal computation as the legacy path
    // so wire placement is geometrically consistent across the
    // two implementations.
    const final: HalfEdge[] = [];
    if (wireOnly.length === 0) {
        // Common case — no wires. Just use the ordered face-bound list.
        for (const e of ordered) final.push(e);
    } else {
        const { tangentU, tangentV } = computeTangentBasis(mesh, v, edges);
        // Outgoing-tangent direction — same rationale as the
        // legacy path: distinguishes coincident-chord (lens) darts.
        // Every angular comparison below is exact (`FanAngularOrder.ts`).
        const projected = fanProjector(mesh, v, tangentU, tangentV);
        // For each wire, find which sector contains it. A sector
        // [i] is the CCW turn from ordered[i] to ordered[(i+1) % N].
        const N = ordered.length;
        const buckets: { wire: HalfEdge; angle: number; tied?: boolean }[][] = Array.from({ length: N }, () => []);
        // At a corner of a solid, place each wire in the face it lies
        // in (`placeWiresAtSolidCorner`); the tangent-plane angle below
        // is exact only for a fan that spans one plane.
        const atCorner = placeWiresAtSolidCorner(mesh, v, ordered, wireOnly);
        if (atCorner) {
            wireOnly.forEach((w, k) => buckets[atCorner.placed[k].at].push({ wire: w, angle: 0 }));
            for (let i = 0; i < N; i++) {
                final.push(ordered[i]);
                // Counter-clockwise from the sector's first dart in its
                // face's plane, exactly (`FanAngularOrder.ts`).
                const sec = atCorner.sectors[i];
                const inFace = fanProjector(mesh, v, sec.a, new Vector3().crossVectors(sec.normal, sec.a));
                const ref = inFace(ordered[i]);
                for (const b of buckets[i].sort((p, q) => compareCcwFrom(ref, inFace(p.wire), inFace(q.wire)))) final.push(b.wire);
            }
        }
        // Where the darts do not lie in one plane (on a solid's edge,
        // darts on one line with a face either side; at a corner the
        // placement above declined) the tangent plane is not the
        // faces', and a wire in one face's plane and a wire leaving the
        // solid can project to one angle on it. A wire lying in a
        // face's plane, inside its wedge, goes in that face's sector.
        const onEdge = atCorner || wireOnly.length === 0 ? null : faceSectorsOfFan(mesh, v, ordered, true);
        const byFace = new Set<HalfEdge>();
        for (const w of atCorner ? [] : wireOnly) {
            const inFace = onEdge ? wireFaceSector(mesh, v, w, onEdge, ordered) : null;
            if (inFace) {
                byFace.add(w);
                buckets[inFace.at].push({ wire: w, angle: inFace.key, tied: inFace.tied });
                continue;
            }
            // The first sector whose CCW turn reaches past the wire
            // (every turn, for a lone boundary).
            const pw = projected(w);
            let at = -1;
            for (let i = 0; i < N && at < 0; i++) {
                const p0 = projected(ordered[i]);
                if (N === 1 || compareCcwFrom(p0, pw, projected(ordered[(i + 1) % N])) < 0) at = i;
            }
            // Boundaries in one direction leave every sector empty: the
            // (detached) wire goes in the nearest, the first boundary
            // it lies along, else the one it turns least from.
            if (at < 0) {
                const along = (i: number) => compareCcwFrom(pw, projected(ordered[i]), pw) === 0;
                at = 0;
                for (let i = 1; i < N && !along(at); i++) {
                    if (along(i) || compareCcwFrom(pw, projected(ordered[at]), projected(ordered[i])) < 0) at = i;
                }
            }
            buckets[at].push({ wire: w, angle: 0 });
        }
        // Within each sector, sort wires CCW from the sector's start
        // boundary: in the sector face's own plane where every wire in it
        // was placed by that plane (the tangent plane of a fan on a
        // solid's edge need not turn the face's way: a cap's two arcs
        // leaving a hole's edge along it, bent apart by 3.5e-7, were
        // swapped, fuzz hunt 2af00a2824), else in the tangent plane.
        for (let i = 0; i < N; i++) {
            const sec = onEdge && buckets[i].every((b) => byFace.has(b.wire)) ? onEdge[i] : null;
            const along = sec ? fanProjector(mesh, v, sec.a, new Vector3().crossVectors(sec.normal, sec.a)) : projected;
            const p0 = along(ordered[i]);
            // A wire tied with a side of the wedge sorts by its angle there (`wireFaceSector`).
            const byKey = sec !== null && buckets[i].some((b) => b.tied);
            buckets[i].sort((p, q) => (byKey ? p.angle - q.angle : compareCcwFrom(p0, along(p.wire), along(q.wire))));
        }
        // Interleave.
        if (!atCorner) {
            for (let i = 0; i < N; i++) {
                final.push(ordered[i]);
                for (const b of buckets[i]) final.push(b.wire);
            }
        }
    }

    // Phase 5 — the relink is the caller's (ADR-109): `sortEdgesAtVertex`
    // writes the ring from mesh order and the face loops from the ring.

    // Mutate `edges` in place so the caller sees the final order
    // for the slit-handling pass.
    edges.length = 0;
    edges.push(...final);
    return final;
}

/**
 * ADR-053 boundary-sector closure (the deferred step 3) —
 * narrow-scope fix.
 *
 * **The bug.** When a user draws a solid edge-by-edge (line tool →
 * `makeFaceEdgeWithCrossings` → `detectFace`), the first planar face
 * (e.g. the cuboid bottom) forms, then a vertical post is drawn from
 * one of its corners. That post is a *wire* whose tangent is
 * **perpendicular to the bottom face's plane**. At the corner vertex
 * the fan is an open boundary fan (one face on one side, boundary on
 * the other) plus mesh out-of-plane wire. `sectorCycleSortAndRelink`'s
 * closed-cycle walk can't close an open boundary fan, so it falls
 * back to `legacyTangentPlaneSortAndRelink`. The legacy sort projects
 * every dart onto the face's tangent plane and sorts by angle — but
 * the perpendicular post projects to the plane *origin* (degenerate
 * `atan2(0,0)=0`) and **ties with an in-plane face-bound edge**. The
 * tie threads the post into the face's `.next` loop, corrupting it;
 * subsequent side/top faces never close, and the bottom face is
 * eventually consumed (F drops, χ goes negative — the bug's signature).
 *
 * **Why a `.next`-loop-based fix doesn't work here.** This method runs
 * from inside `sortEdgesAtVertex`, which `linkEdgePairAtVertex` calls
 * *after* its arbitrary pre-splice (it threads the new edge pair into
 * the rotation at a provisional position before sorting). So at entry,
 * the incident face's `.next`/`.prev` loop is already transiently
 * routed through the new wire — `getFaceVertices`, `e.prev.twin`, and
 * the `cwMap` derived from them all read corrupt data (ADR-053 Risk
 * #1). The fix therefore relies ONLY on data the pre-splice cannot
 * touch: vertex positions and the per-half-edge `.face` *labels*
 * (the pre-splice mutates pointers, never labels).
 *
 * **The fix (label-and-geometry only).**
 *   1. Compute the face plane normal from the in-plane face-bound
 *      edge *chords* at v (cross products of stable endpoint
 *      positions) — never by walking the corrupt loop.
 *   2. Classify each wire as in-plane / out-of-plane by its tangent's
 *      component along that normal.
 *   3. Angle-sort the in-plane darts (every face-bound edge plus any
 *      in-plane wire) in the tangent plane — non-degenerate for
 *      in-plane darts, so mesh order is correct and matches what the
 *      legacy path already produces for them.
 *   4. Find a *boundary gap*: a pair of angularly-CCW-adjacent in-
 *      plane darts `(e_i, e_{i+1})` whose shared sector is NOT a face
 *      (`e_i.face !== e_{i+1}.twin.face`, using only labels). Insert
 *      the out-of-plane wires there, where they cannot split a face
 *      sector. The relink's face-loop pointer `e_{i+1}.twin.next =
 *      e_i` is thus preserved across every face sector, so no existing
 *      face loop is corrupted.
 *
 * **Safety gating (why mesh can't regress the ~200 other mixed-fan
 * fallbacks in the suite).** Commits ONLY when ALL hold; otherwise
 * returns `false`, leaves `edges` untouched, and the caller runs the
 * legacy path exactly as before:
 *
 *   - At least one wire is genuinely out-of-plane (|tangent·normal| >
 *     sin30°). A coplanar slit drawn into a face (the
 *     slit-promotion family) has all-in-plane wires → defer to legacy, whose angular
 *     sort is correct for them.
 *   - A face plane normal is resolvable from the face-bound chords.
 *   - A boundary gap exists in the angular order (a CCW-adjacent in-
 *     plane pair whose shared sector is not a face). The out-of-plane
 *     wires go there, so they never split a face sector. If every
 *     sector is a face sector (a structurally closed fan), defer.
 */
