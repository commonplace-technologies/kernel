/**
 * runVerb's refusal contract after the step commits: nothing loads after the commit, and nothing
 * thrown by the imprint post-step escapes the runner as a rejected
 * promise. A load that fails comes back as `load-failed` before anything
 * is built; an imprint that cannot land takes the verb's own step back,
 * and the verb refuses with the model as it was.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Vector3 } from '../math/linear';

const loader = vi.hoisted(() => ({
    impl: null as unknown,
    load: vi.fn<() => Promise<unknown>>(),
}));

vi.mock('../half-edge/CommitImprintCore', () => ({
    commitImprintImplOrNull: () => loader.impl,
    loadCommitImprint: () => loader.load(),
}));

import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { meshVerbContext } from '../commands/MeshHistory';
import { SnapshotCommand } from '../commands/MeshCommands';
import { runMeshVerb, runVerb } from './VerbCore';

const json = (m: HalfEdgeMesh) => JSON.stringify(m.toJSON());
const box = (m: HalfEdgeMesh) => { addCuboidShell(m, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) }); };
/** The imprint is told what to cut, so it asks the stand-in code only whether to cut and how. */
const SUBJECT = { imprint: { subject: { faceIds: [] } } } as const;
/** Stand-in imprint code: `cut` runs inside the imprint's own step. */
const imprintCode = (cut: (mesh: HalfEdgeMesh) => unknown, candidates: () => boolean = () => true) => ({
    hasCandidates: candidates,
    imprintCommitted: (mesh: HalfEdgeMesh) => cut(mesh),
});

beforeEach(() => {
    loader.impl = null;
    loader.load.mockReset();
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
        expect(ctx.commandManager.undoCount()).toBe(0);
    });

    it('a body that selects an imprint its spec does not declare never loads after the commit, and takes its step back', async () => {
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
        expect(r.ok).toBe(false);
        expect(r.error?.code).toBe('threw');
        expect(loader.load).not.toHaveBeenCalled();
        expect(mesh.faces.size).toBe(0);
        expect(ctx.commandManager.undoCount()).toBe(0);
    });

    it('an imprint that throws after the commit takes the step back: the verb refuses, the model as it was', async () => {
        loader.load.mockResolvedValue({});
        const asked = vi.fn(() => { throw new Error('solver blew up'); });
        loader.impl = imprintCode(() => null, asked);
        const mesh = new HalfEdgeMesh();
        const ctx = meshVerbContext(mesh);
        const before = json(mesh);
        const result = runMeshVerb(ctx, { name: 'Box', mesh, ...SUBJECT, mutate: box });
        await expect(result).resolves.toBeDefined();
        const r = await result;
        expect(r.ok).toBe(false);
        expect(asked).toHaveBeenCalledTimes(1);
        expect(r.error).toEqual(expect.objectContaining({ code: 'threw', cause: 'solver blew up' }));
        expect(r.created.faces).toHaveLength(0);
        expect(json(mesh)).toBe(before);
        expect(ctx.commandManager.undoCount()).toBe(0);
        expect(ctx.commandManager.canRedo()).toBe(false);
    });

    it('an imprint whose own step throws part-way takes the verb\'s step back with it', async () => {
        loader.load.mockResolvedValue({});
        // The imprint's own step fails part-way: the history puts it back and refuses it.
        loader.impl = imprintCode(() => { throw new Error('cut lost its way'); });
        const mesh = new HalfEdgeMesh();
        const ctx = meshVerbContext(mesh);
        const before = json(mesh);
        const r = await runMeshVerb(ctx, { name: 'Box', mesh, ...SUBJECT, mutate: box });
        expect(r.ok).toBe(false);
        expect(r.error).toEqual(expect.objectContaining({ code: 'threw', cause: 'cut lost its way' }));
        expect(json(mesh)).toBe(before);
        expect(ctx.commandManager.undoCount()).toBe(0);
    });

    it('a stop that lands inside the imprint takes the verb\'s step back and refuses canceled', async () => {
        loader.load.mockResolvedValue({});
        // The signal reads aborted once the imprint starts cutting; the
        // cut's next new vertex is a checkpoint.
        let cutting = false;
        const signal = { get aborted() { return cutting; }, reason: undefined, addEventListener() {}, removeEventListener() {} };
        loader.impl = imprintCode((m) => { cutting = true; m.addVertex(new Vector3(5, 5, 5)); });
        const mesh = new HalfEdgeMesh();
        const ctx = meshVerbContext(mesh);
        const before = json(mesh);
        const r = await runMeshVerb(ctx, { name: 'Box', mesh, ...SUBJECT, mutate: box }, { limits: { signal } });
        expect(r.ok).toBe(false);
        expect(r.error).toEqual(expect.objectContaining({ code: 'canceled', message: 'Box was canceled before it finished. Nothing was changed.' }));
        expect(json(mesh)).toBe(before);
        expect(ctx.commandManager.undoCount()).toBe(0);
    });

    it('an imprint that throws after it was folded into the verb\'s step takes both back', async () => {
        loader.load.mockResolvedValue({});
        // The imprint's step lands and is folded into the verb's; reading its report then throws.
        loader.impl = imprintCode((m) => {
            addCuboidShell(m, { min: new Vector3(3, 0, 0), max: new Vector3(4, 1, 1) });
            return { pierces: 1, cutFaces: 0, get notes(): never { throw new Error('report lost'); } };
        });
        const mesh = new HalfEdgeMesh();
        const ctx = meshVerbContext(mesh);
        const before = json(mesh);
        const r = await runMeshVerb(ctx, { name: 'Box', mesh, ...SUBJECT, mutate: box });
        expect(r.ok).toBe(false);
        expect(json(mesh)).toBe(before);
        expect(ctx.commandManager.undoCount()).toBe(0);
    });

    it('a refused imprint leaves the redo steps as they were', async () => {
        loader.load.mockResolvedValue({});
        const mesh = new HalfEdgeMesh();
        const ctx = meshVerbContext(mesh);
        const cm = ctx.commandManager;
        cm.execute(new SnapshotCommand(mesh, () => box(mesh), 'First'));
        cm.undo();
        expect(cm.canRedo()).toBe(true);
        loader.impl = imprintCode(() => { throw new Error('solver blew up'); });
        const r = await runMeshVerb(ctx, { name: 'Box', mesh, ...SUBJECT, mutate: box });
        expect(r.ok).toBe(false);
        expect(mesh.faces.size).toBe(0);
        expect(cm.canRedo()).toBe(true);
        cm.redo();
        expect(mesh.faces.size).toBe(6);
    });

    it('a history that cannot take a step back keeps it, with a notice that the crossings were not cut', async () => {
        loader.load.mockResolvedValue({});
        loader.impl = imprintCode(() => { throw new Error('solver blew up'); });
        const mesh = new HalfEdgeMesh();
        const ctx = meshVerbContext(mesh);
        const history = ctx.commandManager;
        const host = {
            ...ctx,
            commandManager: {
                execute: (c: Parameters<typeof history.execute>[0]) => history.execute(c),
                lastRefusal: () => history.lastRefusal(),
                lastStep: () => history.lastStep(),
                groupTop: (n: number, name: string) => history.groupTop(n, name),
            },
        };
        const r = await runMeshVerb(host, { name: 'Box', mesh, ...SUBJECT, mutate: box });
        expect(r.ok).toBe(true);
        expect(r.notices).toEqual([expect.objectContaining({ level: 'error', code: 'imprint.failed' })]);
        expect(r.created.faces).toHaveLength(6);
        expect(history.undoCount()).toBe(1);
    });
});
