/**
 * The write-time gate (ADR-080 W13) let a
 * corrupting step through in four ways. Each test below fails on the
 * code before the fix and passes with the hole closed.
 *
 *  1. `faceOffsetStep` ran its `ExtrudeStateChangeCommand` with the mesh
 *     already at the after-state, so the gate's baseline was taken on the
 *     result (whole check), or the command wrote nothing (scoped check).
 *  2. A scoped check passed a command whose writes the journal could not
 *     see (`fromJSON` clears the maps: `StateChangeCommand`,
 *     `stateChangeStep`, a `SnapshotCommand` that loads a result whole as
 *     `combineVerb` does).
 *  3. (`MeshPostconditionGate.loading.test.ts`) the first command on a
 *     mesh too large to check whole ran unchecked while the scoped
 *     validator loaded.
 *  4. A scoped refusal found to be old put the command back without the
 *     passes that follow a command (`finishMeshStep`).
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { HalfEdgeMesh, type HalfEdge } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { faceOffsetStep, type OffsetNotice } from '../scene/OffsetCore';
import { snapshotForRestore } from '../half-edge/RestoreInPlace';
import { stateChangeStep } from '../verbs/stateChangeStep';
import type { Command } from './Command';
import { commandPasses, registerCommandPasses } from './CommandPassLane';
import { ExtrudeStateChangeCommand, SnapshotCommand, StateChangeCommand } from './MeshCommands';
import { MeshHistory } from './MeshHistory';
import {
    _resetMeshPostconditionGate,
    _setMeshPostconditionMaxVertices,
    loadMeshPostconditionScoped,
    setMeshPostconditionGate,
    setMeshPostconditionRefusalHandler,
    type MeshPostconditionRefusal,
} from './MeshPostconditionGate';

/** A twin that does not point back: a corruption a saved state keeps. */
function corruptTwin(mesh: HalfEdgeMesh): HalfEdge {
    const hs = [...mesh.halfEdges.values()];
    const h = hs.find((x) => x.face)!;
    h.twin = hs.find((x) => x !== h && x !== h.twin && x.twin !== h)!;
    return h;
}

/** A unit cuboid; with `large`, enough loose points that the gate checks it by scope. */
function cuboid(large: boolean): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
    if (large) {
        _setMeshPostconditionMaxVertices(200);
        for (let i = 0; i < 201; i++) mesh.addVertex(new Vector3(10 + (i % 100), Math.floor(i / 100), 5));
    }
    return mesh;
}

/** A unit square sheet (its push makes a box: new faces, so the entity counts change). */
function sheet(large: boolean): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    const v0 = mesh.addVertex(new Vector3(0, 0, 0));
    const { vertex: v1 } = mesh.makeEdgeVertex(v0, new Vector3(1, 0, 0));
    const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(1, 1, 0));
    const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(0, 1, 0));
    mesh.makeFaceEdge(v3, v0);
    if (large) {
        _setMeshPostconditionMaxVertices(200);
        for (let i = 0; i < 201; i++) mesh.addVertex(new Vector3(10 + (i % 100), Math.floor(i / 100), 5));
    }
    return mesh;
}

function onlyFace(mesh: HalfEdgeMesh) {
    return [...mesh.faces.values()][0];
}

const MODES = [['whole', false], ['scoped', true]] as const;

