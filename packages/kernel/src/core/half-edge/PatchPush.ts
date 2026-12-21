/**
 * Push of one piece of a sphere or torus.
 *
 * The piece moves along its own normals by the distance: it becomes the
 * same piece of the offset sphere or torus (`tubeSurfaceAt`), and its
 * edges the offset circles. Its neighbors do not move, so a side wall
 * joins each edge to its copy, as a push of a flat face does. Every point
 * of a circle on a sphere or torus moves along a normal that meets the
 * axis (a meridian's normals meet at its center, a parallel's at one
 * point of the axis), so each wall is a piece of a plane (a meridian, or
 * a parallel in a plane square to the axis: a ring sector) or of a cone
 * between two coaxial circles (`ruled`, rails the circle and its copy).
 *
 * Refusals are thrown before anything changes.
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { isArc } from './EdgeCurve';
import { makeQuadRuledSurface } from './FaceSurface';
import { arcFromThreePoints, pointOnArc } from '../math/ArcMath';
import { faceFrame, frameNormalAt, patchFacesLoop, reversePatchU, tubeSurfaceAt, type FaceFrame } from './PlaneResolveFrames';
import { setEdgeCurve } from './RadialRingCore';
import { FreeformShiftRejection, isShiftableFreeform, shiftFreeformFace } from './FreeformShift';
import { TOLERANCES } from '../math/KernelTolerances';
import { pointOnRationalBezierBicubic } from '../math/RationalBezierSurfaceMath';
// Registers the face builders `HalfEdgeMesh`'s facade calls (`CurvedSurfaceBuildersCore.ts`).
import './CurvedSurfaceBuilders';
import { say, sentences, type Said } from '../messages/say';

/**
 * A refused push: why, as a catalog sentence.
 * @internal
 */
export class PatchPushRejection extends Error {
    /** The sentence, to render again or pass on. */
    readonly said: Said;
    constructor(said: Said) {
        super(sentences(said));
        this.said = said;
        this.name = 'PatchPushRejection';
    }
}

/** A wall whose direction is within this (a cosine) of the neighbor's tangent plane lies in it. */
const IN_SURFACE = TOLERANCES.tangentParallelism;

/** Points within this of one plane (relative to the face's size) make a flat wall. */
const FLAT = TOLERANCES.revolvedHollowRel;

type TubeFrame = Extract<FaceFrame, { kind: 'tube' }>;

/**
 * The frame of `face` when it is one piece of a sphere or torus that can
 * be pushed on its own; `null` otherwise.
 * @internal
 */
export function pushablePatchFrame(mesh: HalfEdgeMesh, face: Face): TubeFrame | null {
    if (face.surface.kind !== 'rational-bezier-bicubic-patch') return null;
    if (mesh.getFaceHalfEdges(face, 'all').length !== mesh.getFaceHalfEdges(face, 'outer').length) return null;
    const frame = faceFrame(mesh, face);
    return frame?.kind === 'tube' ? frame : null;
}

/**
 * How far `face` can be pushed inward (a negative distance) before the
 * piece reaches its center line: the tube's radius. `+∞` outward.
 * @internal
 */
export function patchPushLimit(frame: TubeFrame): number {
    return frame.radius;
}

/**
 * Push `face` (a piece of a sphere or torus) by `distance` along its
 * outward normals, with a side wall along each edge. Returns the moved
 * face and the walls. With `by`, a freeform face is shifted by it instead
 * (`shiftFreeformFace`, decision: rigid, shape unchanged).
 * @throws {PatchPushRejection} when the face is no such piece, the
 *   distance would turn it inside out, or a wall would lie across the
 *   face beside it; the mesh is then untouched.
 * @internal
 */
