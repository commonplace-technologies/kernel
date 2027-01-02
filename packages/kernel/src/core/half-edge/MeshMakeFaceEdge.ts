/**
 * MeshMakeFaceEdge — makeFaceEdge, the straight-edge insertion that splits or bridges faces.
 *
 * Plan 122 H7: moved out of `HalfEdgeMesh.ts` unchanged, as free functions
 * over the mesh. The class keeps a delegating method for each one that
 * was public, for one release.
 */
import { drawingLinesOnSurface } from './LinesOnSurface';
import { editLane } from './EditLane';
import { isArc } from './EdgeCurve';
import { atFace, makeDigonLineEdge } from './MeshSurfaceTrimEdges';
import { isBezierKind } from './CurvedEdgeGeometry';
import { NonManifoldRejection } from './NonManifoldRejection';
import type { Face, HalfEdgeMesh, Vertex, HalfEdge } from './HalfEdgeMesh';
import { linkEdgePairAtVertex } from './VertexFanSort';
import { splitFaceAlong } from './FlatFaceSplit';
import { flatFaceNormal } from './FaceRegion';
import { cornersOnSides } from './CornerOnSide';
import { tryOnMesh } from './LiveSpeculation';

/**
 * The face the straight segment `v1 → v2` is a chord of, given one face
 * `common` both ends lie on: `common`, another face holding both, or
 * `null` when the segment lies in none of them (it is then a line of its
 * own).
 */
function chordHost(mesh: HalfEdgeMesh, common: Face, v1: Vertex, v2: Vertex): Face | null {
    // A line outside the face at its middle that still crosses one of
    // its loops (a rail bulging across it) is no line beside the face:
    // it goes on to the crossing's refusal below.
    const host = editLane().segmentLeavesFlatFace(mesh, common, v1, v2)
        && !editLane().segmentCrossesFlatFaceLoop(mesh, common, v1, v2)
        // Two faces can share both vertices; split the one the
        // line lies in, if another does.
        ? mesh.facesContainingBoth(v1, v2).find((f) => !editLane().segmentLeavesFlatFace(mesh, f, v1, v2)) ?? null
        // A curved face and a flat one can share both (two points
        // of a cylinder's rim): a line through the flat face is its
        // chord, not the curved face's.
        : editLane().flatFaceHoldingSegment(mesh, common, () => mesh.facesContainingBoth(v1, v2), v1, v2);
    // A twisted quad shared only through a wire whose tip is off it:
    // the line is no chord of the face, and is drawn as a line. So is
    // a straight line that runs under a curved wall between two points
    // of its boundary: it does not divide the wall (a split along it
    // left a piece whose boundary is off the wall's surface, validator
    // rule 21, fuzz hunt bucket 20604ae0d6), as the same line across
    // the wall before its outline was cut does not. A line drawn ON the
    // wall (`withLinesOnSurface`) is divided along and made the wall's
    // surface trim by its caller.
    return host && (editLane().chordLeavesTwistedRailFace(mesh, host, v1, v2)
        || (!drawingLinesOnSurface() && (chordOffRuledChain(mesh, host, v1, v2) || editLane().chordLeavesTrimmedRailSurface(host, v1, v2)
            || editLane().chordLeavesCurvedRailFace(mesh, host, v1, v2)))) ? null : host;
}

/**
 * Whether a chord of the bent (not flat) `ruled-chain` face `face` has an end that is
 * no corner of it: a wire's tip the face shares only through a wire lying in
 * its region (`FaceRegion.ts` reads a wire at a corner of a face that is not
 * flat as in it, having no plane to hold it to). The chord is not on the
 * face, and a split along it would take the wire into the face and leave a
 * piece that is neither a chain nor flat. As for a twisted quad
 * (`chordLeavesTwistedRailFace`).
 */
function chordOffRuledChain(mesh: HalfEdgeMesh, face: Face, v1: Vertex, v2: Vertex): boolean {
    if (face.surface.kind !== 'ruled-chain' || flatFaceNormal(mesh, face) !== null) return false;
    const corners = new Set(mesh.getFaceHalfEdges(face, 'all').map((h) => h.vertex));
    return !corners.has(v1) || !corners.has(v2);
}