describe('W13 gate holes', () => {
    let refusals: MeshPostconditionRefusal[];

    beforeAll(() => loadMeshPostconditionScoped());
    beforeEach(() => {
        setMeshPostconditionGate(true);
        refusals = [];
        setMeshPostconditionRefusalHandler((r) => refusals.push(r));
    });
    afterEach(() => _resetMeshPostconditionGate());

    describe.each(MODES)('1. a face push is judged against its before-state (%s check)', (_mode, large) => {
        it('a push whose result is corrupt is refused and rolled back', () => {
            const mesh = sheet(large);
            const cm = new MeshHistory();
            // A first command, so the gate holds a baseline before the push.
            expect(cm.execute(new SnapshotCommand(mesh, () => { mesh.addVertex(new Vector3(-5, -5, -5)); }, 'Point'))).toBe(true);
            const startState = snapshotForRestore(mesh);
            const before = JSON.stringify(startState);
            const step = faceOffsetStep(mesh, {
                faceId: onlyFace(mesh).id, distance: 0.5, shear: new Vector3(), startState,
                operandSign: () => '+1',
                metadata: { loopPositions: [], normal: new Vector3(0, 0, 1), distance: 0.5, operandSign: '+1' },
            }, {
                formatDistance: String,
                notify: (n: OffsetNotice) => { throw new Error(`refused before the gate: ${n.code}`); },
                execute: (c) => cm.execute(c),
                // A defect the push's own check missed, after it ran.
                stampSince: () => { corruptTwin(mesh); },
            });
            expect(step.applied).toBe(true);
            expect(step.committed).toBe(false);
            expect(cm.lastRefusal()?.kind).toBe('postcondition');
            expect(JSON.stringify(mesh.toJSON())).toBe(before);
        });

        it('a clean push commits, and its top face is the live one', () => {
            const mesh = sheet(large);
            const cm = new MeshHistory();
            const startState = snapshotForRestore(mesh);
            const step = faceOffsetStep(mesh, {
                faceId: onlyFace(mesh).id, distance: 0.5, shear: new Vector3(), startState,
                operandSign: () => '+1',
                metadata: { loopPositions: [], normal: new Vector3(0, 0, 1), distance: 0.5, operandSign: '+1' },
            }, { formatDistance: String, execute: (c) => cm.execute(c) });
            expect(step.committed).toBe(true);
            expect(cm.lastRefusal()).toBeNull();
            if (step.top) expect(mesh.faces.get(step.top.id)).toBe(step.top);
            expect(cm.canUndo()).toBe(true);
        });
    });

    describe('2. a scoped check sees what a command that reloads the mesh wrote', () => {
        /** The mesh's state with a twin corrupted, the mesh left as it was. */
        function corruptState(mesh: HalfEdgeMesh): unknown {
            const before = mesh.toJSON();
            corruptTwin(mesh);
            const after = mesh.toJSON();
            mesh.fromJSON(before);
            return after;
        }

        const commands: [string, (mesh: HalfEdgeMesh, after: unknown) => Command][] = [
            ['StateChangeCommand', (mesh, after) => new StateChangeCommand(mesh, mesh.toJSON(), after, 'Change')],
            ['ExtrudeStateChangeCommand', (mesh, after) => new ExtrudeStateChangeCommand(mesh, mesh.toJSON(), after, {
                loopPositions: [], normal: new Vector3(0, 0, 1), distance: 1, operandSign: '+1',
            })],
            // How a combine verb commits (`combineVerb`: the result loaded whole).
            ['a SnapshotCommand that loads its result', (mesh, after) => new SnapshotCommand(mesh, () => mesh.fromJSON(after), 'Unite')],
        ];

        it.each(commands)('%s: a corrupting one is refused', (_name, make) => {
            const mesh = cuboid(true);
            const history = new MeshHistory();
            expect(history.execute(new SnapshotCommand(mesh, () => { mesh.addVertex(new Vector3(-5, -5, -5)); }, 'Point'))).toBe(true);
            const before = JSON.stringify(mesh.toJSON());
            expect(history.execute(make(mesh, corruptState(mesh)))).toBe(false);
            expect(history.lastRefusal()?.kind).toBe('postcondition');
            expect(JSON.stringify(mesh.toJSON())).toBe(before);
        });

        it.each(commands)('%s: a clean one commits, beside corruption that was there before (never brick)', (_name, make) => {
            const mesh = cuboid(true);
            corruptTwin(mesh);
            const history = new MeshHistory();
            const pre = new Set(validateMesh(mesh));
            const clean = (() => {
                const b = mesh.toJSON();
                for (const v of mesh.vertices.values()) if (!v.halfEdge) { v.position.y += 0.5; break; }
                const a = mesh.toJSON();
                mesh.fromJSON(b);
                return a;
            })();
            expect(history.execute(make(mesh, clean)), JSON.stringify(history.lastRefusal())).toBe(true);
            expect(validateMesh(mesh).filter((v) => !pre.has(v))).toEqual([]);
        });

        it('stateChangeStep: a corrupting edit is refused', () => {
            const mesh = cuboid(true);
            const history = new MeshHistory();
            expect(history.execute(new SnapshotCommand(mesh, () => { mesh.addVertex(new Vector3(-5, -5, -5)); }, 'Point'))).toBe(true);
            const before = JSON.stringify(mesh.toJSON());
            const { committed } = stateChangeStep(history, mesh, 'Merge', () => corruptTwin(mesh));
            expect(committed).toBe(false);
            expect(history.lastRefusal()?.kind).toBe('postcondition');
            expect(JSON.stringify(mesh.toJSON())).toBe(before);
        });
    });

    describe('4. a command put back after a scoped refusal goes through the passes again', () => {
        let restore: (() => void) | null = null;
        afterEach(() => { restore?.(); restore = null; });

        it('the curve pass runs on the re-executed result', () => {
            const mesh = cuboid(true);
            // Old corruption where the command writes: the scoped check
            // reports it, finds it in the before-state, and puts the command back.
            const h = corruptTwin(mesh);
            const marker = mesh.addVertex(new Vector3(-7, -7, -7));
            const passes = commandPasses();
            registerCommandPasses({
                ...passes,
                // A pass that repairs what the command leaves (as the curve pass re-fits an arc).
                reconcileDerivedCurves: (target) => {
                    if (marker.position.x === 99) marker.position.x = -7;
                    return passes.reconcileDerivedCurves(target);
                },
            });
            restore = () => registerCommandPasses(passes);
            const command: Command = {
                name: 'Nudge',
                validationTarget: mesh,
                execute: () => { h.vertex.position.x += 0.001; marker.position.x = 99; },
                undo: () => { h.vertex.position.x -= 0.001; marker.position.x = -7; },
                refreshAfterState: () => {},
            };
            const history = new MeshHistory();
            expect(history.execute(command), JSON.stringify(history.lastRefusal())).toBe(true);
            expect(marker.position.x).toBe(-7);
        });
    });
});