export function pushPatch(mesh: HalfEdgeMesh, face: Face, distance: number, by?: Vector3): { face: Face; walls: readonly Face[] } {
    if (!(Math.abs(distance) > 0)) throw new PatchPushRejection(say('curved-push.zero-distance'));
    if (by) return shiftOrRefuse(mesh, face, by);
    const frame = pushablePatchFrame(mesh, face);
    if (!frame) throw new PatchPushRejection(say('curved-push.not-sphere-or-torus'));
    const { toFront, toBack } = patchPushRange(mesh, face, frame);
    if (distance <= -frame.radius * (1 - TOLERANCES.revolvedHollowRel)) throw new PatchPushRejection(say('curved-push.past-center'));
    const axis = axisReach(frame);
    if (distance < 0 ? -distance > axis.toBack : distance > axis.toFront) {
        throw new PatchPushRejection(say('curved-push.across-axis'));
    }
    if (distance < 0 ? -distance > toBack : distance > toFront) {
        throw new PatchPushRejection(say('curved-push.wall-across'));
    }
    const live = beginPatchPush(mesh, face, distance);
    live.set(distance);
    return { face: live.face, walls: live.walls };
}

/** {@link shiftFreeformFace}, its refusal a {@link PatchPushRejection}. */
function shiftOrRefuse(mesh: HalfEdgeMesh, face: Face, by: Vector3): { face: Face; walls: readonly Face[] } {
    try {
        return shiftFreeformFace(mesh, face, by);
    } catch (err) {
        throw err instanceof FreeformShiftRejection ? new PatchPushRejection(err.said) : err;
    }
}

/**
 * How far `face` can be pushed out (`toFront`) and in (`toBack`): in, short
 * of its center line; either way, 0 where a wall would lie across the face
 * beside it.
 * @internal
 */
export function patchPushRange(mesh: HalfEdgeMesh, face: Face, frame: TubeFrame): { toFront: number; toBack: number } {
    const loop = mesh.getFaceHalfEdges(face, 'outer');
    let toFront = Infinity;
    let toBack = frame.radius * (1 - TOLERANCES.tangentParallelism);
    for (let i = 0; i < loop.length; i++) {
        const h = loop[i];
        const origin = loop[(i + loop.length - 1) % loop.length].vertex;
        if (wallRunsIntoNeighbor(mesh, frame, h, origin, 1)) toFront = 0;
        if (wallRunsIntoNeighbor(mesh, frame, h, origin, -1)) toBack = 0;
    }
    const axis = axisReach(frame);
    return { toFront: Math.min(toFront, axis.toFront), toBack: Math.min(toBack, axis.toBack) };
}

/** Samples per side of the patch for {@link axisReach}. */
const AXIS_SAMPLES = 17;

/**
 * How far a piece of a torus can be pushed out and in before a point of
 * it reaches the torus's axis. Each point moves along its normal; one
 * whose normal leans toward the axis meets it (the inside of a ring
 * pushed out by more than the ring's radius less the tube's), and past
 * it the piece and its side walls fold through themselves (a fuzz run,
 * 2026-11-24). Read on samples of the patch, its edges included,
 * and backed off as the push's other limits are. `+∞` for a sphere.
 */
function axisReach(frame: TubeFrame): { toFront: number; toBack: number } {
    let toFront = Infinity;
    let toBack = Infinity;
    if (!(frame.ring > 0)) return { toFront, toBack };
    const patch = { type: 'rational-bezier-bicubic' as const, controls: frame.surface.controls, weights: frame.surface.weights };
    for (let i = 0; i < AXIS_SAMPLES; i++) {
        for (let j = 0; j < AXIS_SAMPLES; j++) {
            const p = pointOnRationalBezierBicubic(patch, i / (AXIS_SAMPLES - 1), j / (AXIS_SAMPLES - 1));
            const n = frameNormalAt(frame, p);
            const out = p.clone().sub(frame.center);
            out.addScaledVector(frame.axis, -out.dot(frame.axis));
            const from = out.length();
            if (!n || !(from > 0)) continue;
            // The point's distance from the axis, along its own side of it, at a push of d: from + d · lean.
            const lean = n.dot(out) / from;
            if (lean < 0) toFront = Math.min(toFront, from / -lean);
            else if (lean > 0) toBack = Math.min(toBack, from / lean);
        }
    }
    const keep = 1 - TOLERANCES.tangentParallelism;
    return { toFront: toFront * keep, toBack: toBack * keep };
}

