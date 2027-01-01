/**
 * Validator rule 45 (`FacesMeet.ts`): two faces of one shell that share
 * no edge do not pass through each other. A touch is kept (#648).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { addCuboidShell, addCurvedPolygonPrismShell, addPolygonPrismShell } from './CuboidBuilder';
import { cylinder, placed, sphere } from './RevolvedSolids.testutil';
import { loadFacesMeet, type FacesMet } from './FacesMeetCore';
import type { EdgeCurveJSON } from './EdgeCurve';
import { validateMesh } from './MeshValidator';
import { faceIdsNamedInMesh, giveFaceIds } from './FaceIdKeep';
import { checkFacesMeet, crossesAnew } from './FacesMeet';
import { RADIAL_FRAMES, boxWithFin } from './RadialFixtures.testutil';
import { collectRadialRing } from './RadialRingCore';
import { calculateNewellVector } from './MeshNormals';

const prism = (corners: Array<[number, number]>): HalfEdgeMesh => {
    const m = new HalfEdgeMesh();
    addPolygonPrismShell(m, corners.map(([x, y]) => new Vector3(x, y, 0)), 1);
    return m;
};

describe('rule 45: faces that share no edge do not pass through each other', () => {
    beforeAll(async () => { await loadFacesMeet(); });

    it('reads a model of 300,000 vertices without overflowing the call stack', { timeout: 60_000 }, () => {
        // The model's magnitude was read with a spread over every vertex,
        // which passes more arguments than the stack holds once a model has
        // about 100,000 vertices: every push on such a model threw.
        const m = new HalfEdgeMesh();
        addCuboidShell(m, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        for (let i = 0; i < 300_000; i++) m.addVertex({ x: 2 + (i % 1000), y: 2 + Math.floor(i / 1000), z: 0 }, { point: true });
        expect(checkFacesMeet(m)).toEqual([]);
    });

    it('passes a box, a cylinder, a sphere and an L-shaped prism', { timeout: 30_000 }, () => {
        const box = new HalfEdgeMesh();
        addCuboidShell(box, { min: new Vector3(0, 0, 0), max: new Vector3(1, 2, 3) });
        for (const m of [box, cylinder(1, 2), sphere(1), placed(cylinder(0.5, 3), { rotateY: 0.3, translate: new Vector3(4, 1, 2) }),
            prism([[0, 0], [3, 0], [3, 1], [1, 1], [1, 3], [0, 3]])]) {
            expect(checkFacesMeet(m)).toEqual([]);
        }
    });

    it('passes two shells placed on each other', () => {
        const m = new HalfEdgeMesh();
        addCuboidShell(m, { min: new Vector3(0, 0, 0), max: new Vector3(2, 2, 1) });
        addCuboidShell(m, { min: new Vector3(0.5, 0.5, 1), max: new Vector3(1.5, 1.5, 2) });
        expect(checkFacesMeet(m)).toEqual([]);
    });

    it('passes a notch whose tip touches the wall across from it: a touch is kept (#648)', () => {
        // The notch's tip (4, 2) lies on the wall x = 4, which shares no edge with the notch's walls.
        expect(checkFacesMeet(prism([[0, 0], [4, 0], [4, 4], [0, 4], [0, 3], [4, 2], [0, 1]]))).toEqual([]);
    });

    it('passes a notch whose tip passes the wall by less than the linear tolerance; reports it past that', () => {
        // The tip 1e-7 past x = 4: one place with the wall at the model's linear tolerance.
        expect(checkFacesMeet(prism([[0, 0], [4, 0], [4, 4], [0, 4], [0, 3], [4 + 1e-7, 2], [0, 1]]))).toEqual([]);
        expect(checkFacesMeet(prism([[0, 0], [4, 0], [4, 4], [0, 4], [0, 3], [4.001, 2], [0, 1]])).length).toBeGreaterThan(0);
    });

    it('reads a fin as a shell of its own: a box grown round it does not report it', () => {
        // The fin stands on the box's edge at x = y = 2, leaning over the face x = 2;
        // pushing that face out takes the fin inside the box (ADR-034 row 4).
        const f = RADIAL_FRAMES['axis-aligned'];
        const { mesh, shared } = boxWithFin(f);
        const xFace = collectRadialRing(shared[0], mesh.loopWalkBound(), 'test').map((m) => m.face!).find((face) =>
            face && calculateNewellVector(mesh, mesh.getFaceVertices(face)).normalize().dot(f.u) > 0.99)!;
        mesh.extrudeFace(xFace, 0.5 * f.s);
        expect(checkFacesMeet(mesh)).toEqual([]);
    });

    it('counts the triangles of a crossed face in reach apart from all it is read in', () => {
        // A half disc with a notch whose tip passes the round wall near its one end.
        const m = new HalfEdgeMesh();
        const corners = [[2, 0], [-2, 0], [-0.1, 0], [1.95, 0.7], [0.1, 0]].map(([x, y]) => new Vector3(x, y, 0));
        const round: EdgeCurveJSON = { type: 'arc', center: [0, 0, 0], normal: [0, 0, 1], radius: 2, startAngle: 0, sweepAngle: Math.PI, refAxis: [1, 0, 0] };
        addCurvedPolygonPrismShell(m, corners, [round, ...Array.from({ length: 4 }, () => ({ type: 'line' as const }))], 1);
        const met: FacesMet = new Map();
        expect(checkFacesMeet(m, { met }).length).toBeGreaterThan(0);
        const wall = [...m.faces.values()].find((f) => m.getFaceHalfEdges(f).filter((h) => h.curve.type === 'arc').length === 2)!;
        const { read, reached } = met.get(wall.id)!;
        expect(reached).toBeGreaterThan(0);
        expect(reached).toBeLessThan(read / 2);
    });

    it('reports walls that pass through each other', () => {
        const errors = checkFacesMeet(prism([[0, 0], [3, 3], [3, 0], [0, 1]]));
        expect(errors.length).toBeGreaterThan(0);
        expect(errors.every((e) => /share no edge and pass through each other \(rule 45\)/.test(e))).toBe(true);
    });

    it('tells a crossing an edit made from one that was there, among the faces asked for', () => {
        // Two notches from the left: the first runs out through the wall x = 4 from the start, the second once its tip is moved.
        const start = prism([[0, 0], [4, 0], [4, 4], [0, 4], [0, 3.5], [3.5, 3], [0, 2.5], [0, 1.5], [4.5, 1], [0, 0.5]]);
        const copy = new HalfEdgeMesh();
        copy.fromJSON(start.toJSON());
        expect(checkFacesMeet(copy).length).toBeGreaterThan(0);
        expect(crossesAnew(copy, () => start)).toBe(false);
        const tip = [...copy.vertices.values()].filter((v) => v.position.y === 3);
        expect(tip).toHaveLength(2);
        for (const v of tip) v.position.x = 4.5;
        expect(crossesAnew(copy, () => start)).toBe(true);
        const second = new Set([...copy.faces.values()].filter((f) => copy.getFaceVertices(f).some((v) => tip.includes(v))).map((f) => f.id));
        const others = new Set([...copy.faces.keys()].filter((id) => !second.has(id)));
        expect(crossesAnew(copy, () => start, others)).toBe(false);
    });

    it('knows a crossing that was there by a piece of the face the edit cut (Thingi10K 338196)', () => {
        // The notch of the last test, out through the wall x = 4, which is then cut in two at y = 2.
        const start = prism([[0, 0], [4, 0], [4, 4], [0, 4], [0, 1.5], [4.5, 1], [0, 0.5]]);
        const copy = new HalfEdgeMesh();
        copy.fromJSON(start.toJSON());
        const wall = [...copy.faces.values()].find((f) => copy.getFaceVertices(f).every((v) => v.position.x === 4))!;
        const [a, b] = copy.getFaceHalfEdges(wall).filter((h) => h.vertex.position.z === h.twin!.vertex.position.z)
            .map((h) => copy.splitEdge(h, new Vector3(4, 2, h.vertex.position.z)));
        copy.splitFace(wall, a, b);
        const pieces = [...copy.faces.values()].filter((f) => copy.getFaceVertices(f).every((v) => v.position.x === 4));
        expect(pieces).toHaveLength(2);
        // Both pieces under ids of their own, as an exact Boolean leaves them.
        giveFaceIds(copy, new Map(pieces.map((f, i) => [f, `piece-${i}`])), faceIdsNamedInMesh(copy));
        expect(checkFacesMeet(copy).join()).toContain('piece-');
        expect(crossesAnew(copy, () => start)).toBe(false);
        // The far piece pushed across another wall is a crossing of its own.
        for (const v of copy.vertices.values()) if (v.position.y === 4 && v.position.x === 4) v.position.set(1, -1, v.position.z);
        expect(crossesAnew(copy, () => start)).toBe(true);
    });

    it('is off in validateMesh unless asked for', () => {
        const m = prism([[0, 0], [3, 3], [3, 0], [0, 1]]);
        expect(validateMesh(m, undefined, { checkFacesMeet: true }).some((e) => e.includes('rule 45'))).toBe(true);
        expect(validateMesh(m).some((e) => e.includes('rule 45'))).toBe(false);
    });
});
