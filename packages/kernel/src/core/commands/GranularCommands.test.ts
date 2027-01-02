import { describe, it, expect, vi } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { StrictMeshHistory } from './MeshHistory.testutil';
import { AddVerticesCommand } from './GranularCommands';

// ---------------------------------------------------------------------------
// AddVerticesCommand
// ---------------------------------------------------------------------------

describe('AddVerticesCommand', () => {
    it('adds vertices on execute', () => {
        const mesh = new HalfEdgeMesh();
        const cmd = new AddVerticesCommand(mesh, [
            { position: new Vector3(0, 0, 0) },
            { position: new Vector3(1, 0, 0) },
        ]);

        cmd.execute();

        expect(mesh.vertices.size).toBe(2);
        const ids = cmd.getCreatedIds();
        expect(ids).toHaveLength(2);
        for (const id of ids) {
            expect(mesh.vertices.has(id)).toBe(true);
        }
    });

    it('removes vertices on undo', () => {
        const mesh = new HalfEdgeMesh();
        const cmd = new AddVerticesCommand(mesh, [
            { position: new Vector3(0, 0, 0) },
        ]);

        cmd.execute();
        expect(mesh.vertices.size).toBe(1);

        cmd.undo();
        expect(mesh.vertices.size).toBe(0);
    });

    it('works correctly through the command manager undo/redo cycle', () => {
        const mesh = new HalfEdgeMesh();
        const mgr = new StrictMeshHistory();
        const cmd = new AddVerticesCommand(mesh, [
            { position: new Vector3(1, 2, 3) },
        ]);

        mgr.execute(cmd);
        expect(mesh.vertices.size).toBe(1);
        const ids = [...cmd.getCreatedIds()];

        mgr.undo();
        expect(mesh.vertices.size).toBe(0);

        mgr.redo();
        expect(mesh.vertices.size).toBe(1);
        expect([...mesh.vertices.keys()]).toEqual(ids);
        expect([...cmd.getCreatedIds()]).toEqual(ids);
    });

    it('an undo after a run stopped part way removes what the run made', () => {
        const mesh = new HalfEdgeMesh();
        const cmd = new AddVerticesCommand(mesh, [
            { position: new Vector3(0, 0, 0) },
            { position: new Vector3(1, 0, 0) },
        ]);
        const add = mesh.addVertex.bind(mesh);
        let calls = 0;
        vi.spyOn(mesh, 'addVertex').mockImplementation((p, o) => {
            if (++calls === 2) throw new Error('stopped');
            return add(p, o);
        });
        expect(() => cmd.execute()).toThrow('stopped');
        cmd.undo();
        expect(mesh.vertices.size).toBe(0);
    });

    it('handles empty specs gracefully', () => {
        const mesh = new HalfEdgeMesh();
        const cmd = new AddVerticesCommand(mesh, []);

        cmd.execute();
        expect(mesh.vertices.size).toBe(0);

        cmd.undo();
        expect(mesh.vertices.size).toBe(0);
    });
});
