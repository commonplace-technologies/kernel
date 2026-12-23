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
 * A face that reaches past its hinge edge's line (a reflex outline) turns
 * rigidly too: the part beside the hinge rises out of the solid and the
 * part past the line sinks into it. The face is cut along the line, each
 * part on the hinge's side turned as above, each part past it turned the
 * other way: on a sheet the wedge it sweeps is turned inside out and
 * welded on (the part, turned, and its swept walls); on a solid that
 * wedge is cut out by the exact Boolean, whose walls open through the
 * solid's where they lie on them. A face, or a part, that meets the line
 * along two stretches (a U whose prongs end on it) sweeps its runs'
 * wedges, the notch's taken out of the outline's by the exact Boolean,
 * and that wedge is joined on (to a solid by the Boolean too). Not built
 * (refused): a part past the line with a hole, a half turn or more, and,
 * where the exact Boolean is needed, a turn before it has loaded.
 *
 * A loose face with holes ({@link revolveFaceWithHoles}) is built the same
 * way and ends closed: its tunnels' near ends are cut out of the wedge's
 * start cap, and the face goes, as a revolve consumes its profile. One
 * with a face drawn in a hole is refused.
 * @internal
 */
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge, type Vertex } from './HalfEdgeMesh';
import type { AxisEnds } from './RevolveOperands';
import { applyRevolve, planRevolve, revolve, RevolveRefusalError } from './RevolveCompose';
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
import { flipRailPair } from '../math/RailPairEval';
import type { CarverOrLoading, ExactCarver } from './ExactCarve';
import { solidShellsKeepingIds } from './DisjointShells';
import { withCurveGridsInPlace } from './CurveGridShare';
import { setEdgeCurve } from './RadialRingCore';
import { edgeCurveFromJSON, edgeCurveToJSON } from './EdgeCurve';
import { say, sentences } from '../messages/say';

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
 * Which way across the axis line (along `n × dir`, +1 or −1) the face
 * lies beside its hinge edge `h`: a face's loop runs counterclockwise
 * about its normal, so the face is on the left of each of its edges.
 */
function hingeSide(h: HalfEdge, n: Vector3, dir: Vector3): number {
    const [a, b] = sampleHalfEdgeAtParameters(h, [0, 1]);
    const inward = new Vector3().crossVectors(n, b.clone().sub(a));
    return inward.dot(new Vector3().crossVectors(n, dir)) >= 0 ? 1 : -1;
}

const ONE_SIDE = 'a face turns round one of its edges only when all of it lies on one side of that edge\'s line.';

/**
 * Why a face reaching past its hinge line, or meeting it along two
 * stretches (beside its hinge edge on the side `t`), may not turn, or
 * null. The part past the line sinks as the part beside the hinge rises
 * ({@link turnSolidFaceOnEdge}); not built: a hole in a part that sinks,
 * a turn of a half turn or more (the part that rose would come down onto
 * where the other part was), and, where the exact Boolean is needed, a
 * turn without it (`carver`): a solid's sinking part, and a part meeting
 * the line along two stretches (its wedge is its runs' wedges, nested).
 */
function pastHingeRefusal(
    mesh: HalfEdgeMesh, face: Face, axis: Axis, t: Vector3, sweep: number, tol: number, carver?: () => CarverOrLoading,
): string | null {
    const crosses = !!face.outerLoop && reachesPastHinge(face.outerLoop, axis, flatFaceNormal(mesh, face)!, tol);
    if (crosses && sweep >= Math.PI - TOLERANCES.tangentParallelism) {
        return 'a face of a solid turns less than 180° round that edge: further, it would turn back into the solid.';
    }
    const s = (p: Vector3) => p.clone().sub(axis.origin).dot(t);
    if (face.innerLoops.some((hole) => loopSamples(hole).some((p) => s(p) < -tol))) return ONE_SIDE;
    // The parts are read on a copy.
    const copy = mesh.clone();
    const twin = copy.faces.get(face.id);
    if (!twin) return ONE_SIDE;
    const parts = crosses ? cutAlongHinge(copy, twin, axis, t, tol) : { rising: [twin], sinking: [] };
    const needsBoolean = (closedShell(mesh, face) && parts.sinking.length > 0)
        || [...parts.rising, ...parts.sinking].some((f) => lineStretches(copy, f, axis, tol) > 1);
    if (!needsBoolean) return null;
    const drill = carver?.() ?? null;
    if (drill === 'loading' || (!drill && !crosses)) return sentences(say('loading#rail-sweep'));
    return drill ? null : ONE_SIDE;
}

