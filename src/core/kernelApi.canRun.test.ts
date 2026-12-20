/**
 * Each public verb's refusal codes are part of the
 * contract, and `canRun` answers whether a verb accepts its operands with
 * the code and sentence its commit refuses with, changing nothing.
 */
import { describe, expect, expectTypeOf, it, vi } from 'vitest';
import { HalfEdgeMesh } from './half-edge/HalfEdgeMesh';
import { newEntityId } from './half-edge/EntityId';
import {
    canRun,
    draw,
    merge,
    meshVerbContext,
    offset,
    refusalCodes,
    regrain,
    revolve,
    type CanRunResult,
    type KernelVerbName,
    type RefusalCode,
} from './kernelApi';
import { GENERAL_REFUSALS } from './verbs/VerbCore';
import { Matrix4 } from './math/linear';
import { makeDevelopable, makeDevelopableParams } from './verbs/developableVerb';
// (Loads the arrangement: a loop an edge closes is filled from it, ADR-080 W23.)
import './arrangement/ArrangementFaceSync';

vi.setConfig({ testTimeout: 60_000 });

type P = [number, number, number];
const BOX = { base: { kind: 'rectangle' as const, corners: [[0, 0, 0], [2, 0, 0], [2, 1, 0], [0, 1, 0]] as [P, P, P, P] }, height: 3 };
/** A trapezoid in XZ beside the Z axis (the Revolve tests' profile). */
const TRAPEZOID: P[] = [[2, 0, 0], [4, 0, 0], [3, 0, 2], [2, 0, 2]];

const json = (m: HalfEdgeMesh) => JSON.stringify(m.toJSON());
/** The entity-id counter, read off a fresh id: equal before and after means none was drawn between. */
const idCounter = () => parseInt(newEntityId().split('_')[1], 36);

async function box() {
    const mesh = new HalfEdgeMesh();
    const ctx = meshVerbContext(mesh);
    expect((await draw.cuboid(ctx, BOX)).ok).toBe(true);
    // A fresh history, so the checks below can see it stays empty.
    return { mesh, ctx: meshVerbContext(mesh) };
}

async function profile() {
    const mesh = new HalfEdgeMesh();
    const drawn = await draw.line(meshVerbContext(mesh), { points: TRAPEZOID, closed: true });
    expect(drawn.ok).toBe(true);
    const faceId = [...mesh.faces.keys()][0];
    return { mesh, ctx: meshVerbContext(mesh), faceId };
}

/** `canRun` changed nothing: the model, its history, and the id counter. */
async function unchanged<T>(mesh: HalfEdgeMesh, ctx: ReturnType<typeof meshVerbContext>, ask: () => Promise<T>): Promise<T> {
    const before = json(mesh);
    const count = idCounter();
    const answer = await ask();
    expect(idCounter()).toBe(count + 1);
    expect(json(mesh)).toBe(before);
    expect(ctx.commandManager.undoCount()).toBe(0);
    return answer;
}

describe('refusal codes', () => {
    it('refusalCodes lists a verb\'s own codes, then the general ones, once each', () => {
        const codes = refusalCodes('offset');
        expect(codes).toContain('offset.curved-push-unsupported');
        expect(codes).toContain('unknown-face');
        expect(codes.slice(-GENERAL_REFUSALS.length)).toEqual([...GENERAL_REFUSALS]);
        expect(new Set(codes).size).toBe(codes.length);
        expect(refusalCodes('draw.points')).toEqual([...GENERAL_REFUSALS]);
    });

    it('each verb\'s code is a typed union a host can switch on', () => {
        expectTypeOf<'nothing-to-merge'>().toMatchTypeOf<RefusalCode<'merge'>>();
        expectTypeOf<'axis-pierces-face'>().toMatchTypeOf<RefusalCode<'revolve'>>();
        expectTypeOf<'threw'>().toMatchTypeOf<RefusalCode<'offset'>>();
        expectTypeOf<'axis-pierces-face'>().not.toMatchTypeOf<RefusalCode<'merge'>>();
        expectTypeOf<NonNullable<Awaited<ReturnType<typeof merge>>['error']>['code']>().toEqualTypeOf<RefusalCode<'merge'>>();
        expectTypeOf<Awaited<ReturnType<typeof canRun<'revolve'>>>>().toEqualTypeOf<CanRunResult<RefusalCode<'revolve'>>>();
        expectTypeOf<'draw.line'>().toMatchTypeOf<KernelVerbName>();
    });
});

