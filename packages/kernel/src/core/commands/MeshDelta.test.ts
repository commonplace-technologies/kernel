import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import {
    applyMeshDelta,
    diffMeshJSON,
    invertMeshDelta,
    isEmptyMeshDelta,
    jsonEqual,
    MeshDeltaMismatch,
    meshDeltaSize,
} from './MeshDelta';

function cuboid(mesh: HalfEdgeMesh, x: number): void {
    addCuboidShell(mesh, { min: new Vector3(x, 0, 0), max: new Vector3(x + 1, 1, 1) });
}

/** Take the delta of `edit`, and check it replays exactly both ways. */
function roundTrip(mesh: HalfEdgeMesh, edit: () => void) {
    const before = mesh.toJSON();
    edit();
    const after = mesh.toJSON();
    const delta = diffMeshJSON(before, after);
    // Exact: same records in the same order, so fromJSON rebuilds the same maps.
    expect(applyMeshDelta(before, delta, 'forward')).toEqual(after);
    expect(applyMeshDelta(after, delta, 'inverse')).toEqual(before);
    expect(applyMeshDelta(after, invertMeshDelta(delta), 'forward')).toEqual(before);
    return { before, after, delta };
}

describe('MeshDelta (the resolved layer as entity changes)', () => {
    it('records nothing for a gesture that changes nothing', () => {
        const mesh = new HalfEdgeMesh();
        cuboid(mesh, 0);
        const { delta } = roundTrip(mesh, () => {});
        expect(isEmptyMeshDelta(delta)).toBe(true);
    });

    it('replays an added solid exactly, and only carries what it added', () => {
        const mesh = new HalfEdgeMesh();
        for (let i = 0; i < 20; i++) cuboid(mesh, i * 2);
        const { after, delta } = roundTrip(mesh, () => cuboid(mesh, 100));
        const total = after.vertices.length + after.halfEdges.length + after.faces.length;
        // One cube's worth: 8 vertices, 24 half-edges, 6 faces.
        expect(meshDeltaSize(delta)).toBe(8 + 24 + 6);
        expect(meshDeltaSize(delta)).toBeLessThan(total / 10);
    });

    it('replays a vertex move as changed records only', () => {
        const mesh = new HalfEdgeMesh();
        cuboid(mesh, 0);
        const v = [...mesh.vertices.values()][0];
        const { delta } = roundTrip(mesh, () => {
            v.position.add(new Vector3(0, 0, 0.25));
        });
        expect(delta.collections.vertices.changes).toHaveLength(1);
        const change = delta.collections.vertices.changes[0];
        // Only the position changed, so only the position is kept.
        expect(Object.keys(change.inner!.values)).toEqual(['position']);
        expect(delta.collections.halfEdges).toBeUndefined();
    });

    it('replays an erase from the middle of the maps, keeping the order of what is left', () => {
        const mesh = new HalfEdgeMesh();
        cuboid(mesh, 0);
        cuboid(mesh, 2);
        cuboid(mesh, 4);
        const middle = [...mesh.faces.values()][7];
        const { delta } = roundTrip(mesh, () => {
            mesh.deleteEntities(new Set([middle.id]));
        });
        // The indices put the face back where it stood; no whole-order copy.
        for (const d of Object.values(delta.collections)) expect(d.order).toBeUndefined();
    });

    it('replays an extrusion', () => {
        const mesh = new HalfEdgeMesh();
        cuboid(mesh, 0);
        const top = [...mesh.faces.values()].find(f => mesh.getFaceVertices(f).every(v => v.position.z === 1))!;
        roundTrip(mesh, () => {
            mesh.extrudeFace(top, 0.5);
        });
    });

    it('carries both orders when kept records were reordered', () => {
        const before = { vertices: [{ id: 'a' }, { id: 'b' }, { id: 'c' }] };
        const after = { vertices: [{ id: 'b' }, { id: 'c' }, { id: 'a', x: 1 }] };
        const delta = diffMeshJSON(before, after);
        expect(delta.collections.vertices.order).toEqual(['b', 'c', 'a']);
        expect(applyMeshDelta(before, delta, 'forward')).toEqual(after);
        expect(applyMeshDelta(after, delta, 'inverse')).toEqual(before);
    });

    it('replaces a top-level value that is not a collection, and removes an absent one', () => {
        const before = { vertices: [], frame: [1, 0, 0], legacy: true };
        const after = { vertices: [], frame: [0, 1, 0] };
        const delta = diffMeshJSON(before, after);
        expect(Object.keys(delta.values).sort()).toEqual(['frame', 'legacy']);
        expect(applyMeshDelta(before, delta, 'forward')).toEqual(after);
        expect(applyMeshDelta(after, delta, 'inverse')).toEqual(before);
    });

    it('refuses JSON it was not taken from rather than writing a mesh nobody built', () => {
        const mesh = new HalfEdgeMesh();
        cuboid(mesh, 0);
        const { before, delta } = roundTrip(mesh, () => cuboid(mesh, 2));
        // Forward again onto the after-state: the added records are already there.
        expect(() => applyMeshDelta(mesh.toJSON(), delta, 'forward')).toThrow(MeshDeltaMismatch);
        // Inverse onto the before-state: the records to remove are not there.
        expect(() => applyMeshDelta(before, delta, 'inverse')).toThrow(MeshDeltaMismatch);
    });

    it('fromJSON of a replayed delta rebuilds the mesh it was taken from', () => {
        const mesh = new HalfEdgeMesh();
        cuboid(mesh, 0);
        const { before, delta } = roundTrip(mesh, () => cuboid(mesh, 3));
        const replayed = new HalfEdgeMesh();
        replayed.fromJSON(applyMeshDelta(before, delta, 'forward'));
        expect(replayed.toJSON()).toEqual(mesh.toJSON());
    });

    it('diffs nested objects and changed records field by field', () => {
        const mesh = { id: 'm', vertices: [{ id: 'a', position: [0, 0, 0] }] };
        const before = { definitions: [{ id: 'root', name: 'r', geometry: mesh }], version: '1.0' };
        const after = {
            definitions: [{ id: 'root', name: 'r', geometry: { ...mesh, vertices: [...mesh.vertices, { id: 'b', position: [1, 0, 0] }] } }],
            version: '1.0',
        };
        const delta = diffMeshJSON(before, after);
        const def = delta.collections.definitions.changes[0];
        expect(def.inner!.objects!.geometry.collections.vertices.changes).toEqual([
            { id: 'b', after: { id: 'b', position: [1, 0, 0] }, afterIndex: 1 },
        ]);
        expect(meshDeltaSize(delta)).toBe(1);
        expect(applyMeshDelta(before, delta, 'forward')).toEqual(after);
        expect(applyMeshDelta(after, delta, 'inverse')).toEqual(before);
        expect(applyMeshDelta(after, invertMeshDelta(delta), 'forward')).toEqual(before);
    });

    it('jsonEqual ignores key order and undefined-valued keys, as JSON does', () => {
        expect(jsonEqual({ a: 1, b: [1, { c: 2 }] }, { b: [1, { c: 2 }], a: 1 })).toBe(true);
        expect(jsonEqual({ a: 1, b: undefined }, { a: 1 })).toBe(true);
        expect(jsonEqual({ a: 1 }, { a: 2 })).toBe(false);
        expect(jsonEqual([1, 2], [2, 1])).toBe(false);
        expect(jsonEqual({ a: [] }, { a: {} })).toBe(false);
    });
});