/** Is every edge of every face joined to `face`, through edges, between two faces: is it a face of a closed shell? */
function closedShell(mesh: HalfEdgeMesh, face: Face): boolean {
    const seen = new Set<Face>([face]);
    const queue = [face];
    while (queue.length > 0) {
        const f = queue.pop()!;
        for (const loop of [f.outerLoop, ...f.innerLoops]) {
            if (!loop) continue;
            for (const h of loopOf(loop, mesh.halfEdges.size)) {
                const g = h.twin?.face;
                if (!g) return false;
                if (!seen.has(g)) {
                    seen.add(g);
                    queue.push(g);
                }
            }
        }
    }
    return true;
}

/** Samples along an edge, for finding where it crosses the hinge line. */
const CROSSING_SAMPLES = Array.from({ length: 33 }, (_, i) => i / 32);

/**
 * An edge of `face`'s outline that crosses the line where `s` is zero
 * inside it (not at a corner), and the point where it does; null when
 * none does.
 */
function crossingOnEdge(mesh: HalfEdgeMesh, face: Face, s: (p: Vector3) => number, tol: number): { h: HalfEdge; p: Vector3 } | null {
    for (const h of mesh.getFaceHalfEdges(face, 'outer')) {
        const pts = h.curve.type === 'line' ? sampleHalfEdgeAtParameters(h, [0, 1]) : sampleHalfEdgeAtParameters(h, CROSSING_SAMPLES);
        const params = h.curve.type === 'line' ? [0, 1] : CROSSING_SAMPLES;
        const vals = pts.map(s);
        let last = -1;
        for (let i = 0; i < vals.length; i++) {
            if (Math.abs(vals[i]) <= tol) continue;
            if (last >= 0 && Math.sign(vals[i]) !== Math.sign(vals[last])) {
                if (h.curve.type === 'line') {
                    const a = pts[last], b = pts[i];
                    return { h, p: a.clone().lerp(b, vals[last] / (vals[last] - vals[i])) };
                }
                // Bisection between the two samples either side.
                let lo = params[last], hi = params[i];
                const loSign = Math.sign(vals[last]);
                let p = pts[i];
                for (let k = 0; k < 60; k++) {
                    const mid = (lo + hi) / 2;
                    p = sampleHalfEdgeAtParameters(h, [mid])[0];
                    const v = s(p);
                    if (Math.sign(v) === loSign) lo = mid;
                    else hi = mid;
                }
                return { h, p };
            }
            last = i;
        }
    }
    return null;
}

/** Is `p` (in the plane of `face`, across `t` and along `dir`) inside `face`: in its outline and in no hole? */
function insideFace(mesh: HalfEdgeMesh, face: Face, p: Vector3, t: Vector3, dir: Vector3): boolean {
    const flat = (q: Vector3): [number, number] => { const d = q.clone().sub(p); return [d.dot(t), d.dot(dir)]; };
    // Crossing number of a ray from `p` along +t.
    const odd = (start: HalfEdge): boolean => {
        const pts = loopOf(start, mesh.halfEdges.size).flatMap((h) =>
            sampleHalfEdgeAtParameters(h, h.curve.type === 'line' ? [0] : CROSSING_SAMPLES.slice(0, -1))).map(flat);
        let inside = false;
        for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
            const [xi, yi] = pts[i], [xj, yj] = pts[j];
            if ((yi > 0) !== (yj > 0) && xj + ((0 - yj) * (xi - xj)) / (yi - yj) > 0) inside = !inside;
        }
        return inside;
    };
    return !!face.outerLoop && odd(face.outerLoop) && !face.innerLoops.some(odd);
}

/**
 * Cut `face` along its hinge line: a corner where its outline crosses
 * the line, and an edge across the face between each two corners on the
 * line with face between them. Returns the parts on the hinge's side of
 * the line (`t`), which rise, and those past it, which sink.
 */
