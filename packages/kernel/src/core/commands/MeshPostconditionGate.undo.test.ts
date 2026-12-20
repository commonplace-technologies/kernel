/**
 * The gate's undo and redo edges: they restore
 * the baseline from the command's accepted states instead of checking the
 * whole mesh again, and fall back to a whole check when those states are
 * unknown or the mesh was written outside the command loop since.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { editLane } from '../half-edge/EditLane';
import { SnapshotCommand } from './MeshCommands';
import { MeshHistory } from './MeshHistory';
import {
    setMeshPostconditionGate,
    setMeshPostconditionRefusalHandler,
    _resetMeshPostconditionGate,
    type MeshPostconditionRefusal,
} from './MeshPostconditionGate';

function splitQuad(): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    const v1 = mesh.addVertex(new Vector3(0, 0, 0));
    const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(1, 0, 0));
    const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(1, 1, 0));
    const { vertex: v4 } = mesh.makeEdgeVertex(v3, new Vector3(0, 1, 0));
    mesh.makeFaceEdge(v4, v1);
    mesh.makeFaceEdge(v1, v3);
    return mesh;
}

const addVertex = (mesh: HalfEdgeMesh, x: number) => new SnapshotCommand(mesh, () => { mesh.addVertex(new Vector3(x, x, 0)); }, 'Add Vertex');

describe('MeshPostconditionGate undo/redo (29-d)', () => {
    let refusals: MeshPostconditionRefusal[];
    beforeEach(() => {
        setMeshPostconditionGate(true);
        refusals = [];
        setMeshPostconditionRefusalHandler((r) => refusals.push(r));
    });
    afterEach(() => {
        vi.restoreAllMocks();
        _resetMeshPostconditionGate();
    });

    it('undo and redo do not check the whole mesh again', () => {
        const history = new MeshHistory();
        const mesh = splitQuad();
        history.execute(addVertex(mesh, 5));
        history.execute(addVertex(mesh, 6));
        const whole = vi.spyOn(editLane(), 'validateMesh');
        history.undo();
        history.undo();
        history.redo();
        history.redo();
        expect(whole).not.toHaveBeenCalled();
        expect(mesh.vertices.size).toBe(6);
        expect(refusals).toHaveLength(0);
    });

    it('a merged entry carries the run’s ends', () => {
        const mesh = splitQuad();
        const cm = new MeshHistory();
        cm.execute(addVertex(mesh, 5));
        cm.execute(addVertex(mesh, 6));
        cm.groupTop(2, 'Nudge');
        const whole = vi.spyOn(editLane(), 'validateMesh');
        cm.undo();
        expect(mesh.vertices.size).toBe(4);
        cm.redo();
        expect(whole).not.toHaveBeenCalled();
        expect(mesh.vertices.size).toBe(6);
    });

    it('the restored baseline is the accepted one: violations there before stay known after undo', () => {
        // A pentagon lifted at one corner: a `planar` face off its plane
        // (rule 24), damage that survives a save and a load.
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(0, 0, 0));
        const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(1, 0, 0));
        const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(2, 1, 0));
        const { vertex: v4 } = mesh.makeEdgeVertex(v3, new Vector3(1, 2, 0));
        const { vertex: v5 } = mesh.makeEdgeVertex(v4, new Vector3(0, 1, 0));
        mesh.makeFaceEdge(v5, v1);
        v3.position.z = 0.5;
        expect(editLane().validateMesh(mesh, '+1')).not.toEqual([]);
        const cm = new MeshHistory();
        cm.execute(addVertex(mesh, 5));
        cm.undo();
        cm.redo();
        cm.undo();
        // Innocent after the undo: the old damage is not counted as fresh.
        expect(cm.execute(addVertex(mesh, 7))).toBe(true);
        expect(refusals).toHaveLength(0);
    });

    it('a command the gate did not accept falls back to a whole check', () => {
        const mesh = splitQuad();
        const cm = new MeshHistory();
        setMeshPostconditionGate(false);
        cm.execute(addVertex(mesh, 5)); // unchecked: no accepted states
        setMeshPostconditionGate(true);
        const whole = vi.spyOn(editLane(), 'validateMesh');
        cm.undo();
        expect(whole).toHaveBeenCalledTimes(1);
    });
});
