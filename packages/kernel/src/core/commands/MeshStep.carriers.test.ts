/**
 * The carrier pass after a step (`MeshStep.finishMeshStep`, `CarrierSync.ts`)
 * leaves the rest of the step as it was: a step that broke a face loop is
 * still the W13 gate's to refuse, and a state change re-recorded after a
 * pass that wrote an entity (the host's active tags, ADR-128 D4) redoes
 * with what that pass wrote.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { validateMesh } from '../half-edge/MeshValidator';
import { SnapshotCommand, StateChangeCommand } from './MeshCommands';
import { MeshHistory } from './MeshHistory';
import { _resetMeshPostconditionGate, setMeshPostconditionGate, setMeshPostconditionRefusalHandler, type MeshPostconditionRefusal } from './MeshPostconditionGate';

function boxes(): { mesh: HalfEdgeMesh; history: MeshHistory } {
    const mesh = new HalfEdgeMesh();
    const history = new MeshHistory();
    for (let i = 0; i < 2; i++) history.execute(new SnapshotCommand(mesh, () => addCuboidShell(mesh, { min: new Vector3(i * 3, 0, 0), max: new Vector3(i * 3 + 1, 1, 1) }), `Box ${i}`));
    expect(mesh.records.carriers.empty).toBe(false);
    return { mesh, history };
}

describe('the carrier pass after a step', () => {
    let refusals: MeshPostconditionRefusal[];
    beforeEach(() => {
        setMeshPostconditionGate(true);
        refusals = [];
        setMeshPostconditionRefusalHandler((r) => refusals.push(r));
    });
    afterEach(() => _resetMeshPostconditionGate());

    it('leaves a step that cut a face loop open to the gate, which refuses it', () => {
        const { mesh, history } = boxes();
        const before = JSON.stringify(mesh.toJSON());
        const done = history.execute(new SnapshotCommand(mesh, () => {
            mesh.addVertex(new Vector3(9, 9, 9));
            [...mesh.faces.values()][0].outerLoop!.next = null as never;
        }, 'Corrupting Gesture'));
        expect(done).toBe(false);
        expect(refusals).toHaveLength(1);
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
        expect(validateMesh(mesh)).toEqual([]);
        // The next step reads the carriers whole again and keeps them right.
        expect(history.execute(new SnapshotCommand(mesh, () => addCuboidShell(mesh, { min: new Vector3(6, 0, 0), max: new Vector3(7, 1, 1) }), 'Box 2'))).toBe(true);
        expect(mesh.records.carriers.ofFace.size).toBe(mesh.faces.size);
    });

    it('redoes a state change with what a pass after it wrote into an entity', () => {
        const mesh = new HalfEdgeMesh();
        const history = new MeshHistory();
        const before = mesh.toJSON();
        const vs = [[0, 0], [4, 0], [4, 4], [0, 4]].map(([x, y]) => mesh.addVertex(new Vector3(x, y, 0)));
        for (let i = 0; i < 4; i++) mesh.makeFaceEdge(vs[i], vs[(i + 1) % 4]);
        const after = mesh.toJSON();
        const drawn = [...mesh.faces.keys()];
        mesh.fromJSON(before);
        /** As the host's command manager runs one: its active tags written into the new faces, then re-recorded. */
        class TaggedDraw extends StateChangeCommand {
            execute(): void {
                super.execute();
                for (const id of drawn) mesh.faces.get(id)!.tags = ['a'];
                this.rerecordAfterState();
            }
        }
        const step = new TaggedDraw(mesh, before, after, 'Draw');
        expect(history.execute(step)).toBe(true);
        const committed = JSON.stringify(mesh.toJSON());
        // The state the step keeps for redo is the model as it committed, tags and all.
        expect(JSON.stringify(step.peekAfterState())).toBe(committed);
        history.undo();
        expect(mesh.faces.size).toBe(0);
        history.redo();
        expect(drawn.map((id) => mesh.faces.get(id)?.tags)).toEqual(drawn.map(() => ['a']));
        expect(JSON.stringify(mesh.toJSON())).toBe(committed);
        history.undo();
        history.redo();
        expect(drawn.map((id) => mesh.faces.get(id)?.tags)).toEqual(drawn.map(() => ['a']));
    });
});