function cutAlongHinge(mesh: HalfEdgeMesh, face: Face, axis: Axis, t: Vector3, tol: number): { rising: Face[]; sinking: Face[] } {
    const dir = axis.direction.clone().normalize();
    const s = (p: Vector3) => p.clone().sub(axis.origin).dot(t);
    for (let guard = 0; guard <= mesh.halfEdges.size; guard++) {
        const cross = crossingOnEdge(mesh, face, s, tol);
        if (!cross) break;
        mesh.splitEdge(cross.h, cross.p);
    }
    const along = (v: Vertex) => v.position.clone().sub(axis.origin).dot(dir);
    const on = [...new Set(mesh.getFaceVertices(face, 'outer').filter((v) => Math.abs(s(v.position)) <= tol))]
        .sort((a, b) => along(a) - along(b));
    const pieces: Face[] = [face];
    const corners = (f: Face) => new Set(mesh.getFaceVertices(f, 'outer'));
    for (let k = 0; k + 1 < on.length; k++) {
        const a = on[k], b = on[k + 1];
        const joined = pieces.some((f) => mesh.getFaceHalfEdges(f, 'outer').some((h) =>
            (h.vertex === a && h.twin?.vertex === b) || (h.vertex === b && h.twin?.vertex === a)));
        if (joined) continue;
        const mid = a.position.clone().add(b.position).multiplyScalar(0.5);
        const owner = pieces.find((f) => corners(f).has(a) && corners(f).has(b) && insideFace(mesh, f, mid, t, dir));
        if (!owner) continue;
        const before = new Set(mesh.faces.keys());
        mesh.splitFace(owner, a, b);
        pieces.push(...[...mesh.faces.values()].filter((f) => !before.has(f.id)));
    }
    const rising: Face[] = [];
    const sinking: Face[] = [];
    for (const f of pieces) {
        let far = 0;
        for (const p of loopSamples(f.outerLoop!)) if (Math.abs(s(p)) > Math.abs(far)) far = s(p);
        (far >= 0 ? rising : sinking).push(f);
    }
    return { rising, sinking };
}

/**
 * Along how many separate stretches of the axis line `face`'s outline
 * lies: runs of its corners on the line joined by straight edges along it.
 */
function lineStretches(mesh: HalfEdgeMesh, face: Face, axis: Axis, tol: number): number {
    const dir = axis.direction.clone().normalize();
    // `hes[k]` runs from corner k − 1 to corner k.
    const hes = mesh.getFaceHalfEdges(face, 'outer');
    const n = hes.length;
    const on = hes.map((h) => offAxis(h.vertex.position, axis.origin, dir) <= tol);
    let runs = 0;
    for (let k = 0; k < n; k++) if (on[k] && !(on[(k + n - 1) % n] && hes[k].curve.type === 'line')) runs++;
    return runs;
}

/**
 * The closed solid a loose copy of `loop` (an outline, curves and all)
 * sweeps round `axis`, in a mesh of its own. An outline lying along the
 * axis in two stretches or more is revolved as its runs (`RevolveNesting`),
 * combined here by the exact Boolean (`drill`): the notch's wedge is taken
 * out of the outline's.
 */
function looseWedge(
    loop: readonly HalfEdge[], axisEnds: AxisEnds, axis: Axis, sweep: number, segments: number, drill: ExactCarver | null,
): HalfEdgeMesh {
    const cutter = new HalfEdgeMesh();
    const vs = [cutter.addVertex(loop[0].vertex.position.clone())];
    for (let i = 1; i < loop.length; i++) vs.push(cutter.makeEdgeVertex(vs[i - 1], loop[i].vertex.position.clone()).vertex);
    cutter.makeFaceEdge(vs[loop.length - 1], vs[0]);
    // Edge i of the loop runs from corner i − 1 to corner i.
    loop.forEach((h, i) => {
        if (h.curve.type === 'line') return;
        const a = vs[(i + loop.length - 1) % loop.length], b = vs[i];
        const copy = [...cutter.halfEdges.values()].find((c) => c.vertex === b && c.twin?.vertex === a);
        if (copy) setEdgeCurve(copy, edgeCurveFromJSON(edgeCurveToJSON(h.curve)));
    });
    const profile = [...cutter.faces.values()][0];
    if (!profile) throw new Error('the outline has no loose copy to sweep.');
    const planned = planRevolve(cutter, { kind: 'face', face: profile }, axis, { axisEnds });
    if (!planned.ok) throw new RevolveRefusalError(planned);
    const applied = applyRevolve(cutter, planned.plan, { radians: sweep, segments });
    const nesting = planned.plan.across?.nesting;
    if (!nesting) return cutter;
    if (!drill) throw new HingeTurnRejection(/* internal */ 'the exact Boolean is not loaded.');
    const pieces = applied.pieces ?? [];
    if (pieces.length !== nesting.length || new Set(nesting.map((x) => x.side)).size > 1) {
        throw new HingeTurnRejection(/* internal */ 'the outline\'s runs along the hinge line do not nest on one side of it.');
    }
    const shells = solidShellsKeepingIds(cutter, pieces.map((fs) => new Set(fs.map((f) => f.id))));
    const order = nesting.map((x, i) => ({ depth: x.depth, i })).sort((a, b) => a.depth - b.depth);
    const acc = shells[order[0].i];
    for (const { depth, i } of order.slice(1)) {
        const why = depth % 2 === 1 ? drill.carveCutterExactly(acc, shells[i]) : drill.fuseSolidExactly(acc, shells[i]);
        if (why) throw new HingeTurnRejection(/* internal */ `the wedges of the outline's runs along the hinge line could not be combined: ${why.detail}`);
    }
    return acc;
}

