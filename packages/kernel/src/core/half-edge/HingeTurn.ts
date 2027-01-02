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
 * Outward, the turn goes less far than the way back into the solid
 * across the hinge: from the face round to the face beside it on the
 * other side of the edge. Turned into its solid (inward), a face cuts
 * away the wedge it sweeps, by the exact Boolean, as a pushed-in face
 * cuts its prism: the turned face must stay inside the solid, and a turn
 * that would bring it out through another face is refused as too far,
 * as a push past the solid's back is. (A sheet has no inside: there the
 * turn goes outward only.) A face turned round a line that is not one of
 * its straight edges, or one with a hole on that line, is refused.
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
 * and that wedge is joined on (to a solid by the Boolean too). A part
 * with holes sweeps tunnels through its wedge, so what a hole sweeps is
 * neither added nor cut. On a solid a turn outward goes on past the half
 * turn (decision 2027-01-02): where the face passed last decides, solid
 * behind it and space ahead, as a half turn and then the rest would
 * leave it (made at once, `turnPastHalf`), and it goes on to
 * the face beside the hinge, as any turn does. A sheet's stops short of
 * the half turn, where it would come down onto itself. Not built
 * (refused): a half turn or more inward, and, where the exact Boolean is needed, a turn before it has
 * loaded.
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
import {
    type Axis, closedShell, cutAlongHinge, hingeSide, lineStretches, loopOf, loopSamples, offAxis, reachesPastHinge,
} from './HingeLine';
import { setEdgeCurve } from './RadialRingCore';
import { edgeCurveFromJSON, edgeCurveToJSON, type EdgeCurveJSON } from './EdgeCurve';
import { say, sentences } from '../messages/say';


/**
 * The turn declined on purpose, with the sentence that says why
 * ({@link hingeTurnRefusal}): the model is not changed.
 * @internal
 */
export class HingeTurnRejection extends Error {
    /**
     * Where the turn is refused for going too far: the sweeps, in radians,
     * with the sign of the sweep asked for, that the turn can stop at,
     * nearest first. Each is made. A turn has one: the furthest sweep that
     * is made. Unset for any other refusal.
     */
    readonly stops?: readonly number[];