/**
 * A push under way: its topology built, its distance set by
 * {@link PatchPushLive.set}.
 * @internal
 */
export interface PatchPushLive {
    /** The moved face. */
    readonly face: Face;
    /** The side walls. */
    readonly walls: readonly Face[];
    /** The moved face's corners, in the source loop's order. */
    readonly corners: readonly Vertex[];
    /** Put the moved face, its edges and its walls at `distance`. */
    set(distance: number): void;
}

/**
 * Build the topology of a push of `face` (the moved copy and a wall per
 * edge), its copy first placed `seed` along the loop's normal. The live
 * drag then sets the distance as it goes; a commit sets it once.
 * @throws {PatchPushRejection} when the face is no sphere or torus piece
 *   or an edge is not a circle; the mesh is then untouched.
 * @internal
 */
export function beginPatchPush(mesh: HalfEdgeMesh, face: Face, seed: number): PatchPushLive {
    const frame = pushablePatchFrame(mesh, face);
    if (!frame) throw new PatchPushRejection(say('curved-push.not-sphere-or-torus'));
    const loop = mesh.getFaceHalfEdges(face, 'outer');
    for (const h of loop) {
        if (h.curve.type !== 'line' && !isArc(h.curve)) throw new PatchPushRejection(say('curved-push.edge-not-circle'));
    }
    // What the copy is made from, read before the topology changes: each
    // corner with its normal, and each edge's circle.
    const normals = loop.map((h) => {
        const n = frameNormalAt(frame, h.vertex.position);
        if (!n) throw new PatchPushRejection(say('curved-push.corner-no-normal'));
        return { at: h.vertex.position.clone(), n };
    });
    const circles = loop.map((h) => (isArc(h.curve) ? h.curve : null));
    const moved = (p: Vector3, d: number): Vector3 => p.clone().addScaledVector(frameNormalAt(frame, p)!, d);

    // `extrudeFace` builds the topology, the copy straight along the
    // loop's normal; `set` then puts the corners on their normals. It
    // takes no patch as a source, so the face is read as its loop
    // meanwhile, and given its offset net by `set`.
    const made: { topFace?: Face } = {};
    face.surface = { kind: 'planar' };
    const tops = mesh.extrudeFace(face, seed, made);
    const top = made.topFace ?? face;
    // `extrudeFace` hands back the copies in the loop's own order.
    if (tops.length !== loop.length) throw new Error('beginPatchPush: the copy has another number of corners');
    const edges = loop.map((_, i) => {
        const a = tops[(i + loop.length - 1) % loop.length];
        const b = tops[i];
        const e = mesh.getFaceHalfEdges(top, 'outer').find((x) => (x.vertex === b && x.twin?.vertex === a) || (x.vertex === a && x.twin?.vertex === b));
        if (!e) throw new Error('beginPatchPush: an edge of the copy is missing');
        return e;
    });
    const walls: Face[] = [];
    for (const h of mesh.getFaceHalfEdges(top, 'outer')) {
        const wall = h.twin?.face;
        if (wall && wall !== top) walls.push(wall);
    }

    const set = (d: number): void => {
        normals.forEach(({ at, n }, i) => tops[i].position.copy(at).addScaledVector(n, d));
        // The copy's edges are the offset circles.
        circles.forEach((c, i) => {
            if (c) setEdgeCurve(edges[i], arcFromThreePoints(moved(pointOnArc(c, 0), d), moved(pointOnArc(c, 0.5), d), moved(pointOnArc(c, 1), d)));
        });
        const net = tubeSurfaceAt(frame, d, false);
        top.surface = patchFacesLoop(mesh, top, net) ? net : reversePatchU(net);
        // The walls: flat where the edge and its copy share a plane, else
        // the cone between them.
        for (const wall of walls) {
            const hes = mesh.getFaceHalfEdges(wall, 'outer');
            wall.surface = isFlat(hes) || hes.length !== 4 ? { kind: 'planar' } : makeQuadRuledSurface(hes);
        }
    };
    // Placed at `seed` now, so the copy is never left the `planar` loop it
    // was read as (a live drag may validate before its first `set`).
    set(seed);
    return { face: top, walls, corners: tops, set };
}

