// Regression for docs/limitations/retired/a-copy-of-curved-geometry-was-straight.md
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../../math/linear';
import { HalfEdgeMesh } from '../HalfEdgeMesh';
import { validateMesh } from '../MeshValidator';
import { arcFromThreePoints } from '../../math/ArcMath';

// ---------------------------------------------------------------------------
// A copy of a curved edge was a straight edge (found 2026-10-02) — CLOSED 2026-10-02
// ---------------------------------------------------------------------------
// The limitations list: "A copy of curved geometry was straight".
// `duplicateEntities` rebuilt the copy with `makeFaceEdge` between the
// copied vertices and never read the source edge's curve. It is now a
// structural clone of the sub-mesh the vertices span, curves and faces
// included (`DuplicateEntities.ts`). The two assertions below sat as
// `it.fails` while the defect was alive. Matrix: `DuplicateEntities.curved.test.ts`.
describe('regression: a copy of a curved edge is a straight edge (found 2026-10-02) — CLOSED 2026-10-02', () => {
    function circle(): { mesh: HalfEdgeMesh; ids: Set<string> } {
        const mesh = new HalfEdgeMesh();
        const { vertex } = mesh.makeCircleEdge(new Vector3(), 5, new Vector3(0, 0, 1));
        return { mesh, ids: new Set([vertex.id]) };
    }

    function threeArcs(): { mesh: HalfEdgeMesh; ids: Set<string> } {
        const mesh = new HalfEdgeMesh();
        const at = (deg: number): Vector3 =>
            new Vector3(5 * Math.cos((deg * Math.PI) / 180), 5 * Math.sin((deg * Math.PI) / 180), 0);
        const vs = [0, 120, 240].map((deg) => mesh.addVertex(at(deg)));
        for (let i = 0; i < 3; i++) {
            mesh.makeArcEdge(vs[i], vs[(i + 1) % 3], arcFromThreePoints(at(i * 120), at(i * 120 + 60), at(i * 120 + 120)));
        }
        return { mesh, ids: new Set(vs.map((v) => v.id)) };
    }

    const arcEdges = (mesh: HalfEdgeMesh): number =>
        [...mesh.halfEdges.values()].filter((he) => he.curve.type === 'arc').length / 2;

    it('SHOULD copy a circle as a circle with its disc', () => {
        const { mesh, ids } = circle();
        mesh.duplicateEntitiesMapped(ids);
        expect(arcEdges(mesh)).toBe(2);
        expect(mesh.faces.size).toBe(2);
    });

    it('SHOULD copy a three-arc circle as three arcs', () => {
        const { mesh, ids } = threeArcs();
        mesh.duplicateEntitiesMapped(ids);
        expect(arcEdges(mesh)).toBe(6);
    });

    it('the copies are whole and validator-clean: a self-loop arc with its disc, three arcs with their face', () => {
        const one = circle();
        one.mesh.duplicateEntitiesMapped(one.ids);
        expect(arcEdges(one.mesh)).toBe(2);
        expect(one.mesh.halfEdges.size / 2).toBe(2);
        expect(one.mesh.faces.size).toBe(2);
        expect(validateMesh(one.mesh)).toEqual([]);

        const three = threeArcs();
        three.mesh.duplicateEntitiesMapped(three.ids);
        expect(arcEdges(three.mesh)).toBe(6);
        expect(three.mesh.halfEdges.size / 2).toBe(6);
        expect(three.mesh.faces.size).toBe(2);
        expect(validateMesh(three.mesh)).toEqual([]);
    });

    it('control: a straight-edged face copies whole', () => {
        const mesh = new HalfEdgeMesh();
        const vs = [[0, 0], [2, 0], [2, 1], [0, 1]].map(([x, y]) => mesh.addVertex(new Vector3(x, y, 0)));
        for (let i = 0; i < 4; i++) mesh.makeFaceEdge(vs[i], vs[(i + 1) % 4]);
        mesh.duplicateEntitiesMapped(new Set(vs.map((v) => v.id)));
        expect(mesh.faces.size).toBe(2);
        expect(mesh.halfEdges.size / 2).toBe(8);
    });
});