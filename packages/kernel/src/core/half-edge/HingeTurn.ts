/**
 * A face turned round one of its own straight edges (the hinge on a
 * face push).
 *
 * A face of a solid sweeps a wedge out of the solid, as a pushed face of a
 * solid grows it: the solid and the wedge become one. The wedge is the
 * solid the Revolve tool builds for a loose copy of the face's outline
 * (`revolve`: its edge on the axis ends in poles, its walls exact, curved
 * edges and all). Each hole of the face sweeps a tunnel through the wedge:
 * a loose copy of the hole, revolved the same way and turned inside out,
 * its far end cut out of the wedge's far cap. The face and the wedge's
 * start cap, which lie on each other, go; the wedge's open rim and the
 * tunnels' near rims are welded onto the solid's (`weldFaces`, edge onto
 * edge), so a tunnel opens into what the hole opened into (a pocket, a
 * through-hole, or a face drawn in it). Faces left in one plane across the
 * join are merged.
 *
 * Where the revolve cut a curved edge into pieces (an arc past a quarter
 * turn, a circle), the solid's edge is cut at the same points first, and a
 * ruled wall beside it down its ruling there (`RulingCut.ts`), so the rims
 * meet corner to corner and the wall stays the surface it was.
 *
 * The turn goes outward only, and less far than the way back into the
 * solid across the hinge: from the face round to the face beside it on
 * the other side of the edge. A face turned round a line that is not one
 * of its straight edges, or one with a hole on that line, is refused.
 *
 * A loose face with holes ({@link revolveFaceWithHoles}) is built the same
 * way and ends closed: its tunnels' near ends are cut out of the wedge's
 * start cap, and the face goes, as a revolve consumes its profile. One
 * with a face drawn in a hole is refused.
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import type { AxisEnds } from './RevolveOperands';
import { revolve } from './RevolveCompose';
import { weldFaces } from './FaceWeld';
import { arrangementMergeKill } from '../arrangement/ArrangementMerge';
import { MergeController } from '../controller/MergeController';
import { scaleFor, relativeCoincidenceTolerance } from '../math/ScaleRelativeTolerance';
import { TOLERANCES } from '../math/KernelTolerances';
import { flatFaceNormal } from './FaceRegion';
import { faceOnWireHalfEdges } from './WireLoopFace';
import { reverseFaceWindingByComponent } from './CuboidBuilder';
import { patchFacesLoop, reversePatchU } from './PlaneResolveFrames';
import { sampleHalfEdgeAtParameters } from './EdgeTessellation';
import { cutAlongRuling, nearestParamOnHalfEdge, planRulingCut } from './RulingCut';
import { collectVertexRing, VertexRingCorruption } from './VertexRing';
import * as libm from '../math/fdlibm';

type Axis = { origin: Vector3; direction: Vector3 };

/**
 * The turn declined on purpose, with the sentence that says why
 * ({@link hingeTurnRefusal}): the model is not changed.
 * @internal
 */
export class HingeTurnRejection extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'HingeTurnRejection';
    }
}

/**
 * Does `face` have a face beside it (it is a face of a solid or of a
 * sheet), so its turn joins what it is part of?
 * @internal
 */
export function faceHasNeighbor(mesh: HalfEdgeMesh, face: Face): boolean {
    return mesh.getFaceHalfEdges(face, 'outer').some((h) => !!h.twin?.face);
}

/** Distance from `p` to the line through `origin` along unit `dir`. */
function offAxis(p: Vector3, origin: Vector3, dir: Vector3): number {
    const d = p.clone().sub(origin);
    return d.addScaledVector(dir, -d.dot(dir)).length();
}

/** The face's outer edge lying on the axis line, or null. */
function hingeEdge(mesh: HalfEdgeMesh, face: Face, origin: Vector3, dir: Vector3, tol: number): HalfEdge | null {
    for (const h of mesh.getFaceHalfEdges(face, 'outer')) {
        if (h.curve.type !== 'line' || !h.twin) continue;
        if (offAxis(h.vertex.position, origin, dir) <= tol && offAxis(h.twin.vertex.position, origin, dir) <= tol) return h;
    }
    return null;
}

/** The unit direction square to `dir` from the line through `origin` toward `p`. */
function across(p: Vector3, origin: Vector3, dir: Vector3): Vector3 {
    const d = p.clone().sub(origin);
    return d.addScaledVector(dir, -d.dot(dir)).normalize();
}