/**
 * Euler Operator: Make Face Edge (MFE).
 *
 * Connects two existing vertices with a new half-edge pair. If a closed
 * loop is formed, automatic face detection creates or updates the
 * corresponding face. Returns the existing half-edge if one already
 * connects v1 to v2.
 *
 * ADR-034 — the wire-bridge path runs the
 * {@link checkManifoldInput} sanitizer to reject cross-shell
 * diagonal bridges that would split a vertex umbrella across
 * disjoint face fans (the closed-shell-corner pattern that
 * historically produced `face=B-instead-of-A` cross-face
 * contamination). Rejected bridges throw a
 * {@link NonManifoldRejection}; the in-face `splitFace` path and
 * `skipFaceDetection` callers (bulk wire construction) skip the
 * sanitizer because their inputs are manifold-by-construction.
 *
 * The new edge is ONE edge from `v1` to `v2`: nothing here splits it
 * where it crosses existing edges or stops it at a vertex lying on it.
 * An edge laid over a wire that hangs from `v1` along the same line
 * leaves that wire on neither side of the split (validator rule 22).
 * Anything drawn over existing geometry goes through
 * {@link makeFaceEdgeWithCrossings}, which chains through every such
 * vertex.
 *
 * @param v1 - The first (origin) vertex.
 * @param v2 - The second (destination) vertex.
 * @param skipFaceDetection - When true, creates topology only without
 *        checking for closed loops. Useful for bulk operations.
 * @param allowDigon - When true, build a parallel-line digon face if
 *        an existing CURVED wire edge already connects v1 and v2 (no
 *        face on either side). Mirrors {@link makeArcEdge}'s
 *        `allowDigon` semantics (a chord crossing an
 *        arc at two points needs the middle line sub-segment to form
 *        a digon with the middle sub-arc, otherwise the middle line
 *        is silently dropped because `findHalfEdge` returns the
 *        already-split middle sub-arc).
 * @returns The half-edge directed from v1 to v2.
 *
 * @internal
 */
