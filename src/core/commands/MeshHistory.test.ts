import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import '../half-edge/CurvedSurfaceBuilders';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { validateMesh } from '../half-edge/MeshValidator';
import { cuboid } from '../verbs/cuboidVerb';
import { SnapshotCommand } from './MeshCommands';
import { isMeshPostconditionGateEnabled, quietMeshPostconditionChannels, setMeshPostconditionGate, setMeshPostconditionRefusalHandler } from './MeshPostconditionGate';
import { MeshHistory, meshVerbContext } from './MeshHistory';

const BOX = {
    base: { shape: 'rectangle' as const, corners: [[0, 0, 0], [2, 0, 0], [2, 1, 0], [0, 1, 0]] as [number[], number[], number[], number[]] },
    height: 3,
};

describe('MeshHistory: one mesh, no app (plan 132)', () => {
    let was = false;
    beforeEach(() => { was = isMeshPostconditionGateEnabled(); setMeshPostconditionGate(true); });
    afterEach(() => { setMeshPostconditionGate(was); });

    it('a verb commits through it, and undo and redo walk the step', async () => {
        const mesh = new HalfEdgeMesh();
        const ctx = meshVerbContext(mesh);
        const made = await cuboid(ctx, BOX as never);
        expect(made.ok).toBe(true);
        expect(mesh.faces.size).toBe(6);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(ctx.commandManager.lastStep()).not.toBeNull();

        expect(ctx.commandManager.undo()).toBe(true);
        expect(mesh.faces.size).toBe(0);
        expect(ctx.commandManager.undo()).toBe(false);
        expect(ctx.commandManager.redo()).toBe(true);
        expect(mesh.faces.size).toBe(6);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
    });

    it('a step that breaks the mesh is refused and the mesh is as it was', async () => {
        const mesh = new HalfEdgeMesh();
        const history = new MeshHistory();
        await cuboid(meshVerbContext(mesh, history), BOX as never);
        const before = JSON.stringify(mesh.toJSON());

        const committed = history.execute(new SnapshotCommand(mesh, () => {
            const h = [...mesh.halfEdges.values()][0];
            h.twin!.twin = null;
        }, 'break a twin'));

        expect(committed).toBe(false);
        expect(history.lastRefusal()?.kind).toBe('postcondition');
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
        expect(history.lastStep()?.name).not.toBe('break a twin');
    });

    it('a refusal on a quiet mesh (a dry run\'s copy) is not reported on the gate\'s channel (review)', async () => {
        const reported: string[] = [];
        setMeshPostconditionRefusalHandler((r) => { reported.push(r.commandName); });
        try {
            for (const quiet of [false, true]) {
                const mesh = new HalfEdgeMesh();
                const history = new MeshHistory();
                await cuboid(meshVerbContext(mesh, history), BOX as never);
                if (quiet) quietMeshPostconditionChannels(mesh);
                const committed = history.execute(new SnapshotCommand(mesh, () => {
                    [...mesh.halfEdges.values()][0].twin!.twin = null;
                }, quiet ? 'quiet' : 'loud'));
                expect(committed).toBe(false);
                expect(history.lastRefusal()?.kind).toBe('postcondition');
            }
            expect(reported).toEqual(['loud']);
        } finally {
            setMeshPostconditionRefusalHandler(null);
        }
    });

    it('an edit guard refuses a step as read-only and puts it back', async () => {
        const mesh = new HalfEdgeMesh();
        const seen: unknown[] = [];
        const history = new MeshHistory({ editGuard: { before: () => 'before', check: (_c, b) => { seen.push(b); return { report: () => undefined }; } } });
        const made = await cuboid(meshVerbContext(mesh, history), BOX as never);
        expect(made.ok).toBe(false);
        expect(made.error?.code).toBe('read-only-context');
        expect(history.lastRefusal()?.kind).toBe('read-only');
        expect(mesh.faces.size).toBe(0);
        expect(seen).toEqual(['before']);
    });

    it('a step that throws is put back and reported', () => {
        const mesh = new HalfEdgeMesh();
        const history = new MeshHistory();
        const committed = history.execute(new SnapshotCommand(mesh, () => { throw new Error('no'); }, 'throws'));
        expect(committed).toBe(false);
        expect(history.lastRefusal()).toMatchObject({ kind: 'threw' });
        expect(history.canUndo()).toBe(false);
    });

    it('groupTop folds steps into one', async () => {
        const mesh = new HalfEdgeMesh();
        const ctx = meshVerbContext(mesh);
        await cuboid(ctx, BOX as never);
        await cuboid(ctx, { ...BOX, base: { ...BOX.base, corners: [[5, 0, 0], [7, 0, 0], [7, 1, 0], [5, 1, 0]] } } as never);
        expect(mesh.faces.size).toBe(12);
        expect(ctx.commandManager.groupTop(2, 'two boxes')?.name).toBe('two boxes');
        ctx.commandManager.undo();
        expect(mesh.faces.size).toBe(0);
        expect(ctx.commandManager.groupTop(3, 'none')).toBeNull();
    });

    // A headless session keeps a bounded history of deltas.
    describe('a long session', () => {
        const step = (mesh: HalfEdgeMesh, i: number) => new SnapshotCommand(mesh, () => {
            addCuboidShell(mesh, { min: new Vector3(i * 3, 0, 0), max: new Vector3(i * 3 + 1, 1, 1) });
        }, `Box ${i}`);

        it('settles every step under the top, as the app history does', () => {
            const mesh = new HalfEdgeMesh();
            const h = new MeshHistory();
            const steps: SnapshotCommand[] = [];
            for (let i = 0; i < 4; i++) { const c = step(mesh, i); expect(h.execute(c)).toBe(true); steps.push(c); }
            expect(steps.map((c) => c.isSettled)).toEqual([true, true, true, false]);
            h.undo();
            h.undo();
            expect(steps.map((c) => c.isSettled)).toEqual([true, true, false, true]);
        });

        it('keeps at most maxStackSize steps, and undoes each kept one to the state it left', () => {
            const mesh = new HalfEdgeMesh();
            const h = new MeshHistory({ maxStackSize: 5 });
            const states: string[] = [JSON.stringify(mesh.toJSON())];
            for (let i = 0; i < 8; i++) { expect(h.execute(step(mesh, i))).toBe(true); states.push(JSON.stringify(mesh.toJSON())); }
            let undone = 0;
            while (h.undo()) {
                undone++;
                expect(JSON.stringify(mesh.toJSON())).toBe(states[8 - undone]);
            }
            expect(undone).toBe(5);
            while (h.redo()) { /* walk back up */ }
            expect(JSON.stringify(mesh.toJSON())).toBe(states[8]);
        });

        it('defaults to the app history\'s 50', () => {
            expect(new MeshHistory().maxStackSize).toBe(50);
        });
    });
});

describe('a host that still uses the earlier names (until 0.2.0)', () => {
    it('runs a verb on a document of getRoot/getDefinitionFromPath and an executor of peekLastCommand', async () => {
        const mesh = new HalfEdgeMesh();
        const history = new MeshHistory();
        const root = { geometry: mesh };
        const commandManager = {
            execute: (c: Parameters<MeshHistory['execute']>[0]) => history.execute(c),
            lastRefusal: () => history.lastRefusal(),
            peekLastCommand: () => history.lastStep(),
            groupTop: (n: number, name: string) => history.groupTop(n, name),
        };
        const ctx = {
            commandManager,
            sceneGraph: { getRoot: () => root, getDefinitionFromPath: () => undefined, getActiveCamera: () => undefined },
            activePath: [],
        };
        const made = await cuboid(ctx, BOX as never);
        expect(made.ok).toBe(true);
        expect(mesh.faces.size).toBe(6);
        expect(history.undoCount()).toBe(1);
        expect(history.getUndoStackSize()).toBe(1);
        expect(history.recentSteps(5)).toEqual(history.getRecentHistory(5));
        expect(history.peekLastCommand()).toBe(history.lastStep());
    });
});