/** A face's centroid, read along its outline's curves (a half disc's is off its diameter). */
function centroid(mesh: HalfEdgeMesh, face: Face): Vector3 {
    const c = new Vector3();
    let n = 0;
    for (const h of mesh.getFaceHalfEdges(face, 'outer')) {
        for (const p of sampleHalfEdgeAtParameters(h, [0, 0.25, 0.5, 0.75])) {
            c.add(p);
            n++;
        }
    }
    return c.divideScalar(Math.max(1, n));
}

/** The points of a loop, read along its curves. */
function loopSamples(start: HalfEdge): Vector3[] {
    const out: Vector3[] = [];
    let h = start;
    let guard = 0;
    do {
        out.push(...sampleHalfEdgeAtParameters(h, [0, 0.25, 0.5, 0.75]));
        h = h.next!;
    } while (h !== start && ++guard < 1e6);
    return out;
}

/**
 * Does the outline through `start` (of a face in the plane with normal
 * `n`) lie on both sides of the axis line, past `tol`? A face whose hinge
 * edge runs between two corners of a reflex outline, with outline beyond
 * the hinge's line, would turn one part out of the solid and the other
 * into it: the wedge would have no single start cap on the face.
 */
function reachesPastHinge(start: HalfEdge, axis: Axis, n: Vector3, tol: number): boolean {
    const side = new Vector3().crossVectors(n, axis.direction).normalize();
    let above = false;
    let below = false;
    for (const p of loopSamples(start)) {
        const s = p.clone().sub(axis.origin).dot(side);
        if (s > tol) above = true;
        else if (s < -tol) below = true;
    }
    return above && below;
}

/**
 * Why `face` may not turn with holes round `axis`: a hole reaching the
 * axis line would sweep across it. Null when it may.
 */
function holeOnAxisRefusal(face: Face, axis: Axis, tol: number): string | null {
    const dir = axis.direction.clone().normalize();
    for (const hole of face.innerLoops) {
        if (loopSamples(hole).some((p) => offAxis(p, axis.origin, dir) <= tol)) {
            return 'a face turns with its holes only round a line clear of them.';
        }
    }
    return null;
}

/**
 * Why `face` (with a face beside it) may not turn round `axis` (local,
 * right-handed about `axis.direction`) through `sweep` radians, or null.
 * @internal
 */
export function hingeTurnRefusal(
    mesh: HalfEdgeMesh,
    face: Face,
    axis: Axis,
    sweep: number,
): string | null {
    const dir = axis.direction.clone().normalize();
    const scale = scaleFor(mesh.getFaceVertices(face, 'outer').map((v) => v.position));
    const tol = relativeCoincidenceTolerance(scale);
    const hinge = hingeEdge(mesh, face, axis.origin, dir, tol);
    if (!hinge) return 'a face of a solid turns round one of its own straight edges.';
    if (cornersJoinedElsewhere(mesh, face)) {
        return 'another edge runs between two corners of the face (a face standing on one of its edges, or a line across it), so the turn cannot tell what to join there.';
    }
    if (cornerOnOpening(mesh, face)) {
        return 'a corner of the face is on an opening in the surface, so the turn cannot join it all round; close the opening first.';
    }
    const n = flatFaceNormal(mesh, face);
    if (!n) return 'a face of a solid turns when it is flat.';
    const holes = holeOnAxisRefusal(face, axis, tol);
    if (holes) return holes;
    if (face.outerLoop && reachesPastHinge(face.outerLoop, axis, n, tol)) {
        return 'a face turns round one of its edges only when all of it lies on one side of that edge\'s line.';
    }
    const t = across(centroid(mesh, face), axis.origin, dir);
    // Outward: the face starts moving along its own normal.
    if (new Vector3().crossVectors(dir, t).dot(n) <= 0) {
        return 'a face of a solid turns outward, away from the solid; push it in to cut into it.';
    }
    const beside = hinge.twin?.face;
    if (beside) {
        const u = across(centroid(mesh, beside), axis.origin, dir);
        // The angle from the face round to the face beside it, the way the turn goes.
        let back = libm.atan2(new Vector3().crossVectors(t, u).dot(dir), t.dot(u));
        if (back <= 0) back += 2 * Math.PI;
        if (sweep >= back - TOLERANCES.tangentParallelism) {
            return `a face of a solid turns less than ${Math.round((back * 180) / Math.PI)}° round that edge: further, it would turn back into the solid.`;
        }
    }
    return null;
}

