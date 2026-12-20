/**
 * Tool soak seed 4 (2026-11-29): a Circle with a typed radius on a
 * vertical wall, running past the wall's right edge and top edge. The wall
 * is not in z = 0, so the arrangement route declines and the circle is
 * drawn as three arcs by the legacy cutter (`makeArcEdgeWithCrossings` via
 * `sketchDrawCurve`). The second arc crosses the right edge twice, round
 * the edge's vertex at z = 3.05, and its piece between the crossings bulges
 * outside the wall: `makeArcEdge` split the wall along it as if it were a
 * chord, so the wall took the bulge and the bulge the wall's side of the
 * edge (rule 20, zero-dihedral fold). Without that vertex it was clean.
 * The kernel case is `half-edge/ArcPastFaceEdge.test.ts`.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { newEntityId } from '../half-edge/EntityId';
import { HalfEdgeMesh, type Face, type HalfEdge, type Vertex } from '../half-edge/HalfEdgeMesh';
import { LINE_CURVE } from '../half-edge/EdgeCurve';
import { writeRingFromThreading } from '../half-edge/VertexRing';
import { validateMesh } from '../half-edge/MeshValidator';
import { flatFaceNormal } from '../half-edge/FaceRegion';
import { commitCircle } from './DrawCommit';

const half = (mesh: HalfEdgeMesh, to: Vertex): HalfEdge => {
    const h: HalfEdge = { id: newEntityId(), vertex: to, twin: null, next: null, prev: null, rotationNext: null, radialNext: null, face: null, curve: LINE_CURVE };
    mesh.halfEdges.set(h.id, h);
    return h;
};

/** One flat face with these corners, as the soak's wall was. */
function polygon(corners: ReadonlyArray<[number, number, number]>): { mesh: HalfEdgeMesh; face: Face; vertices: Vertex[] } {
    const mesh = new HalfEdgeMesh();
    const vs = corners.map(([x, y, z]) => mesh.addVertex(new Vector3(x, y, z)));
    const n = vs.length;
    const loop = vs.map((_, i) => half(mesh, vs[(i + 1) % n]));
    const twins = vs.map((v) => half(mesh, v));
    loop.forEach((h, i) => {
        h.twin = twins[i]; twins[i].twin = h;
        h.next = loop[(i + 1) % n]; h.prev = loop[(i + n - 1) % n];
        twins[i].next = twins[(i + n - 1) % n]; twins[i].prev = twins[(i + 1) % n];
    });
    vs.forEach((v, i) => { v.halfEdge = loop[i]; });
    const face: Face = { id: newEntityId(), outerLoop: loop[0], innerLoops: [], surface: { kind: 'planar' } } as Face;
    for (const h of loop) h.face = face;
    mesh.faces.set(face.id, face);
    writeRingFromThreading([...loop, ...twins]);
    return { mesh, face, vertices: vs };
}

/** Every face wound as `normal`: none folded over another. */
function expectWoundAs(mesh: HalfEdgeMesh, normal: Vector3): void {
    for (const f of mesh.faces.values()) {
        const n = flatFaceNormal(mesh, f);
        expect(n, `face ${f.id} is flat`).not.toBeNull();
        expect(n!.dot(normal), `face ${f.id} wound with the wall`).toBeGreaterThan(0.99);
    }
}

const WALL: ReadonlyArray<[number, number, number]> = [
    [-5.049655606335695, 2.4021480823242687, 6.102564102564104],
    [6.951263537906143, 0, 6.102564102564102],
    [6.951263537906143, 0, 3.051282051282051], // the vertex between the two crossings
    [6.951263537906143, 0, -10.161040421410739],
    [-5.049655606335695, 2.4021480823242687, -10.161040421410737],
];

describe('a circle drawn past a wall\'s edge', () => {
    it('a circle on a wall crossing an edge twice round one of its vertices divides the wall as without the vertex', () => {
        const draw = (corners: ReadonlyArray<[number, number, number]>): HalfEdgeMesh => {
            const { mesh, face } = polygon(corners);
            const wallNormal = flatFaceNormal(mesh, face)!.clone();
            commitCircle(mesh, face,
                new Vector3(5.46884973689615, 0.2967253946557724, 3.4273160527576856), 2.75,
                new Vector3(0.19627045168694396, 0.980549799752467, 0));
            expect(validateMesh(mesh, undefined, { checkPlanarFlatness: true })).toEqual([]);
            expectWoundAs(mesh, wallNormal);
            return mesh;
        };
        const withVertex = draw(WALL);
        const without = draw(WALL.filter((_, i) => i !== 2));
        // The wall outside the circle, the disc inside it, the corner
        // between the two crossings' arcs, and the two bulges past the
        // top and right edges.
        expect(without.faces.size).toBe(5);
        expect(withVertex.faces.size).toBe(without.faces.size);
    });

});
