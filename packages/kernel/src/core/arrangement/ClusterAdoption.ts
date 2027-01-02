/**
 * Adoption: reading a plane of the mesh into an `Arrangement2D`.
 *
 * `adoptSketchPlane` adopts the edges of one plane (the free sketch plane
 * or any other), `adoptFaceCluster` a coplanar face cluster on a solid,
 * and `ingestCurvedEdge` a curved edge of either. An adoption that cannot
 * read the plane exactly declines, and the route falls through.
 *
 * Split out of `ArrangementFaceSync.ts` (plan 080 A4); the sync contract
 * is described there.
 * @internal
 */
import { CHECK_LOCAL_READS, halfEdgesAt, inMeshOrder } from '../half-edge/LocalReach';
import { collectVertexRing, isDetachedWire } from '../half-edge/VertexRing';
import { TOLERANCES } from '../math/KernelTolerances';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import type { Face, HalfEdge, Vertex } from '../half-edge/HalfEdgeMesh';
import { Arrangement2D, interiorPoint, type DartRec, type FragmentRec, type SegmentId } from './Arrangement2D';
import type { EdgeCurve } from '../half-edge/EdgeCurve';
import { curveTo2D, SKETCH_FRAME } from './CurveFrame';
import { curvedArrangementReady, curvePoint, isClosedCurve } from './Curve2D';
import type { Pt } from './predicates';
import { vertexTolerance } from '../half-edge/TouchBand';
import { halfEdgesOfEdge } from '../half-edge/RadialRingCore';
import { collectVoidRegionWires, collectFaceRegionWires, faceContainsInFrame, planeDistance, projectToPlane, type FaceCluster, type PlaneFrame } from './PlanarClusters';
import { refuse } from './ArrangementRejection';
import { dartKey, reverseDartKey } from './DartCycle';
import { curvedStructureOk, dartHalfEdge, faceContainsXY, planeTolerance, ptNear2, type Adoption } from './ArrangementSync';
import { edgesForLocalScan, verticesNearDraw, verticesNearDrawRemembered } from './NearDraw';
import { feetEndingOnEdges, type SplitPoints } from './FootOnEdge';
import { flatFaceNormal } from '../half-edge/FaceRegion';
import { readLinesAsOne } from './LinesReadAsOne';

/**
 * Whether `curve` is an arc whose plane crosses `frame`'s (it then meets
 * `frame`'s plane in at most two points).
 */
function arcLeavesPlane(curve: EdgeCurve, frame: PlaneFrame): boolean {
    if (curve.type !== 'arc') return false;
    const n = curve.normal.clone().normalize();
    return n.clone().cross(frame.normal).length() > TOLERANCES.tangentParallelism;
}

/**
 * Adopt a sketch plane (the z=0 ground by default; ADR-080 Phase 3, any
 * plane a draw lies in, `frame`): purity gate + arrangement rebuild
 * + 1:1 wireframe correspondence + face↔cell identity matching.
 * Returns `null` (→ caller falls back to the legacy path) on any
 * violation — the gate is deliberately conservative; a `null` here is
 * never an error, just "not this substrate's case". `split`: what to do
 * with a point two vertices with lines of the plane stand at.
 * @internal
 */
