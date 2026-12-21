/**
 * The first command on a mesh too
 * large to check whole ran unchecked while the scoped validator loaded
 * (`enterScoped` answered `'loading'`). It is checked whole instead.
 *
 * Runs before the validator is loaded, so in the isolated project
 * (`tests/test-setup/beforeLoadFiles.ts`).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { MeshHistory } from './MeshHistory';
import { SnapshotCommand } from './MeshCommands';
import {
    _resetMeshPostconditionGate,
    _setMeshPostconditionMaxVertices,
    getMeshPostconditionStatus,
    loadMeshPostconditionScoped,
    setMeshPostconditionGate,
} from './MeshPostconditionGate';

function largeCuboid(): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
    for (let i = 0; i < 201; i++) mesh.addVertex(new Vector3(10 + (i % 100), Math.floor(i / 100), 5));
    return mesh;
}

/** A twin that does not point back. */
function corruptTwin(mesh: HalfEdgeMesh): void {
    const hs = [...mesh.halfEdges.values()];
    const h = hs.find((x) => x.face)!;
    h.twin = hs.find((x) => x !== h && x !== h.twin && x.twin !== h)!;
}

describe('W13 gate: the first command while the scoped validator loads', () => {
    afterEach(() => _resetMeshPostconditionGate());

    it('is checked whole: a corrupting one is refused', async () => {
        setMeshPostconditionGate(true);
        _setMeshPostconditionMaxVertices(200);
        const mesh = largeCuboid();
        const history = new MeshHistory();
        const before = JSON.stringify(mesh.toJSON());
        expect(history.execute(new SnapshotCommand(mesh, () => corruptTwin(mesh), 'Corrupt'))).toBe(false);
        expect(history.lastRefusal()?.kind).toBe('postcondition');
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
        expect(getMeshPostconditionStatus(mesh)).toEqual({ armed: true, reason: null });

        // Once loaded, the next command is checked by scope, and still refused.
        await loadMeshPostconditionScoped();
        expect(history.execute(new SnapshotCommand(mesh, () => corruptTwin(mesh), 'Corrupt'))).toBe(false);
        expect(history.lastRefusal()?.kind).toBe('postcondition');
        expect(history.execute(new SnapshotCommand(mesh, () => { mesh.addVertex(new Vector3(-1, -1, -1)); }, 'Point'))).toBe(true);
    });
});
