/**
 * Every public verb takes `{ dryRun: true }`, which
 * runs the commit's own checks, solve and imprint on a copy of the model
 * and keeps nothing. The answer is the commit's: the same refusal, the
 * same value, the same new ids, and a frame equal to the committed
 * model's; the model, its history and the id counter are untouched.
 */
import { describe, expect, expectTypeOf, it, vi } from 'vitest';
import { HalfEdgeMesh } from './half-edge/HalfEdgeMesh';
import { MeshHistory } from './commands/MeshHistory';
import { entityIdMark } from './half-edge/EntityId';
import { kernelTessellation, type TessellationFrame } from './half-edge/KernelTessellation';
import { draw, fillet, fold, loft, meshVerbContext, move, offset, patch, revolve, transformEntities, type DryRunResult, type DryRunValue, type VerbResult } from './kernelApi';
// (Loads the arrangement: a loop an edge closes is filled from it, ADR-080 W23.)
import './arrangement/ArrangementFaceSync';

vi.setConfig({ testTimeout: 60_000 });

type P = [number, number, number];
type Ctx = ReturnType<typeof meshVerbContext>;
const BOX = { base: { shape: 'rectangle' as const, corners: [[0, 0, 0], [2, 0, 0], [2, 1, 0], [0, 1, 0]] as [P, P, P, P] }, height: 3 };
const TRAPEZOID: P[] = [[2, 0, 0], [4, 0, 0], [3, 0, 2], [2, 0, 2]];

const json = (m: HalfEdgeMesh) => JSON.stringify(m.toJSON());

async function box() {
    const mesh = new HalfEdgeMesh();
    expect((await draw.cuboid(meshVerbContext(mesh), BOX)).ok).toBe(true);
    return { mesh, ctx: meshVerbContext(mesh) };
}

/** The face and edge ids a frame draws, and every face's positions. */
function drawn(frame: TessellationFrame) {
    return {
        faces: frame.faces.map((f) => [f.face.id, [...f.positions].map((x) => Math.round(x * 1e5) / 1e5)]),
        edges: frame.edges.map((e) => e.id),
    };
}

/**
 * Dry-run, check nothing moved, then commit the same and check the dry
 * run said what the commit did.
 */
async function sameAsCommit<T>(
    mesh: HalfEdgeMesh,
    ctx: Ctx,
    dry: () => Promise<DryRunResult<T>>,
    commit: () => Promise<VerbResult<T>>,
): Promise<DryRunResult<T>> {
    const before = json(mesh);
    const count = entityIdMark();
    const preview = await dry();
    expect(entityIdMark()).toBe(count);
    expect(json(mesh)).toBe(before);
    expect(ctx.commandManager.getUndoStackSize()).toBe(0);
    const committed = await commit();
    expect(preview.ok).toBe(committed.ok);
    expect(preview.error).toEqual(committed.error);
    expect(preview.notices).toEqual(committed.notices);
    if (committed.ok) {
        expect(preview.created).toEqual(committed.created);
        expect(preview.removed).toEqual(committed.removed);
        expect(preview.value?.value).toEqual(committed.value);
        const frame = kernelTessellation(mesh)!.frame({ curvature: false, faceDebug: false });
        expect(drawn(preview.value!.frame)).toEqual(drawn(frame));
    } else {
        expect(json(mesh)).toBe(before);
    }
    return preview;
}