/** Whether the edges (their circles sampled) lie in one plane. */
function isFlat(hes: HalfEdge[]): boolean {
    const pts: Vector3[] = [];
    for (const h of hes) {
        pts.push(h.vertex.position);
        if (isArc(h.curve)) pts.push(pointOnArc(h.curve, 0.25), pointOnArc(h.curve, 0.5), pointOnArc(h.curve, 0.75));
    }
    const n = new Vector3();
    const c = new Vector3();
    for (let i = 0; i < pts.length; i++) {
        const a = pts[i];
        const b = pts[(i + 1) % pts.length];
        n.x += (a.y - b.y) * (a.z + b.z);
        n.y += (a.z - b.z) * (a.x + b.x);
        n.z += (a.x - b.x) * (a.y + b.y);
        c.add(a);
    }
    if (!(n.lengthSq() > 0)) return true;
    n.normalize();
    c.divideScalar(pts.length);
    let size = 0;
    for (const p of pts) size = Math.max(size, p.distanceTo(c));
    return pts.every((p) => Math.abs(p.clone().sub(c).dot(n)) <= FLAT * Math.max(1, size));
}

/**
 * Whether the wall along `h` would lie in the surface of the face beside
 * it and run into that face (a dome's quarter pushed in, its wall along
 * the rim lying across the base). Read at the edge's midpoint; a
 * neighbor with no plane, cone, sphere or torus frame is not checked.
 */
function wallRunsIntoNeighbor(mesh: HalfEdgeMesh, frame: TubeFrame, h: HalfEdge, origin: Vertex, distance: number): boolean {
    const beside = h.twin?.face;
    if (!beside) return false;
    const other = faceFrame(mesh, beside);
    if (!other) return false;
    let mid: Vector3;
    let along: Vector3;
    if (isArc(h.curve)) {
        const c = h.curve;
        mid = pointOnArc(c, 0.5);
        along = pointOnArc(c, 0.51).sub(pointOnArc(c, 0.49));
        if (pointOnArc(c, 1).distanceTo(h.vertex.position) > pointOnArc(c, 0).distanceTo(h.vertex.position)) along.negate();
    } else {
        mid = origin.position.clone().add(h.vertex.position).multiplyScalar(0.5);
        along = h.vertex.position.clone().sub(origin.position);
    }
    const n = frameNormalAt(frame, mid);
    const m = frameNormalAt(other, mid);
    if (!n || !m || !(along.lengthSq() > 0)) return false;
    const wall = n.multiplyScalar(Math.sign(distance));
    if (Math.abs(m.dot(wall)) > IN_SURFACE) return false;
    // The neighbor's loop walks the edge the other way; its inside is to
    // the left of that walk, seen from its front.
    const inside = m.clone().cross(along.negate());
    return inside.dot(wall) > 0;
}

/**
 * Why `face` cannot be pushed or pulled by the grow route or a shift, or
 * `null`: a loose freeform face (a sheet: its shift would be no solid).
 * On a solid a freeform face is shifted out ({@link pushPatch} with `by`)
 * and carved under pushed in. An edge that holds its
 * surfaces by value (an intersection chart, a trim rim: `isCarriedCurve`)
 * is carried, translated with its surfaces (`PatchIntersectionCarry`).
 * @internal
 */
export function raiseRefusal(face: Face, sketch: boolean): string | null {
    if (sketch && isShiftableFreeform(face)) {
        return 'A loose freeform curved face cannot be pushed or pulled. Give it a solid behind it first.';
    }
    return null;
}