describe('canRun', () => {
    it('revolve: the axis through the profile is refused before the angle is chosen, as the commit refuses it', async () => {
        const { mesh, ctx, faceId } = await profile();
        const across = { profile: { kind: 'face' as const, faceId }, axis: { from: [2.5, -1, 1] as P, to: [2.5, 1, 1] as P } };
        const asked = await unchanged(mesh, ctx, () => canRun(ctx, 'revolve', across));
        expect(asked.ok).toBe(false);
        const committed = await revolve(ctx, { ...across, degrees: 90 });
        const refusal = { code: committed.error?.code, message: committed.error?.message };
        expect(asked).toEqual({ ok: false, error: { ...refusal, kind: 'geometry' } });
        expect(committed.error?.code).toBe('axis-pierces-face');
    });

    it('revolve: an axis beside the profile passes, and the commit then builds', async () => {
        const { mesh, ctx, faceId } = await profile();
        const beside = { profile: { kind: 'face' as const, faceId }, axis: { from: [0, 0, 0] as P, to: [0, 0, 1] as P } };
        expect(await unchanged(mesh, ctx, () => canRun(ctx, 'revolve', beside))).toEqual({ ok: true });
        expect((await revolve(ctx, { ...beside, degrees: 90 })).ok).toBe(true);
    });

    it('offset: a face of a box can be pushed before the distance is known; an unknown face cannot', async () => {
        const { mesh, ctx } = await box();
        const faceId = [...mesh.faces.keys()][0];
        expect(await unchanged(mesh, ctx, () => canRun(ctx, 'offset', { mode: 'push', faceIds: [faceId] }))).toEqual({ ok: true });
        const missing = await unchanged(mesh, ctx, () => canRun(ctx, 'offset', { mode: 'push', faceIds: ['no-such-face'] }));
        expect(missing).toMatchObject({ ok: false, error: { code: 'unknown-face' } });
        // The commit still needs its amount.
        expect((await offset(ctx, { mode: 'push', faceIds: [faceId] })).error?.code).toBe('invalid-operands');
    });

    it('offset: operands that do not parse are invalid-operands', async () => {
        const { mesh, ctx } = await box();
        const asked = await canRun(ctx, 'offset', { mode: 'push', faceIds: [] });
        expect(asked).toMatchObject({ ok: false, error: { code: 'invalid-operands' } });
        expect(mesh.faces.size).toBe(6);
    });

    it('merge and regrain: nothing to do is refused up front, with the commit\'s code and sentence', async () => {
        const { mesh, ctx } = await box();
        const ids = [...mesh.faces.keys()];
        const mergeAsked = await unchanged(mesh, ctx, () => canRun(ctx, 'merge', { entityIds: ids }));
        const merged = await merge(ctx, { entityIds: ids });
        const mergeRefusal = { code: 'nothing-to-merge', message: merged.error?.message };
        expect(mergeAsked).toEqual({ ok: false, error: { ...mergeRefusal, kind: 'geometry' } });
        // A box's faces are flat, not ruled quads: nothing to flip.
        const flipAsked = await unchanged(mesh, ctx, () => canRun(ctx, 'regrain', { kind: 'flip', faceIds: ids.slice(0, 1) }));
        const flipped = await regrain(ctx, { kind: 'flip', faceIds: ids.slice(0, 1) });
        expect(flipped.error?.code).toBe(flipAsked.ok ? undefined : flipAsked.error.code);
    });

    it('loft: a profile named twice is refused', async () => {
        const { mesh, ctx } = await box();
        const faceId = [...mesh.faces.keys()][0];
        const asked = await unchanged(mesh, ctx, () => canRun(ctx, 'loft', { sourceFaceId: faceId, targetFaceIds: [faceId] }));
        expect(asked).toMatchObject({ ok: false, error: { code: 'same-face' } });
    });

    it('a draw verb is checked with all its operands', async () => {
        const mesh = new HalfEdgeMesh();
        const ctx = meshVerbContext(mesh);
        const asked = await unchanged(mesh, ctx, () => canRun(ctx, 'draw.line', { points: [[0, 0, 0], [0, 0, 0]] }));
        expect(asked).toMatchObject({ ok: false, error: { code: 'zero-length-segment' } });
        expect(await canRun(ctx, 'draw.line', { points: [[0, 0, 0], [1, 0, 0]] })).toEqual({ ok: true });
        expect(mesh.halfEdges.size).toBe(0);
    });

    it('offset wall on a developable sheet: asking draws no id (review)', async () => {
        // The wall's check reads its normals off a trial offset on a copy,
        // which draws ids; asking put none of them back.
        const mesh = new HalfEdgeMesh();
        const made = await makeDevelopable(meshVerbContext(mesh), makeDevelopableParams.parse({
            kind: 'rail',
            rail: [[0, 0, 0], [1, 1, 0], [2, 1, 0.5], [3, 0, 1]], family: { kind: 'cylindrical', offset: [0, 0, 2] },
        }));
        expect(made.ok).toBe(true);
        const ctx = meshVerbContext(mesh);
        const asked = await unchanged(mesh, ctx, () => canRun(ctx, 'offset', { mode: 'wall', faceIds: [...mesh.faces.keys()] }));
        expect(asked).toEqual({ ok: true });
    });

    it('transformEntities: the matrix rules, as the commit refuses them', async () => {
        const { mesh, ctx } = await box();
        const ids = [...mesh.vertices.keys()].slice(0, 1);
        const mirror = await unchanged(mesh, ctx, () => canRun(ctx, 'transformEntities', { entityIds: ids, matrix: new Matrix4().makeScale(-1, 1, 1) }));
        expect(mirror).toMatchObject({ ok: false, error: { code: 'reflects' } });
        expect(await canRun(ctx, 'transformEntities', { entityIds: ids, matrix: new Matrix4().makeTranslation(1, 0, 0) })).toEqual({ ok: true });
        expect(await canRun(ctx, 'transformEntities', { entityIds: ['nope'], matrix: new Matrix4() })).toMatchObject({ ok: false, error: { code: 'unknown-entity' } });
    });

    it('every code canRun returns is one its verb declares', async () => {
        const { ctx } = await box();
        const asks: [KernelVerbName, unknown][] = [
            ['skin', { firstRailEdgeId: 'x', secondRailEdgeId: 'y' }],
            ['sweep', { profileFaceId: 'x', pathEdgeIds: ['y'] }],
            ['imprint', { firstFaceId: 'x', secondFaceId: 'x' }],
            ['fillet', { edgeId: 'x' }],
            ['patch', { edgeIds: ['x'] }],
            ['fold', { faceIds: ['x'] }],
            ['markCrease', { edgeIds: ['x'], kind: 'mountain' }],
            ['layOutNet', { faceIds: ['x'] }],
            ['foldUpNet', { faceIds: ['x'] }],
            ['foldCurvedCrease', { creaseEdgeId: 'x', degrees: 30 }],
            ['foldLayers', { faceIds: ['x'], layerFaceIds: ['x'], from: [0, 0, 0], to: [1, 0, 0], moving: [0, 1, 0], kind: 'to-front' }],
        ];
        for (const [verb, operands] of asks) {
            const asked = await canRun(ctx, verb, operands as never);
            expect(asked.ok, verb).toBe(false);
            if (!asked.ok) expect(refusalCodes(verb), `${verb}: ${asked.error.code}`).toContain(asked.error.code);
        }
    });
});

describe('canRun on a model', () => {
    it('asks a model the way it asks an edit context, and changes nothing', async () => {
        const { Model } = await import('./Model');
        const { query } = await import('./modelApi');
        const model = new Model();
        const made = await draw.cuboid(model, {
            base: { kind: 'rectangle', corners: [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]] },
            height: 1,
        });
        expect(made.ok).toBe(true);
        const top = query(model).faceIds()[0];
        expect(await canRun(model, 'offset', { mode: 'push', faceIds: [top] })).toEqual({ ok: true });
        const missing = await canRun(model, 'offset', { mode: 'push', faceIds: ['no-such-face'] });
        expect(missing.ok).toBe(false);
        expect(query(model).counts().faceCount).toBe(6);
    });
});