    constructor(message: string, stops?: readonly number[]) {
        super(message);
        this.name = 'HingeTurnRejection';
        this.stops = stops;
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

const ONE_SIDE = 'a face turns round one of its edges only when all of it lies on one side of that edge\'s line.';

/** A face reaching past its hinge line turned a half turn or more: inward, or on a sheet. */
const HALF_TURN = 'a face of a solid turns up to 180° round that edge: further, it would turn back into the solid.';

/** How closely the furthest sweep inside the solid is found, in radians. */
const STOP_SHORT = 2 * TOLERANCES.tangentParallelism;

/** A refusal for going too far, and the furthest sweep that would be made. */
type TooFar = { why: string; stop: number };

/**
 * Why `face` may not turn into its own side (inward), or null. A face of
 * a solid turned into it cuts away the wedge it sweeps, by the exact
 * Boolean (`carver`); without it, and on a sheet, which has no inside,
 * it is refused. A wedge that comes out of the solid cuts through it.
 */
function inwardRefusal(
    mesh: HalfEdgeMesh, face: Face, axis: Axis, n: Vector3, sweep: number, tol: number, carver?: () => CarverOrLoading,
): string | TooFar | null {
    const drill = carver?.() ?? null;
    if (!closedShell(mesh, face) || !drill) return 'a face of a solid turns outward, away from the solid; push it in to cut into it.';
    if (drill === 'loading') return sentences(say('loading#rail-sweep'));
    if (face.outerLoop && reachesPastHinge(face.outerLoop, axis, n, tol) && sweep > Math.PI + TOLERANCES.tangentParallelism) {
        return { why: HALF_TURN, stop: Math.PI };
    }
    return null;
}

/**
 * Why a face reaching past its hinge line, or meeting it along two
 * stretches (beside its hinge edge on the side `t`), may not turn, or
 * null. The part past the line sinks as the part beside the hinge rises
 * ({@link turnSolidFaceOnEdge}); not built: a sheet's half turn or more
 * (the part that rose would come down onto the sheet itself), and, where
 * the exact Boolean is needed, a turn without it (`carver`): a
 * solid's sinking part, and a part meeting the line along two stretches
 * (its wedge is its runs' wedges, nested).
 */
function pastHingeRefusal(
    mesh: HalfEdgeMesh, face: Face, axis: Axis, t: Vector3, sweep: number, tol: number, carver?: () => CarverOrLoading,
): string | TooFar | null {
    const crosses = !!face.outerLoop && reachesPastHinge(face.outerLoop, axis, flatFaceNormal(mesh, face)!, tol);
    // A solid's face turns on past the half turn (decision 2027-01-02),
    // where it last passed deciding ({@link turnSolidFaceOnEdge}), up to the
    // face beside the hinge. A sheet's would come down onto itself, paper
    // through paper, so it stops just short of the half turn.
    if (crosses && !landsByBoolean(mesh, face, carver) && sweep > Math.PI - STOP_SHORT + TOLERANCES.tangentParallelism) {
        return { why: HALF_TURN, stop: Math.PI - STOP_SHORT };
    }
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

type Triple = readonly [number, number, number];

/**
 * A turn by `angle` round `axis`: of a point, and of an edge curve's
 * record (its points and directions; a curve read off a surface has none
 * of its own to turn, and refuses).
 */
function turnedBy(axis: Axis, angle: number): { point: (p: Vector3) => Vector3; curve: (c: EdgeCurveJSON) => EdgeCurveJSON } {
    const dir = axis.direction.clone().normalize();
    const point = (p: Vector3) => (angle === 0 ? p.clone() : p.clone().sub(axis.origin).applyAxisAngle(dir, angle).add(axis.origin));
    const at = (t: Triple) => point(new Vector3(t[0], t[1], t[2])).toArray() as [number, number, number];
    const way = (t: Triple) => new Vector3(t[0], t[1], t[2]).applyAxisAngle(dir, angle).toArray() as [number, number, number];
    const curve = (c: EdgeCurveJSON): EdgeCurveJSON => {
        if (angle === 0) return c;
        switch (c.type) {
            case 'line': return c;
            case 'arc': return { ...c, center: at(c.center), normal: way(c.normal), refAxis: way(c.refAxis) };
            case 'ellipse': return { ...c, center: at(c.center), axisU: way(c.axisU), axisV: way(c.axisV) };
            case 'bezier-cubic': case 'rational-bezier-cubic': return { ...c, controls: c.controls.map(at) as unknown as typeof c.controls };
            case 'bezier-general': case 'rational-bezier-general': return { ...c, controls: c.controls.map(at) };
            default: throw new HingeTurnRejection(/* internal */ `an edge read off a surface (${c.type}) is not turned before it is swept.`);
        }
    };
    return { point, curve };
}

/**
 * The closed solid a loose copy of `loop` (an outline, curves and all)
 * sweeps round `axis`, in a mesh of its own. An outline lying along the
 * axis in two stretches or more is revolved as its runs (`RevolveNesting`),
 * combined here by the exact Boolean (`drill`): the notch's wedge is taken
 * out of the outline's.
 */
function looseWedge(
    loop: readonly HalfEdge[], axisEnds: AxisEnds, axis: Axis, sweep: number, segments: number, drill: ExactCarver | null, from = 0,
): HalfEdgeMesh {
    // The outline is first turned `from` round the axis, where its sweep starts, its curves with it.
    const turn = turnedBy(axis, from);
    const cutter = new HalfEdgeMesh();
    const vs = [cutter.addVertex(turn.point(loop[0].vertex.position))];
    for (let i = 1; i < loop.length; i++) vs.push(cutter.makeEdgeVertex(vs[i - 1], turn.point(loop[i].vertex.position)).vertex);
    cutter.makeFaceEdge(vs[loop.length - 1], vs[0]);
    // Edge i of the loop runs from corner i − 1 to corner i.
    loop.forEach((h, i) => {
        if (h.curve.type === 'line') return;
        const a = vs[(i + loop.length - 1) % loop.length], b = vs[i];
        const copy = [...cutter.halfEdges.values()].find((c) => c.vertex === b && c.twin?.vertex === a);
        if (copy) setEdgeCurve(copy, edgeCurveFromJSON(turn.curve(edgeCurveToJSON(h.curve))));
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
    mesh: HalfEdgeMesh, part: Face, axisEnds: AxisEnds, axis: Axis, sweep: number, segments: number, drill: ExactCarver | null, from = 0,
): HalfEdgeMesh {
    const bound = mesh.halfEdges.size;
    const wedge = looseWedge(loopOf(part.outerLoop!, bound), axisEnds, axis, sweep, segments, drill, from);
    for (const hole of part.innerLoops) {
        if (!drill) throw new HingeTurnRejection(/* internal */ 'the exact Boolean is not loaded.');
        const tunnel = looseWedge(loopOf(hole, bound), axisEnds, axis, sweep, segments, drill, from);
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
    const check = hingeTurnCheck(mesh, face, axis, sweep, carver);
    return typeof check === 'string' ? check : check?.why ?? null;
}

/** {@link hingeTurnRefusal}, with the furthest sweep made where the turn goes too far. */
/**
 * Can a turned part of `face` land on another face of its solid and be
 * joined there: is the face on a closed solid, with the exact Boolean
 * (`carver`) to hand?
 */
function landsByBoolean(mesh: HalfEdgeMesh, face: Face, carver?: () => CarverOrLoading): boolean {
    const drill = carver?.() ?? null;
    return !!drill && drill !== 'loading' && closedShell(mesh, face);
}

function hingeTurnCheck(
    mesh: HalfEdgeMesh,
    face: Face,
    axis: Axis,
    sweep: number,
    carver?: () => CarverOrLoading,
): string | TooFar | null {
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
    if (new Vector3().crossVectors(dir, t).dot(n) <= 0) return inwardRefusal(mesh, face, axis, n, sweep, tol, carver);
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
        // A solid's face turned onto the face beside it is joined there by
        // the exact Boolean; a sheet's would lie on it, so it stops short.
        const stop = landsByBoolean(mesh, face, carver) ? back : back - STOP_SHORT;
        if (sweep > stop + TOLERANCES.tangentParallelism) {
            // The same sentence main returned in place, now with its stop.
            const why = `a face of a solid turns up to ${Math.round((back * 180) / Math.PI)}° round that edge: further, it would turn back into the solid.`;
            return { why, stop };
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
        // Its walls face into the tunnel: out of the wedge's space, and
        // into the solid left round a wedge taken out (inward).
        if (!inward) turnInsideOut(mesh, tunnel);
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
    const check = hingeTurnCheck(mesh, face, axis, sweep, carver);
    if (typeof check === 'string') throw new HingeTurnRejection(check);
    if (check) throw new HingeTurnRejection(check.why, [check.stop]);
    const n = flatFaceNormal(mesh, face)!;
    const tol = relativeCoincidenceTolerance(scaleFor(mesh.getFaceVertices(face, 'outer').map((v) => v.position)));
    const crosses = !!face.outerLoop && reachesPastHinge(face.outerLoop, axis, n, tol);
    const dir = axis.direction.clone().normalize();
    if (crosses && closedShell(mesh, face) && sweep > Math.PI + TOLERANCES.tangentParallelism) {
        // Past the half turn: made at once, on a copy.
        const drill = carver?.();
        if (!drill || drill === 'loading') throw new HingeTurnRejection(/* internal */ 'the exact Boolean is not loaded.');
        const trial = mesh.clone();
        turnPastHalf(trial, trial.faces.get(face.id)!, axisEnds, axis, sweep, segments, n, tol, drill);
        mesh.fromJSON(withCurveGridsInPlace(trial.toJSON() as { halfEdges: unknown[] } & Record<string, unknown>));
        return [...mesh.faces.values()];
    }
    const hinge = hingeEdge(mesh, face, axis.origin, dir, tol)!;
    const t = new Vector3().crossVectors(n, dir).normalize().multiplyScalar(hingeSide(hinge, n, dir));
    const inward = new Vector3().crossVectors(dir, t).dot(n) <= 0;
    if (!inward && !crosses && lineStretches(mesh, face, axis, tol) <= 1 && !(sweep > Math.PI && closedShell(mesh, face) && carver)) return turnWhole(mesh, face, axisEnds, axis, sweep, segments, false);
    if (!closedShell(mesh, face)) return turnParts(mesh, face, axisEnds, axis, sweep, segments, n, tol, crosses, inward, carver);
    // On a solid a wedge cut out may come out of it, found only once it
    // is cut: the turn is made on a copy, and kept only if it holds.
    const trial = mesh.clone();
    turnParts(trial, trial.faces.get(face.id)!, axisEnds, axis, sweep, segments, n, tol, crosses, inward, carver);
    mesh.fromJSON(withCurveGridsInPlace(trial.toJSON() as { halfEdges: unknown[] } & Record<string, unknown>));
    return [...mesh.faces.values()];
}

/**
 * A turn past the half turn made at once: where each point ends is where
 * the face last passed it (decision 2027-01-02). The part beside the hinge
 * (radius r₁ round the axis) sweeps the whole turn θ, rising; the part
 * past the line (r₂) sinks. Past the half turn the part past the line
 * comes up through what the first half raised, so the last pass there is
 * its own; the part beside the hinge comes down into what the first half
 * cut, and the last pass there is its own. So: the solid, with what the
 * part beside the hinge sweeps added, less what the part past the line
 * sweeps from θ − π to θ, less what it swept before θ − π that the part
 * beside the hinge did not sweep again after π (nothing where r₁ ≥ r₂).
 * No step leaves the solid touching itself where a wedge meets it, as the
 * half turn does where r₁ = r₂ (its raised half cylinder on the rim of
 * the cut one).
 */
function turnPastHalf(
    mesh: HalfEdgeMesh, face: Face, axisEnds: AxisEnds, axis: Axis, sweep: number, segments: number, n: Vector3, tol: number, drill: ExactCarver,
): void {
    const dir = axis.direction.clone().normalize();
    const copy = mesh.clone();
    const twin = copy.faces.get(face.id)!;
    const hinge = hingeEdge(copy, twin, axis.origin, dir, tol)!;
    const t = new Vector3().crossVectors(n, dir).normalize().multiplyScalar(hingeSide(hinge, n, dir));
    const { rising, sinking } = cutAlongHinge(copy, twin, axis, t, tol);
    // The sense `from` turns in: the sense the sweep lifts the part beside the hinge in.
    const lifts = new Vector3().crossVectors(dir, t).dot(n) > 0 ? 1 : -1;
    const wedge = (f: Face, from: number, by: number) => partWedge(copy, f, axisEnds, axis, by, segments, drill, lifts * from);
    const rest = sweep - Math.PI;
    const step = (why: ReturnType<ExactCarver['carveCutterExactly']>, what: string) => {
        if (why) throw new HingeTurnRejection(/* internal */ `${what}: ${why.detail}`);
    };
    const late = rising.map((f) => wedge(f, Math.PI, rest));
    for (const f of rising) step(drill.fuseSolidExactly(mesh, wedge(f, 0, Math.PI)), /* internal */ 'the first half of the rising wedge could not be joined');
    for (const w of late) step(drill.fuseSolidExactly(mesh, w.clone()), /* internal */ 'the rest of the rising wedge could not be joined');
    for (const f of sinking) step(drill.carveCutterExactly(mesh, wedge(f, rest, Math.PI)), /* internal */ 'the last half of the sinking wedge could not be cut');
    for (const f of sinking) {
        const early = wedge(f, 0, rest);
        let gone = false;
        for (const w of late) {
            const why = drill.carveCutterExactly(early, w.clone());
            if (why?.emptied) { gone = true; break; }
            step(why, /* internal */ 'what the rising part sweeps again could not be taken from the sinking wedge');
        }
        if (!gone) step(drill.carveCutterExactly(mesh, early), /* internal */ 'the first part of the sinking wedge could not be cut');
    }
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
    n: Vector3, tol: number, crosses: boolean, inward: boolean, carver?: () => CarverOrLoading,
): Face[] {
    const dir = axis.direction.clone().normalize();
    const hinge = hingeEdge(mesh, face, axis.origin, dir, tol)!;
    const t = new Vector3().crossVectors(n, dir).normalize().multiplyScalar(hingeSide(hinge, n, dir));
    const solid = closedShell(mesh, face);
    const loaded = carver?.() ?? null;
    const drill = loaded === 'loading' ? null : loaded;
    const sides = crosses ? cutAlongHinge(mesh, face, axis, t, tol) : { rising: [face], sinking: [] };
    // Turned inward, the part beside the hinge sinks and any past the line rises.
    const parts = inward ? { rising: sides.sinking, sinking: sides.rising } : sides;
    const once = (f: Face) => lineStretches(mesh, f, axis, tol) <= 1;
    // The wedges built on their own are read before anything moves.
    type Own = { id: string; wedge: HalfEdgeMesh; inward: boolean };
    const own: Own[] = [
        ...parts.rising.filter((f) => !once(f) || (solid && (crosses || sweep > Math.PI))).map((f) => ({ id: f.id, wedge: partWedge(mesh, f, axisEnds, axis, sweep, segments, drill), inward: false })),
        ...parts.sinking.filter((f) => solid || !once(f)).map((f) => ({ id: f.id, wedge: partWedge(mesh, f, axisEnds, axis, sweep, segments, drill), inward: true })),
    ];
    // A part turned into the solid that comes out of it through another of
    // its faces cuts through: what its wedge sweeps is removed, as a push
    // past a back removes what it sweeps (decision 2026-12-24).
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
