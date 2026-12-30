/**
 * The face of a swept edge, put on its outline directly.
 *
 * A sweep draws the edge's two posts and its moved copy, and then knows
 * the face's outline: edge, post, copy, post. Face detection has to find
 * an outline first. Beside a curved edge it can find another one (the
 * chord between the same two corners, or a second arc there) and lay the
 * face on that; near other lines it can turn the outline down, which it
 * cannot tell from the outline of several regions.
 */
import { Vector3 } from '../math/linear';
import type { Box3 } from '../math/CurveSurfaceSolve';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { verticesAt } from './CoincidentVertices';
import { facesNear } from './CommitImprintFaceGrid';
import { activeWeldTolerance } from './Cutter';
import { newEntityId } from './EntityId';
import { vertexTouchesFace } from './FaceRegion';
import { densifiedLoop, vectorArea2 } from './FaceRegionLoop';
import { makeQuadRuledSurface } from './FaceSurface';
import { newFace } from './KernelJournal';
import { loopThreadsIntoOtherFaces, takeLoop } from './LoopThreading';
import { railPairToKeep } from './RailPairOfFace';
import { edgeStoresRadialRing, radialEdgeOpsOrNull, requireRadialEdgeOps } from './RadialRingCore';
import { moveWireOrigin, sheetOnLoop, takesSheet } from './SheetOnSharedEdge';
import { isDetachedWire } from './VertexRing';
import { faceOnWireHalfEdges } from './WireLoopFace';
import { bringPostsTogether } from './WiresTogether';

/**
 * The edges of a post, running up from the foot to the top: one, or the
 * pieces lines ending on it made of it.
 * @internal
 */
export type Post = readonly HalfEdge[];

/** Where a post ends. */
const top = (post: Post): Vertex => post[post.length - 1].vertex;
/** A post run down. */
const down = (post: Post): HalfEdge[] => post.map((h) => h.twin!).reverse();

/** Whether `w` is `v`, or another corner at the same point (two sheets there have a vertex each). */
const meets = (mesh: HalfEdgeMesh, v: Vertex, w: Vertex): boolean => v === w || verticesAt(mesh, v.position, v).includes(w);

/** Whether the posts stand at the ends of `edge`. */
function postsLeave(mesh: HalfEdgeMesh, edge: HalfEdge, atStart: Post, atEnd: Post): boolean {
    return meets(mesh, edge.twin!.vertex, atStart[0].twin!.vertex) && meets(mesh, edge.vertex, atEnd[0].twin!.vertex);
}

/** The outline `edge` sweeps, each way round: the edge, a post up, the copy back, a post down. `null` when the four do not close. */
function outlines(mesh: HalfEdgeMesh, edge: HalfEdge, atStart: Post, atEnd: Post, copy: HalfEdge): [HalfEdge[], HalfEdge[]] | null {
    if (!edge.twin || !copy.twin) return null;
    const over = meets(mesh, copy.vertex, top(atStart)) ? copy : copy.twin;
    if (!meets(mesh, over.vertex, top(atStart)) || !meets(mesh, over.twin!.vertex, top(atEnd))) return null;
    if (!postsLeave(mesh, edge, atStart, atEnd)) return null;
    return [[edge, ...atEnd, over, ...down(atStart)], [edge.twin, ...atStart, over.twin!, ...down(atEnd)]];
}

/**
 * Give `face`, on an outline {@link outlines} gives, the ruled surface
 * between the edge and its copy: read off the two while they are half of
 * four sides, and by value where a post is in several pieces, as when one
 * of the sides is split.
 */
function ruleBetween(face: Face, loop: readonly HalfEdge[]): void {
    const over = loop.findIndex((h, i) => i > 0 && h.curve.type !== 'line');
    face.surface = makeQuadRuledSurface([loop[0], loop[1], loop[over], loop[(over + 1) % loop.length]]);
    if (loop.length === 4) return;
    const kept = railPairToKeep(face, loop);
    face.surface = kept ? { kind: 'trimmed-rail', ...kept } : { kind: 'planar' };
}

