/**
 * `loftBetweenEdges` (ADR-027; Skin, the Offset fin, the developable
 * brush's ruled fallback): one ruled quad between two rails, moved out of
 * `CurvedSurfaceBuilders.ts` with the corner checks a fuzz run's finds added (file-size ratchet). `CurvedSurfaceBuilders` registers it.
 * @internal
 */
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { faceHoldingWire } from './FaceRegion';
import { attachWire } from './VertexRing';
import { newEntityId } from './EntityId';
import { newFace } from './KernelJournal';
import { edgeOf, edgeStoresRadialRing, radialEdgeOpsOrNull, type RadialEdgeOpsImpl } from './RadialRingCore';
import { straightLoopHasNoArea } from './DegeneracyRules';
import { chordHasNoBearing } from './DegeneracyErrors';
import { linkEdgePairAtVertex } from './VertexFanSort';
import { checkCoplanarFold } from './CoplanarFold';
import { faceFoldsBack } from './FoldedBackLoop';
import { joinsLaidFaces, laidPairs, laidPairsIfJoined } from './LoftJoinsLaidFaces';

/**
 * Creates a general ruled surface face between two existing boundary
 * half-edges (the "rails"). The resulting face is bounded by the two
 * rail edges plus two new straight "ruling" edges connecting their
 * endpoints.
 *
 * This is the Level 3 ruled surface constructor — the rails can be
 * arbitrary curves (arcs, lines, or future curve types) with no
 * parallel or converging constraint.
 *
 * **Preconditions:**
 * - Both half-edges must exist in the mesh.
 * - Both must be boundary edges (face === null on the side that will
 *   become the new face).
 * - They must not already share a face.
 *
 * **Topology produced:**
 *
 * The new face's boundary loop is:
 *   railA → ruling1 → railB → ruling0
 *
 * where ruling0 connects railB's destination to railA's origin, and
 * ruling1 connects railA's destination to railB's origin. Both
 * rulings are straight line edges.
 *
 * The convention follows extrudeFace's side-face wiring: railA walks
 * u=0→1 and railB walks u=1→0 in the CCW loop, so the strip
 * tessellator's B-sample reversal produces matching parameter values.
 *
 * **A rail with no free side** (ADR-110 phase 4; decision 2026-10-15):
 * a rail whose edge has a face on both halves (an edge of a closed shell),
 * or whose edge already has more than one use, takes a NEW use: the loft
 * is built on a free copy of the edge (`RadialEdgeOps.freeCopyOfEdge`)
 * and the copy is then joined onto the edge (`addEdgeUse`), so the new
 * face stands on it beside the faces already there. The new face is on
 * the left of the rail as given. Throws `EdgeUseRejection` when the new
 * face would leave the edge at the angle of a face already on it (an
 * overlap); the caller's command rolls back. Returns `null` for a
 * self-loop rail with no free side, for a rail on a wire lying in a
 * face (`FaceRegion.faceHoldingWire`: a slit or a bridge is not a free
 * rail), for a rail kept across a snapshot restore (not the mesh's own
 * half-edge), and while the radial-edge operations are still loading
 * (the load is started).
 *
 * **Corners already joined** (found by a fuzz run): rails that
 * share an end build no face (a ruling there would have no length), nor
 * do rails whose ends are two vertices at one point (fuzz hunt, fifth
 * cause of the Skin postcondition bucket: a point touch). A
 * ruling that is already an edge is that edge when its free half is
 * threaded between the two rails (three or four free edges in a row, as
 * round the opening of an open box); any other edge there refuses. Where
 * a rail takes a new use, an edge already joining the corners takes a
 * use from the ruling as well (the skin stands on it beside its faces).
 * A new ruling the fan sort files in a face's sector at its end (the
 * quad laid over that face) also returns `null`, after the mesh has
 * changed: the caller's command rolls back.
 *
 * **No face where none can be** (fuzz hunt, third cause of the Skin
 * postcondition bucket): two straight rails on one line span no area
 * (rule 34) and build nothing. Where the rails take new uses, the new
 * face must lie in one cell of the complex along all its edges; when the
 * rings, each read at its own edge, have it join two cells (`b₂` falls),
 * it returns `null` after the mesh has changed, and the caller's command
 * rolls back.
 *
 * **No face folded flat onto its neighbor** (fuzz hunt, fourth cause of
 * the Skin postcondition bucket): rails on two free edges of a flat
 * sheet, with the sheet's other edges as rulings (four free edges in a
 * row round one face), make a quad that lies on the sheet's back, wound
 * the other way. A quad that meets a face across any of its four edges
 * folded flat onto it (validator rule 20, `checkCoplanarFold`) returns
 * `null` after the mesh has changed, and the caller's command rolls back.
 * So does a quad whose loop runs back along itself (rule 43,
 * `faceFoldsBack`): a rail that ends on the other rail between that
 * rail's ends makes a ruling lying back along it (fuzz hunt, seventh
 * cause of the Skin postcondition bucket).
 *
 * @param mesh - The mesh whose topology is read and mutated.
 * @param railAEdge - First rail half-edge (boundary, or a half of an edge with no free side).
 * @param railBEdge - Second rail half-edge (the same).
 * @param copies - The rails are free copies of edges taking new uses (corners of their own at the edges' corners).
 * @returns The newly created ruled face, or null on failure.
 * @internal
 */
