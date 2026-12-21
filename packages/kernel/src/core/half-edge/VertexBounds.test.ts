/**
 * The vertex box and the half-open set the mesh keeps from its journal
 * (`HalfEdgeMesh.vertexBounds`, `openHalfEdges`) agree with a walk of
 * every entity after each kind of edit.
 */
import { describe, expect, it } from 'vitest';
import { Box3, Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';

function walked(mesh: HalfEdgeMesh): Box3 {
    return new Box3().setFromPoints([...mesh.vertices.values()].map((v) => v.position));
}

function expectKept(mesh: HalfEdgeMesh): void {
    const b = mesh.vertexBounds();
    const w = walked(mesh);
    expect(b.min.toArray()).toEqual(w.min.toArray());
    expect(b.max.toArray()).toEqual(w.max.toArray());
}

describe('HalfEdgeMesh.vertexBounds', () => {
    it('grows with added vertices, and shrinks when a side-holding vertex moves or leaves', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        expectKept(mesh);
        addCuboidShell(mesh, { min: new Vector3(5, 0, 0), max: new Vector3(6, 2, 3) });
        expectKept(mesh);
        // A vertex holding the far corner moves inward.
        const far = [...mesh.vertices.values()].find((v) => v.position.x === 6 && v.position.y === 2 && v.position.z === 3)!;
        far.position.set(5.5, 1.5, 2.5);
        expectKept(mesh);
        // A loose vertex beyond the box, then removed.
        const loose = mesh.addVertex(new Vector3(-4, 9, 0));
        expectKept(mesh);
        mesh.vertices.delete(loose.id);
        expectKept(mesh);
        // Unchanged: answers again without a change.
        expectKept(mesh);
    });

    it('an empty mesh answers an empty box', () => {
        const b = new HalfEdgeMesh().vertexBounds();
        expect(b.min.x > b.max.x).toBe(true);
    });
});

describe('HalfEdgeMesh.openHalfEdges', () => {
    it('follows half-edges losing and regaining a twin', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        expect(mesh.openHalfEdges().size).toBe(0);
        const h = [...mesh.halfEdges.values()][0];
        const twin = h.twin!;
        h.twin = null;
        expect([...mesh.openHalfEdges()]).toEqual([h]);
        h.twin = twin;
        expect(mesh.openHalfEdges().size).toBe(0);
    });
});

describe('HalfEdgeMesh.borderHalfEdges and facesToReconcile', () => {
    it('follow a face leaving an edge and a surface changing kind', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        expect(mesh.borderHalfEdges().size).toBe(0);
        const surfaced = (): Set<string> => new Set([...mesh.faces.values()].filter((x) => x.surface.kind === 'ruled-chain').map((x) => x.id));
        expect(new Set([...mesh.facesToReconcile()].map((x) => x.id))).toEqual(surfaced());
        const h = [...mesh.halfEdges.values()].find((x) => x.face)!;
        const face = h.twin!.face;
        h.twin!.face = null;
        expect([...mesh.borderHalfEdges()]).toEqual([h]);
        h.twin!.face = face;
        expect(mesh.borderHalfEdges().size).toBe(0);
        const f = [...mesh.faces.values()][0];
        f.surface = { kind: 'planar' };
        expect(new Set([...mesh.facesToReconcile()].map((x) => x.id))).toEqual(surfaced());
        f.surface = { kind: 'ruled-chain' } as never;
        expect(new Set([...mesh.facesToReconcile()].map((x) => x.id))).toEqual(surfaced());
        expect([...mesh.facesToReconcile()]).toContain(f);
    });
});
