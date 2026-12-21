/**
 * An arc drawn past a flat face's edge, between the two points where it
 * crosses that edge, bulges outside the face: it is no chord of the face.
 * `makeArcEdge` split the face along it whenever both ends were on the
 * face's outline and not adjacent (a vertex of the edge between the two
 * crossings), giving the face the bulge and the bulge the face's side of
 * the edge: a face wound against the face beside it (validator rule 20).
 *
 * Found by tool soak seed 4 (2026-11-29) as a circle on a wall:
 * the drawn case is `controller/DrawCommit.circlePastWallEdge.test.ts`.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { newEntityId } from './EntityId';
import { HalfEdgeMesh, type Face, type HalfEdge, type Vertex } from './HalfEdgeMesh';
import { LINE_CURVE, type ArcCurve } from './EdgeCurve';
import { writeRingFromThreading } from './VertexRing';
import { validateMesh } from './MeshValidator';
import { flatFaceNormal } from './FaceRegion';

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

describe('an arc past a flat face\'s edge is not a chord of the face', () => {
    it('makeArcEdge between two vertices of a square\'s edge: bulging out it is a wire that closes a face beside; bulging in it splits', () => {
        for (const out of [true, false]) {
            const { mesh, face, vertices } = polygon([[0, 0, 0], [4, 0, 0], [4, 1, 0], [4, 2, 0], [4, 3, 0], [4, 4, 0], [0, 4, 0]]);
            const [a, b] = [vertices[2], vertices[4]];
            // A half-circle from (4, 1) to (4, 3) about (4, 2), round x = 5 or x = 3.
            const arc: ArcCurve = {
                type: 'arc', center: new Vector3(4, 2, 0), radius: 1, normal: new Vector3(0, 0, 1),
                startAngle: 0, sweepAngle: out ? Math.PI : -Math.PI, refAxis: new Vector3(0, -1, 0),
            };
            mesh.makeArcEdge(a, b, arc);
            expect(validateMesh(mesh, undefined, { checkPlanarFlatness: true })).toEqual([]);
            expectWoundAs(mesh, new Vector3(0, 0, 1));
            // Out: the square is whole and the half-disc beside it a face of
            // its own. In: the square is split into the half-disc and the rest.
            expect(mesh.faces.size).toBe(2);
            expect(mesh.faces.has(face.id)).toBe(true);
            const square = mesh.faces.get(face.id)!;
            expect(mesh.getFaceHalfEdges(square).every((h) => h.curve.type === 'line')).toBe(out);
        }
    });
});
