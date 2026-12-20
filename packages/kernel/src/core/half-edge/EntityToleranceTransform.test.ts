/**
 * ADR-126 D7 — a tolerance under Move, Rotate, Scale and Mirror: carried
 * unchanged by a rigid motion, multiplied by a uniform scale, and by the
 * largest stretch of any other map.
 */
import { describe, expect, it } from 'vitest';
import { Matrix4, Vector3 } from '../math/linear';
import { HalfEdgeMesh, type HalfEdge } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { validateMesh } from './MeshValidator';
import { setEdgeTolerance, setVertexTolerance } from './ToleranceOps';
import { largestStretch } from './ToleranceOps';
import { placeVertices, rotationAbout, scaleAbout } from '../verbs/VertexPlacement';
import { placeMeshForCompose } from '../scene/PlaceMesh';

function cube(): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
    return mesh;
}

const anEdge = (mesh: HalfEdgeMesh): HalfEdge => [...mesh.halfEdges.values()].find((h) => h.face && h.twin?.face)!;
const rule35 = (mesh: HalfEdgeMesh) => validateMesh(mesh, '+1', { expectClosed: true }).filter((e) => e.includes('[rule35]'));

/** Every vertex of `mesh` through `m`, as the gizmo's commit does. */
function placeAll(mesh: HalfEdgeMesh, m: Matrix4): void {
    const ids = new Set(mesh.vertices.keys());
    const positions = new Map([...mesh.vertices.values()].map((v) => [v.id, v.position.clone().applyMatrix4(m)]));
    placeVertices(mesh, ids, positions, m);
}

/** A cube with one tolerant edge and a tolerant corner on it. */
function tolerantCube() {
    const mesh = cube();
    const h = anEdge(mesh);
    setEdgeTolerance(h, 1e-6);
    setVertexTolerance(h.vertex, 2e-6);
    return { mesh, h, v: h.vertex };
}

describe('ADR-126 D7: tolerances under a transform', () => {
    it('largestStretch: 1 for a rotation, s for a uniform scale, exact along a world axis, never below the true stretch', () => {
        expect(largestStretch(rotationAbout(new Vector3(1, 2, 3), new Vector3(1, 1, 0), 0.7))).toBeCloseTo(1, 14);
        expect(largestStretch(new Matrix4().makeScale(3, 3, 3))).toBe(3);
        expect(largestStretch(new Matrix4().makeScale(-2, 2, 2))).toBe(2);
        expect(largestStretch(new Matrix4().makeScale(1, 1, 7))).toBe(7);
        const axis = new Vector3(1, 2, 2).normalize();
        const k = largestStretch(scaleAbout(new Vector3(), axis, 4, false));
        expect(k).toBeGreaterThanOrEqual(4);
        expect(k).toBeLessThan(4 * Math.sqrt(3));
        const golden = (1 + Math.sqrt(5)) / 2; // the true stretch of a unit shear
        expect(largestStretch(new Matrix4().makeShear(0, 0, 1, 0, 0, 0))).toBeGreaterThanOrEqual(golden);
    });

    it('a rotation and a move carry them bit for bit', () => {
        const { mesh, h, v } = tolerantCube();
        placeAll(mesh, rotationAbout(new Vector3(0.5, 0.5, 0.5), new Vector3(0, 0, 1), 0.3));
        placeAll(mesh, new Matrix4().makeTranslation(5, -2, 1));
        expect(h.tol).toBe(1e-6);
        expect(h.twin!.tol).toBe(1e-6);
        expect(v.tol).toBe(2e-6);
        expect(rule35(mesh)).toEqual([]);
    });

    it('a uniform scale multiplies them; a stretch along one axis multiplies by its factor', () => {
        const { mesh, h, v } = tolerantCube();
        placeAll(mesh, scaleAbout(new Vector3(), new Vector3(1, 0, 0), 10, true));
        expect(h.tol).toBeCloseTo(1e-5, 18);
        expect(h.twin!.tol).toBe(h.tol);
        expect(v.tol).toBeCloseTo(2e-5, 18);
        placeAll(mesh, scaleAbout(new Vector3(), new Vector3(0, 0, 1), 3, false));
        expect(h.tol).toBeCloseTo(3e-5, 18); // along a world axis: exact
        expect(rule35(mesh)).toEqual([]);
    });

    it('a mirror is rigid', () => {
        const { mesh, h } = tolerantCube();
        const ids = new Set(mesh.vertices.keys());
        const m = new Matrix4().makeScale(-1, 1, 1);
        const positions = new Map([...mesh.vertices.values()].map((x) => [x.id, x.position.clone().applyMatrix4(m)]));
        placeVertices(mesh, ids, positions, m);
        expect(h.tol).toBe(1e-6);
    });

    it('an edge with one end moved keeps its tolerance; one with both ends moved takes the scale', () => {
        const { mesh, h } = tolerantCube();
        const m = new Matrix4().makeScale(2, 2, 2);
        const one = new Set([h.vertex.id]);
        placeVertices(mesh, one, new Map([[h.vertex.id, h.vertex.position.clone().applyMatrix4(m)]]), m);
        expect(h.tol).toBe(1e-6);
        expect(h.vertex.tol).toBeCloseTo(4e-6, 18);
    });

    it('a Context placed by a scaled matrix carries scaled tolerances; the source keeps its own', () => {
        const { mesh, h } = tolerantCube();
        const placed = placeMeshForCompose(mesh, new Matrix4().makeScale(5, 5, 5));
        expect(placed.halfEdges.get(h.id)!.tol).toBeCloseTo(5e-6, 18);
        expect(h.tol).toBe(1e-6);
        const stretched = placeMeshForCompose(mesh, new Matrix4().makeScale(1, 1, 7));
        expect(stretched.halfEdges.get(h.id)!.tol).toBeCloseTo(7e-6, 18);
        expect(h.tol).toBe(1e-6);
    });

    it('an authored mesh is untouched by the scaling pass', () => {
        const mesh = cube();
        const before = JSON.stringify(mesh.toJSON());
        placeAll(mesh, new Matrix4().makeScale(1, 1, 1));
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
    });
});
