/**
 * A push past the back of a thin part of a solid is refused `too-far`, as
 * a lone plate's is (decision 2026-12-23): a flange on a block, a square
 * drawn on a block and pushed past its bottom, a square on a round rod.
 * Pushed exactly to the back it cuts through; pushes whose far end stays
 * in the solid (a pocket, a boss pushed into the block below it) carve
 * as before.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { meshVerbContext, type MeshHostContext } from '../commands/MeshHistory';
import { _resetMeshPostconditionGate, setMeshPostconditionGate, setMeshPostconditionRefusalHandler } from '../commands/MeshPostconditionGate';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { computeSignedVolume } from '../half-edge/MeshValidator';
import { loadCommitImprint } from '../half-edge/CommitImprintCore';
import { loadKernel } from '../kernelLoad';
import { loadRailSweep } from './railSweepLoader';
import { drawCircle } from '../verbs/circleVerb';
import { pushFaceVerb } from '../verbs/offsetVerb';
import { drawRectangle } from '../verbs/rectangleVerb';
import { activeMesh } from '../verbs/VerbCore';

beforeAll(async () => {
    await Promise.all([loadKernel(), loadRailSweep(), loadCommitImprint()]);
}, 60_000);
beforeEach(() => {
    setMeshPostconditionGate(true);
    setMeshPostconditionRefusalHandler(() => {});
});
afterEach(() => { _resetMeshPostconditionGate(); });

type Corner = [number, number, number];
type Rect = [Corner, Corner, Corner, Corner];

/** The face all of whose corners pass `test`. */
function faceWhere(ctx: MeshHostContext, test: (p: Vector3) => boolean): Face {
    const mesh = activeMesh(ctx);
    const face = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f, 'outer').every((v) => test(v.position)));
    if (!face) throw new Error('no such face');
    return face;
}

const near = (a: number, b: number) => Math.abs(a - b) < 1e-9;

/** A block `height` tall on the unit square with a flange 0.4 thick along its x = 1 side, its underside at z = 0.6, reaching to x = 2. */
async function flangedBlock(height: number): Promise<{ ctx: MeshHostContext; under: string }> {
    const ctx = meshVerbContext(new HalfEdgeMesh());
    addCuboidShell(activeMesh(ctx), { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, height) });
    await drawRectangle(ctx, { corners: [[1, 0, 0.6], [1, 1, 0.6], [1, 1, 1], [1, 0, 1]] });
    const strip = faceWhere(ctx, (p) => near(p.x, 1) && p.z > 0.6 - 1e-9 && p.z < 1 + 1e-9);
    const grown = await pushFaceVerb(ctx, { faceId: strip.id, distance: 1 });
    expect(grown.error?.code ?? 'ok').toBe('ok');
    return { ctx, under: faceWhere(ctx, (p) => near(p.z, 0.6) && p.x > 1 - 1e-9).id };
}

/** A block `size` square and 1 tall with `rect` drawn on its top; the context and the drawn face's id. */
async function blockWithSquare(rect: Rect, size = 1): Promise<{ ctx: MeshHostContext; square: string }> {
    const ctx = meshVerbContext(new HalfEdgeMesh());
    addCuboidShell(activeMesh(ctx), { min: new Vector3(0, 0, 0), max: new Vector3(size, size, 1) });
    await drawRectangle(ctx, { corners: rect });
    const [x0, x1] = [Math.min(...rect.map((c) => c[0])), Math.max(...rect.map((c) => c[0]))];
    const [y0, y1] = [Math.min(...rect.map((c) => c[1])), Math.max(...rect.map((c) => c[1]))];
    const inRect = (p: Vector3) => near(p.z, 1) && p.x > x0 - 1e-9 && p.x < x1 + 1e-9 && p.y > y0 - 1e-9 && p.y < y1 + 1e-9;
    return { ctx, square: faceWhere(ctx, inRect).id };
}

const SQUARE: Rect = [[0.3, 0.3, 1], [0.7, 0.3, 1], [0.7, 0.7, 1], [0.3, 0.7, 1]];

