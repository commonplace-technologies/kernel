/**
 * ADR-080 Phase 3, W19a — a face put on a closed loop of free wires
 * directly, with no face detection.
 *
 * The builders (`addCuboidShell`, `addPolygonPrismShell`,
 * `addCurvedPolygonPrismShell`, the rectangle tool) draw a loop
 * of fresh edges and need the face it bounds. They used to close the loop
 * with `makeFaceEdge` and read the face `detectFace` made on the closing
 * edge; Phase 3 retires that cascade, so they lay the loop as wires
 * (`skipFaceDetection`) and mint the face here, the way `makeCircleEdge`
 * and the grid-kind builders construct theirs.
 *
 * The face is what `detectFace` made on such a loop: on the side the
 * corners run (`corners[0] → corners[1] → … → corners[0]`), a ruled quad
 * when the loop has four edges and `canBeRuledQuad` admits it, planar
 * otherwise, with no hole routing, its loop starting on the closing edge
 * (the last corner to the first). A loop of straight edges with no area
 * (`detectFace`'s floor, `degenerateLoopAreaFloorSq`) gets no face: the
 * call throws.
 * @internal
 */
import { newEntityId } from './EntityId';
import { Vector3 } from '../math/linear';
import { degenerateLoopAreaFloorSq, DETECT_FACE_AREA_CALIBRATION, type DegenerateAreaCalibration } from './DegenerateLoopFloor';
import { densifiedLoop, vectorArea2 } from './FaceRegionLoop';
import { makeQuadRuledSurface } from './FaceSurface';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { collectVertexRing, isDetachedWire, threadVertexFromRing, writeFanOrder } from './VertexRing';
import { ccwAngleAbout, isFanCoplanar, outgoingEdgeDirection } from './FanGeometry';
import { newFace } from './KernelJournal';

/**
 * Put a face on the loop of wires through `corners`, in order, and return
 * it. Every consecutive pair (the last back to the first) must be joined
 * by a wire: an edge with no face on either side. Throws when one is not,
 * or when a loop of straight edges encloses no area. `area` is the floor
 * that is judged by: a prism built on a face that already stands in a model
 * passes its own, the lower one its base was judged by.
 * @internal
 */
export function faceOnWireLoop(mesh: HalfEdgeMesh, corners: readonly Vertex[], site: string, area: DegenerateAreaCalibration = DETECT_FACE_AREA_CALIBRATION): Face {
    if (corners.length < 2) throw new Error(`${site}: a face needs a loop of at least two corners`);
    const loop: HalfEdge[] = [];
    for (let i = 0; i < corners.length; i++) {
        const h = mesh.findHalfEdge(corners[i], corners[(i + 1) % corners.length]);
        if (!h || !h.twin) throw new Error(`${site}: corners ${i} and ${(i + 1) % corners.length} are not joined by an edge`);
        loop.push(h);
    }
    return faceOnWireHalfEdges(mesh, loop, site, area);
}

/**
 * Whether {@link faceOnWireHalfEdges} would refuse `loop` (its half-edges
 * in order) as enclosing no area: a loop of straight edges whose Newell
 * area is under the degenerate-loop floor. A caller that refuses with a
 * typed reason asks first.
 * @internal
 */
export function wireLoopEnclosesNoArea(loop: readonly HalfEdge[], area: DegenerateAreaCalibration = DETECT_FACE_AREA_CALIBRATION): boolean {
    if (!loop.every((h) => h.curve.type === 'line')) return false;
    const points = loop.map((h) => h.twin!.vertex.position);
    const newell = new Vector3();
    for (let i = 0; i < points.length; i++) {
        const a = points[i];
        const b = points[(i + 1) % points.length];
        newell.x += (a.y - b.y) * (a.z + b.z);
        newell.y += (a.z - b.z) * (a.x + b.x);
        newell.z += (a.x - b.x) * (a.y + b.y);
    }
    return newell.lengthSq() < degenerateLoopAreaFloorSq(points, area);
}

/**
 * {@link faceOnWireLoop} given the half-edges of the loop, in order (the
 * face goes on them): for a loop `findHalfEdge` cannot read off its
 * corners, a circle's one edge or the two edges of a digon.
 * @internal
 */
