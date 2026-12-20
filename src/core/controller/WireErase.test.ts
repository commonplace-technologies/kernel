/**
 * Plan 080 P4: an erase of free wires (edges with no face on any use) is
 * a plain kill (`WireErase.eraseFreeWires`), not a branch of the legacy
 * per-edge erase. No face changes; an end with nothing left on it goes;
 * an end left a straight pass-through is healed. The result does not
 * depend on the order the edges are named in: the legacy erase healed
 * after each edge, so naming one edge first could fuse the next one with
 * a wire nobody asked to erase, and erase that too.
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
