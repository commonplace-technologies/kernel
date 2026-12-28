/**
 * Hair faces: a face no wider than the tolerance is folded away, on one
 * operand (a wall raised on an edge that short, a second copy of a cut) or
 * on both (a cut beside a tolerant edge).
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type HalfEdge } from './HalfEdgeMesh';
import { addCuboidShell, addPolygonPrismShell } from './CuboidBuilder';
import type { EdgeCurve } from './EdgeCurve';
import { dropTipFace } from './HairFaceFold';
import { validateMesh } from './MeshValidator';
import { contractEdge, dropPairedCopies, foldHairWalls } from './SeamStubContract';
import { foldTwinHairs } from './TwinHairFaces';

const TOL = 1e-6;
const valid = (m: HalfEdgeMesh) => validateMesh(m, undefined, { expectClosed: true });

/** A unit cube whose top is cut by a curve bowing `bow` in from its front edge: the edge, and the cut beside it. */
function cutBesideEdge(bow: number): { mesh: HalfEdgeMesh; edge: HalfEdge; cut: HalfEdge } {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
    const top = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f).every((v) => v.position.z === 1))!;
    const edge = mesh.getFaceHalfEdges(top).find((h) => h.vertex.position.y === 0 && h.twin!.vertex.position.y === 0)!;
    const from = edge.twin!.vertex, to = edge.vertex;
    const control = (t: number) => from.position.clone().lerp(to.position, t).add(new Vector3(0, (4 / 3) * bow, 0));
    const curve: EdgeCurve = { type: 'bezier-cubic', controls: [from.position.clone(), control(1 / 3), control(2 / 3), to.position.clone()] };
    mesh.splitFace(top, from, to, curve);
    const cut = [...mesh.halfEdges.values()].find((h) => h.curve.type === 'bezier-cubic' && h.twin)!;
    return { mesh, edge, cut };
}

describe('foldHairWalls', () => {
    const prism = (short: number) => {
        const mesh = new HalfEdgeMesh();
        addPolygonPrismShell(mesh, [[0, 0], [2, 0], [2, 1], [1, 2], [1 - short, 2], [0, 1]].map(([x, y]) => new Vector3(x, y, 0)), 1);
        return mesh;
    };

    it('takes out the wall raised on an edge shorter than the tolerance', () => {
        const mesh = prism(0.1 * TOL);
        expect(foldHairWalls(mesh, TOL)).toBe(1);
        expect([mesh.faces.size, mesh.vertices.size, mesh.halfEdges.size]).toEqual([7, 10, 30]);
        expect(valid(mesh)).toEqual([]);
    });

    it('leaves a wall wider than the tolerance', () => {
        const mesh = prism(3 * TOL);
        expect(foldHairWalls(mesh, TOL)).toBe(0);
        expect(mesh.faces.size).toBe(8);
    });
});

describe('foldHairWalls, on a solid no thicker than the tolerance', () => {
    it('leaves it: every wall is a hair, and none is one between two others', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, TOL / 2) });
        expect(foldHairWalls(mesh, TOL)).toBe(0);
        expect(mesh.faces.size).toBe(6);
    });
});

describe('dropPairedCopies', () => {
    it('folds away the face between a paired cut and its copy', () => {
        const { mesh, edge, cut } = cutBesideEdge(0.5 * TOL), other = cutBesideEdge(0.5 * TOL);
        expect(mesh.faces.size).toBe(7);
        expect(dropPairedCopies(mesh, [cut], other.mesh, [other.edge], TOL)).toBe(1);
        expect(mesh.faces.size).toBe(6);
        expect(mesh.halfEdges.get(edge.id)).toBe(edge);
        expect(valid(mesh)).toEqual([]);
    });
});

describe('contractEdge, on the short side of a three-sided face', () => {
    // The face between a cube's edge and a curve bowing in from it, the edge's first 0.5 TOL an edge of its own.
    const contracted = (bow: number) => {
        const { mesh, edge, cut } = cutBesideEdge(bow), from = edge.twin!.vertex;
        const mid = mesh.splitEdge(edge, from.position.clone().lerp(edge.vertex.position, 0.5 * TOL));
        const short = [...mesh.halfEdges.values()].find((h) => h.vertex === mid && h.twin!.vertex === from)!;
        return { mesh, cut, done: contractEdge(mesh, short, from, mid, TOL) };
    };

    it('leaves a lens where the long sides stand apart (a flat cut across a ridge)', () => {
        const { mesh, cut, done } = contracted(0.2);
        expect(done).toBe(true);
        expect([mesh.faces.size, mesh.vertices.size]).toEqual([7, 8]);
        expect([cut, cut.twin!].map((h) => mesh.getFaceHalfEdges(h.face!).length)).toContain(2);
        expect(valid(mesh)).toEqual([]);
    });

    it('folds the face away where they do not', () => {
        const { mesh, done } = contracted(0.5 * TOL);
        expect(done).toBe(true);
        expect(mesh.faces.size).toBe(6);
        expect(valid(mesh)).toEqual([]);
    });
});

describe('foldTwinHairs', () => {
    // Both faces lie in one plane all the way across.
    const both = (tol: number | undefined, width = 1.5 * TOL) => {
        const a = cutBesideEdge(width), b = cutBesideEdge(width);
        a.edge.tol = a.edge.twin!.tol = tol;
        return { a, b, n: foldTwinHairs(a.mesh, b.mesh, [{ a: a.edge, b: b.edge }, { a: a.cut, b: b.cut }], 0.1 * TOL) };
    };

    it('folds the face both have between a tolerant edge and the cut beside it, and keeps the seam', () => {
        const { a, b, n } = both(TOL);
        expect(n).toBe(1);
        for (const m of [a.mesh, b.mesh]) { expect([m.faces.size, m.halfEdges.size]).toEqual([6, 24]); expect(valid(m)).toEqual([]); }
    });

    it('leaves the face beside an exact edge: it is a real one', () => {
        const { a, n } = both(undefined);
        expect(n).toBe(0);
        expect(a.mesh.faces.size).toBe(7);
    });

    it('leaves the face where both solids have it in one plane, wider than the tolerance of its sides', () => {
        const { a, n } = both(TOL, 5 * TOL);
        expect(n).toBe(0);
        expect(a.mesh.faces.size).toBe(7);
    });
});

describe('dropTipFace', () => {
    /** A unit cube whose top holds a face on its front edge, between that edge and a bow split in the middle. */
    const tip = () => {
        const { mesh, edge, cut } = cutBesideEdge(0.25);
        const middle = mesh.splitEdge(cut, new Vector3(0.5, 0.25, 1));
        return { mesh, middle, base: [edge, edge.twin!].find((h) => mesh.getFaceHalfEdges(h.face!).length === 3)! };
    };

    it('gives a triangle standing in one face back to it', () => {
        const { mesh, middle, base } = tip();
        expect([mesh.faces.size, mesh.vertices.size]).toEqual([7, 9]);
        expect(dropTipFace(mesh, base)).toBe(true);
        expect([mesh.faces.size, mesh.vertices.size, mesh.halfEdges.size]).toEqual([6, 8, 24]);
        expect(mesh.vertices.has(middle.id)).toBe(false);
        expect(valid(mesh)).toEqual([]);
    });

    it('leaves one with another edge at its point', () => {
        const { mesh, middle, base } = tip();
        const top = base.next!.twin!.face!, back = mesh.getFaceVertices(top).find((v) => v.position.y === 1)!;
        mesh.splitFace(top, middle, back);
        expect(dropTipFace(mesh, base)).toBe(false);
        expect(mesh.faces.size).toBe(8);
    });
});
