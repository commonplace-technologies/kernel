/**
 * A caller stops a verb with `signal` or `timeLimit` (`WorkLimits.ts`):
 * the verb refuses `canceled` or `timed-out`, of kind `stopped`, and the
 * model, its history and its ids are as they were. The clock is faked
 * where the test needs the limit to land part-way through the work.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HalfEdgeMesh } from './half-edge/HalfEdgeMesh';
import { MeshHistory, meshVerbContext } from './commands/MeshHistory';
import { modelOf } from './Model';
import { draw, unite, type VerbResult } from './kernelApi';
import { checkWork, withWorkLimits, WorkStopped } from './WorkLimits';

vi.setConfig({ testTimeout: 60_000 });

type P = [number, number, number];
const json = (m: HalfEdgeMesh) => JSON.stringify(m.toJSON());

async function cylinder(history: MeshHistory, x: number): Promise<HalfEdgeMesh> {
    const mesh = new HalfEdgeMesh();
    const center: P = [x, 0, 0];
    const r = await draw.cuboid(meshVerbContext(mesh, history), {
        base: { kind: 'sector', center, rim: [x + 1, 0, 0], normal: [0, 0, 1], sweepDegrees: 360 },
        height: 2,
    });
    expect(r.ok).toBe(true);
    return mesh;
}

/** Two crossing cylinders, the first edited through `history`. */
async function crossing() {
    const history = new MeshHistory();
    const mesh = await cylinder(history, 0);
    const other = await cylinder(new MeshHistory(), 1.2);
    return { history, mesh, ctx: meshVerbContext(mesh, history), other: modelOf(other) };
}

/** A clock that moves `step` milliseconds each time it is read. */
function fakeClock(step: number) {
    let t = 0;
    return vi.spyOn(performance, 'now').mockImplementation(() => (t += step));
}

function expectStopped<T>(r: VerbResult<T>, code: 'canceled' | 'timed-out') {
    expect(r.ok).toBe(false);
    expect(r.error?.code).toBe(code);
    expect(r.error?.kind).toBe('stopped');
    expect(r.created.faces).toEqual([]);
}

afterEach(() => { vi.restoreAllMocks(); });

describe('stopping a verb', () => {
    it('a time limit that passes part-way leaves the model and its history as they were', async () => {
        const { history, mesh, ctx, other } = await crossing();
        const before = json(mesh);
        const step = history.lastStep();
        // each read moves it 1 s, so a 1.5 s limit trips at the second read.
        fakeClock(1000);
        const r = await unite(ctx, { other }, { timeLimit: 1500 });
        vi.restoreAllMocks();
        expectStopped(r, 'timed-out');
        expect(r.error?.message).toBe('Unite did not finish within its time limit of 1.5 seconds. Nothing was changed.');
        expect(json(mesh)).toBe(before);
        expect(history.lastStep()).toBe(step);
        // The same call with room to finish commits.
        const ok = await unite(ctx, { other }, { timeLimit: 600_000 });
        expect(ok.ok).toBe(true);
    });

    it('a signal aborted before the call cancels it before anything runs', async () => {
        const { history, mesh, ctx, other } = await crossing();
        const before = json(mesh);
        const step = history.lastStep();
        const controller = new AbortController();
        controller.abort();
        const r = await unite(ctx, { other }, { signal: controller.signal });
        expectStopped(r, 'canceled');
        expect(r.error?.message).toBe('Unite was canceled before it finished. Nothing was changed.');
        expect(json(mesh)).toBe(before);
        expect(history.lastStep()).toBe(step);
    });

    it('a signal aborted while the verb loads cancels it before its step', async () => {
        const { mesh, ctx, other } = await crossing();
        const before = json(mesh);
        const controller = new AbortController();
        const pending = unite(ctx, { other }, { signal: controller.signal });
        controller.abort();
        expectStopped(await pending, 'canceled');
        expect(json(mesh)).toBe(before);
    });

    it('a dry run stops the same way', async () => {
        const { mesh, ctx, other } = await crossing();
        const before = json(mesh);
        fakeClock(1000);
        const r = await unite(ctx, { other }, { dryRun: true, timeLimit: 1500 });
        vi.restoreAllMocks();
        expectStopped(r, 'timed-out');
        expect(json(mesh)).toBe(before);
    });

    it('refuses a time limit that is not a number of milliseconds above zero', async () => {
        const { ctx, other } = await crossing();
        for (const timeLimit of [0, -1, Number.NaN, Infinity, '5' as unknown as number]) {
            const r = await unite(ctx, { other }, { timeLimit });
            expect(r.error?.code).toBe('invalid-operands');
        }
    });

    it('limits that never trip change nothing about the answer', async () => {
        const a = await crossing();
        const b = await crossing();
        const plain = await unite(a.ctx, { other: a.other });
        const limited = await unite(b.ctx, { other: b.other }, { timeLimit: 600_000, signal: new AbortController().signal });
        expect(limited.ok).toBe(plain.ok);
        expect(b.mesh.faces.size).toBe(a.mesh.faces.size);
    });
});

describe('checkpoints', () => {
    it('do nothing outside a verb', () => {
        expect(() => checkWork()).not.toThrow();
    });

    it('stay tripped: code that catches a stop stops again at its next checkpoint', () => {
        const signal = { aborted: true };
        withWorkLimits({ signal }, () => {
            expect(() => checkWork()).toThrow(WorkStopped);
            signal.aborted = false;
            expect(() => checkWork()).toThrow(WorkStopped);
        });
        expect(() => checkWork()).not.toThrow();
    });
});
