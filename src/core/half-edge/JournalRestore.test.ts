import { describe, it, expect, beforeAll } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { restoreFromSnapshot, markRestorePoint } from './RestoreInPlace';
import { loadReplayStep } from '../commands/MeshCommands';

function field(n: number): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    for (let i = 0; i < n; i++) {
        addCuboidShell(mesh, { min: new Vector3(i * 3, 0, 0), max: new Vector3(i * 3 + 2, 2, 1) });
    }
    return mesh;
}

const topOf = (mesh: HalfEdgeMesh, x: number) => [...mesh.faces.values()].find((f) => {
    const vs = mesh.getFaceVertices(f);
    return vs.every((v) => v.position.z > 0.5) && vs.every((v) => v.position.x >= x - 0.01 && v.position.x <= x + 2.01);
})!;

describe('restoring a preview from the journal', () => {
    beforeAll(async () => { await loadReplayStep(); });

    it('a preview that moves vertices is written back, frame after frame', () => {
        const mesh = field(4);
        const snapshot = mesh.toJSON();
        markRestorePoint(mesh, snapshot);
        const top = mesh.getFaceVertices(topOf(mesh, 3));
        for (let frame = 1; frame <= 3; frame++) {
            for (const v of top) v.position.z += 0.25 * frame;
            expect(restoreFromSnapshot(mesh, snapshot)).toBe(true);
            expect(mesh.toJSON()).toEqual(snapshot);
        }
    });

    it('a preview that adds faces (a push) is taken back without a reload', () => {
        const mesh = field(4);
        const snapshot = mesh.toJSON();
        markRestorePoint(mesh, snapshot);
        const vertexObjects = new Set(mesh.vertices.values());
        for (let frame = 1; frame <= 3; frame++) {
            mesh.extrudeFace(topOf(mesh, 6), 0.5 * frame);
            expect(mesh.faces.size).toBeGreaterThan(24);
            expect(restoreFromSnapshot(mesh, snapshot)).toBe(true);
            expect(mesh.toJSON()).toEqual(snapshot);
        }
        // The untouched entities are the same objects: nothing was rebuilt.
        expect([...mesh.vertices.values()].every((v) => vertexObjects.has(v))).toBe(true);
    });

    it('keeps two restore points, the start and end of an edit, each restored from the journal', () => {
        const mesh = field(4);
        const start = mesh.toJSON();
        markRestorePoint(mesh, start);
        const startObjects = new Set(mesh.vertices.values());
        mesh.extrudeFace(topOf(mesh, 3), 0.75);
        const end = mesh.toJSON();
        markRestorePoint(mesh, end);
        for (let round = 0; round < 2; round++) {
            expect(restoreFromSnapshot(mesh, start)).toBe(true);
            expect(mesh.toJSON()).toEqual(start);
            expect(restoreFromSnapshot(mesh, end)).toBe(true);
            expect(mesh.toJSON()).toEqual(end);
        }
        // What the edit did not touch was never rebuilt.
        const kept = [...startObjects].filter((v) => mesh.vertices.get(v.id) === v);
        expect(kept.length).toBeGreaterThan(startObjects.size - 8);
        // A third point drops the oldest; restoring to it reloads, correctly.
        mesh.vertices.values().next().value!.position.z += 0.1;
        const other = mesh.toJSON();
        markRestorePoint(mesh, other);
        expect(restoreFromSnapshot(mesh, end)).toBe(true);
        expect(mesh.toJSON()).toEqual(end);
        expect(restoreFromSnapshot(mesh, start)).toBe(false);
        expect(mesh.toJSON()).toEqual(start);
    });

    it('a restore to a snapshot it was not marked at takes the old path and marks it', () => {
        const mesh = field(2);
        const snapshot = mesh.toJSON();
        mesh.extrudeFace(topOf(mesh, 0), 1);
        expect(restoreFromSnapshot(mesh, snapshot)).toBe(false);
        expect(mesh.toJSON()).toEqual(snapshot);
        mesh.extrudeFace(topOf(mesh, 0), 1);
        expect(restoreFromSnapshot(mesh, snapshot)).toBe(true);
        expect(mesh.toJSON()).toEqual(snapshot);
    });
});
