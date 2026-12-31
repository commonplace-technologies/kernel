/**
 * ADR-037 amendment — undo goes through a checkpoint interface, and any
 * second checkpoint path runs beside the snapshot and is compared with it
 * on every command.
 */
import { afterEach, describe, it, expect, vi } from 'vitest';
import { KERNEL_SELF_CHECKS } from '../hostEnvironment';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { StrictMeshHistory } from './MeshHistory.testutil';
import { SnapshotCommand, StateChangeCommand } from './MeshCommands';
import {
    checkpointerFor,
    meshDeltaShadow,
    registerShadowCheckpointer,
    setShadowMismatchHandler,
    shadowComparisonCount,
    snapshotCheckpointer,
    type ShadowCheckpointer,
    type ShadowMismatch,
} from './KernelCheckpoint';

function box(mesh: HalfEdgeMesh, x: number): () => void {
    return () => { addCuboidShell(mesh, { min: new Vector3(x, 0, 0), max: new Vector3(x + 1, 1, 1) }); };
}

const cleanups: (() => void)[] = [];
afterEach(() => { while (cleanups.length) cleanups.pop()!(); });

/** Route mismatches to a local list for one test, then put the setup's handler back. */
function collectMismatches(): ShadowMismatch[] {
    const found: ShadowMismatch[] = [];
    const previous = setShadowMismatchHandler((m) => { found.push(m); });
    cleanups.push(() => { setShadowMismatchHandler(previous); });
    return found;
}

describe('KernelCheckpoint — the snapshot checkpointer', () => {
    it('is toJSON() / fromJSON() and nothing else', () => {
        const mesh = new HalfEdgeMesh();
        box(mesh, 0)();
        expect(checkpointerFor(mesh)).toBe(snapshotCheckpointer);
        const toJSON = vi.spyOn(mesh, 'toJSON');
        const token = snapshotCheckpointer.checkpoint(mesh);
        expect(toJSON).toHaveBeenCalledTimes(1);
        expect(token).toBe(toJSON.mock.results[0].value);
        const fromJSON = vi.spyOn(mesh, 'fromJSON');
        snapshotCheckpointer.restore(mesh, token);
        expect(fromJSON).toHaveBeenCalledTimes(1);
        expect(fromJSON.mock.calls[0][0]).toBe(token);
    });
});

// Shadows run only with the kernel's self-checks (`SHADOWS_ALLOWED`); a shipped kernel registers none.
describe.skipIf(!KERNEL_SELF_CHECKS)('KernelCheckpoint — shadow checkpoints', () => {
    it('a registered shadow is compared on every execute, undo and redo, and adds no toJSON', () => {
        const takes: string[] = [];
        const restores: string[] = [];
        const counting: ShadowCheckpointer<unknown> = {
            name: 'counting',
            take: (before, after) => { takes.push('take'); return { before, after }; },
            restore: (_from, record, direction) => {
                restores.push(direction);
                const r = record as { before: unknown; after: unknown };
                return direction === 'forward' ? r.after : r.before;
            },
        };
        cleanups.push(registerShadowCheckpointer(counting));
        const found = collectMismatches();

        const mesh = new HalfEdgeMesh();
        const cm = new StrictMeshHistory();
        const toJSON = vi.spyOn(mesh, 'toJSON');
        for (let i = 0; i < 3; i++) cm.execute(new SnapshotCommand(mesh, box(mesh, i * 3), `Box ${i}`));
        // The first command takes its before-state whole; every
        // after-state is built from the change journal (plan 070 slice 8);
        // the shadow takes none of its own.
        expect(toJSON).toHaveBeenCalledTimes(1);
        expect(takes).toHaveLength(3);
        cm.undo();
        cm.undo();
        cm.redo();
        // One record per command, both directions on every one of six steps.
        expect(takes).toHaveLength(3);
        expect(restores).toHaveLength(12);
        expect(found).toEqual([]);

        // StateChangeCommand keeps both tokens too.
        const before = mesh.toJSON();
        box(mesh, 20)();
        cm.execute(new StateChangeCommand(mesh, before, mesh.toJSON(), 'drag'));
        expect(takes).toHaveLength(4);
    });

    it('a shadow that does not restore the snapshot is reported, and changes nothing', () => {
        const stale: ShadowCheckpointer<null> = {
            name: 'stale',
            take: () => null,
            restore: (from) => from,
        };
        cleanups.push(registerShadowCheckpointer(stale));
        const found = collectMismatches();

        const mesh = new HalfEdgeMesh();
        const cm = new StrictMeshHistory();
        expect(cm.execute(new SnapshotCommand(mesh, box(mesh, 0), 'Box'))).toBe(true);
        const after = JSON.stringify(mesh.toJSON());
        cm.undo();
        expect(mesh.faces.size).toBe(0);
        cm.redo();
        expect(JSON.stringify(mesh.toJSON())).toBe(after);
        const mine = found.filter((m) => m.shadow === 'stale');
        expect(mine.map((m) => `${m.action}/${m.direction}`)).toEqual([
            'execute/forward', 'execute/inverse', 'undo/forward', 'undo/inverse', 'redo/forward', 'redo/inverse',
        ]);
        expect(found.filter((m) => m.shadow !== 'stale')).toEqual([]);
    });

    it('the mesh delta restores what the snapshot holds through settled history', () => {
        // Registered by the test setup; registering again is a no-op.
        cleanups.push(registerShadowCheckpointer(meshDeltaShadow));
        const found = collectMismatches();
        const mesh = new HalfEdgeMesh();
        const cm = new StrictMeshHistory();
        const start = shadowComparisonCount();
        const commands: SnapshotCommand[] = [];
        for (let i = 0; i < 5; i++) {
            const c = new SnapshotCommand(mesh, box(mesh, i * 3), `Box ${i}`);
            cm.execute(c);
            commands.push(c);
        }
        // Down through settled commands (each replays its delta) and back up.
        for (let i = 0; i < 5; i++) cm.undo();
        for (let i = 0; i < 5; i++) cm.redo();
        expect(commands.slice(0, 4).every((c) => c.isSettled)).toBe(true);
        expect(shadowComparisonCount() - start).toBe(15 * 2);
        expect(found).toEqual([]);
    });
});