/**
 * Does an edge other than `face`'s own join two corners of one of its
 * loops: a second use of one of its edges (a face standing on it, ADR-110)
 * or a line across it? The loose copy the wedge is revolved from
 * ({@link loopCopy}) copies every edge between the loop's corners, and the
 * turn has no rule for which face to join along such an edge.
 */
function cornersJoinedElsewhere(mesh: HalfEdgeMesh, face: Face): boolean {
    for (const loop of [face.outerLoop, ...face.innerLoops]) {
        if (!loop) continue;
        const own = new Set<string>();
        const corners = new Set<string>();
        for (const h of loopOf(loop, mesh.halfEdges.size)) {
            own.add(h.id);
            if (h.twin) own.add(h.twin.id);
            corners.add(h.vertex.id);
        }
        for (const h of mesh.halfEdges.values()) {
            if (!own.has(h.id) && h.twin && corners.has(h.vertex.id) && corners.has(h.twin.vertex.id)) return true;
        }
    }
    return false;
}

/**
 * Is a corner of `face` on an opening of what it is part of: a sector at
 * the corner with no face, not bounded by an edge of `face` (that is the
 * face's own border, as on a sheet)? The wedge's rim is welded into the
 * gap the face leaves at each corner; a second gap there leaves the weld
 * no one place to go. A loose wire lying in a face is no gap.
 */
function cornerOnOpening(mesh: HalfEdgeMesh, face: Face): boolean {
    const isWire = (h: HalfEdge): boolean => !h.face && !h.twin?.face;
    const loops = [face.outerLoop, ...face.innerLoops];
    for (const loop of loops) {
        if (!loop) continue;
        for (const h of loopOf(loop, mesh.halfEdges.size)) {
            let ring: HalfEdge[];
            try {
                ring = collectVertexRing(h.vertex, mesh.loopWalkBound(), 'HingeTurn.cornerOnOpening');
            } catch (e) {
                if (e instanceof VertexRingCorruption) return true;
                throw e;
            }
            const n = ring.length;
            for (let i = 0; i < n; i++) {
                const r = ring[i];
                // The sector after ring[i] is ring[i].twin.face.
                if (isWire(r) || r.twin?.face) continue;
                let k = (i + 1) % n;
                while (k !== i && isWire(ring[k])) k = (k + 1) % n;
                if (r.face !== face && ring[k].twin?.face !== face) return true;
            }
        }
    }
    return false;
}

/** The half-edges of a loop, from `start`. */
function loopOf(start: HalfEdge, bound: number): HalfEdge[] {
    const out: HalfEdge[] = [];
    let h = start;
    do {
        out.push(h);
        h = h.next!;
    } while (h !== start && out.length <= bound);
    return out;
}

/**
 * A loose copy of one loop of `face` (`loop`: its outer loop, or one of
 * its inner loops), curves and all, as a face on its own facing the way
 * `face` does. A face drawn in a hole is copied with it and is that copy;
 * anything else the copy carried goes.
 */
function loopCopy(mesh: HalfEdgeMesh, face: Face, loop: HalfEdge): Face {
    const ring = loopOf(loop, mesh.halfEdges.size);
    const before = new Set(mesh.faces.keys());
    const map = mesh.duplicateEntitiesMapped(new Set(ring.map((r) => r.vertex.id)));
    const halves = ring.map((r) => mesh.halfEdges.get(map.halfEdges.get(r.id) ?? ''));
    if (halves.some((c) => !c?.twin) || map.halfEdges.size !== 2 * ring.length) {
        throw new HingeTurnRejection(/* internal */ 'another edge runs between two corners of the face, so its outline cannot be copied.');
    }
    const copied = [...mesh.faces.values()].filter((f) => !before.has(f.id));
    // The copy of the outline runs as the face's loop does; the copy of a
    // hole runs round the other way, so the face is on its other side.
    const side = loop === face.outerLoop
        ? (halves as HalfEdge[])
        : (halves as HalfEdge[]).map((c) => c.twin!).reverse();
    const own = copied.find((f) => f === side[0].face) ?? null;
    for (const f of copied) if (f !== own) dropFace(mesh, f);
    return own ?? faceOnWireHalfEdges(mesh, side, 'turnFaceOnHinge');
}

/**
 * Turn the closed shell `faces` inside out: its loops run the other way,
 * and a patch's net with them, so it faces the side its loop does.
 */