export function adoptSketchPlane(
    mesh: HalfEdgeMesh, extraPts: readonly Vector3[], frame: PlaneFrame = SKETCH_FRAME, entangled = false, local = false,
    emptyCells = false, reach: readonly Vector3[] = [], split?: SplitPoints,
): Adoption | null {
    const planeTol = planeTolerance(mesh, extraPts);
    const inPlane = (v: Vertex) => Math.abs(planeDistance(frame, v.position)) <= planeTol;
    // The halves of an edge in the plane read as lying on its fragment. A
    // fill ({@link fillLoopInPlane}, `emptyCells`) reads every use of an
    // edge with more than one (ADR-110): a face of the plane on another use
    // is still the plane's, a face off it on another use still a
    // constraint. It changes no edge, so the uses past the fragment's own
    // pair need no mapping back.
    const halvesRead = (he: HalfEdge): HalfEdge[] => (emptyCells ? halfEdgesOfEdge(he) : [he, he.twin!]);
    // A local adoption takes only the part of the plane the draw can reach
    // ({@link verticesNearDraw}): the box of `extraPts` and `reach` (a
    // curve's box, which its ends alone do not span); the rest of the
    // plane is as if off it. `reach` does not set the plane's tolerance.
    // Read through the spatial index when it can (`LocalReach.ts`), and
    // then only the edges at the vertices taken: a draw on a large model
    // no longer walks the whole mesh.
    const nearPts = reach.length > 0 ? [...extraPts, ...reach] : extraPts;
    const nearLocal = local ? verticesNearDrawRemembered(mesh, frame, inPlane, nearPts, planeTol) : null;
    if (nearLocal && CHECK_LOCAL_READS) {
        const whole = verticesNearDraw(mesh, frame, inPlane, nearPts, planeTol);
        if (whole.size !== nearLocal.ids.size || [...whole].some((id) => !nearLocal.ids.has(id))) {
            throw new Error('verticesNearDraw: the local read and the whole mesh disagree');
        }
    }
    const near = local ? (nearLocal?.ids ?? verticesNearDraw(mesh, frame, inPlane, nearPts, planeTol)) : null;
    const onPlane = near ? (v: Vertex) => near.has(v.id) : inPlane;
    const anchors = new Set<Vertex>();
    // A half-open edge anywhere in the plane (corrupt input) refuses the
    // plane, a local adoption too: the scan reads those as well as the
    // edges at the vertices taken.
    const scanned = nearLocal ? edgesForLocalScan(mesh, nearLocal.vertices, inPlane) : null;

    // --- Purity scan: classify every logical edge exactly once.
    const planeEdges: HalfEdge[] = [];
    const planeEdgeIds = new Set<string>();
    const visited = new Set<string>();
    // (Of an edge's uses, the one with the most faces of the plane.)
    const facesHere = (h: HalfEdge): number => [h.face, h.twin!.face].filter((f) => f && mesh.getFaceVertices(f, 'outer').every(inPlane)).length;
    for (const first of scanned ?? mesh.halfEdges.values()) {
        if (visited.has(first.id)) continue;
        // ADR-110: each logical edge once, over every use (an edge with
        // more than one use carries a face off the plane, which the purity
        // test below meets at its ends).
        const uses = halfEdgesOfEdge(first);
        for (const x of uses) visited.add(x.id);
        let he = first;
        if (uses.length > 2) for (const x of uses) if (x.twin && facesHere(x) > facesHere(he)) he = x;
        if (!he.twin) {
            // Half-open edge: corrupt input. If it touches the plane the
            // plane is not adoptable (anywhere in it, a local adoption
            // too); elsewhere it is not our business.
            if (inPlane(he.vertex)) return refuse('C9');
            continue;
        }
        const p = he.twin.vertex;
        const q = he.vertex;
        const pOn = onPlane(p);
        const qOn = onPlane(q);
        if (pOn && qOn) {
            if (he.curve.type !== 'line') {
                // ADR-108 K6: an arc or Bézier lying in the plane is a
                // curved fragment (once the curve solver has loaded);
                // anything else on the plane defers the whole plane.
                if (!curvedArrangementReady()) return null;
                if (!curveTo2D(he.curve, p.position, q.position, frame, planeTol)) {
                    // An arc out of the plane, its ends on it (half a
                    // circle standing on the ground): it meets the plane
                    // only at its ends, like a straight edge leaving it,
                    // and its ends are anchors. A whole circle (one
                    // vertex) still defers the plane.
                    if (p === q || !arcLeavesPlane(he.curve, frame)) return null;
                    if (!entangled) return null;
                    anchors.add(p);
                    anchors.add(q);
                    continue;
                }
            }
            planeEdges.push(he);
            for (const x of halvesRead(he)) planeEdgeIds.add(x.id);
        } else if (pOn || qOn) {
            // A plane vertex carrying an off-plane edge: the sketch
            // graph is entangled with 3D geometry (cuboid base, wall
            // edge). The whole plane defers to the legacy path, unless
            // the caller asked for the entangled adoption (ADR-080
            // Phase 3, step 2): the vertex is then an anchor.
            if (!entangled) return null;
            anchors.add(pOn ? p : q);
        }
    }

    // --- Managed faces: every loop half-edge must be a plane edge. Only a
    // face on a plane edge can touch the plane: when the edges were read
    // locally, those faces, in the mesh's order.
    const planeFaceIds = new Set<string>();
    const maxSteps = mesh.halfEdges.size + 1;
    let touching: Face[] | null = null;
    if (scanned) {
        const faces = new Set<Face>();
        for (const id of planeEdgeIds) {
            const f = mesh.halfEdges.get(id)?.face;
            if (f) faces.add(f);
        }
        touching = inMeshOrder(faces);
    }
    for (const face of touching ?? mesh.faces.values()) {
        const fid = face.id;
        if (!face.outerLoop) continue;
        let touches = false;
        let all = true;
        for (const start of [face.outerLoop, ...face.innerLoops]) {
            let h: HalfEdge | null = start;
            let steps = 0;
            do {
                if (planeEdgeIds.has(h.id)) touches = true;
                else all = false;
                h = h.next;
                steps++;
            } while (h && h !== start && steps < maxSteps);
            if (!h || steps >= maxSteps) {
                // Broken loop: not adoptable if it involves the plane.
                if (touches) return refuse('C9');
                all = false;
                break;
            }
        }
        if (touches && all) planeFaceIds.add(fid);
        // A face off the plane with an edge in it: the entangled adoption
        // holds that edge as a constraint (step 2).
        else if (touches && !entangled) return refuse('C9'); // mixed loop — defensive (purity should preclude)
    }

    // A fill (`emptyCells`) leaves out the foot edges at a point of a foot
    // that lies on another plane edge, which the arrangement would node
    // there (`FootOnEdge.ts`): they divide no face of the plane.
    if (emptyCells && entangled) {
        const feet = feetEndingOnEdges(planeEdges, planeFaceIds, halvesRead, frame, planeTol, maxSteps, split);
        if (feet.size > 0) {
            for (const he of feet) for (const x of halvesRead(he)) planeEdgeIds.delete(x.id);
            planeEdges.splice(0, planeEdges.length, ...planeEdges.filter((he) => !feet.has(he)));
        }
        // So are the loose lines over an edge of the plane from other
        // vertices (where a sheet standing through the plane crosses it).
        const loose = planeEdges.filter((he) => halvesRead(he).every((x) => x.face === null));
        const held = planeEdges.filter((he) => halvesRead(he).some((x) => x.face !== null));
        const over = wiresOverEdges(loose, held, planeTol);
        if (over.size > 0) {
            for (const he of over) for (const x of halvesRead(he)) planeEdgeIds.delete(x.id);
            planeEdges.splice(0, planeEdges.length, ...planeEdges.filter((he) => !over.has(he)));
        }
    }

    // ADR-080 Phase 3, step 2 — a plane edge a face off the plane has
    // (a wall's base on the ground): that half is foreign, the edge a
    // constraint. An edge two such faces have (a solid's edge lying in
    // the plane) has both halves foreign: no face of the plane is on it.
    const foreignHalfIds = new Set<string>();
    if (entangled) {
        for (const he of planeEdges) {
            for (const x of halvesRead(he)) if (x.face !== null && !planeFaceIds.has(x.face.id)) foreignHalfIds.add(x.id);
        }
        // A flat face off the plane meets it along one line. One whose
        // edges in the plane are not collinear is not flat (the legacy
        // route can close such a loop across two planes): not this
        // route's input. A ruled face (a hypar, two of its sides in the
        // plane) is curved, and may.
        const lineOf = new Map<string, [Vector3, Vector3]>();
        // A flat face lying in the plane (not one whose corners only are in
        // it, a sheet standing on a line of it).
        const flatInPlane = (f: Face): boolean => {
            const n = flatFaceNormal(mesh, f);
            return !!n && n.cross(frame.normal).length() <= TOLERANCES.tangentParallelism && mesh.getFaceVertices(f, 'outer').every(inPlane);
        };
        // Does another face of the plane, with no face across it, stand on
        // an edge of `f` that was not read, on another use of it?
        const overlaysFaceOfPlane = (f: Face): boolean => [f.outerLoop!, ...f.innerLoops].some((start) => {
            let h: HalfEdge | null = start;
            let steps = 0;
            do {
                const g: HalfEdge = h;
                if (!planeEdgeIds.has(g.id) && halfEdgesOfEdge(g).some((x) => x !== g && x !== g.twin && x.face !== null && x.face !== f
                    && x.twin!.face === null && flatInPlane(x.face))) return true;
                h = g.next;
            } while (h && h !== start && ++steps < maxSteps);
            return false;
        });
        for (const id of foreignHalfIds) {
            const he = mesh.halfEdges.get(id)!;
            if (he.face!.surface.kind === 'ruled') continue;
            const p = he.twin!.vertex.position;
            const q = he.vertex.position;
            const line = lineOf.get(he.face!.id);
            if (!line) {
                lineOf.set(he.face!.id, [p, q.clone().sub(p).normalize()]);
                continue;
            }
            for (const x of [p, q]) {
                if (x.clone().sub(line[0]).cross(line[1]).length() <= planeTol) continue;
                // (Nor a face of the plane itself that runs out of a local
                // adoption's reach: the part read is no bend, its edges a
                // constraint. Not on the ground: there it cost a face, in
                // drawing 4740 of the random drawings. Nor where another
                // face of the plane lies on it along an edge, alone on its
                // use: held as a constraint, the two faces' corners had
                // their rings written without one of them.)
                if (near && frame !== SKETCH_FRAME && mesh.getFaceVertices(he.face!, 'outer').every(inPlane) && !overlaysFaceOfPlane(he.face!)) break;
                return null;
            }
        }
    }

    // --- Rebuild the arrangement from the plane wireframe, demanding
    //     exact 1:1 correspondence (mesh already noded + welded).
    const arr = new Arrangement2D();
    const fragToHe = new Map<number, HalfEdge>();
    const heToFrag = new Map<string, number>();
    const vidToVertex = new Map<number, Vertex>();
    const vertexToVid = new Map<string, number>();
    const registerVid = (vid: number, v: Vertex): boolean => {
        const existingV = vidToVertex.get(vid);
        if (existingV && existingV !== v) {
            if (split) split.found = true;
            if (!split?.read) return false;
            vertexToVid.set(v.id, vid);
            return true;
        }
        const existingId = vertexToVid.get(v.id);
        if (existingId !== undefined && existingId !== vid) return false;
        vidToVertex.set(vid, v);
        vertexToVid.set(v.id, vid);
        arr.setVertexReach(vid, vertexTolerance(v)); // its own tolerance (#897)
        return true;
    };
    const lines = new Map<SegmentId, HalfEdge>();
    for (const he of planeEdges) {
        const origin = he.twin!.vertex;
        const dest = he.vertex;
        if (he.curve.type !== 'line') {
            // ADR-108 K6: a curved plane edge.
            if (!ingestCurvedEdge(arr, he, frame, planeTol, registerVid, fragToHe, heToFrag)) return null;
            continue;
        }
        const o2 = projectToPlane(frame, origin.position);
        const d2 = projectToPlane(frame, dest.position);
        const segId = arr.insertSegment(o2, d2);
        if (split?.lines) { lines.set(segId, he); continue; } // read below, all of them there
        const frags = arr.fragmentsOwnedBy(segId);
        if (frags.length !== 1) return null; // insertion split → mesh not noded
        const f = frags[0];
        if (f.ownerCount !== 1) return null; // collinear duplicate mesh edges
        const pa = arr.vertexPosition(f.a);
        const pb = arr.vertexPosition(f.b);
        if (!pa || !pb) return refuse('C3');
        const tol = Math.max(arr.weldTolerance(), planeTol);
        const paIsOrigin = ptNear2(pa, o2, tol) && ptNear2(pb, d2, tol);
        const pbIsOrigin = ptNear2(pb, o2, tol) && ptNear2(pa, d2, tol);
        if (!paIsOrigin && !pbIsOrigin) return null; // weld moved an endpoint → near-duplicate vertices
        if (paIsOrigin && pbIsOrigin) return null; // edge shorter than tol → orientation ambiguous
        const heAB = paIsOrigin ? he : he.twin!;
        if (!registerVid(f.a, paIsOrigin ? origin : dest)) return null;
        if (!registerVid(f.b, paIsOrigin ? dest : origin)) return null;
        fragToHe.set(f.id, heAB);
        for (const x of halvesRead(he)) heToFrag.set(x.id, f.id);
    }
    const noded = split?.lines
        ? readLinesAsOne(arr, lines, frame, planeTol, registerVid, vidToVertex, fragToHe, heToFrag, halvesRead)
        : arr.fragmentCount === planeEdges.length;
    if (!noded) return null; // a later insertion split an earlier fragment
    if (arr.failure !== null) return null; // K1 refused a pair (ADR-108 K6)

    // --- Match cells to existing mesh faces (identity carriers).
    const beforeStructure = arr.structure();
    if (!curvedStructureOk(arr, beforeStructure)) return null;
    const cellFace = new Map<string, Face | null>();
    const claimed = new Set<string>();
    const own = new Map<string, Face>();
    for (const rec of beforeStructure.cells) {
        // (Its outer loop: not a hole's, whose halves have the face too.)
        const cyc = beforeStructure.cycles[rec.outerCycle];
        const face = outlineFace(cyc, fragToHe);
        if (face && planeFaceIds.has(face.id) && cyc.some((d) => dartHalfEdge(fragToHe, d) === face.outerLoop)) own.set(rec.cell.id, face);
    }
    for (const rec of beforeStructure.cells) {
        let matched: Face | null = null;
        // Fast path: unanimous `he.face` over the non-slit outer darts
        // (sync-authored planes and legacy CCW faces).
        const cyc = beforeStructure.cycles[rec.outerCycle];
        const keys = new Set(cyc.map(dartKey));
        // (No face is an answer too: a face wound the other way has none on
        // this side but where a neighbor wound with it shares an edge.)
        let candidate: Face | null | undefined;
        let unanimous = true;
        for (const d of cyc) {
            if (keys.has(reverseDartKey(d))) continue; // slit dart
            const he = dartHalfEdge(fragToHe, d);
            if (candidate === undefined) candidate = he.face;
            else if (candidate !== he.face) {
                unanimous = false;
                break;
            }
        }
        if (unanimous && candidate && planeFaceIds.has(candidate.id) && !claimed.has(candidate.id)) {
            matched = candidate;
        }
        // Containment fallback (legacy faces wound the other way).
        if (!matched) {
            const rep = interiorPoint(rec.cell);
            const loose = cyc.every((d) => keys.has(reverseDartKey(d)) || !dartHalfEdge(fragToHe, d).face);
            if (rep) {
                for (const fid of planeFaceIds) {
                    // (Not for an outline of lines, a face another cell has on
                    // its outline: a point inside the face may lie in an
                    // island it does not hold.)
                    if (claimed.has(fid) || (loose && [...own].some(([cell, f]) => f.id === fid && cell !== rec.cell.id))) continue;
                    const face = mesh.faces.get(fid);
                    if (face && (frame === SKETCH_FRAME ? faceContainsXY(mesh, face, rep) : faceContainsInFrame(mesh, face, frame, rep))) {
                        matched = face;
                        break;
                    }
                }
            }
        }
        if (matched) claimed.add(matched.id);
        cellFace.set(rec.cell.id, matched);
    }

    // Step 2 — a cell with no face of the plane is a void: a face off the
    // plane bounds it (the footprint of a solid standing on the plane), or
    // nothing does (an opening left where a face was deleted). The
    // entangled sync keeps it one.
    const constraintFragIds = new Set<number>();
    for (const id of foreignHalfIds) constraintFragIds.add(heToFrag.get(id)!);
    // Each constraint's ends, for a draw that splits it (step 2).
    const constraintEndpoints = new Map<number, [number, number]>();
    for (const f of arr.allFragments()) if (constraintFragIds.has(f.id)) constraintEndpoints.set(f.id, [f.a, f.b]);
    // (But for a cell inside a face another cell has: loose lines close a
    // part of that face the draws so far left undivided. The part is a face
    // of its own once the plane is written.)
    const voidCellIds = new Set<string>();
    const undivided = new Map<string, Face>();
    const facelessCells = new Set<string>();
    if (entangled || !emptyCells) {
        for (const rec of beforeStructure.cells) {
            if (cellFace.get(rec.cell.id)) continue;
            const darts = [rec.outerCycle, ...rec.holeCycles].flatMap((c) => beforeStructure.cycles[c]);
            const foreign = darts.some((d) => foreignHalfIds.has(dartHalfEdge(fragToHe, d).id));
            const rep = emptyCells ? null : interiorPoint(rec.cell);
            const over = rep && [...claimed].map((fid) => mesh.faces.get(fid)!).find((f) => faceContainsInFrame(mesh, f, frame, rep));
            if (over && !entangled) continue;
            if (over) { undivided.set(rec.cell.id, over); continue; }
            // `emptyCells`: a loop with no face on its side, to be filled
            // ({@link fillLoopInPlane}); not a void.
            if (!foreign && emptyCells) continue;
            (entangled ? voidCellIds : facelessCells).add(rec.cell.id);
        }
    }

    return {
        mode: 'sketch',
        frame: frame === SKETCH_FRAME ? null : frame,
        constraintFragIds,
        constraintEndpoints,
        constraintVids: new Set(),
        prePassThroughVids: new Set(),
        foreignHalfIds,
        arr,
        planeTol,
        fragToHe,
        heToFrag,
        vidToVertex,
        vertexToVid,
        planeFaceIds,
        cellFace,
        undivided: undivided.size > 0 ? undivided : undefined,
        voidCellIds,
        ...(facelessCells.size > 0 ? { facelessCells } : {}),
        beforeStructure,
        anchors: anchors.size > 0 ? anchors : undefined,
    };
}

