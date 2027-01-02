/**
 * Filling the loops a draw closes: a flat loop through the drawn edge
 * becomes a face as the plane's arrangement derives it.
 *
 * `fillDrawnLoops` (registered with `FaceDetection` as the planar loop
 * fill), `fillFreeLoop`, and `fillLoopInPlane` for a loop on another plane,
 * with `punchJoined` for an island the loop holds.
 *
 * Split out of `ArrangementFaceSync.ts` (plan 080 A4); the sync contract
 * is described there.
 * @internal
 */
import { CHECK_LOCAL_READS, halfEdgesAt, inMeshOrder } from '../half-edge/LocalReach';
import { joinLoopFans } from './LooseLineFans';
import { collectVertexRing, isDetachedWire, threadVertexFromRing, writeFanOrder } from '../half-edge/VertexRing';
import { threadCornerOfFace } from '../half-edge/PartedCorner';
import { flatFaceNormal } from '../half-edge/FaceRegion';
import { noteClosingFace } from '../half-edge/ShellClosure';
import { newEntityId } from '../half-edge/EntityId';
import { Box3, Ray, Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { candidateLoopIsPlanar, holeRoutingHostOf, isUnitLengthNormal, loopIsDegenerate, walkCandidateLoop } from '../half-edge/FaceDetection';
import type { Face, HalfEdge, Vertex } from '../half-edge/HalfEdgeMesh';
import { raycastFace } from '../half-edge/RuledSurface';
import { makeQuadRuledSurface } from '../half-edge/FaceSurface';
import { cellContains, interiorPoint } from './Arrangement2D';
import { facePlanarityBand, relativeCoincidenceTolerance, scaleFor, magnitudeFor } from '../math/ScaleRelativeTolerance';
import { SKETCH_FRAME } from './CurveFrame';
import { buildPlaneFrame, planeDistance, projectToPlane, type PlaneFrame } from './PlanarClusters';
import { ArrangementRejection } from './ArrangementRejection';
import { dartKey, reverseDartKey } from './DartCycle';
import { canonicalizePlaneNormal } from '../math/CanonicalPlaneOrientation';
import { faceMayContainPoint } from '../half-edge/FacePrefilter';
import { enclosingFaceCandidates } from '../half-edge/FaceBoxIndex';
import { TOLERANCES } from '../math/KernelTolerances';
import { UNIT_ZERO } from '../math/tolerances/basis';
import { newFace } from '../half-edge/KernelJournal';
import { dartHalfEdge, planeTolerance, type Adoption } from './ArrangementSync';
import { adoptSketchPlane } from './ClusterAdoption';
import { endsFoot, gatherLines, isSolidCorner, partSheetsAtCorners, separateFeetAtCorners, type Settle, type SplitPoints } from './FootOnEdge';
import { cellCutsThroughSolid } from './CrossSection';
import { clearThreading, setHalfEdgeFace, setInnerLoops, setOuterLoop } from '../half-edge/LinkSplice';
import { collectRadialRing, collectVertexFans, edgeStoresRadialRing, halfEdgesOfEdge, requireRadialEdgeOps } from '../half-edge/RadialRingCore';
import { sampleHalfEdgeUniform } from '../half-edge/EdgeTessellation';
import { densifiedLoop, outlineIsFlat, vectorArea2 } from '../half-edge/FaceRegionLoop';
import { pointInLoop2D } from '../half-edge/PointInLoop2D';
import { loopSelfCrossing } from '../half-edge/SelfCrossingLoop';
import { candidateLoopFoldsBack } from '../half-edge/FoldedBackLoop';
import { faceMeetsSheetInside, loopPolygon } from '../half-edge/SheetCrossesFace';
import { takesSheet } from '../half-edge/SheetOnSharedEdge';
import { withShellClosure } from '../half-edge/ShellClosure';
import { tryOnMesh } from '../half-edge/LiveSpeculation';

/**
 * Each loop a plain line closed, filled from the arrangement of a plane
 * through the drawn piece: the plane of wires or faces its ends share
 * ({@link wirePlaneCandidates}), or the ground. A piece whose sides both
 * have a face, or a loop no plane takes, is left as it is.
 * @internal
 */
export function fillDrawnLoops(mesh: HalfEdgeMesh, drawn: readonly HalfEdge[], curved = false, oneSide = false): void {
    for (const he of drawn) {
        for (const side of oneSide ? [he] : [he, he.twin!]) {
            if (side.face) continue;
            // (A free loop filled: its other side is the plane outside it.)
            const free = fillFreeLoop(mesh, side);
            if (free) break;
            if (free === null) continue;
            const a = side.twin!.vertex.position, b = side.vertex.position;
            const tol = planeTolerance(mesh, [a, b]);
            const frames = wirePlaneCandidates(mesh, side.twin!.vertex, side.vertex, tol);
            if (Math.abs(a.z) <= tol && Math.abs(b.z) <= tol) frames.push(SKETCH_FRAME);
            // (Not wound against a face of the plane on the other side: one
            // region covered twice, an open sheet's outside.)
            const other = side.twin!.face ? flatFaceNormal(mesh, side.twin!.face) : null;
            for (const frame of frames) {
                let face: Face | null;
                try {
                    face = fillLoopInPlane(mesh, side, frame, curved, other, oneSide);
                } catch (e) {
                    // (A plane the arrangement refuses is not filled.)
                    if (e instanceof ArrangementRejection) continue;
                    throw e;
                }
                if (!face) continue;
                // It may be the last face of a shell (`ShellClosure`), or a lid.
                noteIfClosing(mesh, face, face);
                break;
            }
            // (A loop of its own, which only lies on or across other
            // geometry of the plane, is a face as detection makes it.)
            if (oneSide && !side.face && mesh.halfEdges.get(side.id) === side) fillFreeLoop(mesh, side, true);
        }
    }
}

/** Whether `h` is open on both sides, with another edge at each end. */
const leftOpen = (h: HalfEdge): boolean => !h.face && !h.twin?.face && h.rotationNext !== h && h.twin?.rotationNext !== h.twin;

/**
 * `drawn`, a plane's sync done. A piece another edge meets at each end, which
 * the sync left open on both sides: another plane may hold a loop it closes.
 * @internal
 */
export function fillLeftOpen(mesh: HalfEdgeMesh, drawn: HalfEdge[]): HalfEdge[] {
    const open = drawn.filter(leftOpen);
    if (open.length > 0) fillDrawnLoops(mesh, open);
    return drawn;
}

/**
 * The last look at a draw: a piece left open in a face may close a loop round
 * the foot of a wall standing there, which the sync of the face's plane does
 * not read. Only a piece in a face: a loop in the mouth of a hole through a
 * solid stays open. The mesh is as it was unless a face is made.
 * @internal
 */
export function fillRoundFeet(mesh: HalfEdgeMesh, drawn: HalfEdge[]): HalfEdge[] {
    const inFace = (h: HalfEdge): boolean => {
        const mid = h.vertex.position.clone().lerp(h.twin!.vertex.position, 0.5);
        return (enclosingFaceCandidates(mesh, mid) ?? [...mesh.faces.values()]).some((f) => faceMayContainPoint(mid, f) && mesh.pointInFaceTrimmed(mid, f));
    };
    const ids = drawn.filter((h) => mesh.halfEdges.get(h.id) === h && leftOpen(h) && inFace(h)).map((h) => h.id);
    if (ids.length === 0) return drawn;
    const filled = tryOnMesh(mesh, [], (m) => {
        const faces = m.faces.size;
        withShellClosure(m, () => fillDrawnLoops(m, ids.map((id) => m.halfEdges.get(id)!)));
        return m.faces.size > faces ? true : null;
    });
    return filled ? drawn.map((h) => mesh.halfEdges.get(h.id) ?? h) : drawn;
}

/**
 * A loop through one of `drawn`, lines no face has taken, that
 * {@link fillLoopInPlane} refuses only for what else meets it at a corner:
 * with corners of its own there it can be a face. `null` when there is none.
 * `touching`: solids that touch along a line, each with its own edge there,
 * are read as having one.
 * @internal
 */
export function loopNeedingCorners(mesh: HalfEdgeMesh, drawn: readonly HalfEdge[], touching = false): HalfEdge[] | null {
    let best: HalfEdge[] | null = null;
    // (The loop beside `he`'s free side in `frame`; `through`: only one along that edge.)
    const look = (he: HalfEdge, frame: PlaneFrame, tol: number, through: readonly HalfEdge[] | null): void => {
        for (const side of [he, he.twin!].filter((h) => !h.face)) {
            for (const f of [frame, buildPlaneFrame(frame.normal.clone().negate(), frame.origin)]) {
                const read = (asOne: boolean): Held => {
                    const held: Held = { frames: [], corners: [], slits: [], apart: [], touching: asOne };
                    try {
                        fillCellBeside(mesh, side, f, he.curve.type !== 'line', false, held, false, null);
                    } catch (e) {
                        if (!(e instanceof ArrangementRejection)) throw e;
                    }
                    return held;
                };
                // (A plane with two edges on one line is read with them as one.)
                let held = read(touching);
                if (held.declined && !touching) held = read(true);
                const loop = held.apart![0];
                if (!loop || (through && !loop.some((h) => through.includes(h)))) continue;
                if ((!best || loop.length < best.length) && takesSheet(mesh, loop) && !coveredByFace(mesh, loop, f, tol) && !opensAFace(mesh, loop, f, tol)
                    && !closesCrossedPocket(mesh, he, loop) && !faceRunsThrough(mesh, loop, f, tol)) best = loop;
            }
        }
    };
    for (const he of drawn) {
        const a = he.twin!.vertex.position, b = he.vertex.position;
        const tol = planeTolerance(mesh, [a, b]);
        if (he.face && he.twin!.face) {
            // (With both its faces in one plane, the loop may lie in another:
            // it is read from the open edges at its ends.)
            const uses = halfEdgesOfEdge(he);
            for (const { edge, frame } of openPlanesAt(mesh, he, tol)) look(edge, frame, tol, uses);
            continue;
        }
        if (he.rotationNext === he || he.twin!.rotationNext === he.twin) continue;
        const frames = wirePlaneCandidates(mesh, he.twin!.vertex, he.vertex, tol);
        if (Math.abs(a.z) <= tol && Math.abs(b.z) <= tol) frames.push(SKETCH_FRAME);
        // (Its own plane, for an arc; for a line, that of an arc it is the chord of.)
        const arc = [he, ...collectVertexRing(he.vertex, mesh.loopWalkBound(), 'loopNeedingCorners').filter((h) => h.vertex === he.twin!.vertex)].find((h) => h.curve.type === 'arc')?.curve;
        if (arc?.type === 'arc') frames.push(buildPlaneFrame(canonicalizePlaneNormal(arc.normal.clone().normalize()), a));
        for (const frame of frames) look(he, frame, tol, null);
    }
    return best;
}

/**
 * The edges at the ends of `he`, a straight edge between two flat faces of
 * one plane, that are open on a side, each with the plane through it and
 * `he`. Not that one plane: `he` has no side left there. None where the two
 * faces meet at an angle: a loop there is a section through the solid they
 * are faces of (the pentagon round a corner of an icosahedron).
 */
function openPlanesAt(mesh: HalfEdgeMesh, he: HalfEdge, tol: number): { edge: HalfEdge; frame: PlaneFrame }[] {
    const out: { edge: HalfEdge; frame: PlaneFrame }[] = [];
    if (he.curve.type !== 'line') return out;
    const a = he.twin!.vertex.position, dir = he.vertex.position.clone().sub(a).normalize();
    const [m, other] = [he.face!, he.twin!.face!].map((f) => flatFaceNormal(mesh, f));
    if (!m || !other || Math.abs(m.dot(other)) < -AGAINST_IN_PLANE_COS) return out;
    for (const into of [he, he.twin!]) {
        for (const edge of collectVertexRing(into.vertex, mesh.loopWalkBound(), 'openPlanesAt')) {
            if (edge === into.twin || (edge.face && edge.twin!.face)) continue;
            const n = edge.curve.type === 'arc' ? edge.curve.normal.clone().normalize()
                : dir.clone().cross(edge.vertex.position.clone().sub(into.vertex.position));
            const off = n.length();
            if (edge.curve.type === 'arc' ? Math.abs(n.dot(dir)) > UNIT_ZERO : off <= tol) continue;
            canonicalizePlaneNormal(n.divideScalar(off));
            if (Math.abs(m.dot(n)) >= -AGAINST_IN_PLANE_COS) continue;
            out.push({ edge, frame: buildPlaneFrame(n, a) });
        }
    }
    return out;
}

/**
 * Whether a face on an edge of `loop` runs through the inside of `loop`
 * (in `frame`'s plane): a sheet there with corners of its own would cross
 * it with no edge between them (fuzz hunt bucket 8f2232579e: a box whose
 * corner was dragged in, its twisted side passing through the quad from a
 * line drawn beside its bottom face to the diagonal of its top).
 */
function faceRunsThrough(mesh: HalfEdgeMesh, loop: readonly HalfEdge[], frame: PlaneFrame, tol: number): boolean {
    const poly = densifiedLoop(mesh, loop);
    const origin = loop[0].vertex.position;
    // (A face on one of the loop's edges: the sheet would join it there and
    // cross it inside. One that only stands on the plane, or lies in it,
    // does not run through it.)
    const beside = new Set<Face>();
    for (const h of loop) for (const { face } of halfEdgesOfEdge(h)) if (face) beside.add(face);
    const through: Face[] = [];
    for (const f of beside) {
        const off = loopPolygon(mesh.getFaceHalfEdges(f, 'outer')).map((p) => frame.normal.dot(p.sub(origin)));
        if (Math.min(...off) < -tol && Math.max(...off) > tol) through.push(f);
    }
    return through.length > 0 && faceMeetsSheetInside(mesh, poly, origin, frame.normal, tol, TOLERANCES.sheetInsideProbeRel * scaleFor(poly), through);
}

/**
 * Whether a face on `loop`, which `he` lies on, would close a pocket with a
 * bent face on `he` that another face of the loop runs through: the pocket
 * would have no inside. The loop stays open.
 */
function closesCrossedPocket(mesh: HalfEdgeMesh, he: HalfEdge, loop: readonly HalfEdge[]): boolean {
    const bent = he.face ?? he.twin!.face;
    if (!bent || flatFaceNormal(mesh, bent) || !loop.every((h) => h.face || h.twin!.face)) return false;
    const corners = mesh.getFaceVertices(bent), tol = planeTolerance(mesh, corners.map((v) => v.position));
    const beside = new Set(loop.flatMap((h) => halfEdgesOfEdge(h).map((x) => x.face)));
    const hit = new Vector3();
    return [...beside].some((f) => !!f && f !== bent && mesh.getFaceHalfEdges(f).some((h) => {
        const from = h.twin!.vertex.position, d = h.vertex.position.clone().sub(from), length = d.length();
        if (h.curve.type !== 'line' || !(length > 0)) return false;
        if (!raycastFace(bent, corners, new Ray(from.clone(), d.divideScalar(length)), hit)) return false;
        const at = hit.distanceTo(from);
        return at > tol && at < length - tol && corners.every((v) => v.position.distanceTo(hit) > tol);
    }));
}

/**
 * Whether `loop` has a face across every edge, and another face on an edge of
 * those runs through the inside of `loop`: a face there would close a pocket
 * whose inside that face joins to its outside.
 */
function closesPiercedPocket(mesh: HalfEdgeMesh, loop: readonly HalfEdge[], frame: PlaneFrame, tol: number): boolean {
    const across = new Set(loop.map((h) => h.twin!.face));
    if (across.has(null)) return false;
    const hanging = new Set<Face>();
    for (const f of across) for (const h of mesh.getFaceHalfEdges(f!)) for (const { face } of halfEdgesOfEdge(h)) if (face && !across.has(face)) hanging.add(face);
    // (One that only stands on the plane does not run through it.)
    const origin = loop[0].vertex.position;
    for (const f of [...hanging]) {
        const off = loopPolygon(mesh.getFaceHalfEdges(f, 'outer')).map((p) => frame.normal.dot(p.sub(origin)));
        if (Math.min(...off) >= -tol || Math.max(...off) <= tol) hanging.delete(f);
    }
    if (hanging.size === 0) return false;
    const poly = densifiedLoop(mesh, loop);
    return faceMeetsSheetInside(mesh, poly, origin, frame.normal, tol, TOLERANCES.sheetInsideProbeRel * scaleFor(poly), hanging);
}

/** Whether `loop` lies in an opening of a face of `frame`'s plane: it runs only through corners of the face, whose outline comes back to one (a joint; a notch is no opening), or in a hole of it. That stays open. */
function opensAFace(mesh: HalfEdgeMesh, loop: readonly HalfEdge[], frame: PlaneFrame, tol: number): boolean {
    const inPlane = (f: Face): boolean => mesh.getFaceVertices(f).every((v) => Math.abs(planeDistance(frame, v.position)) <= tol);
    const beside = new Set(loop.flatMap((h) => halfEdgesOfEdge(h).map((x) => x.face)));
    for (const f of beside) {
        if (!f || !inPlane(f)) continue;
        const at = mesh.getFaceVertices(f, 'all');
        if (new Set(at).size < at.length && loop.every((h) => at.includes(h.vertex))) return true;
    }
    const probe = projectToPlane(frame, loop[0].vertex.position.clone().lerp(loop[0].twin!.vertex.position, 0.5));
    return [...mesh.faces.values()].some((f) => f.innerLoops.length > 0 && inPlane(f) && f.innerLoops.some((root) =>
        pointInLoop2D(probe.x, probe.y, densifiedLoop(mesh, loopOf(root)).map((p) => { const q = projectToPlane(frame, p); return [q.x, q.y] as const; }))));
}

/**
 * Whether a face lying in `frame`'s plane covers the inside of `loop` beside one of its edges (a sheet on corners of its own, which the plane round the loop does not read).
 * A flat face lies in the plane within its own planarity band: a face flat
 * to 1e-6 of its size whose corner sits 4e-5 off the loop's plane still
 * covers it (fuzz hunt bucket 8f2232579e).
 */
function coveredByFace(mesh: HalfEdgeMesh, loop: readonly HalfEdge[], frame: PlaneFrame, tol: number): boolean {
    const n = vectorArea2(densifiedLoop(mesh, loop)).normalize();
    const bandOf = (f: Face): number => {
        if (!flatFaceNormal(mesh, f)) return tol;
        const at = mesh.getFaceVertices(f).map((v) => v.position);
        return Math.max(tol, 2 * facePlanarityBand(scaleFor(at), TOLERANCES.facePlanarity, TOLERANCES.facePlanarity));
    };
    const probes = loop.map((h) => {
        // (Beside an arc, not beside its chord.)
        const [a, mid, b] = sampleHalfEdgeUniform(h, 3, mesh), d = b.clone().sub(a);
        return mid.addScaledVector(n.clone().cross(d), TOLERANCES.sheetInsideProbeRel);
    });
    for (const f of mesh.faces.values()) {
        const near = probes.filter((p) => faceMayContainPoint(p, f));
        if (near.length === 0) continue;
        const band = bandOf(f);
        if (!mesh.getFaceVertices(f).every((v) => Math.abs(planeDistance(frame, v.position)) <= band)) continue;
        if (near.some((p) => mesh.pointInFaceTrimmed(p, f))) return true;
    }
    return false;
}

/**
 * The quick case of {@link fillLoopInPlane}: a flat loop of edges with no
 * face on either side, each corner on two edges only, with nothing else
 * of the mesh near it, is its own cell of its plane, so its plane's
 * arrangement is not built (a fixture authoring a thousand quads would
 * build it a thousand times). The face goes on `side`'s loop, as the
 * arrangement puts it; a loop inside a face is that face's hole. The
 * face, `null` if refused (a sliver, a loop crossing itself), `undefined` if not the quick case.
 * A pane that must wind the other way goes on the loop's twins, as
 * detection puts it. `alone`: the loop is filled whatever lies near it
 * (when the plane's arrangement has declined it: a loop lying on another
 * shell's edges, or across edges the plane never noded).
 */
function fillFreeLoop(mesh: HalfEdgeMesh, side: HalfEdge, alone = false): Face | null | undefined {
    const loop = walkCandidateLoop(mesh, side);
    if (!loop || loop.length < 3) return undefined;
    const ids = new Set<string>();
    for (const h of loop) {
        const t = h.twin;
        if (h.face || !t || t.face || h.radialNext !== null) return undefined;
        // (Two edges at the corner: its ring is the loop's two halves.)
        const r = t.rotationNext;
        if (!r || r === t || r.rotationNext !== t) return undefined;
        ids.add(h.id); ids.add(t.id); ids.add(h.vertex.id);
    }
    // (With its arcs: one between two corners may leave their plane. The
    // rails of a ruled wall may.)
    const quad = loop.length === 4 && mesh.canBeRuledQuad(loop);
    if (!candidateLoopIsPlanar(mesh, loop) || (!quad && !outlineIsFlat(mesh, loop))) return undefined;
    if (!alone && !nothingNear(mesh, loop, ids)) return undefined;
    if (loopIsDegenerate(mesh, loop)) return null;
    // A loop that crosses itself (a corner drawn past the side it came
    // from, back across it) bounds no one region: the quick case would
    // make a figure-eight face (validator rule 8g, fuzz hunt bucket
    // 2f372b6604). It stays lines, as a loop of no area does. So does a
    // loop that runs back along itself (a corner drawn on a side it then
    // runs back over: two regions joined by a bridge of no width, rule 43,
    // fuzz hunt bucket b0bbe82b7a).
    if (loopSelfCrossing(mesh, loop) || candidateLoopFoldsBack(loop)) return null;
    // (A loop inside a face is its hole; the pane winds with the face, on
    // whichever side of the loop that is, as detection puts it.)
    const nest = holeRoutingHostOf(mesh, loop);
    let faceLoop = loop;
    if (nest && !nest.runsWithHost) {
        const twins = walkCandidateLoop(mesh, side.twin!);
        const onLoop = new Set(loop);
        if (!twins || twins.length !== loop.length || !twins.every((h) => onLoop.has(h.twin!))) return null;
        faceLoop = twins;
    }
    const face: Face = newFace({
        id: newEntityId(), outerLoop: faceLoop[0], innerLoops: [],
        surface: faceLoop.length === 4 && mesh.canBeRuledQuad(faceLoop) ? makeQuadRuledSurface(faceLoop) : { kind: 'planar' },
    });
    mesh.faces.set(face.id, face);
    setHalfEdgeFace(faceLoop, face);
    const bound = mesh.loopWalkBound();
    for (const h of faceLoop) threadVertexFromRing(h.vertex, bound, 'fillLoopInPlane');
    mesh.indexFace(face);
    if (nest) mesh.punchHole(nest.host, faceLoop[0].twin!);
    return face;
}

/** Is nothing of `mesh` but the loop's own `ids` in the loop's box? */
function nothingNear(mesh: HalfEdgeMesh, loop: readonly HalfEdge[], ids: ReadonlySet<string>): boolean {
    const min = new Vector3(Infinity, Infinity, Infinity), max = new Vector3(-Infinity, -Infinity, -Infinity);
    for (const h of loop) { min.min(h.vertex.position); max.max(h.vertex.position); }
    // (The loop's own scale: the model's would read every vertex.)
    const loopPts = loop.map((h) => h.vertex.position);
    const tol = relativeCoincidenceTolerance(scaleFor(loopPts), magnitudeFor(loopPts));
    min.subScalar(tol); max.addScalar(tol);
    // (The index answers with its cells, so each hit is checked.)
    const box = new Box3(min, max);
    const near = (it: { type: string; position: Vector3; start?: Vector3; end?: Vector3 }) =>
        it.type === 'vertex' ? box.containsPoint(it.position)
            : it.type === 'edge' && it.start && it.end ? box.intersectsBox(new Box3().setFromPoints([it.start, it.end]))
                : false;
    // (A box of more cells than the mesh has entities is read entity by
    // entity: a building-scale loop spans millions of unit cells.)
    const c = mesh.spatialIndex.cellSize;
    const cells = [max.x - min.x, max.y - min.y, max.z - min.z].reduce((n, d) => n * (Math.floor(d / c) + 2), 1);
    if (cells <= mesh.vertices.size + mesh.halfEdges.size) {
        return !mesh.spatialIndex.queryBox(min, max).some((it) => !ids.has(it.id) && near(it));
    }
    for (const v of mesh.vertices.values()) if (!ids.has(v.id) && box.containsPoint(v.position)) return false;
    for (const h of mesh.halfEdges.values()) {
        if (!ids.has(h.id) && h.twin && box.intersectsBox(new Box3().setFromPoints([h.twin.vertex.position, h.vertex.position]))) return false;
    }
    return true;
}

/**
 * ADR-080 Phase 3 — the planes a segment `v1 → v2` could close a loop in
 * besides z = 0: one through the segment and the far end of each edge at
 * either end that is off the segment's line. Each normal is made
 * canonical (`canonicalizePlaneNormal`, the wire-fan
 * convention), so every draw in one plane winds its faces the same way, and
 * z = 0 itself is skipped (the sketch route has it).
 * @internal
 */
export function wirePlaneCandidates(mesh: HalfEdgeMesh, v1: Vertex, v2: Vertex, tol: number): PlaneFrame[] {
    const a = v1.position;
    const dir = v2.position.clone().sub(a);
    const len = dir.length();
    if (len <= tol) return [];
    dir.divideScalar(len);
    const out: PlaneFrame[] = [];
    // (The edges at the two ends, from their rings in the mesh's order: a
    // walk of every half-edge found the same ones.)
    for (const he of halfEdgesAt(mesh, [v1, v2]) ?? mesh.halfEdges.values()) {
        const from = he.twin?.vertex;
        if (from !== v1 && from !== v2) continue;
        const far = he.vertex.position;
        const n = new Vector3().crossVectors(dir, far.clone().sub(a));
        // The far end must stand off the line by more than the plane
        // tolerance, or the plane it spans is not determined.
        const off = far.distanceTo(a);
        if (off <= tol || n.length() <= tol) continue;
        canonicalizePlaneNormal(n.normalize());
        if (1 - Math.abs(n.z) <= UNIT_ZERO && Math.abs(a.z) <= tol) continue; // z = 0
        if (out.some((f) => 1 - f.normal.dot(n) <= UNIT_ZERO && Math.abs(planeDistance(f, a)) <= tol)) continue;
        out.push(buildPlaneFrame(n, a));
    }
    // And the plane of an open flat face both ends lie in: a segment from a
    // free point, across a floor that is not at z = 0. A face of a closed
    // shell is the cluster route's.
    const mid = a.clone().lerp(v2.position, 0.5);
    // (Only a face with a border edge qualifies: read those faces from the
    // border set the mesh keeps, in the mesh's order, not every face.)
    const bordered = new Set<Face>();
    for (const h of mesh.borderHalfEdges()) bordered.add(h.face!);
    const ordered = inMeshOrder(bordered);
    if (ordered && CHECK_LOCAL_READS) {
        const whole = [...mesh.faces.values()].filter((f) => mesh.getFaceHalfEdges(f).some((h) => !h.twin?.face));
        const kept = ordered.filter((f) => mesh.getFaceHalfEdges(f).some((h) => !h.twin?.face));
        if (whole.length !== kept.length || whole.some((f, k) => f !== kept[k])) throw new Error('wirePlaneCandidates: the kept border faces are not the faces with a border edge');
    }
    for (const f of ordered ?? mesh.faces.values()) {
        if (!f.outerLoop || ![a, mid, v2.position].some((p) => faceMayContainPoint(p, f))) continue;
        if (!mesh.getFaceHalfEdges(f).some((h) => !h.twin?.face)) continue;
        const n = flatFaceNormal(mesh, f);
        if (!n) continue;
        const o = f.outerLoop.vertex.position;
        if (Math.abs(n.dot(a.clone().sub(o))) > tol || Math.abs(n.dot(v2.position.clone().sub(o))) > tol) continue;
        canonicalizePlaneNormal(n);
        if (1 - Math.abs(n.z) <= UNIT_ZERO && Math.abs(a.z) <= tol) continue; // z = 0
        if (out.some((g) => 1 - g.normal.dot(n) <= UNIT_ZERO && Math.abs(planeDistance(g, a)) <= tol)) continue;
        out.push(buildPlaneFrame(n, a));
    }
    return out;
}

/**
 * Put a face of `frame`'s plane on the loop through `he`'s faceless half:
 * the cell of the plane's arrangement that half bounds, when that cell has
 * no face, no hole and nothing inside it, and every half-edge round it has
 * no face (the other half of each may: a face off the plane). The face is
 * planar, on the side the free halves run. `null` otherwise, the mesh
 * untouched but for loose lines gathered on one of two vertices at a point
 * ({@link gatherLines}).
 * @internal
 */
export function fillLoopInPlane(
    mesh: HalfEdgeMesh, he: HalfEdge, frame: PlaneFrame, curved = false, against: Vector3 | null = null, wires = false,
): Face | null {
    // The loop runs counter-clockwise about one of the plane's two normals
    // (the new face's normal), never against `against`'s when that is a
    // face of the plane (a face off it, a provisional lid's neighbor, may
    // face any way).
    const flipped = buildPlaneFrame(frame.normal.clone().negate(), frame.origin);
    const ok = (f: PlaneFrame) => !against || f.normal.dot(against) > AGAINST_IN_PLANE_COS;
    const held: Held = { frames: [], corners: [], slits: [] };
    for (const f of [frame, flipped]) {
        const face = ok(f) ? fillLoopInFrame(mesh, he, f, curved, wires, held) : null;
        if (face) return face;
    }
    // (Refused only at a corner's ring: a sheet that passes through the
    // plane at a corner of the loop, and only touches the new face there,
    // is parted from the plane's edges as a foot is, and the loop tried again.)
    for (const f of [...held.frames]) {
        const face = fillLoopInFrame(mesh, he, f, curved, wires, null);
        if (face) return face;
    }
    // (Refused by a sheet at a corner: its foot runs from there into the
    // cell, or the lines there are in the ring in the order they have about
    // the sheet, not in the plane. The sheet only touches the new face too.)
    for (const { frame: f, loop, planeTol } of held.corners) {
        const back = partSheetsAtCorners(mesh, loop, f, planeTol, mesh.loopWalkBound());
        if (!back) continue;
        const face = fillLoopInFrame(mesh, he, f, curved, wires, null, true);
        if (face) return face;
        back();
    }
    // (Refused by a loose line that ends inside the cell: it lies in the new face.)
    for (const f of held.slits) {
        const face = fillLoopInFrame(mesh, he, f, curved, true, null);
        if (face) return face;
    }
    return null;
}

/** The frames a fill was refused in: by a corner's ring (`frames`), by a sheet at a corner of `loop` (`corners`), or by a loose line that runs into the cell (`slits`). With `apart`, nothing is filled: it takes the loops nothing refuses but what meets them at a corner. `declined`: the plane could not be read. */
interface Held { frames: PlaneFrame[]; slits: PlaneFrame[]; corners: { frame: PlaneFrame; loop: HalfEdge[]; planeTol: number}[]; apart?: HalfEdge[][]; touching?: boolean; declined?: boolean }

/**
 * The plane round `free`. Where two vertices stand at a point of it, the
 * loop is read as if they were one, and its loose lines there gathered on
 * one of them ({@link gatherLines}); `settle` ends that when the fill is done.
 */
function adoptForFill(mesh: HalfEdgeMesh, free: HalfEdge, frame: PlaneFrame, settle: Settle[] | null, asOneCorner = false, lines = false): Adoption | null {
    const adopt = (split: SplitPoints) => adoptSketchPlane(
        mesh, [free.vertex.position, free.twin!.vertex.position], frame, true, true, true, [], split);
    if (asOneCorner) return adopt({ read: true, found: false, lines });
    const split = { read: false, found: false };
    const ctx = adopt(split);
    if (!split.found || !settle) return ctx;
    const asOne = adopt({ read: true, found: false });
    const rec = asOne && cellBeside(asOne, free);
    if (!asOne || !rec || asOne.cellFace.get(rec.cell.id)) return ctx;
    // (Not an edge that runs into the cell, both its sides on the cycle.)
    const cycle = asOne.beforeStructure.cycles[rec.outerCycle];
    const keys = new Set(cycle.map(dartKey));
    const loop = cycle.filter((d) => !keys.has(reverseDartKey(d))).map((d) => dartHalfEdge(asOne.fragToHe, d));
    // (The loop closes on vertices of its own already, an edge of another
    // sheet lying along one of its edges: nothing to gather.)
    const own = walkCandidateLoop(mesh, free);
    const spots = new Set(loop.map((h) => asOne.vertexToVid.get(h.vertex.id)));
    if (own && own.length === loop.length && own.every((h) => !h.face && spots.has(asOne.vertexToVid.get(h.vertex.id)))) return ctx;
    // (Nor for a loop beside a solid's edge, read in place of its own there.)
    const gathered = loop.some((h) => isFold(mesh, h)) ? null : gatherLines(mesh, asOne, loop, frame);
    if (!gathered) return ctx;
    settle.push(gathered);
    return adopt({ read: false, found: false });
}

/** Whether a flat face of `frame`'s plane on an edge of `loop` (any use of it) holds the point `at` of the plane; for straight edges only. */
function coveredAcross(mesh: HalfEdgeMesh, loop: readonly HalfEdge[], frame: PlaneFrame, at: { x: number; y: number } | null): boolean {
    // (Straight edges only: a point between an arc and its chord reads as in either face.)
    if (!at || loop.some((h) => h.curve.type !== 'line')) return false;
    const p = frame.origin.clone().addScaledVector(frame.u, at.x).addScaledVector(frame.v, at.y);
    return loop.some((h) => halfEdgesOfEdge(h).some((u) => {
        const n = u.face && flatFaceNormal(mesh, u.face);
        return !!n && Math.abs(n.dot(frame.normal)) >= -AGAINST_IN_PLANE_COS
            && mesh.getFaceHalfEdges(u.face!).every((x) => x.curve.type === 'line') && mesh.pointInFaceTrimmed(p, u.face!);
    }));
}

/**
 * Whether a flat face of `frame`'s plane on an arc of `loop` (any use of it)
 * lies on the loop's side of the arc: the cell is that face's already. The
 * side is read from the windings, not a point, which reads as in either face
 * between an arc and its chord; faces of the plane can be wound against
 * each other.
 */
function arcSideTaken(mesh: HalfEdgeMesh, loop: readonly HalfEdge[], frame: PlaneFrame): boolean {
    // (Not round a whole circle, one vertex at both ends: neither the walk
    // nor the ends tell its way round there.)
    if (!loop.some((h) => h.curve.type === 'arc') || loop.some((h) => h.vertex === h.twin!.vertex)) return false;
    const poly = loopPolygon(loop);
    let area = 0;
    for (let i = 0; i < poly.length; i++) area += poly[i].clone().cross(poly[(i + 1) % poly.length]).dot(frame.normal);
    if (area === 0) return false;
    return loop.some((h) => h.curve.type === 'arc' && halfEdgesOfEdge(h).some((u) => {
        const n = u.face && flatFaceNormal(mesh, u.face);
        if (!n || Math.abs(n.dot(frame.normal)) < -AGAINST_IN_PLANE_COS) return false;
        const along = u.vertex.position.distanceToSquared(h.vertex.position) < u.twin!.vertex.position.distanceToSquared(h.vertex.position);
        return (n.dot(frame.normal) > 0) === along === (area > 0);
    }));
}

/** Whether two faces of different planes meet at `h`'s edge. */
function isFold(mesh: HalfEdgeMesh, h: HalfEdge): boolean {
    if (!h.face || !h.twin!.face) return false;
    const a = flatFaceNormal(mesh, h.face), b = flatFaceNormal(mesh, h.twin!.face);
    return !a || !b || a.dot(b) < -AGAINST_IN_PLANE_COS;
}

/** The cell of `ctx` whose outline runs along `free`. */
function cellBeside(ctx: Adoption, free: HalfEdge) {
    const fid = ctx.heToFrag.get(free.id);
    if (fid === undefined) return undefined;
    const forward = ctx.fragToHe.get(fid) === free;
    const { cycles, cells } = ctx.beforeStructure;
    const ci = cycles.findIndex((cyc) => cyc.some((d) => d.frag === fid && d.forward === forward));
    return ci < 0 ? undefined : cells.find((r) => r.outerCycle === ci);
}

/** {@link fillLoopInPlane} about one normal. A frame a sheet at a corner refuses goes in `held`; `null` parts sheets passing through. `parted`: the sheets at the loop's corners have corners of their own. */
function fillLoopInFrame(mesh: HalfEdgeMesh, he: HalfEdge, frame: PlaneFrame, curved: boolean, wires: boolean, held: Held | null, parted = false): Face | null {
    const settle: Settle[] = [];
    let face = fillCellBeside(mesh, he, frame, curved, wires, held, parted, settle);
    for (const one of settle.reverse()) one(face ? 'filled' : 'undo');
    if (face || settle.length === 0) return face;
    // (Refused with the lines gathered or a ring turned: as they stand, the
    // loop may close. If not, the lines stay gathered for the next one; but
    // not on a vertex a sheet was parted from, which goes when it is put back.)
    face = fillCellBeside(mesh, he, frame, curved, wires, held, parted, null);
    if (!face && !parted) {
        const again: Settle[] = [];
        adoptForFill(mesh, he.face ? he.twin! : he, frame, again);
        for (const one of again) one('open');
    }
    return face;
}

/** {@link fillLoopInFrame}; the lines it gathered at a corner and the rings it turned are settled by the caller (`settle`; `null`: it does neither). */
function fillCellBeside(
    mesh: HalfEdgeMesh, he: HalfEdge, frame: PlaneFrame, curved: boolean, wires: boolean, held: Held | null, parted: boolean,
    settle: Settle[] | null,
): Face | null {
    const free = !he.face ? he : !he.twin!.face ? he.twin! : null;
    if (!free) return null;
    // (Two vertices at a point are read as one where the loop gets corners of its own.)
    const ctx = adoptForFill(mesh, free, frame, settle, held?.apart !== undefined, held?.touching);
    if (!ctx) {
        if (held) held.declined = true;
        return null;
    }
    const { cycles } = ctx.beforeStructure;
    const rec = cellBeside(ctx, free);
    const ci = rec?.outerCycle ?? -1;
    // (Parted from the loop's corners, a sheet's foot of more than one edge
    // is lines in the cell, both sides of each on one cycle: no hole.)
    const onlyLines = (hc: number): boolean => { const k = new Set(cycles[hc].map(dartKey)); return cycles[hc].every((d) => k.has(reverseDartKey(d))); };
    if (!rec || ctx.cellFace.get(rec.cell.id) || (!curved && !rec.holeCycles.every((hc) => parted && onlyLines(hc)))) return null;
    // Its holes. One with a face on both sides of every edge (a solid's
    // cap inside a circle drawn round it, the cap's rim also the wall's)
    // is left to the imprint on commit, which nests the cap in the new
    // face as detection did; so are wires lying in it (a cycle holding
    // both sides of an edge). An island's outline is a hole of the new
    // face; any other hole is not filled here.
    const holes: HalfEdge[][] = [];
    for (const hc of rec.holeCycles) {
        // (Wires on it, both sides on the cycle, lie in the new face.)
        const hk = new Set(cycles[hc].map(dartKey));
        const halves = cycles[hc].filter((d) => !hk.has(reverseDartKey(d))).map((d) => dartHalfEdge(ctx.fragToHe, d));
        if (halves.length === 0 || halves.every((h) => h.face !== null && h.twin!.face !== null)) continue;
        // The outline of a face lying in the cell (an island the curve was
        // drawn round): its outer side is the new face's hole.
        if (halves.every((h) => h.face === null && h.twin!.face !== null)) { holes.push(halves); continue; }
        return null;
    }
    // A wire into the cell from its outline (both of its sides on the
    // cycle) is a wire lying in the new face, not part of its loop.
    const keys = new Set(cycles[ci].map(dartKey));
    const slits = cycles[ci].filter((d) => keys.has(reverseDartKey(d))).map((d) => dartHalfEdge(ctx.fragToHe, d));
    const standing = slits.some((h) => h.face !== null || h.twin!.face !== null);
    if (!curved && !wires && slits.length > 0 && !standing) {
        // (An opening in a face stays open, a line hanging into it or not.)
        const around = cycles[ci].map((d) => dartHalfEdge(ctx.fragToHe, d).twin!);
        const opening = around.some((t) => t.face && !mesh.getFaceHalfEdges(t.face).includes(t));
        if (!opening) held?.slits.push(frame);
        if (opening || !held?.apart) return null;
    }
    const loop = cycles[ci].filter((d) => !keys.has(reverseDartKey(d))).map((d) => dartHalfEdge(ctx.fragToHe, d));
    if (!loop.includes(free) || loop.length < 1) return null;
    // (Not a cell that a face of the plane on one of its edges already
    // covers, lying over a foot it does not hold: a second face there.)
    if (coveredAcross(mesh, loop, frame, interiorPoint(rec.cell)) || arcSideTaken(mesh, loop, frame)) return null;
    // (Corners of its own: along an edge with faces the new one is another use.)
    if (!held?.apart && loop.some((h) => h.face !== null)) return null;
    // (Nor against a face of the plane across one of its edges: that face lies
    // on the loop's side of the edge, over the cell.)
    if (loop.some(({ twin }) => twin!.face && ctx.planeFaceIds.has(twin!.face.id) && (flatFaceNormal(mesh, twin!.face)?.dot(frame.normal) ?? 1) < 0)) return null;
    const corners = new Set(loop.map((h) => h.vertex));
    const onCycle = new Set(cycles[ci].map((d) => dartHalfEdge(ctx.fragToHe, d).vertex));
    const onHoles = new Set(rec.holeCycles.flatMap((hc) => cycles[hc].map((d) => dartHalfEdge(ctx.fragToHe, d).vertex)));
    // (A corner of something off the plane touching the plane inside the
    // cell, on no edge of it, meets the new face only there: it stays apart.)
    // (Not a sheet of its own, which another may pass through too.)
    for (const w of held?.apart ? [] : ctx.anchors ?? []) {
        if (curved && !ctx.vertexToVid.has(w.id)) continue;
        if ((parted || standing) && endsFoot(mesh, w, frame, ctx.planeTol)) continue;
        if (!(curved ? onCycle : corners).has(w) && !onHoles.has(w) && cellContains(rec.cell, projectToPlane(frame, w.position))) return null;
    }
    // (Not a sliver face detection refuses. A curved edge's cell has the
    // area its curve encloses, which the corners do not show.)
    if (loop.every((h) => h.curve.type === 'line') && loopIsDegenerate(mesh, loopFrom(loop, free))) return null;
    // (Nor the last side of a pocket that a face on the pocket's edge runs out of there.)
    if (closesPiercedPocket(mesh, loop, frame, ctx.planeTol)) return null;
    // (Not a loop through a solid's middle, which no face of it is.)
    if (cellCutsThroughSolid(mesh, frame, rec.cell, corners, ctx.planeTol)) return null;
    // (A free loop inside a face is a hole of it, and its pane winds with
    // it, as face detection routes it (ADR-006 H2): wound against it, the
    // other halves take the pane.)
    const nest = holes.length === 0 && loop.every((h) => !h.twin!.face) ? holeRoutingHostOf(mesh, loop) : null;
    if (nest && !nest.runsWithHost) return null;
    // (A free loop meeting a solid only at a corner stays lines: ADR-110 ruling 5.)
    if (!nest && loop.every((h) => !h.twin!.face) && loop.some((h) => isSolidCorner(mesh, h.vertex))) return null;
    // (Loose lines, straight edges and arcs with a face on either side: such
    // a loop can have corners of its own.)
    if (holes.length === 0 && !nest
        && loop.every((h) => isDetachedWire(h) || h.curve.type === 'line' || (h.curve.type === 'arc' && (h.face !== null || h.twin!.face !== null)))) {
        // (One cycle, not an outline and an island a foot joins. It may come
        // back to a corner, round an island that meets its outline there, as
        // face detection's loops do, but not to another vertex at that point.)
        const at = loop.map((h) => ctx.vertexToVid.get(h.vertex.id));
        const from = loop.map((h) => ctx.vertexToVid.get(h.twin!.vertex.id));
        if (new Set(at).size === new Set(loop.map((h) => h.vertex)).size && at.every((v, i) => v === from[(i + 1) % loop.length])) held?.apart?.push(loopFrom(loop, free));
    }
    if (held?.apart) return null;
    // (Not an edge of a face off the plane standing on it: a fin. One that
    // runs in from a corner is parted there.)
    if (standing) {
        held?.corners.push({ frame, loop, planeTol: ctx.planeTol });
        return null;
    }
    // (A loop with no face across it winds as its corners' rings walk it,
    // as face detection's walk winds it: wound the other way, a wire off
    // the face at a corner reads as in it, and an edge drawn there later
    // goes in. A loop beside a face winds against that face.)
    const inFace = new Set(slits);
    if (loop.every((h) => !h.twin!.face)) {
        const onLoop = new Set(loop);
        const walks = (): boolean => {
            const walk = walkCandidateLoop(mesh, free);
            const onWalk = new Set(walk);
            return !!walk && loop.every((h) => onWalk.has(h)) && walk.every((h) => onLoop.has(h) || inFace.has(h));
        };
        // (Beside a face of the plane at a corner it winds with that face; so
        // does a loop lying inside one, a hole of it, whose corner carries a
        // line off the plane.)
        if (settle && !walks() && (nest || loop.some((h) => faceOfPlaneAt(mesh, h.vertex, ctx)))) turnLooseRings(mesh, loop, inFace, settle);
        if (!walks()) {
            held?.corners.push({ frame, loop, planeTol: ctx.planeTol });
            return null;
        }
    } else if (settle) turnLooseRings(mesh, loop, inFace, settle);
    // (A rulable quad is ruled, as the sync and face detection make it.)
    const quad = loop.length === 4 && mesh.canBeRuledQuad(loopFrom(loop, free));
    const face: Face = newFace({
        id: newEntityId(), outerLoop: free, innerLoops: holes.map((hl) => hl[0]),
        surface: quad ? makeQuadRuledSurface(loopFrom(loop, free)) : { kind: 'planar' },
    });
    mesh.faces.set(face.id, face);
    // (A foot of a face standing on the plane, between two of the loop's
    // edges at a corner, leaves that corner: `FootOnEdge.ts`.)
    const rejoinFeet = separateFeetAtCorners(mesh, loop, frame, ctx.planeTol, mesh.loopWalkBound(), held === null);
    // (A loose line of the loop at a corner, in another fan there than the
    // loop's other edge, moves to that edge's fan. Which faces across the
    // loop lie in the plane is read before its rings are sorted: until the
    // loop is threaded, the loop of a face across it can be broken.)
    const loose = new Set(loop.filter(isDetachedWire));
    const acrossInPlane = new Set(loop.map((h) => h.twin!.face).filter((f): f is Face => !!f && Math.abs(flatFaceNormal(mesh, f)?.dot(frame.normal) ?? 0) >= -AGAINST_IN_PLANE_COS));
    setHalfEdgeFace([...loop, ...holes.flat()], face);
    resortRings(mesh, [...loop, ...holes.flat()]);
    const rejoinFans = joinLoopFans(mesh, loop, loose, (f) => f === face || acrossInPlane.has(f));
    const bound = mesh.loopWalkBound();
    const all = [...new Set(loop.map((h) => h.vertex)), ...holes.flatMap((hl) => hl.map((h) => h.vertex))];
    // (Tried again: a sheet that only touches the loop's corner, standing in
    // its ring between two of the loop's edges, gets a corner of its own.)
    const rejoinSheets: (() => void)[] = [];
    if (held === null) {
        // (A host's hole runs along the other halves: a sheet standing
        // there is off the hole too.)
        const outer = nest ? loop.map((h) => h.twin!) : [];
        setHalfEdgeFace(outer, nest?.host ?? null);
        for (const h of loop) rejoinSheets.push(threadCornerOfFace(mesh, h.twin!.vertex, face, bound, h).rejoin);
        for (const h of outer) rejoinSheets.push(threadCornerOfFace(mesh, h.twin!.vertex, nest!.host, bound, h).rejoin);
    } else {
        for (const v of all) threadVertexFromRing(v, bound, 'fillLoopInPlane');
    }
    // (Its host's hole now, before the loops are checked: a hole meeting
    // another of the host's at a corner joins it in one cycle.)
    const hostLoops = nest ? [...nest.host.innerLoops] : null;
    const punched = nest !== null && punchJoined(mesh, nest.host, loop);
    // (The cell's outline may run out along a wire to an island and back:
    // the wire lies in the new face, so the island's outline is a loop of
    // its own, and a hole of the face, as an island a wire joins to the
    // outline stays.)
    const joined = joinedIslands(loop, free);
    // (The free side may be the island's: the outline is the loop that
    // runs counter-clockwise.)
    const roots = [free, ...joined.roots];
    const outline = joined.closed && roots.length > 1
        ? roots.find((root) => vectorArea2(densifiedLoop(mesh, loopOf(root))).dot(frame.normal) > 0) ?? free : free;
    if (outline !== free) setOuterLoop(face, outline);
    setInnerLoops(face, [...face.innerLoops, ...roots.filter((root) => root !== outline)]);
    if ((nest && !punched) || !joined.closed || !loopHoldsOnly(face, free, loop.length) || holes.some((hl) => !loopHoldsOnly(face, hl[0], hl.length))
        || !neighborsThreadAlone(new Set(all), face, bound) || pairsFacesApart(mesh, [...loop, ...holes.flat()])) {
        if (nest) {
            setInnerLoops(nest.host, hostLoops!);
            setHalfEdgeFace(loop.map((h) => h.twin!), null);
        }
        // A corner's ring holds a face off the plane between two of the
        // loop's edges: the face would pass through that face there (a
        // sheet through a solid's corner), or stand on it as a fin (an
        // edge of the loop lying in it), or a loop of that face now runs
        // into this one (a loop meeting a solid only at a corner). Taken
        // off again, its wires detached as they were.
        const halves = [...loop, ...holes.flat()];
        setHalfEdgeFace(halves, null);
        mesh.faces.delete(face.id);
        for (const h of halves) {
            const t = h.twin!;
            if (t.face) continue;
            clearThreading([h, t]);
        }
        for (const back of rejoinSheets.reverse()) back();
        rejoinFans();
        for (const v of all) threadVertexFromRing(v, bound, 'fillLoopInPlane');
        rejoinFeet();
        // (Once the loops are whole again: a face's angle is read off its loop.)
        resortRings(mesh, halves);
        held?.frames.push(frame);
        return null;
    }
    mesh.indexFace(face);
    return face;
}

/**
 * Re-read the radial ring of each of `halves`' edges that stores one: a
 * free half of an edge with more than one use (a sheet's edge two
 * sheets share) was just given a face, or had it taken off again, and
 * the ring takes it in or lets it go.
 */
function resortRings(mesh: HalfEdgeMesh, halves: readonly HalfEdge[]): void {
    for (const h of halves) {
        if (edgeStoresRadialRing(h)) requireRadialEdgeOps('fillLoopInPlane').resortEdgeRing(mesh, h);
    }
}

/**
 * Whether the two faces of one of `halves`' edges are no neighbors about
 * it, another face of the edge standing between them (validator rule 29):
 * the edge has a free side at each of two faces, and the loop took the
 * one across. The sheet made of the loop instead pairs the faces again
 * (`SheetOnSharedEdge`). The rings are sorted first: the new face's angle
 * is read off its loop, which is threaded by now.
 */
function pairsFacesApart(mesh: HalfEdgeMesh, halves: readonly HalfEdge[]): boolean {
    resortRings(mesh, halves);
    return halves.filter((h) => edgeStoresRadialRing(h) && h.twin!.face).some((h) => {
        const ring = collectRadialRing(h, mesh.loopWalkBound(), 'fillLoopInPlane');
        const i = ring.indexOf(h), j = ring.indexOf(h.twin!);
        return i >= 0 && j >= 0 && (i + 1) % ring.length !== j && (j + 1) % ring.length !== i;
    });
}

/**
 * Punch the cycle at `start` into `host` as a hole, listed once: a hole
 * the cycle joined at a corner is the same cycle, its root dropped.
 * `false`, nothing punched, if the cycle does not close, or runs off
 * `loop`'s other halves onto a sheet that only touches the hole's corner.
 */
function punchJoined(mesh: HalfEdgeMesh, host: Face, loop: readonly HalfEdge[]): boolean {
    const start = loop[0].twin!;
    const outer = new Set(loop.map((h) => h.twin!));
    let x: HalfEdge | null = start;
    for (let k = 0; k < mesh.loopWalkBound(); k++) {
        if (!x || (x.face !== host && !outer.has(x))) return false;
        x = x.next;
        if (x === start) break;
    }
    try {
        mesh.punchHole(host, start);
    } catch {
        return false;
    }
    const cycle = new Set<HalfEdge>();
    let h: HalfEdge | null = start;
    for (let k = 0; h && k < mesh.loopWalkBound(); k++) {
        cycle.add(h);
        h = h.next;
        if (h === start) break;
    }
    setInnerLoops(host, host.innerLoops.filter((root) => root === start || !cycle.has(root)));
    return true;
}

/**
 * Turn round the ring of each corner of `loop` where only loose lines meet
 * and the ring runs the other way about the plane than the loop does: a
 * line off the new face there would read as lying in it. `inFace` holds
 * the lines that do lie in it. (Such a ring has no side of its own; the
 * loop winds against the face beside it.) Refused, `settle`
 * turns them back.
 */
function turnLooseRings(mesh: HalfEdgeMesh, loop: readonly HalfEdge[], inFace: ReadonlySet<HalfEdge>, settle: Settle[]): void {
    const bound = mesh.loopWalkBound();
    loop.forEach((h, i) => {
        const ring = collectVertexRing(h.vertex, bound, 'fillLoopInPlane', h.twin!);
        if (ring.length < 3 || ring.some((r) => r.face || r.twin!.face)) return;
        const next = ring.indexOf(loop[(i + 1) % loop.length]);
        if (next < 0 || ring.slice(1, next).every((r) => inFace.has(r))) return;
        if (!ring.slice(next + 1).every((r) => inFace.has(r))) return;
        const wires = new Set(ring.filter(isDetachedWire));
        writeFanOrder(ring, wires);
        settle.push((how) => { if (how !== 'filled') writeFanOrder([...ring].reverse(), wires); });
    });
}

/** Whether a face of the plane `ctx` read stands at `v`. */
function faceOfPlaneAt(mesh: HalfEdgeMesh, v: Vertex, ctx: Adoption): boolean {
    return collectVertexFans(v, mesh.loopWalkBound(), 'faceOfPlaneAt').some((fan) => fan.some((h) => h.face !== null && ctx.planeFaceIds.has(h.face.id)));
}

/** `loop` (a face loop in order) rotated to start at `first`. */
function loopFrom(loop: readonly HalfEdge[], first: HalfEdge): HalfEdge[] {
    const i = loop.indexOf(first);
    return i <= 0 ? [...loop] : [...loop.slice(i), ...loop.slice(0, i)];
}

/**
 * The loops of `loop`'s halves other than the one through `outline`, by
 * their `.next` walks: one root each. `closed` is false if a walk leaves
 * `loop` or does not close (the caller then takes the face off again).
 */
function joinedIslands(loop: readonly HalfEdge[], outline: HalfEdge): { closed: boolean; roots: HalfEdge[] } {
    const on = new Set(loop);
    const seen = new Set<HalfEdge>();
    const closes = (root: HalfEdge): boolean => {
        let h: HalfEdge | null = root;
        let k = 0;
        while (h && on.has(h) && !seen.has(h) && k < loop.length) {
            seen.add(h);
            h = h.next;
            k++;
            if (h === root) break;
        }
        return h === root && k > 0;
    };
    const roots: HalfEdge[] = [];
    let closed = closes(outline);
    for (const h of loop) {
        if (!closed || seen.has(h)) continue;
        closed = closes(h);
        roots.push(h);
    }
    return { closed, roots };
}

/** The half-edges of the closed `.next` walk from `root`. */
function loopOf(root: HalfEdge): HalfEdge[] {
    const out = [root];
    for (let h = root.next!; h !== root; h = h.next!) out.push(h);
    return out;
}

/** Does the `.next` walk from `root` close within `bound` steps, every half of it on `face`? */
function loopHoldsOnly(face: Face, root: HalfEdge, bound: number): boolean {
    let h: HalfEdge | null = root;
    let closed = false;
    for (let k = 0; !closed && h && h.face === face && k < bound; k++) {
        h = h.next;
        closed = h === root;
    }
    return closed;
}

/** Does every loop of every other face at `corners` still hold only that face's halves? */
function neighborsThreadAlone(corners: ReadonlySet<Vertex>, face: Face, bound: number): boolean {
    const around = new Set<Face>();
    for (const v of corners) {
        for (const h of collectVertexFans(v, bound, 'fillLoopInPlane').flat()) {
            if (h.face && h.face !== face) around.add(h.face);
            if (h.twin?.face && h.twin.face !== face) around.add(h.twin.face);
        }
    }
    return [...around].every((f) => [f.outerLoop, ...f.innerLoops].every((root) => !root || loopHoldsOnly(f, root, bound)));
}

/**
 * A face with a face across every edge may close a shell; one whose
 * neighbor, other than the `sibling` made in the same draw, faces away
 * from it is a provisional lid (the base of a pyramid, which the faces
 * drawn below it replace), as face detection marks them.
 * @internal
 */
export function noteIfClosing(mesh: HalfEdgeMesh, face: Face, sibling: Face): void {
    const loop = mesh.getFaceHalfEdges(face);
    if (!loop.every((h) => h.twin?.face)) return;
    // (Each face's normal as detection reads it: its corners' Newell
    // normal, so a neighbor that twists still counts.)
    const normalOf = (f: Face): Vector3 | null => {
        const n = flatFaceNormal(mesh, f) ?? mesh.computePathNormal(mesh.getFaceVertices(f));
        return isUnitLengthNormal(n.lengthSq()) ? n : null;
    };
    const n = normalOf(face);
    if (n && loop.some((h) => {
        const m = h.twin!.face === sibling ? null : normalOf(h.twin!.face!);
        return m !== null && n.dot(m) < LID_NEIGHBOR_COS;
    })) face.lid = true;
    noteClosingFace(mesh, face);
}

/** Detection's anti-parallel cosine (`FaceDetection.detectFace`): a neighbor past about 96°. */
const LID_NEIGHBOR_COS = -0.1;

/** A face across the edge this close to facing opposite (about 1°) lies in the plane being filled. */
const AGAINST_IN_PLANE_COS = -0.9998;
