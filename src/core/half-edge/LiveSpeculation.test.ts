/**
 * Plan 080 A2: an attempt runs on the mesh itself, and one that does not
 * take is rolled back exactly, keeping every entity object (`LiveSpeculation.ts`).
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { addPolygonPrismShell } from './CuboidBuilder';
import { setKernelJournal } from './KernelJournal';
import { probeOnMesh, speculationCopies, tryOnMesh } from './LiveSpeculation';
import { validateMesh } from './MeshValidator';

function box(): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    addPolygonPrismShell(m, [new Vector3(0, 0, 0), new Vector3(2, 0, 0), new Vector3(2, 2, 0), new Vector3(0, 2, 0)], 2);
    return m;
}

/** Every entity object of `m`, by id. */
function objects(m: HalfEdgeMesh): Map<string, object> {
    const out = new Map<string, object>();
    for (const map of [m.vertices, m.halfEdges, m.faces] as const) for (const [id, e] of map) out.set(id, e);
    return out;
}

/** An edit that removes a face and a corner with its edges, and splits an edge: everything a route may do. */
function wreck(m: HalfEdgeMesh): void {
    const [face] = m.faces.values();
    const corner = [...m.vertices.values()].at(-1)!;
    m.deleteEntities(new Set([face.id, corner.id]));
    const he = [...m.halfEdges.values()].find((h) => h.twin)!;
    m.splitEdge(he, he.vertex.position.clone().lerp(he.twin!.vertex.position, 0.5));
}

describe('LiveSpeculation — an attempt on the mesh, rolled back exactly when it does not take', () => {
    it('keeps an attempt that takes', () => {
        const m = box();
        const faces = m.faces.size;
        const got = tryOnMesh(m, [], (mesh) => {
            wreck(mesh);
            return 'took';
        });
        expect(got).toBe('took');
        expect(m.faces.size).toBeLessThan(faces);
    });

    it('rolls back an attempt that declines, keeping every object a caller holds', () => {
        const m = box();
        const before = m.toJSON();
        const held = objects(m);
        const ends = [...m.vertices.values()].slice(-2);
        const got = tryOnMesh(m, ends, (mesh, [a]) => {
            wreck(mesh);
            expect(mesh.vertices.get(a.id)).toBeUndefined();
            return null;
        });
        expect(got).toBeNull();
        expect(m.toJSON()).toEqual(before);
        const after = objects(m);
        expect(after.size).toBe(held.size);
        for (const [id, e] of held) expect(after.get(id)).toBe(e);
        for (const v of ends) expect(m.vertices.get(v.id)).toBe(v);
        expect(validateMesh(m)).toEqual([]);
    });

    it('rolls back an attempt that throws', () => {
        const m = box();
        const before = m.toJSON();
        const held = objects(m);
        expect(tryOnMesh(m, [], (mesh) => {
            wreck(mesh);
            throw new Error('declined part-way');
        })).toBeNull();
        expect(m.toJSON()).toEqual(before);
        for (const [id, e] of held) expect(objects(m).get(id)).toBe(e);
    });

    it('a probe returns what the attempt read and leaves the mesh as it was', () => {
        const m = box();
        const before = m.toJSON();
        expect(probeOnMesh(m, [], (mesh) => {
            wreck(mesh);
            return mesh.faces.size;
        })).toBe(5);
        expect(m.toJSON()).toEqual(before);
    });

    it('copies the mesh only when the journal cannot follow it', () => {
        speculationCopies(true);
        const live = box();
        expect(tryOnMesh(live, [], () => null)).toBeNull();
        expect(speculationCopies()).toBe(0);
        const was = setKernelJournal(false);
        try {
            const plain = box();
            const before = plain.toJSON();
            expect(tryOnMesh(plain, [], (mesh) => { wreck(mesh); return null; })).toBeNull();
            expect(plain.toJSON()).toEqual(before);
            expect(speculationCopies(true)).toBe(1);
        } finally {
            setKernelJournal(was);
        }
    });
});