// ---------------------------------------------------------------------------
// ADR-108 K6 — curves through the arrangement
// ---------------------------------------------------------------------------

/**
 * Ingest one curved mesh edge into an adoption's arrangement, demanding the
 * same 1:1 correspondence as a line (one fragment, one owner, its ends at
 * the edge's vertices). A full circle is ONE fragment from its vertex back
 * to itself, and must be alone at that vertex; its forward dart is mapped
 * to the half on the circle's inside (the disc's half), the one the kernel
 * walks forward.
 */
function ingestCurvedEdge(
    arr: Arrangement2D,
    he: HalfEdge,
    frame: PlaneFrame,
    planeTol: number,
    registerVid: (vid: number, v: Vertex) => boolean,
    fragToHe: Map<number, HalfEdge>,
    heToFrag: Map<string, number>,
): FragmentRec | null {
    const twin = he.twin;
    if (!twin) return refuse('C8');
    const origin = twin.vertex;
    const dest = he.vertex;
    const c2 = curveTo2D(he.curve, origin.position, dest.position, frame, planeTol);
    if (!c2) return null;
    const closed = origin === dest;
    if (closed !== isClosedCurve(c2)) return null; // a closed curve between two vertices, or the reverse
    if (closed && c2.kind === 'bezier') return null; // a closed Bézier: the kernel gives its halves no sense
    const tol = Math.max(arr.weldTolerance(), planeTol);
    const o2 = projectToPlane(frame, origin.position);
    const d2 = projectToPlane(frame, dest.position);
    // A curve's end (#897) within its vertex's own tolerance
    // (ADR-126 D8, an arc end welded onto an edge) ends at the vertex.
    const ends: [Pt, Pt] | undefined = !closed
        && ptNear2(curvePoint(c2, 0), o2, Math.max(tol, vertexTolerance(origin)))
        && ptNear2(curvePoint(c2, 1), d2, Math.max(tol, vertexTolerance(dest)))
        ? [o2, d2]
        : undefined;
    const segId = arr.insertCurve(c2, ends);
    if (arr.failure !== null) return null;
    const frags = arr.fragmentsOwnedBy(segId);
    if (frags.length !== 1) return null; // the mesh is not noded at a crossing
    const f = frags[0];
    if (f.ownerCount !== 1) return null; // two mesh edges on one stretch of curve
    const pa = arr.vertexPosition(f.a);
    const pb = arr.vertexPosition(f.b);
    if (!pa || !pb) return refuse('C3');
    if (closed) {
        if (f.a !== f.b || !ptNear2(pa, o2, tol)) return null;
        if (!registerVid(f.a, origin)) return null;
        const inside = selfLoopInsideHalf(he);
        fragToHe.set(f.id, inside);
    } else {
        if (f.a === f.b) return null;
        if (!(ptNear2(pa, o2, tol) && ptNear2(pb, d2, tol))) return null; // weld moved an end
        if (!registerVid(f.a, origin)) return null;
        if (!registerVid(f.b, dest)) return null;
        fragToHe.set(f.id, he); // curveTo2D walks t from `he`'s origin
    }
    heToFrag.set(he.id, f.id);
    heToFrag.set(twin.id, f.id);
    return f;
}