/** Whether threading runs `loop` in order: at each corner the next edge is the next threaded one in the arriving edge's ring. */
function followsRing(loop: readonly HalfEdge[]): boolean {
    const ours = new Set(loop.flatMap((h) => [h, h.twin!]));
    return loop.every((h, i) => {
        let next = h.twin!.rotationNext!;
        while (!ours.has(next) && isDetachedWire(next)) next = next.rotationNext!;
        return next === loop[(i + 1) % loop.length];
    });
}

/**
 * Put the ruled face of the swept curve `edge` on its outline, and return
 * it: `atStart` and `atEnd` are the posts leaving its start and end, `copy`
 * the edge between their tops. Each is a loose line, or an edge of a face
 * that was there. Where another face's
 * corner lies between the edge and a post, the face stands on corners of
 * its own there, as a flat sheet does. `null` when it cannot be made.
 * @internal
 */
export function faceOnSweptCurve(mesh: HalfEdgeMesh, edge: HalfEdge, atStart: Post, atEnd: Post, copy: HalfEdge): Face | null {
    const both = outlines(mesh, edge, atStart, atEnd, copy);
    if (!both || edge.curve.type === 'line' || copy.curve.type === 'line' || ![...atStart, ...atEnd].every((h) => h.curve.type === 'line')) return null;
    const bound = mesh.loopWalkBound();
    const oneCorner = both[0].every((h, i) => h.vertex === both[0][(i + 1) % both[0].length].twin!.vertex);
    if (oneCorner) bringPostsTogether(edge, atStart[0], atEnd[0], bound);
    const loop = oneCorner && both.find((l) => l.every((h) => h.face === null) && followsRing(l) && !loopThreadsIntoOtherFaces(l, bound));
    if (!loop) {
        // (Wound along the free sides of the faces it meets, as they are along each other's.)
        const free = both.map((l) => l.filter((h) => h.face === null).length);
        return onOwnCorners(mesh, both[free[1] > free[0] ? 1 : 0]);
    }
    const face: Face = newFace({ id: newEntityId(), outerLoop: loop[0], innerLoops: [], surface: { kind: 'planar' } });
    mesh.faces.set(face.id, face);
    takeLoop(mesh, loop, face);
    ruleBetween(face, loop);
    // (A side can be shared by several swept faces: the new one joins them.)
    for (const h of loop) if (edgeStoresRadialRing(h)) requireRadialEdgeOps('faceOnSweptCurve').resortAndPair(mesh, h);
    mesh.indexFace(face);
    return face;
}

/**
 * Put the face on `loop` with a vertex of its own at each corner another
 * face stands at. The loose lines of the loop move onto those corners; an
 * edge that bounds a face already is drawn again between them, and joined
 * onto the one that was there as one more use of it. `null`, changing
 * nothing, when joining is needed and not loaded.
 */
function onOwnCorners(mesh: HalfEdgeMesh, loop: readonly HalfEdge[]): Face | null {
    const ops = radialEdgeOpsOrNull();
    const n = loop.length;
    const loose = loop.map(isDetachedWire);
    if (!ops && !loose.every(Boolean)) return null;
    const corners = loop.map((h, i) => {
        const [v, into] = [h.twin!.vertex, loop[(i + n - 1) % n].vertex];
        // (Where only loose lines meet there is nothing to stand apart from.)
        if (v === into && loose[i] && loose[(i + n - 1) % n] && !vertexTouchesFace(mesh, v)) return v;
        const corner = mesh.addVertex(v.position.clone());
        const tol = Math.max(v.tol ?? 0, into.tol ?? 0);
        if (tol > 0) corner.tol = tol;
        return corner;
    });
    const own = loop.map((h, i) => {
        const [from, to] = [corners[i], corners[(i + 1) % n]];
        if (!loose[i]) return h.curve.type === 'line' ? mesh.makeFaceEdge(from, to, true) : mesh.makeArcEdge(from, to, h.curve, true);
        if (h.twin!.vertex !== from) moveWireOrigin(mesh, h, from);
        if (h.vertex !== to) moveWireOrigin(mesh, h.twin!, to);
        return h;
    });
    const face = faceOnWireHalfEdges(mesh, own, 'faceOnSweptCurve');
    ruleBetween(face, own);
    loop.forEach((h, i) => {
        if (loose[i]) return;
        try {
            ops!.addEdgeUse(mesh, h, own[i].face ? own[i] : own[i].twin!, true);
        } catch (err) {
            if (!(err instanceof ops!.EdgeUseRejection)) throw err;
        }
    });
    return face;
}

