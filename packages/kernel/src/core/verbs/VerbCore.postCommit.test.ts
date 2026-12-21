/**
 * runVerb's refusal contract after the step commits: nothing loads after the commit, and nothing
 * thrown by the imprint post-step escapes the runner as a rejected
 * promise. A load that fails comes back as `load-failed` before anything
 * is built; an imprint that cannot run leaves the verb's own step and
 * says so in a notice.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Vector3 } from '../math/linear';

const loader = vi.hoisted(() => ({
    impl: null as unknown,
    load: vi.fn<() => Promise<unknown>>(),
    run: vi.fn(),
}));

vi.mock('../half-edge/CommitImprintCore', () => ({
    commitImprintImplOrNull: () => loader.impl,
    loadCommitImprint: () => loader.load(),
}));
vi.mock('../commands/CommitImprintStep', () => ({
    runCommitImprint: (...args: unknown[]) => loader.run(...args),
}));

import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { meshVerbContext } from '../commands/MeshHistory';
import { SnapshotCommand } from '../commands/MeshCommands';
import { runMeshVerb, runVerb } from './VerbCore';

const json = (m: HalfEdgeMesh) => JSON.stringify(m.toJSON());
const box = (m: HalfEdgeMesh) => { addCuboidShell(m, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) }); };

beforeEach(() => {
    loader.impl = null;
    loader.load.mockReset();
    loader.run.mockReset();
});

describe('runVerb after the step commits', () => {
    it('a spec imprint whose loader rejects refuses with load-failed before the step runs', async () => {
        loader.load.mockRejectedValue(new Error('chunk 404'));
        const mesh = new HalfEdgeMesh();
        const ctx = meshVerbContext(mesh);
        const before = json(mesh);
        const mutate = vi.fn(box);
        const r = await runMeshVerb(ctx, { name: 'Box', mesh, imprint: { kind: 'drawn' }, mutate });
        expect(r.ok).toBe(false);
        expect(r.error?.code).toBe('load-failed');
        expect(mutate).not.toHaveBeenCalled();
        expect(json(mesh)).toBe(before);
        expect(ctx.commandManager.getUndoStackSize()).toBe(0);
    });

    it('a body that selects an imprint its spec does not declare never loads after the commit', async () => {
        loader.load.mockRejectedValue(new Error('chunk 404'));
        const mesh = new HalfEdgeMesh();
        const ctx = meshVerbContext(mesh);
        const result = runVerb(ctx, {
            name: 'Box',
            mesh,
            body: () => ({
                committed: ctx.commandManager.execute(new SnapshotCommand(mesh, () => box(mesh), 'Box')),
                imprint: { kind: 'drawn' as const },
            }),
        });
        await expect(result).resolves.toBeDefined();
        const r = await result;
        expect(r.ok).toBe(true);
        expect(loader.load).not.toHaveBeenCalled();
        expect(loader.run).not.toHaveBeenCalled();
        expect(r.notices.map((n) => n.code)).toEqual(['imprint.undeclared']);
        expect(mesh.faces.size).toBe(6);
        expect(ctx.commandManager.getUndoStackSize()).toBe(1);
    });

    it('an imprint that throws after the commit comes back as a notice, the step kept', async () => {
        loader.load.mockResolvedValue({});
        loader.impl = {};
        loader.run.mockImplementation(() => { throw new Error('solver blew up'); });
        const mesh = new HalfEdgeMesh();
        const ctx = meshVerbContext(mesh);
        const result = runMeshVerb(ctx, { name: 'Box', mesh, imprint: { kind: 'drawn' }, mutate: box });
        await expect(result).resolves.toBeDefined();
        const r = await result;
        expect(r.ok).toBe(true);
        expect(loader.run).toHaveBeenCalledTimes(1);
        expect(r.notices).toEqual([expect.objectContaining({ level: 'error', code: 'imprint.failed' })]);
        expect(r.created.faces).toHaveLength(6);
        expect(ctx.commandManager.getUndoStackSize()).toBe(1);
        ctx.commandManager.undo();
        expect(mesh.faces.size).toBe(0);
    });
});