/** The half of a self-loop edge on the circle's inside: the one whose face is not holed by it. */
/** The face every non-slit dart of `cycle` has on its half, if one face. */
function outlineFace(cycle: readonly DartRec[], fragToHe: Map<number, HalfEdge>): Face | null {
    const keys = new Set(cycle.map(dartKey));
    let face: Face | null | undefined;
    for (const d of cycle) {
        if (keys.has(reverseDartKey(d))) continue;
        const f = dartHalfEdge(fragToHe, d).face;
        if (face === undefined) face = f;
        else if (face !== f) return null;
    }
    return face ?? null;
}

function selfLoopInsideHalf(he: HalfEdge): HalfEdge {
    const twin = he.twin!;
    const isHole = (h: HalfEdge) => h.face !== null && h.face.innerLoops.includes(h);
    if (he.face && !isHole(he)) return he;
    if (twin.face && !isHole(twin)) return twin;
    return isHole(he) ? twin : he;
}

/** The straight `wires` that lie along one straight edge of `edges`, ends and all, without being it. */
function wiresOverEdges(wires: readonly HalfEdge[], edges: readonly HalfEdge[], tol: number): Set<HalfEdge> {
    const out = new Set<HalfEdge>();
    const lines = edges.filter((he) => he.curve.type === 'line' && he.twin);
    for (const w of wires) {
        if (w.curve.type !== 'line' || !w.twin) continue;
        const ends = [w.twin.vertex.position, w.vertex.position];
        if (ends[0].distanceTo(ends[1]) <= tol) continue;
        if (lines.some((he) => he !== w && he !== w.twin && ends.every((p) => nearSegment(p, he.twin!.vertex.position, he.vertex.position, tol)))) out.add(w);
    }
    return out;
}