/** Push `faceId` in by `depth`; the outcome's code, and whether the model was left as it was. */
async function pushIn(ctx: MeshHostContext, faceId: string, depth: number): Promise<{ code: string; unchanged: boolean }> {
    const before = JSON.stringify(activeMesh(ctx).toJSON());
    const r = await pushFaceVerb(ctx, { faceId, distance: -depth });
    return { code: r.error?.code ?? 'ok', unchanged: JSON.stringify(activeMesh(ctx).toJSON()) === before };
}

describe('Offset (push) — past the back of a thin part', () => {
    it('a flange pushed past its top is refused too far, the model unchanged', async () => {
        for (const depth of [0.5, 2]) {
            const { ctx, under } = await flangedBlock(1);
            expect(await pushIn(ctx, under, depth)).toEqual({ code: 'too-far', unchanged: true });
        }
    }, 60_000);

    it('pushed exactly to its top, the flange is removed; short of it, thinned', async () => {
        const exact = await flangedBlock(1);
        expect((await pushIn(exact.ctx, exact.under, 0.4)).code).toBe('ok');
        expect(computeSignedVolume(activeMesh(exact.ctx))).toBeCloseTo(1, 9);
        const short = await flangedBlock(1);
        expect((await pushIn(short.ctx, short.under, 0.3)).code).toBe('ok');
        expect(computeSignedVolume(activeMesh(short.ctx))).toBeCloseTo(1.1, 9);
    }, 60_000);

    it('a flange on a block taller than its top: refused past it, removed at it', async () => {
        const past = await flangedBlock(2);
        expect(await pushIn(past.ctx, past.under, 0.5)).toEqual({ code: 'too-far', unchanged: true });
        const exact = await flangedBlock(2);
        expect((await pushIn(exact.ctx, exact.under, 0.4)).code).toBe('ok');
        expect(computeSignedVolume(activeMesh(exact.ctx))).toBeCloseTo(2, 9);
    }, 60_000);

    it('a square pushed past the bottom is refused; to the bottom, a through hole; short of it, a pocket', async () => {
        const past = await blockWithSquare(SQUARE);
        expect(await pushIn(past.ctx, past.square, 1.5)).toEqual({ code: 'too-far', unchanged: true });
        const through = await blockWithSquare(SQUARE);
        expect((await pushIn(through.ctx, through.square, 1)).code).toBe('ok');
        expect(computeSignedVolume(activeMesh(through.ctx))).toBeCloseTo(0.84, 9);
        const pocket = await blockWithSquare(SQUARE);
        expect((await pushIn(pocket.ctx, pocket.square, 0.5)).code).toBe('ok');
        expect(computeSignedVolume(activeMesh(pocket.ctx))).toBeCloseTo(0.92, 9);
    }, 60_000);

    it('a boss pushed into the block below it is not refused as past the back; through the block, it is', async () => {
        const raise = async () => {
            const { ctx, square } = await blockWithSquare(SQUARE);
            const grown = await pushFaceVerb(ctx, { faceId: square, distance: 0.3 });
            expect(grown.error?.code ?? 'ok').toBe('ok');
            return { ctx, top: faceWhere(ctx, (p) => near(p.z, 1.3)).id };
        };
        // (Refused today for another reason: the boss's walls would shrink to nothing.)
        const into = await raise();
        const r = await pushFaceVerb(into.ctx, { faceId: into.top, distance: -0.8 });
        expect(r.error?.message ?? '').not.toMatch(/through the solid|whole solid/);
        const past = await raise();
        expect(await pushIn(past.ctx, past.top, 1.5)).toEqual({ code: 'too-far', unchanged: true });
    }, 60_000);

    it('a plate pushed past its back keeps going where a rib under it catches part of the push (decision 2026-12-24)', async () => {
        // The rib, a soup part through the plate: full width (its faces cross the far end with no edge
        // inside the plate's outline), and short (its edges do). Narrower than the grid.
        for (const [y0, y1] of [[-1, 11], [2, 8]]) {
            const ctx = meshVerbContext(new HalfEdgeMesh());
            const mesh = activeMesh(ctx);
            const plate = addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(10, 10, 1) });
            addCuboidShell(mesh, { min: new Vector3(4.95, y0, -3), max: new Vector3(5.05, y1, 0.5) });
            const top = plate.find((f) => mesh.getFaceVertices(f, 'outer').every((v) => near(v.position.z, 1)))!;
            expect(await pushIn(ctx, top.id, 2)).toEqual({ code: 'ok', unchanged: false });
            // The plate goes; the push carves the rib (3.5 tall) where it crosses the plate's sweep (z −1 to 0.5, y 0 to 10).
            expect(computeSignedVolume(activeMesh(ctx))).toBeCloseTo(0.1 * (y1 - y0) * 3.5 - 0.1 * (Math.min(y1, 10) - Math.max(y0, 0)) * 1.5, 9);
        }
    }, 60_000);

    it('a wall of a hollow block pushed past its inside keeps going: its corners land in the side walls (decision 2026-12-24)', async () => {
        // A 2 by 2 by 1 block hollowed from the top: walls and floor 0.2 thick.
        const { ctx, square } = await blockWithSquare([[0.2, 0.2, 1], [1.8, 0.2, 1], [1.8, 1.8, 1], [0.2, 1.8, 1]], 2);
        expect((await pushIn(ctx, square, 0.8)).code).toBe('ok');
        const wall = faceWhere(ctx, (p) => near(p.x, 2)).id;
        expect(await pushIn(ctx, wall, 0.3)).toEqual({ code: 'ok', unchanged: false });
        // The wall goes and the box opens on that side: less the 0.3 slab, give back what the hollow already took of it.
        expect(computeSignedVolume(activeMesh(ctx))).toBeCloseTo(4 - 0.8 * 1.6 * 1.6 - 0.3 * 2 + 0.1 * 1.6 * 0.8, 9);
    }, 60_000);

    it('a refused push says how far it can go: the first back it breaks out through, and a push of that much builds', async () => {
        const cases: Array<[string, () => Promise<{ ctx: MeshHostContext; id: string }>, number, number]> = [
            ['flange', async () => { const f = await flangedBlock(1); return { ctx: f.ctx, id: f.under }; }, 0.5, 0.4],
            ['hole', async () => { const b = await blockWithSquare(SQUARE); return { ctx: b.ctx, id: b.square }; }, 1.5, 1],
        ];
        for (const [what, make, depth, back] of cases) {
            const past = await make();
            const r = await pushFaceVerb(past.ctx, { faceId: past.id, distance: -depth });
            expect([what, r.error?.code, r.error?.stops?.[0]]).toEqual([what, 'too-far', expect.closeTo(-back, 9)]);
            const at = await make();
            expect([what, (await pushIn(at.ctx, at.id, -(r.error?.stops?.[0] ?? 0))).code]).toEqual([what, 'ok']);
        }
    }, 120_000);

    it('a stepped part: a push between its backs keeps going, through the thin half and into the thick one (decision 2026-12-24)', async () => {
        // A 2 by 2 block 1 tall, its x < 1 half thinned from below to 0.4; a square drawn across the step.
        const stepped = async () => {
            const ctx = meshVerbContext(new HalfEdgeMesh());
            addCuboidShell(activeMesh(ctx), { min: new Vector3(0, 0, 0), max: new Vector3(2, 2, 1) });
            await drawRectangle(ctx, { corners: [[0, 0, 0], [1, 0, 0], [1, 2, 0], [0, 2, 0]] });
            expect((await pushIn(ctx, faceWhere(ctx, (p) => near(p.z, 0) && p.x < 1 + 1e-9).id, 0.6)).code).toBe('ok');
            await drawRectangle(ctx, { corners: [[0.5, 0.6, 1], [1.5, 0.6, 1], [1.5, 1.4, 1], [0.5, 1.4, 1]] });
            const square = faceWhere(ctx, (p) => near(p.z, 1) && p.x > 0.5 - 1e-9 && p.x < 1.5 + 1e-9 && p.y > 0.6 - 1e-9 && p.y < 1.4 + 1e-9);
            return { ctx, square: square.id };
        };
        // Past both backs the whole square comes out: refused, and both backs are stops.
        const past = await stepped();
        const r = await pushFaceVerb(past.ctx, { faceId: past.square, distance: -1.5 });
        expect(r.error?.code).toBe('too-far');
        expect(r.error?.stops?.map((d) => Math.round(d * 1e9) / 1e9)).toEqual([-0.4, -1]);
        // Between them: through the thin half (0.5 · 0.8 · 0.4), a pocket 0.7 deep in the thick half (0.5 · 0.8 · 0.7).
        const between = await stepped();
        expect(await pushIn(between.ctx, between.square, 0.7)).toEqual({ code: 'ok', unchanged: false });
        expect(computeSignedVolume(activeMesh(between.ctx))).toBeCloseTo(2.8 - 0.16 - 0.28, 9);
        // Volume before: 4 − 0.6 · 2 = 2.8. At the first back: the thin half through (0.5 · 0.8 · 0.4), the thick half
        // a pocket 0.4 deep (0.5 · 0.8 · 0.4). At the deepest: through both (0.5 · 0.8 · 0.4 + 0.5 · 0.8 · 1).
        const first = await stepped();
        expect((await pushIn(first.ctx, first.square, 0.4)).code).toBe('ok');
        expect(computeSignedVolume(activeMesh(first.ctx))).toBeCloseTo(2.8 - 0.32, 9);
        const deepest = await stepped();
        expect((await pushIn(deepest.ctx, deepest.square, 1)).code).toBe('ok');
        expect(computeSignedVolume(activeMesh(deepest.ctx))).toBeCloseTo(2.8 - 0.56, 9);
    }, 120_000);

    it('a block side pushed past a slot behind part of it keeps going: the slot opens through the side (decision 2026-12-24)', async () => {
        // A unit block with a slot 0.2 by 0.3 by 0.3, open to its top and front, 0.1 in from its side x = 0.
        const { ctx, square } = await blockWithSquare([[0.1, 0, 1], [0.3, 0, 1], [0.3, 0.3, 1], [0.1, 0.3, 1]]);
        expect((await pushIn(ctx, square, 0.3)).code).toBe('ok');
        const side = faceWhere(ctx, (p) => near(p.x, 0)).id;
        expect(await pushIn(ctx, side, 0.2)).toEqual({ code: 'ok', unchanged: false });
        expect(computeSignedVolume(activeMesh(ctx))).toBeCloseTo(1 - 0.018 - 0.2 + 0.1 * 0.3 * 0.3, 9);
        // Past the far side the whole face comes out: refused, the slot's wall and the far side its stops.
        const past = await blockWithSquare([[0.1, 0, 1], [0.3, 0, 1], [0.3, 0.3, 1], [0.1, 0.3, 1]]);
        expect((await pushIn(past.ctx, past.square, 0.3)).code).toBe('ok');
        const r = await pushFaceVerb(past.ctx, { faceId: faceWhere(past.ctx, (p) => near(p.x, 0)).id, distance: -1.5 });
        expect(r.error?.code).toBe('too-far');
        expect(r.error?.message).toBe('Too far: that push would remove the whole solid.');
    }, 60_000);

    it('on a round rod (curved wall), a square pushed past the far cap is refused; to it, a through hole', async () => {
        const rod = async () => {
            const ctx = meshVerbContext(new HalfEdgeMesh());
            await drawCircle(ctx, { center: [0, 0, 0], radius: 1, normal: [0, 0, 1] });
            const disc = [...activeMesh(ctx).faces.values()][0];
            expect((await pushFaceVerb(ctx, { faceId: disc.id, distance: 1 })).ok).toBe(true);
            await drawRectangle(ctx, { corners: [[-0.3, -0.3, 1], [0.3, -0.3, 1], [0.3, 0.3, 1], [-0.3, 0.3, 1]] });
            return { ctx, square: faceWhere(ctx, (p) => near(p.z, 1) && Math.abs(p.x) < 0.31 && Math.abs(p.y) < 0.31).id };
        };
        const past = await rod();
        expect(await pushIn(past.ctx, past.square, 1.5)).toEqual({ code: 'too-far', unchanged: true });
        const through = await rod();
        expect((await pushIn(through.ctx, through.square, 1)).code).toBe('ok');
        const pocket = await rod();
        expect((await pushIn(pocket.ctx, pocket.square, 0.5)).code).toBe('ok');
    }, 60_000);
});
