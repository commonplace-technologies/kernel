/**
 * `computeFaceBoundingSphere` — the conservative bound the snapping
 * engine's two ray broad-phase rejects read. The contract is one-sided:
 * every point of the face must lie INSIDE the sphere (a wrong reject makes
 * a face unpickable; a loose sphere only costs a narrow-phase call).
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { computeFaceBoundingSphere, type FaceBoundingSphere } from './FaceBounds';
import { tessellateHalfEdge } from './EdgeTessellation';

function sphereOf(mesh: HalfEdgeMesh, face: Face): FaceBoundingSphere {
    const out: FaceBoundingSphere = { cx: NaN, cy: NaN, cz: NaN, maxRsq: NaN };
    computeFaceBoundingSphere(face, mesh.getFaceVertices(face), out);
    return out;
}

/** Every densified boundary point of the face's outer loop. */
function boundaryPoints(mesh: HalfEdgeMesh, face: Face): Vector3[] {
    return mesh.getFaceEdges(face).flatMap((h) => tessellateHalfEdge(h, 1e-4));
}

function expectContains(s: FaceBoundingSphere, pts: Vector3[]): void {
    expect(pts.length).toBeGreaterThan(0);
    for (const p of pts) {
        const d2 = (p.x - s.cx) ** 2 + (p.y - s.cy) ** 2 + (p.z - s.cz) ** 2;
        expect(d2).toBeLessThanOrEqual(s.maxRsq);
    }
}

describe('computeFaceBoundingSphere', () => {
    it('straight-edged face: the vertex centroid and its farthest corner, exactly', () => {
        const mesh = new HalfEdgeMesh();
        const p = [[0, 0, 1], [4, 0, 2], [5, 3, 3], [1, 2, 1.5], [-1, 1, 1]]
            .map(([x, y, z]) => mesh.addVertex(new Vector3(x, y, z)));
        // The straight-edged path reads only the vertices; bound a stub.
        const stub = { outerLoop: null, innerLoops: [], surface: { kind: 'planar' } } as unknown as Face;
        const s: FaceBoundingSphere = { cx: 0, cy: 0, cz: 0, maxRsq: 0 };
        computeFaceBoundingSphere(stub, p, s);
        const c = p.reduce((a, v) => a.add(v.position), new Vector3()).divideScalar(p.length);
        expect(new Vector3(s.cx, s.cy, s.cz).distanceTo(c)).toBeLessThan(1e-12);
        expect(s.maxRsq).toBeCloseTo(Math.max(...p.map((v) => v.position.distanceToSquared(c))), 12);
    });

    it('cuboid side (a `ruled` quad with straight rails) takes the corner sphere', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(2, 4, 6) });
        for (const face of mesh.faces.values()) {
            expect(face.surface.kind).toBe('ruled');
            const s = sphereOf(mesh, face);
            const verts = mesh.getFaceVertices(face);
            const c = verts.reduce((a, v) => a.add(v.position), new Vector3()).divideScalar(4);
            expect(new Vector3(s.cx, s.cy, s.cz).distanceTo(c)).toBeLessThan(1e-12);
            expect(s.maxRsq).toBeCloseTo(verts[0].position.distanceToSquared(c), 12);
        }
    });

    it('monogon disc: one corner, but the sphere holds the whole disc', () => {
        const mesh = new HalfEdgeMesh();
        const n = new Vector3(1, -2, 2).normalize();
        const { face } = mesh.makeCircleEdge(new Vector3(7, 3, -4), 3, n);
        expect(mesh.getFaceVertices(face).length).toBe(1);
        const s = sphereOf(mesh, face);
        expect(s.maxRsq).toBeGreaterThanOrEqual(9);
        expect(Number.isFinite(s.maxRsq)).toBe(true);
        expectContains(s, boundaryPoints(mesh, face));
    });

    it('major-arc face: the far side of the body is inside the sphere', () => {
        const mesh = new HalfEdgeMesh();
        const R = 2, th = Math.PI / 6;
        const C = mesh.addVertex(new Vector3(0, 0, 0));
        const A = mesh.addVertex(new Vector3(R, 0, 0));
        const B = mesh.addVertex(new Vector3(R * Math.cos(th), R * Math.sin(th), 0));
        mesh.makeFaceEdge(C, B, true);
        mesh.makeFaceEdge(A, C, true);
        mesh.makeArcEdge(B, A, {
            type: 'arc', center: new Vector3(0, 0, 0), normal: new Vector3(0, 0, 1), radius: R,
            startAngle: 0, sweepAngle: 2 * Math.PI - th,
            refAxis: new Vector3(Math.cos(th), Math.sin(th), 0),
        });
        const face = [...mesh.faces.values()][0];
        const s = sphereOf(mesh, face);
        expectContains(s, boundaryPoints(mesh, face));
        expectContains(s, [new Vector3(-2, 0, 0), new Vector3(0, -2, 0), new Vector3(0, 2, 0)]);
    });

    it('cylinder wall (ruled, arc rails): the whole wall is inside the sphere', () => {
        const mesh = new HalfEdgeMesh();
        const { face: disc } = mesh.makeCircleEdge(new Vector3(0, 0, 0), 2, new Vector3(0, 0, 1));
        mesh.extrudeFace(disc, 5);
        const wall = [...mesh.faces.values()].find((f) => f.surface.kind === 'ruled');
        if (!wall) throw new Error('fixture: no ruled wall');
        const s = sphereOf(mesh, wall);
        expect(Number.isFinite(s.maxRsq)).toBe(true);
        const pts: Vector3[] = [];
        for (let k = 0; k < 36; k++) for (const z of [0, 2.5, 5]) {
            pts.push(new Vector3(2 * Math.cos(k * Math.PI / 18), 2 * Math.sin(k * Math.PI / 18), z));
        }
        expectContains(s, pts);
    });

    it('declines to bound what it cannot (tangent-developable ⇒ Infinity)', () => {
        const stub = {
            outerLoop: null, innerLoops: [], surface: { kind: 'tangent-developable' },
        } as unknown as Face;
        const s: FaceBoundingSphere = { cx: 0, cy: 0, cz: 0, maxRsq: 0 };
        computeFaceBoundingSphere(stub, [], s);
        expect(s.maxRsq).toBe(Infinity);
    });
});