function turnInsideOut(mesh: HalfEdgeMesh, faces: Face[]): void {
    reverseFaceWindingByComponent(faces);
    for (const f of faces) {
        if (f.surface.kind === 'rational-bezier-bicubic-patch' && !patchFacesLoop(mesh, f, f.surface)) {
            f.surface = reversePatchU(f.surface);
        }
    }
}

/** The faces made since `before`, and `also` if it is still there. */
function madeSince(mesh: HalfEdgeMesh, before: ReadonlySet<string>, also: Face): Face[] {
    return [...mesh.faces.values()].filter((f) => !before.has(f.id) || f === also);
}

/**
 * Does `f` lie in the plane through `corners` (normal `n`), with a corner
 * on each of them? A wall of a sweep leaves the plane; a cap lies in it,
 * with a corner more where a curved edge was cut into pieces.
 */
function liesOn(mesh: HalfEdgeMesh, f: Face, corners: readonly Vector3[], n: Vector3, tol: number): boolean {
    const vs = mesh.getFaceVertices(f, 'outer');
    const near = (p: Vector3) => Math.abs(p.clone().sub(corners[0]).dot(n)) <= tol;
    return vs.every((v) => near(v.position))
        && corners.every((c) => vs.some((v) => v.position.distanceTo(c) <= tol))
        && vs.length >= corners.length;
}

/**
 * The corners of a closed outline where it turns: a corner on the straight
 * line through its neighbors (within `tol`) is left out.
 */
function turningCorners(corners: readonly Vector3[], tol: number): Vector3[] {
    const n = corners.length;
    const out = corners.filter((c, i) => {
        const a = corners[(i + n - 1) % n];
        const b = corners[(i + 1) % n];
        const ab = b.clone().sub(a);
        const len = ab.length();
        if (len <= tol) return true;
        const t = c.clone().sub(a).dot(ab) / (len * len);
        return t <= 0 || t >= 1 || c.distanceTo(a.clone().addScaledVector(ab, t)) > tol;
    });
    return out.length >= 3 ? out : [...corners];
}

/** The corners of a loop starting at `start`. */
function loopCorners(start: HalfEdge, bound: number): Vector3[] {
    return loopOf(start, bound).map((h) => h.vertex.position.clone());
}

/** Make the free loop through `rim` a hole of `cap`. */
function holeIn(mesh: HalfEdgeMesh, cap: Face, rim: HalfEdge): void {
    for (const h of loopOf(rim, mesh.halfEdges.size)) h.face = cap;
    cap.innerLoops.push(rim);
    cap.isSimpleCache = null;
    mesh.reindexFace(cap);
}

/** What {@link sweepWedge} built. */
interface Wedge {
    /** The wedge's faces less its start cap, the tunnels' walls with them. */
    kept: Face[];
    /** The wedge's start cap, on the face. */
    cap: Face;
    /** Each tunnel's near rim (a free loop on the face's hole). */
    nearRims: HalfEdge[];
    n: Vector3;
    corners: Vector3[];
    tol: number;
}

/**
 * The wedge `face` sweeps round `axis` with a tunnel through it for each
 * hole, built from loose copies beside the face, which is not changed: its
 * far ends are cut out of the wedge's far cap, its near ends left open.
 */
