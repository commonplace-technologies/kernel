/**
 * `SeamAcrossFace.ts`: a seam edge of one operand lying across a face of
 * the other, which has no edge under it, is imprinted on that face.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type HalfEdge } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { validateMesh } from './MeshValidator';
import { imprintSeamsAcrossFaces } from './SeamAcrossFace';

const TOL = 1e-8;

function box(min: Vector3, max: Vector3): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    addCuboidShell(m, { min, max });
    return m;
}

function edge(m: HalfEdgeMesh, p: Vector3, q: Vector3): HalfEdge {
    const h = [...m.halfEdges.values()].find((x) => x.twin && x.twin.vertex.position.distanceTo(p) < 1e-12 && x.vertex.position.distanceTo(q) < 1e-12);
    if (!h) throw new Error(`no edge ${p.toArray()} → ${q.toArray()}`);
    return h;
}

describe('imprintSeamsAcrossFaces', () => {
    it("imprints the other operand's edge on the face it lies across", () => {
        const a = box(new Vector3(0, 0, 0), new Vector3(1, 1, 1));
        const b = box(new Vector3(0.5, 0, 0), new Vector3(1.5, 1, 1));
        // B's edge x = 0.5, y = 0 runs up A's face y = 0, which has no edge there.
        const h = edge(b, new Vector3(0.5, 0, 0), new Vector3(0.5, 0, 1));
        const faces = new Map([...a.faces, ...b.faces]);
        expect(imprintSeamsAcrossFaces(a, b, [h], faces, TOL)).toBe(1);
        expect(a.faces.size).toBe(7);
        edge(a, new Vector3(0.5, 0, 0), new Vector3(0.5, 0, 1));
        expect(validateMesh(a, undefined, { expectClosed: true })).toEqual([]);
    });

    it('leaves an edge no face of the other holds', () => {
        const a = box(new Vector3(0, 0, 0), new Vector3(1, 1, 1));
        const b = box(new Vector3(0.5, 0.5, 0.5), new Vector3(1.5, 1.5, 1.5));
        const h = edge(b, new Vector3(1.5, 0.5, 0.5), new Vector3(1.5, 1.5, 0.5));
        expect(imprintSeamsAcrossFaces(a, b, [h], new Map([...a.faces, ...b.faces]), TOL)).toBe(0);
        expect(a.faces.size).toBe(6);
    });
});