describe('dryRun', () => {
    it('offset push: the dry run is the commit, the model untouched until it commits', async () => {
        const { mesh, ctx } = await box();
        const top = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f).every((v) => v.position.z === 3))!;
        const params = { mode: 'push' as const, faceIds: [top.id], distance: 1 };
        const preview = await sameAsCommit(mesh, ctx, () => offset(ctx, params, { dryRun: true }), () => offset(ctx, params));
        expect(preview.ok).toBe(true);
        expect(ctx.commandManager.getUndoStackSize()).toBe(1);
    });

    it('a refusal is the commit\'s refusal (revolve, the axis through the profile)', async () => {
        const mesh = new HalfEdgeMesh();
        expect((await draw.line(meshVerbContext(mesh), { points: TRAPEZOID, closed: true })).ok).toBe(true);
        const ctx = meshVerbContext(mesh);
        const faceId = [...mesh.faces.keys()][0];
        const params = { profile: { kind: 'face' as const, faceId }, axis: { from: [2.5, -1, 1] as P, to: [2.5, 1, 1] as P }, degrees: 90 };
        const preview = await sameAsCommit(mesh, ctx, () => revolve(ctx, params, { dryRun: true }), () => revolve(ctx, params));
        expect(preview.error?.code).toBe('axis-pierces-face');
    });

    it('revolve beside the axis, draw.line and draw.circle: the ids the dry run names are the commit\'s', async () => {
        const mesh = new HalfEdgeMesh();
        const ctx = meshVerbContext(mesh);
        const line = { points: TRAPEZOID, closed: true };
        await sameAsCommit(mesh, ctx, () => draw.line(ctx, line, { dryRun: true }), () => draw.line(ctx, line));
        const faceId = [...mesh.faces.keys()][0];
        const turn = { profile: { kind: 'face' as const, faceId }, axis: { from: [0, 0, 0] as P, to: [0, 0, 1] as P }, degrees: 90 };
        const fresh = meshVerbContext(mesh);
        await sameAsCommit(mesh, fresh, () => revolve(fresh, turn, { dryRun: true }), () => revolve(fresh, turn));
        const circle = { center: [8, 0, 0] as P, radius: 1, normal: [0, 0, 1] as P };
        const third = meshVerbContext(mesh);
        await sameAsCommit(mesh, third, () => draw.circle(third, circle, { dryRun: true }), () => draw.circle(third, circle));
    });

    it('move and transformEntities', async () => {
        const { mesh, ctx } = await box();
        const shift = { matrix: { elements: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 5, 0, 0, 1] } };
        await sameAsCommit(mesh, ctx, () => move(ctx, shift, { dryRun: true }), () => move(ctx, shift));
        const corner = [...mesh.vertices.keys()][0];
        const params = { vertexIds: [corner], matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0.5, 1] };
        const second = meshVerbContext(mesh);
        await sameAsCommit(
            mesh,
            second,
            () => transformEntities(second, params as never, { dryRun: true }),
            () => transformEntities(second, params as never),
        );
    });

    it('a drag: one dry run per pointer move, each a whole frame of the pushed box, the model untouched', async () => {
        const { mesh, ctx } = await box();
        const top = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f).every((v) => v.position.z === 3))!;
        const first = await offset(ctx, { mode: 'push', faceIds: [top.id], distance: 0.5 }, { dryRun: true });
        const t0 = performance.now();
        const frames: TessellationFrame[] = [];
        for (const distance of [0.6, 0.7, 0.8, 0.9]) {
            const r = await offset(ctx, { mode: 'push', faceIds: [top.id], distance }, { dryRun: true });
            expect(r.ok).toBe(true);
            frames.push(r.value!.frame);
        }
        const perMove = (performance.now() - t0) / 4;
        console.log(`[dryRun cost] offset push on a box: ${perMove.toFixed(1)} ms per dry run (informational)`);
        expect(first.ok).toBe(true);
        const last = frames[frames.length - 1];
        // A whole frame of the pushed box, the top at the last distance.
        expect(last.faces.length).toBe(6);
        expect(Math.max(...last.faces.flatMap((f) => [...f.positions].filter((_, i) => i % 3 === 2)))).toBeCloseTo(3.9);
        expect(ctx.commandManager.getUndoStackSize()).toBe(0);
    });

    it('two dry runs of one mesh at once each answer for their own operands', async () => {
        const { mesh, ctx } = await box();
        const top = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f).every((v) => v.position.z === 3))!;
        const before = json(mesh);
        const [a, b] = await Promise.all([1, 2].map((distance) => offset(ctx, { mode: 'push', faceIds: [top.id], distance }, { dryRun: true })));
        expect(json(mesh)).toBe(before);
        const height = (r: typeof a) => Math.max(...r.value!.frame.faces.flatMap((f) => [...f.positions].filter((_, i) => i % 3 === 2)));
        expect(height(a)).toBeCloseTo(4);
        expect(height(b)).toBeCloseTo(5);
    });

    it('operands that do not parse are refused the same way', async () => {
        const { mesh, ctx } = await box();
        const bad = { mode: 'push' as const, faceIds: [] };
        await sameAsCommit(mesh, ctx, () => offset(ctx, bad, { dryRun: true }), () => offset(ctx, bad));
    });

    it('a read-only Context refuses the dry run as it refuses the commit (review)', async () => {
        const { mesh } = await box();
        // A history with an edit guard, as the app's has: the dry run borrows it.
        const ctx = meshVerbContext(mesh, new MeshHistory({ editGuard: { check: () => ({ report: () => undefined }) } }));
        const shift = { matrix: { elements: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 5, 0, 0, 1] } };
        const preview = await sameAsCommit(mesh, ctx, () => move(ctx, shift, { dryRun: true }), () => move(ctx, shift));
        expect(preview.error?.code).toBe('read-only-context');
    });

    it('every public verb takes the option, and its type says what comes back', () => {
        expectTypeOf(offset).parameter(2).toMatchTypeOf<{ dryRun?: boolean } | undefined>();
        for (const verb of [loft, fillet, fold, patch, draw.cuboid, draw.arc]) expect(verb.length).toBe(3);
        expectTypeOf<DryRunResult<string>['value']>().toEqualTypeOf<DryRunValue<string> | undefined>();

    });
});
