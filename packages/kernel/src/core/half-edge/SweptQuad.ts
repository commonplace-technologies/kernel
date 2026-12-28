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
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { verticesAt } from './CoincidentVertices';
import { newEntityId } from './EntityId';
import { vertexTouchesFace } from './FaceRegion';
import { makeQuadRuledSurface } from './FaceSurface';
import { newFace } from './KernelJournal';
import { loopThreadsIntoOtherFaces, takeLoop } from './LoopThreading';
import { edgeStoresRadialRing, radialEdgeOpsOrNull, requireRadialEdgeOps } from './RadialRingCore';
import { moveWireOrigin, sheetOnLoop, takesSheet } from './SheetOnSharedEdge';
import { isDetachedWire } from './VertexRing';
import { faceOnWireHalfEdges } from './WireLoopFace';
import { bringPostsTogether } from './WiresTogether';

/** Whether the posts stand at the ends of `edge`, or at another corner at the same point (two sheets there have a vertex each). */
function postsLeave(mesh: HalfEdgeMesh, edge: HalfEdge, atStart: HalfEdge, atEnd: HalfEdge): boolean {
    const at = (v: Vertex, post: HalfEdge): boolean => verticesAt(mesh, v.position, v).includes(post.twin!.vertex);
    return at(edge.twin!.vertex, atStart) && at(edge.vertex, atEnd);
}

/** The outline `edge` sweeps, each way round: the edge, a post up, the copy back, a post down. `null` when the four do not close. */
function outlines(mesh: HalfEdgeMesh, edge: HalfEdge, atStart: HalfEdge, atEnd: HalfEdge, copy: HalfEdge): [HalfEdge[], HalfEdge[]] | null {
    if (!edge.twin || !copy.twin) return null;
    const over = copy.vertex === atStart.vertex ? copy : copy.twin;
    if (over.vertex !== atStart.vertex || over.twin!.vertex !== atEnd.vertex) return null;
    if (!postsLeave(mesh, edge, atStart, atEnd)) return null;
    return [[edge, atEnd, over, atStart.twin!], [edge.twin, atStart, over.twin!, atEnd.twin!]];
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
export function faceOnSweptCurve(mesh: HalfEdgeMesh, edge: HalfEdge, atStart: HalfEdge, atEnd: HalfEdge, copy: HalfEdge): Face | null {
    const both = outlines(mesh, edge, atStart, atEnd, copy);
    if (!both || !both.every((loop) => mesh.canBeRuledQuad(loop))) return null;
    const bound = mesh.loopWalkBound();
    const oneFoot = atStart.twin!.vertex === edge.twin!.vertex && atEnd.twin!.vertex === edge.vertex;
    if (oneFoot) bringPostsTogether(edge, atStart, atEnd, bound);
    const loop = oneFoot && both.find((l) => l.every((h) => h.face === null) && followsRing(l) && !loopThreadsIntoOtherFaces(l, bound));
    if (!loop) {
        // (Wound along the free sides of the faces it meets, as they are along each other's.)
        const free = both.map((l) => l.filter((h) => h.face === null).length);
        return onOwnCorners(mesh, both[free[1] > free[0] ? 1 : 0]);
    }
    const face: Face = newFace({ id: newEntityId(), outerLoop: loop[0], innerLoops: [], surface: makeQuadRuledSurface(loop) });
    mesh.faces.set(face.id, face);
    takeLoop(mesh, loop, face);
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
export function sheetOnSweptLine(mesh: HalfEdgeMesh, edge: HalfEdge, atStart: HalfEdge, atEnd: HalfEdge, copy: readonly HalfEdge[]): Face | null {
    const over: HalfEdge[] = [];
    for (let at = atEnd.vertex; at !== atStart.vertex;) {
        const on = copy.flatMap((h) => [h, h.twin!]).find((h) => h.twin!.vertex === at && !over.includes(h) && !over.includes(h.twin!));
        if (!on) return null;
        over.push(on);
        at = on.vertex;
    }
    const loop = [edge, atEnd, ...over, atStart.twin!];
    if (!postsLeave(mesh, edge, atStart, atEnd) || !takesSheet(mesh, loop)) return null;
    return sheetOnLoop(mesh, loop, { oneFaced: true })?.face ?? null;
}