/**
 * The flat face of the swept straight `edge`, as {@link faceOnSweptCurve}
 * takes it: a sheet on corners of its own, joined along the edge. `copy`
 * is the moved edge from the top of `atStart` to the top of `atEnd`, in
 * the pieces a line crossing it made.
 * @internal
 */
export function sheetOnSweptLine(mesh: HalfEdgeMesh, edge: HalfEdge, atStart: Post, atEnd: Post, copy: readonly HalfEdge[]): Face | null {
    const over: HalfEdge[] = [];
    for (let at = top(atEnd); !meets(mesh, at, top(atStart));) {
        const on = copy.flatMap((h) => [h, h.twin!]).find((h) => meets(mesh, at, h.twin!.vertex) && !over.includes(h) && !over.includes(h.twin!));
        if (!on) return null;
        over.push(on);
        at = on.vertex;
    }
    const loop = [edge, ...atEnd, ...over, ...down(atStart)];
    if (!postsLeave(mesh, edge, atStart, atEnd) || !takesSheet(mesh, loop)) return null;
    return sheetOnLoop(mesh, loop, { oneFaced: true })?.face ?? null;
}

/** The part of the closed polyline `points` on the side of the line through `p` that `inward` points to (Sutherland–Hodgman clipping). */
function clipped(points: readonly Vector3[], p: Vector3, inward: Vector3): Vector3[] {
    const out: Vector3[] = [];
    points.forEach((q, i) => {
        const next = points[(i + 1) % points.length];
        const [d, e] = [q.clone().sub(p).dot(inward), next.clone().sub(p).dot(inward)];
        if (d >= 0) out.push(q);
        if ((d > 0 && e < 0) || (d < 0 && e > 0)) out.push(q.clone().lerp(next, d / (d - e)));
    });
    return out;
}

/**
 * How much of the flat quad a straight edge from `a` to `b` sweeps under
 * `delta` has faces on it: all of it (a line across it can divide it into
 * several, and a face can run on past it), part of it, or none.
 * @internal
 */
export function sweptQuadFilled(mesh: HalfEdgeMesh, a: Vector3, b: Vector3, delta: Vector3): 'all' | 'part' | 'none' {
    const tol = activeWeldTolerance();
    const along = b.clone().sub(a);
    const normal = along.clone().cross(delta);
    const area = normal.length();
    const slack = 2 * tol * (along.length() + delta.length());
    if (area <= slack) return 'none';
    normal.divideScalar(area);
    const far = b.clone().add(delta);
    const corners = [a, b, a.clone().add(delta), far];
    const bound = (of: (...of: number[]) => number): Box3['lo'] => [of(...corners.map((c) => c.x)), of(...corners.map((c) => c.y)), of(...corners.map((c) => c.z))];
    const across = normal.clone().cross(along);
    const beside = delta.clone().cross(normal);
    const within = (loop: readonly Vector3[]): number => {
        const kept = clipped(clipped(clipped(clipped(loop, a, across), a, beside), far, across.clone().negate()), far, beside.clone().negate());
        return vectorArea2(kept).length() / 2;
    };
    let filled = 0;
    for (const f of facesNear(mesh, { lo: bound(Math.min), hi: bound(Math.max) }) ?? mesh.faces.values()) {
        const outline = densifiedLoop(mesh, mesh.getFaceHalfEdges(f, 'outer'));
        if (!outline.every((p) => Math.abs(p.clone().sub(a).dot(normal)) <= tol)) continue;
        filled += within(outline);
        for (let i = 0; i < f.innerLoops.length; i++) filled -= within(densifiedLoop(mesh, mesh.getFaceHalfEdges(f, i)));
    }
    if (filled <= slack) return 'none';
    return filled >= area - slack ? 'all' : 'part';
}
