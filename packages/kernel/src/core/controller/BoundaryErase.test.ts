/**
 * Plan 080 P4: an erase that merges nothing is a plain kill
 * (`BoundaryErase.eraseWithoutMerge`), not a branch of the legacy
 * per-edge erase. A free wire (no face on any use) changes no face; an
 * edge whose faces each lie on a plane of their own (a box edge, a
 * sheet's open edge) takes those faces with it. An end with nothing left
 * on it goes; an end left a straight pass-through is healed. The result
 * does not depend on the order the edges are named in: the legacy erase
 * healed after each edge, so naming one edge first could fuse the next
 * one with a wire nobody asked to erase, and erase that too.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import type { HalfEdge, Vertex } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { eraseEdges } from './EraseController';

const P = (x: number, y: number, z: number) => new Vector3(x, y, z);

function edgeBetween(mesh: HalfEdgeMesh, a: Vertex, b: Vertex): HalfEdge {
    const h = [...mesh.halfEdges.values()].find((x) => x.twin?.vertex === a && x.vertex === b);
    if (!h) throw new Error('no edge');
    return h;
}

describe('erasing free wires', () => {
    it('a polyline off any plane: each piece goes, and its loose ends with it', () => {
        const mesh = new HalfEdgeMesh();
        const v = [P(0, 0, 0), P(1, 0, 1), P(1, 1, 3), P(0, 2, 2)].map((p) => mesh.addVertex(p));
        for (let i = 0; i < 3; i++) sketchDrawSegment(mesh, v[i], v[i + 1]);
        const r = eraseEdges(mesh, new Set([edgeBetween(mesh, v[1], v[2]).id]));
        expect(r).toEqual({ edgesErased: 1, facesMerged: 0, facesDeleted: 0 });
        expect(mesh.vertices.size).toBe(4);
        expect(mesh.halfEdges.size).toBe(4);
        const rest = [edgeBetween(mesh, v[0], v[1]).id, edgeBetween(mesh, v[2], v[3]).id];
        expect(eraseEdges(mesh, new Set(rest)).edgesErased).toBe(2);
        expect(mesh.vertices.size).toBe(0);
        expect(mesh.halfEdges.size).toBe(0);
    });

    it('erases only the wires asked for, in either order', () => {
        // O has three wires: to A (off the line), to B and to C (B, O, C
        // on one line). Erasing O–A first left O a straight pass-through
        // between O–B and O–C; the legacy erase healed it there, fusing
        // O–B and O–C into one wire, and then erased all of it as O–B.
        for (const firstA of [true, false]) {
            const mesh = new HalfEdgeMesh();
            const [o, a, b, c] = [P(0, 0, 1), P(1, 1, 2), P(0, -1, 1), P(0, 1, 1)].map((p) => mesh.addVertex(p));
            for (const end of [a, b, c]) sketchDrawSegment(mesh, o, end);
            const oa = edgeBetween(mesh, o, a).id;
            const ob = edgeBetween(mesh, o, b).id;
            const r = eraseEdges(mesh, new Set(firstA ? [oa, ob] : [ob, oa]));
            expect(r.edgesErased).toBe(2);
            expect([...mesh.vertices.values()].map((x) => x.position.toArray().join(',')).sort()).toEqual(['0,0,1', '0,1,1']);
            expect(mesh.halfEdges.size).toBe(2);
            expect(validateMesh(mesh)).toEqual([]);
        }
    });

    it('a wire from the middle of a box edge: the box edge is one edge again', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: P(0, 0, 0), max: P(2, 2, 2) });
        const corner = (x: number, y: number, z: number) => [...mesh.vertices.values()].find((v) => v.position.distanceTo(P(x, y, z)) < 1e-12)!;
        const mid = mesh.splitEdge(edgeBetween(mesh, corner(0, 0, 2), corner(2, 0, 2)), P(1, 0, 2));
        const out = mesh.addVertex(P(1, -3, 5));
        sketchDrawSegment(mesh, mid, out);
        expect(mesh.vertices.size).toBe(10);
        const r = eraseEdges(mesh, new Set([edgeBetween(mesh, mid, out).id]));
        expect(r).toEqual({ edgesErased: 1, facesMerged: 0, facesDeleted: 0 });
        expect(mesh.vertices.size).toBe(8);
        expect(mesh.halfEdges.size).toBe(24);
        expect(mesh.faces.size).toBe(6);
        expect(validateMesh(mesh)).toEqual([]);
    });
});

describe('erasing edges whose faces lie on planes of their own', () => {
    const corner = (mesh: HalfEdgeMesh, x: number, y: number, z: number): Vertex =>
        [...mesh.vertices.values()].find((v) => v.position.distanceTo(P(x, y, z)) < 1e-12)!;

    it('an edge of a box: the two faces on it go, their other edges stay', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: P(0, 0, 0), max: P(2, 3, 4) });
        const top = edgeBetween(mesh, corner(mesh, 0, 0, 4), corner(mesh, 2, 0, 4));
        const r = eraseEdges(mesh, new Set([top.id]));
        expect(r).toEqual({ edgesErased: 1, facesMerged: 0, facesDeleted: 2 });
        expect(mesh.faces.size).toBe(4);
        expect(mesh.halfEdges.size).toBe(22);
        expect(mesh.vertices.size).toBe(8);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('two edges of a box, in either order: the same faces go', () => {
        const counts: string[] = [];
        for (const flip of [false, true]) {
            const mesh = new HalfEdgeMesh();
            addCuboidShell(mesh, { min: P(0, 0, 0), max: P(2, 3, 4) });
            const a = edgeBetween(mesh, corner(mesh, 0, 0, 4), corner(mesh, 2, 0, 4)).id;
            const b = edgeBetween(mesh, corner(mesh, 2, 3, 0), corner(mesh, 2, 3, 4)).id;
            const r = eraseEdges(mesh, new Set(flip ? [b, a] : [a, b]));
            expect(r).toEqual({ edgesErased: 2, facesMerged: 0, facesDeleted: 4 });
            expect(validateMesh(mesh)).toEqual([]);
            counts.push(`${mesh.vertices.size}/${mesh.halfEdges.size}/${mesh.faces.size}`);
        }
        expect(counts).toEqual(['8/20/2', '8/20/2']);
    });

    it('the open edge of a sheet off any plane: the sheet goes, its other edges stay as wires', () => {
        const mesh = new HalfEdgeMesh();
        // A pentagon on the plane z = x + 1 (five corners: a flat four-sided
        // face is ruled, ADR-003).
        const v = [P(0, 0, 1), P(2, 0, 3), P(3, 2, 4), P(1, 3, 2), P(-1, 2, 0)].map((p) => mesh.addVertex(p));
        for (let i = 0; i < 5; i++) mesh.makeFaceEdge(v[i], v[(i + 1) % 5]);
        expect(mesh.faces.size).toBe(1);
        const r = eraseEdges(mesh, new Set([edgeBetween(mesh, v[0], v[1]).id]));
        expect(r).toEqual({ edgesErased: 1, facesMerged: 0, facesDeleted: 1 });
        expect(mesh.faces.size).toBe(0);
        expect(mesh.halfEdges.size).toBe(8);
        expect(mesh.vertices.size).toBe(5);
        expect(validateMesh(mesh)).toEqual([]);
    });
});