function sweepWedge(mesh: HalfEdgeMesh, face: Face, axisEnds: AxisEnds, axis: Axis, sweep: number, segments: number): Wedge {
    const outer = face.outerLoop;
    if (!outer) throw new Error('the face has no outline.');
    const n = flatFaceNormal(mesh, face);
    if (!n) throw new Error('a face turns round an edge when it is flat.');
    const bound = mesh.halfEdges.size;
    const corners = loopCorners(outer, bound);
    const holes = face.innerLoops.map((h) => loopCorners(h, bound));
    const tol = relativeCoincidenceTolerance(scaleFor([corners, ...holes].flat()));
    const holeRefusal = holeOnAxisRefusal(face, axis, tol);
    if (holeRefusal) throw new Error(holeRefusal);
    const unit = axis.direction.clone().normalize();
    const turned = (p: Vector3) => p.clone().sub(axis.origin).applyAxisAngle(unit, sweep).add(axis.origin);
    const farN = n.clone().applyAxisAngle(unit, sweep);
    const sweepOpts = { radians: sweep, segments };
    // The outline, revolved on its own into the wedge.
    const profile = loopCopy(mesh, face, outer);
    let before = new Set(mesh.faces.keys());
    revolve(mesh, { kind: 'face', face: profile }, axis, sweepOpts, { axisEnds });
    const wedge = madeSince(mesh, before, profile);
    // The caps are found by the outline's turning corners: the revolve
    // keeps no corner the outline runs straight through (one splitting
    // the hinge edge, on the axis).
    const turns = turningCorners(corners, tol);
    const cap = wedge.find((f) => liesOn(mesh, f, turns, n, tol));
    if (!cap) throw new Error('the wedge has no face on the turned face.');
    const far = wedge.find((f) => f !== cap && liesOn(mesh, f, turns.map(turned), farN, tol));
    if (holes.length > 0 && !far) throw new Error('the wedge has no far cap to cut the holes from.');
    const kept = wedge.filter((f) => f !== cap);
    const nearRims: HalfEdge[] = [];
    face.innerLoops.forEach((hole, k) => {
        const tunnelProfile = loopCopy(mesh, face, hole);
        before = new Set(mesh.faces.keys());
        revolve(mesh, { kind: 'face', face: tunnelProfile }, axis, sweepOpts);
        const tunnel = madeSince(mesh, before, tunnelProfile);
        // Its walls face into the tunnel.
        turnInsideOut(mesh, tunnel);
        const near = tunnel.find((f) => liesOn(mesh, f, holes[k], n, tol));
        const end = tunnel.find((f) => f !== near && liesOn(mesh, f, holes[k].map(turned), farN, tol));
        if (!near || !end) throw new Error('the tunnel a hole sweeps has no ends.');
        nearRims.push(near.outerLoop!);
        dropFace(mesh, near);
        // The tunnel's far end becomes a hole in the wedge's far cap.
        const rim = end.outerLoop!;
        dropFace(mesh, end);
        holeIn(mesh, far!, rim);
        kept.push(...tunnel.filter((f) => f !== near && f !== end));
    });
    return { kept, cap, nearRims, n, corners, tol };
}

/**
 * Turn `face` (with a face beside it) round its edge on `axis` (local,
 * right-handed about `axis.direction`) through `sweep` radians, joining the
 * wedge to what the face was part of. Returns the faces the turn made or
 * changed. Call inside a command that rolls back.
 *
 * @throws {@link HingeTurnRejection} with a sentence (see
 *   {@link hingeTurnRefusal}), or the kernel's reason.
 * @internal
 */
export function turnSolidFaceOnEdge(
    mesh: HalfEdgeMesh,
    face: Face,
    axisEnds: AxisEnds,
    axis: Axis,
    sweep: number,
    segments: number,
): Face[] {
    const refusal = hingeTurnRefusal(mesh, face, axis, sweep);
    if (refusal) throw new HingeTurnRejection(refusal);
    const loops = 1 + face.innerLoops.length;
    const { kept, cap, n, corners, tol } = sweepWedge(mesh, face, axisEnds, axis, sweep, segments);
    cutRimUnder(mesh, face, kept, n, corners[0], tol);
    // Every edge of the face's loops with a face across, after the cuts,
    // is welded. An edge with none (the face's side of a sheet's border)
    // goes with the face: the wedge's own edge is the border there.
    let edges = 0;
    const free = new Set<string>();
    const freeEnds = new Set<Vertex>();
    for (const loop of [face.outerLoop!, ...face.innerLoops]) {
        for (const h of loopOf(loop, mesh.halfEdges.size)) {
            if (h.twin?.face) {
                edges++;
                continue;
            }
            free.add(h.id);
            if (h.twin) free.add(h.twin.id);
            freeEnds.add(h.vertex);
        }
    }
    dropFace(mesh, face);
    dropFace(mesh, cap);
    if (free.size > 0) {
        mesh.deleteEntities(free);
        for (const v of freeEnds) if (mesh.vertices.has(v.id) && !v.halfEdge) mesh.deleteEntities(new Set([v.id]));
    }
    const vertices = new Set<Vertex>();
    for (const f of kept) {
        for (const loop of [f.outerLoop, ...f.innerLoops]) if (loop) for (const h of loopOf(loop, mesh.halfEdges.size)) vertices.add(h.vertex);
    }
    const report = weldFaces(mesh, { faces: kept, vertices }, undefined, { gapWires: true });
    // Typed, so the caller refuses with the reason (the command rolls
    // the mesh back) rather than failing raw.
    if (report.merges < edges) {
        throw new HingeTurnRejection(/* internal */ loops > 1
            ? 'the wedge did not join the solid all round the face and its holes.'
            : 'the wedge did not join the solid all round the face.');
    }
    // Faces left in one plane across the join become one.
    const join = new Set<string>();
    for (const f of kept) {
        if (!mesh.faces.has(f.id)) continue;
        for (const h of mesh.getFaceHalfEdges(f, 'outer')) {
            join.add(h.id);
            if (h.twin) join.add(h.twin.id);
        }
    }
    new MergeController(mesh).mergeCoplanarFaces(join, undefined, { killEdge: arrangementMergeKill(mesh) });
    return kept.filter((f) => mesh.faces.has(f.id));
}