export function loftBetweenEdges(mesh: HalfEdgeMesh, railAEdge: HalfEdge, railBEdge: HalfEdge, copies = false): Face | null {
    // Validate both edges are the mesh's own: a half-edge kept across a
    // snapshot restore has the id of a live one, and rings that name
    // half-edges no longer in the mesh.
    if (mesh.halfEdges.get(railAEdge.id) !== railAEdge || mesh.halfEdges.get(railBEdge.id) !== railBEdge) {
        return null;
    }
    // The quad's corners, read on the rails as given (a new use's copy has
    // corners of its own until it joins the edge). A ruling from a corner
    // to itself (the rails share an end) would be an edge with no length,
    // and the face a ruled triangle the validator refuses: no face.
    // Either way round: two rails running into one vertex (or out of it)
    // share it as much as two that meet end to start.
    const railsShareEnd = (a: HalfEdge, b: HalfEdge): boolean =>
        !!a.twin && !!b.twin && (a.vertex === b.twin.vertex || b.vertex === a.twin.vertex
            || a.vertex === b.vertex || a.twin.vertex === b.twin.vertex);
    if (railsShareEnd(railAEdge, railBEdge)) return null;
    // Two distinct corners at one point (pieces touching at a point, each
    // keeping its own vertex there) are as joined: the ruling between them
    // would have no length either (rule 40).
    if (railAEdge.twin && railBEdge.twin
        && (chordHasNoBearing(railAEdge.vertex.position, railBEdge.twin.vertex.position)
            || chordHasNoBearing(railBEdge.vertex.position, railAEdge.twin.vertex.position))) {
        return null;
    }
    // A ruling lying along an edge between other corners at the same two
    // points (solids touching there, each keeping its own corners) is an
    // edge already there, joined to neither rail: the face would bring the
    // touching solids into one shell, their faces on each other (rule 36;
    // fuzz hunt, eighth cause of the Skin postcondition bucket).
    if (!copies && railAEdge.twin && railBEdge.twin
        && (rulingOnCopiedEdge(mesh, railAEdge.vertex, railBEdge.twin.vertex)
            || rulingOnCopiedEdge(mesh, railBEdge.vertex, railAEdge.twin.vertex))) {
        return null;
    }
    // Two straight rails on one line (the halves of an edge a notch
    // divided) span no area: rule 34 refuses the face, so none is built.
    if (railAEdge.curve.type === 'line' && railBEdge.curve.type === 'line' && railAEdge.twin && railBEdge.twin
        && straightLoopHasNoArea([railAEdge.twin.vertex.position, railAEdge.vertex.position,
            railBEdge.twin.vertex.position, railBEdge.vertex.position])) {
        return null;
    }
    // ADR-110 phase 4 — a rail on an edge with no free side, or on an
    // edge that already has more than one use, takes a new use.
    const needsUse = (h: HalfEdge): boolean =>
        (h.face !== null && !!h.twin && h.twin.face !== null) || edgeStoresRadialRing(h);
    if (needsUse(railAEdge) || needsUse(railBEdge)) {
        if (railAEdge === railBEdge || railAEdge.twin === railBEdge || edgeOf(railAEdge) === edgeOf(railBEdge)) return null;
        // An edge already joining two corners the rulings would join: the
        // copy's fresh corners build a second edge there, which joining
        // the copy lays on the first. The ruling then takes a use of that
        // edge too (below), as the rail does of its own.
        const along1 = existingRuling(mesh, railAEdge, railBEdge);
        const along0 = existingRuling(mesh, railBEdge, railAEdge);
        const ops = radialEdgeOpsOrNull();
        if (!ops) return null;
        // ADR-110 D5: the cells of the complex before the new uses (below).
        const cellsBefore = cellCount(ops, mesh);
        // Rails on two parts touching face to face: the face would join them (below).
        const laid = laidPairsIfJoined(mesh, railAEdge, railBEdge);
        const copyA = needsUse(railAEdge) ? ops.freeCopyOfEdge(mesh, railAEdge) : railAEdge;
        const copyB = needsUse(railBEdge) ? ops.freeCopyOfEdge(mesh, railBEdge) : railBEdge;
        const drop = () => {
            if (copyA && copyA !== railAEdge) ops.dropFreeCopy(mesh, copyA);
            if (copyB && copyB !== railBEdge) ops.dropFreeCopy(mesh, copyB);
        };
        if (!copyA || !copyB) { drop(); return null; }
        const face = loftBetweenEdges(mesh, copyA, copyB, true);
        if (!face) { drop(); return null; }
        // A skin that folds over along a rail's edge (its rulings turn
        // tangent to the edge and cross) leaves the edge on the other side
        // past the fold, where no order of the edge's ring holds. It keeps
        // its own copy of that edge, lying on it and not joined: a separate
        // sheet there, as a self-crossing skin is kept (ADR-108 Layer 4).
        const join = (edge: HalfEdge, copy: HalfEdge): void => {
            try {
                ops.addEdgeUse(mesh, edge, copy);
            } catch (e) {
                if ((e as { reason?: string }).reason !== 'folds-over') throw e;
            }
        };
        if (copyA !== railAEdge) join(railAEdge, copyA);
        if (copyB !== railBEdge) join(railBEdge, copyB);
        if (along1 && copyA.next) ops.addEdgeUse(mesh, along1, copyA.next);
        if (along0 && copyB.next) ops.addEdgeUse(mesh, along0, copyB.next);
        // Each use went into its ring by the angle read at its own edge.
        // A face divides a cell or lies in one; it never joins two. Where
        // the rings say it does, the face is inside the solid at one edge
        // and outside at another, so it passes through the solid's
        // surface somewhere no edge records: a skin within tolerance of a
        // face but not tied with it, one whose ruling pinches to a point
        // (the angles at a short edge are noise), one across a solid that
        // crosses itself (its faces' sides disagree with where they lie).
        // No face; the caller's command rolls back.
        if (cellCount(ops, mesh) < cellsBefore) return null;
        // Two parts touching face to face stay apart; a face joining them
        // makes one shell with those faces on each other (rule 36b;
        // `LoftJoinsLaidFaces`). The caller's command rolls back.
        if (laid && joinsLaidFaces(mesh, laid)) return null;
        return face;
    }
    // Both must be boundary edges (no face on the side we'll fill).
    if (railAEdge.face !== null || railBEdge.face !== null) {
        return null;
    }
    // Must not be the same edge or twins of each other.
    // The same edge, through either of its halves or another use (ADR-110).
    if (railAEdge === railBEdge || railAEdge.twin === railBEdge || edgeOf(railAEdge) === edgeOf(railBEdge)) {
        return null;
    }
    // A wire lying in a face (a slit, a bridge) is not a free rail: both
    // its halves are face-less, but the face's region runs along both, and
    // threading it into the loft would leave that face's loop through the
    // new face. The Offset fin draws on such a wire as on a face-bound
    // edge; here it is refused.
    if (faceHoldingWire(mesh, railAEdge) || faceHoldingWire(mesh, railBEdge)) {
        return null;
    }
    // ADR-109 phase 4 — the loft is built on the rails' threading.
    attachWire(railAEdge, mesh.loopWalkBound(), 'loftBetweenEdges');
    attachWire(railBEdge, mesh.loopWalkBound(), 'loftBetweenEdges');

    // Identify the four corner vertices.
    // Half-edge convention: h.vertex is the vertex h points TO.
    // Origin of h is h.twin.vertex.
    const railATwin = railAEdge.twin;
    const railBTwin = railBEdge.twin;
    if (!railATwin || !railBTwin) return null;

    const aOrigin = railATwin.vertex; // origin of railA
    const aDest = railAEdge.vertex;   // destination of railA
    const bOrigin = railBTwin.vertex; // origin of railB
    const bDest = railBEdge.vertex;   // destination of railB

    // A ruling that is already an edge (three or four free edges in a
    // row: the rails and the edge between them) is that edge: its free
    // half, when it runs from one rail to the other in the threading,
    // becomes the face's side. Any other edge already there refuses, as
    // a second edge between the same corners would leave a loop through
    // both.
    const kept1 = existingRuling(mesh, railAEdge, railBEdge);
    const kept0 = existingRuling(mesh, railBEdge, railAEdge);
    if (kept1 && !isThreadedRuling(kept1, railAEdge, railBEdge)) return null;
    if (kept0 && !isThreadedRuling(kept0, railBEdge, railAEdge)) return null;
    // Both rulings already edges: the quad closes on four edges that can
    // bound a face already, a twisted one the merge of two triangles left
    // (a flat one is refused below as a fold). The quad would lie on it
    // (rule 36b; fuzz hunt, ninth cause of the Skin postcondition bucket).
    const laidBefore = kept1 && kept0 ? laidPairs(mesh) : null;

    // Create ruling edges connecting rail endpoints.
    // ruling1: aDest → bOrigin (connects end of railA to start of railB)
    const { h1: ruling1, h2: ruling1Twin } = kept1
        ? { h1: kept1, h2: kept1.twin! }
        : mesh.createHalfEdgePair(aDest, bOrigin);

    // ruling0: bDest → aOrigin (connects end of railB to start of railA)
    const { h1: ruling0, h2: ruling0Twin } = kept0
        ? { h1: kept0, h2: kept0.twin! }
        : mesh.createHalfEdgePair(bDest, aOrigin);

    // Create the face.
    const loftFace: Face = newFace({
        id: newEntityId(),
        outerLoop: railAEdge,
        innerLoops: [], surface: {
            kind: 'ruled',
            railA: railAEdge,
            railB: railBEdge,
        },
    });
    mesh.faces.set(loftFace.id, loftFace);

    // Wire the 4-edge boundary loop: railA → ruling1 → railB → ruling0
    railAEdge.next = ruling1;
    ruling1.prev = railAEdge;

    ruling1.next = railBEdge;
    railBEdge.prev = ruling1;

    railBEdge.next = ruling0;
    ruling0.prev = railBEdge;

    ruling0.next = railAEdge;
    railAEdge.prev = ruling0;

    // Assign face to all four boundary half-edges.
    railAEdge.face = loftFace;
    ruling1.face = loftFace;
    railBEdge.face = loftFace;
    ruling0.face = loftFace;

    // Wire the twin (outside) loop: ruling0Twin → railBTwin → ruling1Twin → railATwin
    // But we only wire the ruling twins into the boundary structure;
    // the rail twins may already have their own next/prev from other faces.
    // We need to splice the ruling twins into the vertex rotations.

    // At vertex aDest: railAEdge arrives, ruling1 departs.
    // The twin side: ruling1Twin arrives at aDest, needs to connect outward.
    // At vertex bOrigin: ruling1 arrives, railBEdge departs.
    // At vertex bDest: railBEdge arrives, ruling0 departs.
    // At vertex aOrigin: ruling0 arrives, railAEdge departs.

    // Link ruling twin edges into vertex rotations.
    // ruling1Twin goes bOrigin → aDest. At aDest, splice between
    // railAEdge (incoming to aDest) and whatever was after it.
    // A kept ruling is in its rings already, threaded where it stays.
    // The faces already at the corners, whose loops the splice must keep.
    const neighbors = facesAtCorners(mesh, [aOrigin, aDest, bOrigin, bDest], loftFace);
    if (!kept1) {
        linkEdgePairAtVertex(mesh, aDest, ruling1, ruling1Twin);
        linkEdgePairAtVertex(mesh, bOrigin, ruling1Twin, ruling1);
    }
    if (!kept0) {
        linkEdgePairAtVertex(mesh, bDest, ruling0, ruling0Twin);
        linkEdgePairAtVertex(mesh, aOrigin, ruling0Twin, ruling0);
    }
    // The fan sort places each ruling by the faces already at its ends.
    // A ruling that runs into a face's sector there (the quad laid over
    // that face) is threaded into that face's loop, not the quad's: the
    // quad is not a face of this mesh. The mesh is left mid-edit; every
    // caller runs inside a command that rolls back on the `null`.
    if (railAEdge.next !== ruling1 || ruling1.next !== railBEdge
        || railBEdge.next !== ruling0 || ruling0.next !== railAEdge) {
        return null;
    }
    // The quad's own loop can close while a face beside it loses its
    // loop: a ruling laid across a flat face from a corner where a wire
    // also stands is filed in that face's sector, and the face's loop
    // turns up the wire at that corner (fuzz hunt, sixth cause of the
    // Skin postcondition bucket). Every face at a corner must still
    // bound a loop of its own half-edges.
    const bound = mesh.loopWalkBound();
    for (const f of neighbors) if (!loopsStayOwn(f, bound)) return null;
    // The quad folded flat onto a face beside it lies on that face: a
    // skin across a flat sheet's own outline (validator rule 20).
    if (checkCoplanarFold(mesh, new Set(), [railAEdge, ruling1, railBEdge, ruling0]).errors.length > 0) {
        return null;
    }
    // A rail ending on the other rail between its ends (two solids
    // touching there, a box corner on a wedge's edge) gives a ruling along
    // that rail, back over it: the quad is flat and its loop runs back
    // along itself (validator rule 43; fuzz hunt, seventh cause of the
    // Skin postcondition bucket).
    if (faceFoldsBack(mesh, loftFace, undefined, true)) return null;
    if (laidBefore && joinsLaidFaces(mesh, laidBefore)) return null;

    // Spatial-index the new face so picking / raycasting finds it
    // immediately. The face topology is complete at
    // this point — all four boundary edges wired, face ownership
    // assigned — so the centroid can be computed.
    mesh.indexFace(loftFace);

    return loftFace;
}