export function makeFaceEdge(
    mesh: HalfEdgeMesh,
    v1: Vertex,
    v2: Vertex,
    skipFaceDetection: boolean = false,
    allowDigon: boolean = false,
): HalfEdge {
    // 0. Both ends are this mesh's own vertices. A handle held across a
    //    load (an undo, a command that commits its after-state through
    //    `fromJSON`) is a copy the mesh no longer holds; joined to it, the
    //    rings take in half-edges of the dead copy and stop closing.
    for (const v of [v1, v2]) if (mesh.vertices.get(v.id) !== v) throw new ForeignVertex('makeFaceEdge', v.id);

    // 1. Check if an edge already connects v1 → v2.
    //
    // If a plain LINE edge already connects them, the caller is
    // asking for an edge that already exists — return it
    // (historical behavior). But if the existing edge is CURVED
    // (arc / Bezier / NURBS), the caller's intent is a parallel
    // straight chord — not a re-fetch of the curved boundary.
    // Three sub-cases when the existing edge is curved:
    //
    //   - **Shared face exists** (the curved edge is a boundary
    //     of a face): the new chord splits that face. Fall through
    //     to step 2 (splitFace), which handles the adjacent-vertex
    //     pattern correctly (the new line edge becomes part of a
    //     digon loop alongside the existing curved edge; the rest
    //     of the face inherits a new larger loop). This is the
    //     fix.
    //   - **No shared face AND `allowDigon`** (the curved edge is
    //     a pure wire and the caller — typically the chain-builder
    //     in `makeFaceEdgeWithCrossings` — explicitly wants the
    //     parallel-line edge): build a digon face from the existing
    //     curved wire + the new line. This is the fix and
    //     mirrors {@link makeArcEdge}'s `allowDigon` path.
    //   - **No shared face AND `!allowDigon`** (curved wire,
    //     caller didn't opt in): return the existing edge.
    //     Preserves the historical "return existing" semantics for
    //     wire-context curve+line ambiguity.
    const existing = mesh.findHalfEdge(v1, v2);
    if (existing) {
        // Every Bezier kind counts, not only the cubic: a rational or a
        // general-degree Bezier between v1 and v2 is no more "the
        // straight edge the caller asked for" than a cubic is; nor is
        // the curve two surfaces share (ADR-106). A `surface-trim`
        // does NOT count: a line drawn between two points of a curved
        // wall becomes that trim, so the edge asked for is the one
        // already there.
        const existingIsCurved = isArc(existing.curve) || existing.curve.type === 'ellipse'
            || isBezierKind(existing.curve) || existing.curve.type === 'surface-intersection'
            || existing.curve.type === 'patch-intersection' || existing.curve.type === 'trim-rim';
        if (!existingIsCurved) return existing;
        if (skipFaceDetection) return existing;
        const common = mesh.findCommonFace(v1, v2);
        // Both ends of an arc piece of a cylinder's rim are on the wall
        // and on the top: the chord is the top's.
        const holder = common && chordHost(mesh, common, v1, v2);
        // Under an arch that is the face's edge, the straight line between
        // the same two ends runs outside the face: no chord of it.
        const sharedFace = holder && editLane().segmentLeavesFlatFace(mesh, holder, v1, v2) ? null : holder;
        const beside = common !== null && sharedFace === null;
        if (sharedFace) {
            const chord = splitFaceAlong(mesh, sharedFace, v1, v2);
            mesh.debugValidateAfterEdgeConstruction('makeFaceEdge/splitFace(curved-existing)');
            return chord;
        }
        // Wire-context curved edge. With `allowDigon`, build a
        // parallel-line digon (the fix); otherwise preserve
        // the historical "return existing" semantics.
        const cornered = atFace(mesh, v1) || atFace(mesh, v2);
        if (allowDigon && !cornered
            && !existing.face
            && !(existing.twin && existing.twin.face)) {
            const digon = makeDigonLineEdge(mesh, v1, v2, existing);
            mesh.debugValidateAfterEdgeConstruction('makeFaceEdge/digon');
            return digon;
        }
        // (Beside a face, or from a corner of one: a line of its own, made
        // below like any other.)
        if (!(beside || cornered) || !allowDigon) return existing;
    }

    // A line across an opening of a flat face (ADR-108 K9 row 2) is drawn
    // through the plane's arrangement (`OpeningsTakenIn`). One that comes
    // here directly is no chord of the face: step 2 passes it by, and the
    // sanitizer refuses it.
    // 2. Check if v1 and v2 share a common face — if so, do a proper
    //     DCEL face split. Not when the line runs outside a flat common
    //     face on both of its sides: it is not a chord of that face, and
    //     the split would make a face over the opening it crosses. Such
    //     a line in an open sheet goes on as a wire (face detection fills
    //     the loop it closes); in a solid, the sanitizer refuses it.
    if (!skipFaceDetection) {
        const commonFace = mesh.findCommonFace(v1, v2);
        const holder = commonFace && chordHost(mesh, commonFace, v1, v2);
        // Two vertices can share a flat face through a loose line of its
        // region whose tip is off the face: the line between them is no chord
        // of the face, and splitting along it would bend the face or fold it
        // over itself. It is a loose line too (step 3).
        const leaves = !!holder && editLane().chordLeavesFlatFace(mesh, holder, v1, v2);
        const alongSide = leaves && editLane().chordEndOnStraightSide(mesh, holder, v1, v2);
        const splitHost = leaves && !alongSide ? null : holder;
        // Refused, typed, the mesh untouched:
        // A line to a tip lying on a side of the face, with no corner there to start a split from.
        // A straight line between two of a flat face's vertices that crosses one of its loops (a patch's rail bulging across it: found by a fuzz run).
        // Or one that passes a corner too close for that test to see and runs on outside the face: the two pieces would be wound against each other.
        // Or one to the tip of loose lines that leave the face across its edge on their way back to it: they become part of the new loops, which would cross themselves.
        // Or one that crosses a loose line in the face, or runs through a vertex of one, with no vertex of its own there.
        if (splitHost && (alongSide || editLane().segmentCrossesFlatFaceLoop(mesh, splitHost, v1, v2)
            || editLane().wireRunCrossesFlatFaceLoop(mesh, splitHost, v1, v2)
            || editLane().chordMeetsLooseLines(mesh, splitHost, v1, v2)
            || editLane().chordFoldsFlatFace(mesh, splitHost, v1, v2))) {
            // Unless a loose vertex on a side is all that stands in the way: the face gets a corner there, and the line splits it.
            const chord = tryOnMesh(mesh, [v1, v2], (m, [a, b]) => {
                const host = m.faces.get(splitHost.id);
                return host && cornersOnSides(m, host, a, b) ? makeFaceEdge(m, a, b, skipFaceDetection, allowDigon) : null;
            });
            if (chord) return chord;
            throw new NonManifoldRejection({
                ok: false,
                tag: 'unspecified-non-manifold',
                reason: /* internal */ `makeFaceEdge: the chord from vertex ${v1.id} to vertex ${v2.id} leaves face ` +
                    `${splitHost.id}, ${alongSide ? 'from a point on its side that is no corner of it' : 'crossing its edge'}.`,
                userMessage: `This line would run off the face it starts in, ${alongSide ? 'along a line already drawn into that face' : 'across its edge'}, and the model can't place it there. ` +
                    `${alongSide ? 'Draw it from a corner of the face, or erase the line it starts on' : 'Draw it inside the face'}. Tag: unspecified-non-manifold`,
            });
        }
        if (splitHost) {
            const chord = splitFaceAlong(mesh, splitHost, v1, v2);
            mesh.debugValidateAfterEdgeConstruction('makeFaceEdge/splitFace');
            return chord;
        }
    }

    let detachAtDividedVertex = false;
    // 2c. ADR-108 K9 row 2 — at a vertex where a line drawn across an
    //     opening ends, the face has two corners and the line sits in
    //     the face's sector although it points into the opening, so the
    //     fan sort below cannot place a new edge there. A wire from it
    //     into the face (to a free point or to loose wires) is threaded
    //     into the corner that holds it, and one that lies in no face
    //     is detached (below); any other new edge there (to wires that
    //     reach a face, so it would close a loop at that corner) is
    //     refused, typed, mesh untouched.
    if (!skipFaceDetection) {
        for (const [v, w] of [[v1, v2], [v2, v1]] as const) {
            const divided = editLane().dividedFaceAt(mesh, v);
            if (!divided) continue;
            // ADR-108 §8, re-tested after ADR-109: a line from it that
            // lies in no face is a detached wire, placed by the ring
            // and threaded into nothing, so the face's two corners
            // need not be told apart. That is a line through space to
            // another closed corner (down through the tunnel the
            // opening leads into), or to a free point off every face
            // at `v` or in the opening the line across it divided, or
            // to loose wires there (2026-10-26).
            if (editLane().checkManifoldInput(mesh, { kind: 'make-face-edge', faceFromVertex: v1, faceToVertex: v2 }).detachedWire) break;
            if (editLane().dividedVertexWireInNoFace(mesh, v, w, divided)) {
                detachAtDividedVertex = true;
                break;
            }
            throw new NonManifoldRejection({
                ok: false,
                tag: 'manifold-vertex-fan',
                reason: /* internal */ `makeFaceEdge: vertex ${v.id} ends a line drawn across an opening of face ` +
                    `${divided.id}; a new edge there to something already drawn, lying in a face, ` +
                    `cannot be placed: the fan sort cannot tell the face's two corners at it apart.`,
                userMessage: `This line starts at a corner where a line across an opening ends and runs ` +
                    `to something already drawn, and the model can't place it there yet. Erase the ` +
                    `line across the opening first, or start mesh line elsewhere. Tag: manifold-vertex-fan`,
            });
        }
    }

    // 3. ADR-034 — sanitize cross-shell wire bridges. Only the
    //    wire-bridge path (no common face) can produce the
    //    non-manifold-vertex pattern; the `splitFace` path is
    //    safe by construction (it stays inside the existing
    //    face's loop). `skipFaceDetection` callers are internal
    //    bulk-build paths (`splitEdgesBySegment`, etc.) whose
    //    inputs are manifold-by-construction.
    let detached = false;
    if (!skipFaceDetection) {
        const sanitizer = editLane().checkManifoldInput(mesh, {
            kind: 'make-face-edge',
            faceFromVertex: v1,
            faceToVertex: v2,
        });
        if (!sanitizer.ok) throw new NonManifoldRejection(sanitizer);
        // ADR-109 D4 / phase 4 — a segment between two closed fans
        // that share no face (through a solid, corner to corner) is
        // a detached wire: in both rings, in no face loop.
        detached = sanitizer.detachedWire === true || detachAtDividedVertex;
    }

    // 4. Create Edge Pair (no shared face — wire edge or boundary completion)
    const { h1, h2 } = mesh.createHalfEdgePair(v1, v2); // h1: v1->v2, h2: v2->v1

    // 5. Link into Vertex Cycles, detached: the pair has no face until
    // detection. A provisional face-loop splice sent the ADR-053 walk to
    // the tangent-plane sort, which cross-links loops at a folded corner.
    linkEdgePairAtVertex(mesh, v1, h1, h2, true);
    linkEdgePairAtVertex(mesh, v2, h2, h1, true);
    // ADR-109 phase 4 — a wire the sorts left with no face on either
    // side (not a slit) is detached: in both rings, in no `.next`
    // chain. Face detection walks the rings, so it still finds every
    // loop the wire closes.
    if (!detached) mesh.detachIfFree(h1);

    // 6. Face Detection. A wire through a solid between two closed
    // fans bounds no face: it lies in no face's sector at either end.
    if (!skipFaceDetection && !detached) {
        // The shortest flat loop the edge closes may run against a
        // sheet drawn on its own with the other winding, or through a
        // provisional lid: the sheet is turned over, or the lid taken
        // out, first (`SheetReorientation.ts`). Otherwise, or if that
        // closes nothing, face detection as usual.
        if (!editLane().reorientSheetsToClose(mesh, h1, () => mesh.detectFacePair(h1, h2, true))) {
            mesh.detectFacePair(h1, h2, true);
        }
    }

    mesh.debugValidateAfterEdgeConstruction('makeFaceEdge');
    return h1;
}

/**
 * A vertex passed to a modeling operation that is not the mesh's own
 * object under its id: a handle kept from before a load, or another
 * mesh's. Refused before anything changes.
 * @internal
 */
class ForeignVertex extends Error {
    readonly vertexId: string;

    constructor(site: string, vertexId: string) {
        super(/* internal */ `${site}: vertex ${vertexId} is not this mesh's own (a handle kept from before an undo or a load?)`);
        this.name = 'ForeignVertex';
        this.vertexId = vertexId;
    }
}