function nearSegment(p: Vector3, a: Vector3, b: Vector3, tol: number): boolean {
    const d = b.clone().sub(a);
    const len2 = d.lengthSq();
    const t = len2 > 0 ? Math.min(1, Math.max(0, p.clone().sub(a).dot(d) / len2)) : 0;
    return a.clone().addScaledVector(d, t).distanceTo(p) <= tol;
}

/**
 * Adopt a coplanar face cluster: rebuild the arrangement from the
 * cluster's plane edges plus any void-resident wires (1:1 wireframe
 * correspondence, as in the sketch adoption), verify no outside
 * half-edge threads into the cluster's loops, and match cells ↔ faces.
 *
 * Second slice (void-carrying clusters): the cell↔face match is no
 * longer required to be a bijection. A bounded cell with no mesh face
 * is admitted as a VOID cell — the disk of an annulus over a
 * through-hole tunnel — iff every dart on its boundary is either a
 * constraint's foreign half (the hole rim, owned by the tunnel walls)
 * or a face-less wire half (void-interior sketch structure). Any other
 * faceless cell → legacy. Void-ness then propagates through the
 * cell-diff (`computeAfterVoids`), so no face is ever fabricated over
 * a hole.
 * @internal
 */
export function adoptFaceCluster(mesh: HalfEdgeMesh, cluster: FaceCluster): Adoption | null {
    const { frame, planeTol } = cluster;
    const arr = new Arrangement2D();
    const fragToHe = new Map<number, HalfEdge>();
    const heToFrag = new Map<string, number>();
    const vidToVertex = new Map<number, Vertex>();
    const vertexToVid = new Map<string, number>();
    const constraintFragIds = new Set<number>();
    const constraintEndpoints = new Map<number, [number, number]>();
    const constraintVids = new Set<number>();
    const registerVid = (vid: number, v: Vertex): boolean => {
        const existingV = vidToVertex.get(vid);
        if (existingV && existingV !== v) return false;
        const existingId = vertexToVid.get(v.id);
        if (existingId !== undefined && existingId !== vid) return false;
        vidToVertex.set(vid, v);
        vertexToVid.set(v.id, vid);
        arr.setVertexReach(vid, vertexTolerance(v)); // its own tolerance (#897)
        return true;
    };

    // Void-resident wires (detached sketch structure strictly inside a
    // hole region) are ingested alongside the face-loop edges as plain
    // interior fragments — the arrangement must see them or a routed
    // draw could silently miss a crossing with them.
    // ADR-108 K6: and the detached wire trees floating in the cluster's
    // faces (the sync's own `face = null` output), so the next draw sees them.
    const voidWires = collectVoidRegionWires(mesh, cluster);
    const voidIds = new Set(voidWires.map((h) => h.id));
    for (const he of collectFaceRegionWires(mesh, cluster)) if (!voidIds.has(he.id)) voidWires.push(he);
    // One lying over an edge of the cluster, from another vertex at the same
    // point (the line where a sheet standing through the plane crosses it),
    // divides nothing there: it is left out, and stays as it is.
    const overEdges = wiresOverEdges(voidWires, cluster.edges.map(({ he }) => he), Math.max(planeTol, arr.weldTolerance()));
    voidWires.splice(0, voidWires.length, ...voidWires.filter((h) => !overEdges.has(h)));
    const ingest: Array<{ he: HalfEdge; kind: 'interior' | 'constraint' }> = [
        ...cluster.edges,
        ...voidWires.map((he) => ({ he, kind: 'interior' as const })),
    ];

    for (const rec of ingest) {
        const he = rec.he;
        const twin = he.twin;
        if (!twin) return refuse('C8');
        if (he.curve.type !== 'line') {
            // ADR-108 K6: a curved cluster edge (interior or constraint).
            if (!curvedArrangementReady()) return null;
            const f = ingestCurvedEdge(arr, he, frame, planeTol, registerVid, fragToHe, heToFrag);
            if (!f) return null;
            if (rec.kind === 'constraint') {
                constraintFragIds.add(f.id);
                constraintEndpoints.set(f.id, [f.a, f.b]);
                constraintVids.add(f.a);
                constraintVids.add(f.b);
            }
            continue;
        }
        const origin = twin.vertex;
        const dest = he.vertex;
        const o2 = projectToPlane(frame, origin.position);
        const d2 = projectToPlane(frame, dest.position);
        const segId = arr.insertSegment(o2, d2);
        const frags = arr.fragmentsOwnedBy(segId);
        if (frags.length !== 1) return null; // insertion split → mesh not noded
        const f = frags[0];
        if (f.ownerCount !== 1) return null; // collinear duplicate mesh edges
        const pa = arr.vertexPosition(f.a);
        const pb = arr.vertexPosition(f.b);
        if (!pa || !pb) return refuse('C3');
        const tol = Math.max(arr.weldTolerance(), planeTol);
        const paIsOrigin = ptNear2(pa, o2, tol) && ptNear2(pb, d2, tol);
        const pbIsOrigin = ptNear2(pb, o2, tol) && ptNear2(pa, d2, tol);
        if (!paIsOrigin && !pbIsOrigin) return null; // weld moved an endpoint
        // Edge shorter than tol: both correspondences hold, so the
        // recorded fragToHe orientation would be a guess — and in
        // cluster mode that orientation feeds isClusterDirection's
        // foreign-dart discrimination. Ambiguous ⇒ legacy (review).
        if (paIsOrigin && pbIsOrigin) return null;
        const heAB = paIsOrigin ? he : twin;
        if (!registerVid(f.a, paIsOrigin ? origin : dest)) return null;
        if (!registerVid(f.b, paIsOrigin ? dest : origin)) return null;
        fragToHe.set(f.id, heAB);
        heToFrag.set(he.id, f.id);
        heToFrag.set(twin.id, f.id);
        if (rec.kind === 'constraint') {
            constraintFragIds.add(f.id);
            constraintEndpoints.set(f.id, [f.a, f.b]);
            constraintVids.add(f.a);
            constraintVids.add(f.b);
        }
    }
    if (arr.fragmentCount !== ingest.length) return null;
    if (arr.failure !== null) return null; // K1 refused a pair (ADR-108 K6)

    // Threading purity: no outside half-edge threads into cluster
    // loops OR into an ingested void wire (an outside wire chained to
    // an ingested one at a shared vertex would be orphaned by the
    // re-threading — bail instead). Symmetric: an ingested wire must
    // not thread out to a non-ingested half either.
    const oursHalfIds = new Set(cluster.loopDartIds);
    for (const he of voidWires) {
        oursHalfIds.add(he.id);
        oursHalfIds.add(he.twin!.id);
    }
    const entangled = (halves: Iterable<HalfEdge>): boolean => {
        let tangle = false;
        for (const h of halves) {
            const ours = oursHalfIds.has(h.id);
            const nextOurs = h.next !== null && oursHalfIds.has(h.next.id);
            const prevOurs = h.prev !== null && oursHalfIds.has(h.prev.id);
            if (ours) {
                // ADR-109 phase 4 — a detached void wire threads into
                // nothing; it is in the rings only.
                if (isDetachedWire(h)) continue;
                // Cluster loop halves thread within the cluster by
                // construction (collectCluster walked them); wires must too
                // (a null or outward pointer means foreign entanglement).
                if (!nextOurs || !prevOurs) { tangle = true; break; }
            } else if (nextOurs || prevOurs) {
                tangle = true;
                break;
            }
        }
        return tangle;
    };
    // A half threading into one of ours ends where that one starts, or
    // starts where it ends: it is in the ring at one of our vertices. Read
    // those rings, not every half-edge (seconds a draw on a large model).
    const oursVertices = new Set<Vertex>();
    for (const id of oursHalfIds) {
        const h = mesh.halfEdges.get(id);
        if (!h) continue;
        oursVertices.add(h.vertex);
        if (h.twin) oursVertices.add(h.twin.vertex);
    }
    const ringHalves = halfEdgesAt(mesh, oursVertices);
    const tangled = entangled(ringHalves ?? mesh.halfEdges.values());
    if (ringHalves && CHECK_LOCAL_READS && entangled(mesh.halfEdges.values()) !== tangled) {
        throw new Error(`adoptFaceCluster: the ring read found ${tangled ? '' : 'no '}entanglement, the whole mesh ${tangled ? 'none' : 'some'}`);
    }
    if (tangled) return refuse('C11');
    // A wire's corner off the cluster's face loops that a face off the
    // cluster also passes through (a torus lying tangent on a floor, its
    // seam under a line drawn across the floor): the sync writes that
    // corner's ring from the plane's edges alone and would drop the
    // face's. The draw takes another route.
    const loopVertices = new Set<Vertex>();
    const wireVertices = new Set<Vertex>();
    for (const { he } of ingest) {
        const into = he.face || he.twin!.face ? loopVertices : wireVertices;
        into.add(he.vertex);
        into.add(he.twin!.vertex);
    }
    const bound = mesh.loopWalkBound();
    for (const v of wireVertices) {
        if (loopVertices.has(v)) continue;
        for (const h of collectVertexRing(v, bound, 'adoptFaceCluster')) {
            if (!oursHalfIds.has(h.id) && (h.face || h.twin?.face)) return null;
        }
    }

    // Cell ↔ face matching. Every cluster face must match exactly one
    // cell; leftover cells go through the void-admission check below.
    const beforeStructure = arr.structure();
    if (!curvedStructureOk(arr, beforeStructure)) return null;
    if (beforeStructure.cells.length < cluster.faceIds.size) return refuse('C12');
    const cellFace = new Map<string, Face | null>();
    const claimed = new Set<string>();
    const unmatched: (typeof beforeStructure.cells)[number][] = [];
    for (const rec of beforeStructure.cells) {
        let matched: Face | null = null;
        // Fast path: unanimous `he.face` over the non-slit outer darts.
        const cyc = beforeStructure.cycles[rec.outerCycle];
        const keys = new Set(cyc.map(dartKey));
        let candidate: Face | null | undefined; // (`null`: no face there)
        let unanimous = true;
        for (const d of cyc) {
            if (keys.has(reverseDartKey(d))) continue; // slit dart
            const half = dartHalfEdge(fragToHe, d);
            if (candidate === undefined) candidate = half.face;
            else if (candidate !== half.face) {
                unanimous = false;
                break;
            }
        }
        if (
            unanimous &&
            candidate &&
            cluster.faceIds.has(candidate.id) &&
            !claimed.has(candidate.id)
        ) {
            matched = candidate;
        }
        // Containment fallback (frame-projected).
        if (!matched) {
            const rep = interiorPoint(rec.cell);
            if (rep) {
                for (const fid of cluster.faceIds) {
                    if (claimed.has(fid)) continue;
                    const face = mesh.faces.get(fid);
                    if (face && faceContainsInFrame(mesh, face, frame, rep)) {
                        matched = face;
                        break;
                    }
                }
            }
        }
        if (!matched) {
            unmatched.push(rec); // void candidate — admission check below
            continue;
        }
        claimed.add(matched.id);
        cellFace.set(rec.cell.id, matched);
    }
    if (claimed.size !== cluster.faceIds.size) return refuse('C12');

    // Void admission (second slice): an unmatched bounded cell is a
    // genuine void — the disk of an annulus over a through-hole — iff
    // every dart on its boundary (outer + hole contours) is either a
    // constraint's FOREIGN half (the hole rim, owned by non-coplanar
    // tunnel geometry) or a face-less WIRE half (void-interior sketch
    // structure). Any other faceless cell means the matching failed or
    // the mesh disagrees with the arrangement → legacy. Loose lines alone
    // round a part of a face close a part the draws so far left undivided,
    // not an opening: it becomes a face (as in `adoptSketchPlane`).
    const voidCellIds = new Set<string>();
    const undivided = new Map<string, Face>();
    for (const rec of unmatched) {
        let loose = true;
        for (const ci of [rec.outerCycle, ...rec.holeCycles]) {
            for (const d of beforeStructure.cycles[ci]) {
                const half = dartHalfEdge(fragToHe, d);
                if (half.face !== null && !cluster.foreignHalfIds.has(half.id)) {
                    return null;
                }
                if (half.face !== null) loose = false;
            }
        }
        const rep = loose ? interiorPoint(rec.cell) : null;
        const over = rep && [...claimed].map((fid) => mesh.faces.get(fid)!).find((f) => faceContainsInFrame(mesh, f, frame, rep));
        if (over) undivided.set(rec.cell.id, over);
        else voidCellIds.add(rec.cell.id);
        cellFace.set(rec.cell.id, null);
    }

    const degree = new Map<number, number>();
    for (const f of arr.allFragments()) {
        degree.set(f.a, (degree.get(f.a) ?? 0) + 1);
        degree.set(f.b, (degree.get(f.b) ?? 0) + 1);
    }
    const prePassThroughVids = new Set<number>();
    for (const vid of constraintVids) if (degree.get(vid) === 2) prePassThroughVids.add(vid);

    return {
        mode: 'cluster',
        frame,
        constraintFragIds,
        constraintEndpoints,
        constraintVids,
        prePassThroughVids,
        foreignHalfIds: cluster.foreignHalfIds,
        arr,
        planeTol,
        fragToHe,
        heToFrag,
        vidToVertex,
        vertexToVid,
        planeFaceIds: cluster.faceIds,
        cellFace,
        undivided: undivided.size > 0 ? undivided : undefined,
        voidCellIds,
        beforeStructure,
    };
}