export function faceOnWireHalfEdges(mesh: HalfEdgeMesh, loop: HalfEdge[], site: string, area: DegenerateAreaCalibration = DETECT_FACE_AREA_CALIBRATION): Face {
    if (loop.length < 1) throw new Error(`${site}: a face needs a loop of at least one edge`);
    const corners = loop.map((h) => h.twin!.vertex);
    for (let i = 0; i < loop.length; i++) {
        const h = loop[i];
        if (!h.twin || h.vertex !== loop[(i + 1) % loop.length].twin?.vertex) {
            throw new Error(`${site}: edge ${i} does not run on to edge ${(i + 1) % loop.length}`);
        }
        if (h.face !== null || h.twin.face !== null) {
            throw new Error(`${site}: the edge from corner ${i} already bounds a face`);
        }
    }
    if (wireLoopEnclosesNoArea(loop, area)) {
        throw new Error(`${site}: base face was not created (the loop encloses no area)`);
    }
    turnFreeCornersToFace(mesh, loop, site);
    const face: Face = newFace({
        id: newEntityId(),
        // `detectFace` starts the loop at the closing edge, the last corner
        // to the first; what is built from the face next (an extrusion's
        // side edges) is minted in loop order, so it starts there too.
        outerLoop: loop[loop.length - 1],
        innerLoops: [],
        surface: loop.length === 4 && mesh.canBeRuledQuad(loop) ? makeQuadRuledSurface(loop) : { kind: 'planar' },
    });
    mesh.faces.set(face.id, face);
    for (const h of loop) h.face = face;
    // The wires were detached (in the vertex rings, in no `.next` chain);
    // with a face they are threaded, the face loop on one side and the
    // boundary on the other, read off the rings (ADR-109 phase 4).
    const bound = mesh.loopWalkBound();
    for (const v of new Set(corners)) threadVertexFromRing(v, bound, site);
    mesh.indexFace(face);
    return face;
}

/**
 * At a corner of `loop` where only wires meet, all in the loop's plane,
 * the ring is a sort of those wires, either way round. The threading
 * reads a face's corner as the stretch of the ring from the arriving
 * edge's twin on to the leaving edge, and a face's ring runs clockwise
 * about its normal (`writeFanOrder`): a ring that runs the other way
 * puts the wires OUTSIDE the corner in the face's region (a chord drawn
 * across a circle beside an arc of it, whose arc then reads as lying in
 * the face). Such a ring is turned round before the face goes on. A ring
 * that is not a sort about the plane, or holds an edge out of it, is left
 * as it is.
 */
function turnFreeCornersToFace(mesh: HalfEdgeMesh, loop: readonly HalfEdge[], site: string): void {
    const points = loop.map((h) => h.twin!.vertex.position);
    // (Along the curves: an arc can swing round the far side of its chord.)
    const normal = vectorArea2(densifiedLoop(mesh, loop));
    if (normal.lengthSq() < degenerateLoopAreaFloorSq(points)) return;
    normal.normalize();
    const bound = mesh.loopWalkBound();
    for (const out of loop) {
        const v = out.twin!.vertex;
        const ring = collectVertexRing(v, bound, site, out);
        if (ring.length < 3 || !ring.every(isDetachedWire)) continue;
        if (!isFanCoplanar(mesh, v, ring, normal)) continue;
        const dirs = ring.map((h) => outgoingEdgeDirection(mesh, v, h).normalize());
        let turn = 0;
        for (let k = 0; k < dirs.length; k++) turn += ccwAngleAbout(dirs[k], dirs[(k + 1) % dirs.length], normal);
        // Counter-clockwise once round: the sort about the other side.
        const rounds = Math.round(turn / (2 * Math.PI));
        if (rounds === 1) writeFanOrder(ring, new Set(ring));
        // (Not a sort at all, at a corner the loop comes back to, where the
        // wires of an island meeting the outline there were spliced in: the
        // sort, counter-clockwise from the first, written as a ring.)
        else if (rounds !== -1) {
            const at = dirs.map((d) => ccwAngleAbout(dirs[0], d, normal));
            writeFanOrder(ring.map((h, k) => ({ h, a: at[k] })).sort((x, y) => x.a - y.a).map(({ h }) => h), new Set(ring));
        }
    }
}