/**
 * The closed wedge `part` (a face of `mesh`) sweeps round `axis`, in a
 * mesh of its own, a tunnel cut through it for each hole.
 */
function partWedge(
    mesh: HalfEdgeMesh, part: Face, axisEnds: AxisEnds, axis: Axis, sweep: number, segments: number, drill: ExactCarver | null,
): HalfEdgeMesh {
    const bound = mesh.halfEdges.size;
    const wedge = looseWedge(loopOf(part.outerLoop!, bound), axisEnds, axis, sweep, segments, drill);
    for (const hole of part.innerLoops) {
        if (!drill) throw new HingeTurnRejection(/* internal */ 'the exact Boolean is not loaded.');
        const tunnel = looseWedge(loopOf(hole, bound), axisEnds, axis, sweep, segments, drill);
        const why = drill.carveCutterExactly(wedge, tunnel);
        if (why) throw new HingeTurnRejection(/* internal */ `the tunnel a hole sweeps could not be cut through the wedge: ${why.detail}`);
    }
    return wedge;
}

/** Put `other`'s entities into `mesh` (whose entities are then new objects); the ids of the faces it brought. */
function absorb(mesh: HalfEdgeMesh, other: HalfEdgeMesh): Set<string> {
    type Data = { vertices: unknown[]; halfEdges: unknown[]; faces: { id: string }[] } & Record<string, unknown>;
    const data = withCurveGridsInPlace(mesh.toJSON() as Data);
    const more = withCurveGridsInPlace(other.toJSON() as Data);
    data.vertices = data.vertices.concat(more.vertices);
    data.halfEdges = data.halfEdges.concat(more.halfEdges);
    data.faces = data.faces.concat(more.faces);
    mesh.fromJSON(data);
    return new Set(more.faces.map((f) => f.id));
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
    carver?: () => CarverOrLoading,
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
    // The way across the hinge line the face lies beside its hinge edge.
    const t = new Vector3().crossVectors(n, dir).normalize().multiplyScalar(hingeSide(hinge, n, dir));
    // Outward: the face beside its hinge edge starts moving along its own normal.
    if (new Vector3().crossVectors(dir, t).dot(n) <= 0) {
        return 'a face of a solid turns outward, away from the solid; push it in to cut into it.';
    }
    if (face.outerLoop && (reachesPastHinge(face.outerLoop, axis, n, tol) || lineStretches(mesh, face, axis, tol) > 1)) {
        const past = pastHingeRefusal(mesh, face, axis, t, sweep, tol, carver);
        if (past) return past;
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
        } else if (f.surface.kind === 'trimmed-rail') {
            // Its front is `S_u × S_v`: the rails swapped turn it round.
            f.surface = { ...f.surface, rails: flipRailPair(f.surface.rails) };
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
function sweepWedge(mesh: HalfEdgeMesh, face: Face, axisEnds: AxisEnds, axis: Axis, sweep: number, segments: number, inward = false): Wedge {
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
    // Turned into the face's side, the wedge is space taken out: its faces look into it.
    if (inward) turnInsideOut(mesh, wedge);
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
    carver?: () => CarverOrLoading,
): Face[] {
    const refusal = hingeTurnRefusal(mesh, face, axis, sweep, carver);
    if (refusal) throw new HingeTurnRejection(refusal);
    const n = flatFaceNormal(mesh, face)!;
    const tol = relativeCoincidenceTolerance(scaleFor(mesh.getFaceVertices(face, 'outer').map((v) => v.position)));
    const crosses = !!face.outerLoop && reachesPastHinge(face.outerLoop, axis, n, tol);
    if (!crosses && lineStretches(mesh, face, axis, tol) <= 1) return turnWhole(mesh, face, axisEnds, axis, sweep, segments, false);
    return turnParts(mesh, face, axisEnds, axis, sweep, segments, n, tol, crosses, carver);
}

/**
 * A face reaching past its hinge line, or meeting it along two stretches,
 * turned. A face reaching past the line is cut along it: each part on the
 * hinge's side rises, each part past the line sinks into the other side.
 * A part meeting the line along one stretch is turned as any face is (a
 * sinking part of a sheet: its wedge turned inside out). A part meeting it
 * along two (round a notch) has its wedge built on its own, its runs'
 * wedges combined by the exact Boolean, and welded on likewise. On a solid
 * a sinking part's wedge is cut out of the solid, and a rising part's
 * built on its own is joined to it, by the exact Boolean.
 */
function turnParts(
    mesh: HalfEdgeMesh, face: Face, axisEnds: AxisEnds, axis: Axis, sweep: number, segments: number,
    n: Vector3, tol: number, crosses: boolean, carver?: () => CarverOrLoading,
): Face[] {
    const dir = axis.direction.clone().normalize();
    const hinge = hingeEdge(mesh, face, axis.origin, dir, tol)!;
    const t = new Vector3().crossVectors(n, dir).normalize().multiplyScalar(hingeSide(hinge, n, dir));
    const solid = closedShell(mesh, face);
    const loaded = carver?.() ?? null;
    const drill = loaded === 'loading' ? null : loaded;
    const parts = crosses ? cutAlongHinge(mesh, face, axis, t, tol) : { rising: [face], sinking: [] };
    const once = (f: Face) => lineStretches(mesh, f, axis, tol) <= 1;
    // The wedges built on their own are read before anything moves.
    type Own = { id: string; wedge: HalfEdgeMesh; inward: boolean };
    const own: Own[] = [
        ...parts.rising.filter((f) => !once(f)).map((f) => ({ id: f.id, wedge: partWedge(mesh, f, axisEnds, axis, sweep, segments, drill), inward: false })),
        ...parts.sinking.filter((f) => solid || !once(f)).map((f) => ({ id: f.id, wedge: partWedge(mesh, f, axisEnds, axis, sweep, segments, drill), inward: true })),
    ];
    const ids = (fs: Face[]) => fs.filter((f) => !own.some((o) => o.id === f.id)).map((f) => f.id);
    const rising = ids(parts.rising), sinking = ids(parts.sinking);
    for (const id of rising) turnWhole(mesh, mesh.faces.get(id)!, axisEnds, axis, sweep, segments, false);
    for (const id of sinking) turnWhole(mesh, mesh.faces.get(id)!, axisEnds, axis, sweep, segments, true);
    for (const o of own) {
        if (solid) {
            if (!drill) throw new HingeTurnRejection(/* internal */ 'the exact Boolean is not loaded.');
            const why = o.inward ? drill.carveCutterExactly(mesh, o.wedge) : drill.fuseSolidExactly(mesh, o.wedge);
            if (why) throw new HingeTurnRejection(/* internal */ `the wedge of a part of the face could not be ${o.inward ? 'cut out of' : 'joined to'} the solid: ${why.detail}`);
            continue;
        }
        const made = absorb(mesh, o.wedge);
        const part = mesh.faces.get(o.id);
        if (!part) throw new Error('a part of the face was lost while its wedge was put in.');
        const wedge = [...made].map((id) => mesh.faces.get(id)!);
        if (o.inward) turnInsideOut(mesh, wedge);
        const corners = loopCorners(part.outerLoop!, mesh.halfEdges.size);
        const cap = wedge.find((f) => liesOn(mesh, f, turningCorners(corners, tol), n, tol));
        if (!cap) throw new Error('the wedge has no face on the turned face.');
        joinWedge(mesh, part, wedge.filter((f) => f !== cap), cap, n, corners, tol);
    }
    // A Boolean or a wedge put in rewrites faces: every face may have changed.
    return [...mesh.faces.values()];
}

/**
 * {@link turnSolidFaceOnEdge} for a face all on one side of its hinge
 * line: outward, or (`inward`, a part of a face past its hinge line on a
 * sheet) into the side it faces away from.
 */
function turnWhole(mesh: HalfEdgeMesh, face: Face, axisEnds: AxisEnds, axis: Axis, sweep: number, segments: number, inward: boolean): Face[] {
    const { kept, cap, n, corners, tol } = sweepWedge(mesh, face, axisEnds, axis, sweep, segments, inward);
    return joinWedge(mesh, face, kept, cap, n, corners, tol);
}

/**
 * Join the wedge `kept` (its start cap `cap` lying on `face`) to what
 * `face` was part of: `face` and `cap` go, the wedge's rims are welded
 * onto the face's, and faces left in one plane across the join merged.
 */
function joinWedge(mesh: HalfEdgeMesh, face: Face, kept: Face[], cap: Face, n: Vector3, corners: Vector3[], tol: number): Face[] {
    const loops = 1 + face.innerLoops.length;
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