/**
 * Turn the loose `face`, which has holes, round `axis` (local,
 * right-handed about `axis.direction`) through `sweep` radians: the solid
 * the outline sweeps, a tunnel through it for each hole. The face is
 * consumed (the wedge's start cap takes its place, holes and all). Returns
 * the solid's faces. Call inside a command that rolls back.
 *
 * @throws a sentence, or the kernel's reason.
 * @internal
 */
export function revolveFaceWithHoles(
    mesh: HalfEdgeMesh,
    face: Face,
    axisEnds: AxisEnds,
    axis: Axis,
    sweep: number,
    segments: number,
): Face[] {
    for (const loop of face.innerLoops) {
        if (loopOf(loop, mesh.halfEdges.size).some((h) => h.twin?.face)) {
            throw new Error('a loose face turns with its holes when nothing is drawn in them.');
        }
    }
    const { kept, cap, nearRims } = sweepWedge(mesh, face, axisEnds, axis, sweep, segments);
    for (const rim of nearRims) holeIn(mesh, cap, rim);
    // The face is consumed, as a revolve consumes its profile.
    const ids = new Set<string>([face.id]);
    const corners = new Set<Vertex>();
    for (const loop of [face.outerLoop!, ...face.innerLoops]) {
        for (const h of loopOf(loop, mesh.halfEdges.size)) {
            ids.add(h.id);
            if (h.twin) ids.add(h.twin.id);
            corners.add(h.vertex);
        }
    }
    mesh.deleteEntities(ids);
    for (const v of corners) if (mesh.vertices.has(v.id) && !v.halfEdge) mesh.deleteEntities(new Set([v.id]));
    return [cap, ...kept].filter((f) => mesh.faces.has(f.id));
}

/**
 * Where the wedge or a tunnel has a corner on the inside of an edge of
 * `face` (a curved edge the revolve cut into pieces), cut that edge there,
 * and the ruled wall beside it down its ruling, so the rims meet corner
 * to corner and the wall stays the surface it was.
 *
 * @throws when the face beside such an edge cannot be cut there.
 */
function cutRimUnder(mesh: HalfEdgeMesh, face: Face, made: readonly Face[], n: Vector3, origin: Vector3, tol: number): void {
    const rim: Vector3[] = [];
    for (const f of made) {
        for (const loop of [f.outerLoop, ...f.innerLoops]) {
            if (!loop) continue;
            for (const h of loopOf(loop, mesh.halfEdges.size)) {
                const p = h.vertex.position;
                if (Math.abs(p.clone().sub(origin).dot(n)) <= tol && !rim.some((q) => q.distanceTo(p) <= tol)) rim.push(p.clone());
            }
        }
    }
    for (const p of rim) {
        const edges = [mesh.getFaceHalfEdges(face, 'outer')];
        for (let i = 0; i < face.innerLoops.length; i++) edges.push(mesh.getFaceHalfEdges(face, i));
        const h = edges.flat().find((e) => e.twin
            && e.vertex.position.distanceTo(p) > tol && e.twin.vertex.position.distanceTo(p) > tol
            && nearestParamOnHalfEdge(e, p).distance <= tol);
        if (!h) continue;
        const steps = planRulingCut(mesh, h, p);
        if (!steps) throw new Error('the face beside a curved edge of this face cannot be cut where the turn needs it.');
        cutAlongRuling(mesh, h, p, steps);
    }
}

/** Take `face` out, its loops left as free rims. */
function dropFace(mesh: HalfEdgeMesh, face: Face): void {
    for (const h of mesh.getFaceHalfEdges(face, 'outer')) h.face = null;
    for (let i = 0; i < face.innerLoops.length; i++) for (const h of mesh.getFaceHalfEdges(face, i)) h.face = null;
    mesh.faces.delete(face.id);
    mesh.spatialIndex.remove(face.id);
}