/**
 * The faces other than `except` with a half-edge running into one of
 * `corners`.
 */
function facesAtCorners(mesh: HalfEdgeMesh, corners: readonly Vertex[], except: Face): Set<Face> {
    const at = new Set(corners);
    const out = new Set<Face>();
    for (const h of mesh.halfEdges.values()) {
        if (h.face && h.face !== except && at.has(h.vertex)) out.add(h.face);
    }
    return out;
}

/** Whether each of `face`'s loops closes within `bound` steps through half-edges that name `face`. */
function loopsStayOwn(face: Face, bound: number): boolean {
    for (const start of [face.outerLoop, ...face.innerLoops]) {
        if (!start) continue;
        let h: HalfEdge | null = start;
        let steps = 0;
        do {
            if (!h || h.face !== face || ++steps > bound) return false;
            h = h.next;
        } while (h !== start);
    }
    return true;
}

/**
 * The bounded cells of the complex (`radialCounts`' `b₂`), or `-1` when
 * they cannot be read (no check is then made).
 */
function cellCount(ops: RadialEdgeOpsImpl, mesh: HalfEdgeMesh): number {
    try {
        return ops.radialCounts(mesh).b2;
    } catch {
        return -1;
    }
}

/**
 * The half-edge already running from the end of rail `from` to the start
 * of rail `to` (the ruling {@link loftBetweenEdges} would add there), or
 * `null` when no edge joins those corners.
 */
