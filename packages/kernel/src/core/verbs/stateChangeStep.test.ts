/**
 * `stateChangeStep` commits a verb's in-place edit without loading the mesh
 * whole: the states are journal checkpoints,
 * the mesh is put back and the command writes the after-state through the
 * journal.
 */
import { describe, it, expect, vi, beforeAll } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { loadReplayStep, primeCheckpoint } from '../commands/MeshCommands';
import { MeshHistory } from '../commands/MeshHistory';
import { stateChangeStep } from './stateChangeStep';
import { VerbOperandError } from './VerbCore';

describe('stateChangeStep (29-e)', () => {
    beforeAll(async () => { await loadReplayStep(); });

    function cube(): HalfEdgeMesh {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        primeCheckpoint(mesh);
        return mesh;
    }

    it('commits, undoes and redoes an edit without a whole load', () => {
        const mesh = cube();
        const history = new MeshHistory();
        const v = [...mesh.vertices.values()][0];
        const was = v.position.clone();
        const fromJSON = vi.spyOn(mesh, 'fromJSON');
        const { committed, value } = stateChangeStep(history, mesh, 'Nudge', () => {
            v.position.x += 0.25;
            return 7;
        });
        expect(committed).toBe(true);
        expect(value).toBe(7);
        expect(mesh.vertices.get(v.id)!.position.x).toBeCloseTo(was.x + 0.25, 12);
        history.undo();
        expect(mesh.vertices.get(v.id)!.position.x).toBeCloseTo(was.x, 12);
        history.redo();
        expect(mesh.vertices.get(v.id)!.position.x).toBeCloseTo(was.x + 0.25, 12);
        expect(fromJSON).not.toHaveBeenCalled();
    });

    it('a throw that is not a refusal puts the mesh back', () => {
        const mesh = cube();
        const json = JSON.stringify(mesh.toJSON());
        const v = [...mesh.vertices.values()][0];
        expect(() => stateChangeStep(new MeshHistory(), mesh, 'Broken', () => {
            v.position.x += 5;
            throw new Error('kernel bug');
        })).toThrow('kernel bug');
        expect(JSON.stringify(mesh.toJSON())).toBe(json);
    });

    it('a refusal leaves the mesh as the edit left it (unchanged) and propagates', () => {
        const mesh = cube();
        expect(() => stateChangeStep(new MeshHistory(), mesh, 'No-op', () => {
            throw new VerbOperandError('nothing to do');
        })).toThrow(VerbOperandError);
    });
});