function existingRuling(mesh: HalfEdgeMesh, from: HalfEdge, to: HalfEdge): HalfEdge | null {
    if (!to.twin) return null;
    return mesh.findHalfEdge(from.vertex, to.twin.vertex);
}

/**
 * Whether a straight edge runs between a vertex at `from`'s point and one
 * at `to`'s point other than `from` and `to` themselves: corners another
 * piece keeps of its own where it touches (`chordHasNoBearing` apart).
 */
function rulingOnCopiedEdge(mesh: HalfEdgeMesh, from: Vertex, to: Vertex): boolean {
    for (const h of mesh.halfEdges.values()) {
        const start = h.twin?.vertex;
        if (!start || h.curve.type !== 'line' || (start === from && h.vertex === to)) continue;
        if (chordHasNoBearing(start.position, from.position) && chordHasNoBearing(h.vertex.position, to.position)) return true;
    }
    return false;
}

/**
 * Whether `h`, an edge already joining the end of rail `from` to the
 * start of rail `to`, can be the loft's ruling there: straight, free on
 * the side the face takes, and threaded between the two rails (so making
 * it the face's side relinks nothing else).
 */
function isThreadedRuling(h: HalfEdge, from: HalfEdge, to: HalfEdge): boolean {
    return h.face === null && h.curve.type === 'line' && from.next === h && h.next === to;
}
