/**
 * The one operand parse at the public verbs and `canRun`
 * (`kernelOperands.ts`; contract in docs/kernel/REFUSALS.md): an operand
 * of the wrong shape, a missing one, or one the verb does not take
 * refuses with `invalid-operands` and a sentence naming the field, the
 * mesh untouched. The point shapes each verb takes are unchanged.
 */
import { describe, expect, it } from 'vitest';
import { HalfEdgeMesh } from './half-edge/HalfEdgeMesh';
import { Matrix4, Vector3 } from './math/linear';
import { canRun, draw, fillet, offset, revolve, transformEntities, unite, meshVerbContext, type VerbResult } from './kernelApi';
import { operandFault, operandFaultText } from './kernelOperands';

const fault = (...args: Parameters<typeof operandFault>): string | null => {
    const f = operandFault(...args);
    return f && operandFaultText(f);
};
import './arrangement/ArrangementFaceSync';

const P = (x: number, y: number, z: number) => ({ x, y, z });
const SQUARE: [number, number, number][] = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]];

/** Run `ask` on an empty mesh; it must refuse with `invalid-operands` and leave the mesh empty. */
async function refused(ask: (ctx: ReturnType<typeof meshVerbContext>) => Promise<VerbResult<unknown, string> | { ok: boolean; error?: { code: string; message: string } }>): Promise<string> {
    const mesh = new HalfEdgeMesh();
    const r = await ask(meshVerbContext(mesh));
    expect(r.ok).toBe(false);
    if (r.ok) return '';
    expect(r.error?.code).toBe('invalid-operands');
    expect(mesh.faces.size + mesh.vertices.size).toBe(0);
    return r.error?.message ?? '';
}

describe('operands of the wrong shape refuse as invalid-operands, naming the field', () => {
    it('draw.line with { x, y, z } points (was `threw`)', async () => {
        const message = await refused((ctx) => draw.line(ctx, { points: [P(0, 0, 0), P(1, 0, 0)] } as never));
        expect(message).toBe('operands.points[0] must be an [x, y, z] array, not an { x, y, z } object. One more operand is wrong as well.');
    });

    it('revolve with an { x, y, z } axis (was `threw`)', async () => {
        const message = await refused((ctx) => revolve(ctx, {
            profile: { kind: 'face', faceId: 'f' }, axis: { from: P(0, 0, 0), to: P(0, 0, 1) }, degrees: 90,
        } as never));
        expect(message).toMatch(/^operands\.axis\.from must be an \[x, y, z\] array/);
    });

    it('draw.circle with an { x, y, z } center and a string radius (was drawn)', async () => {
        const message = await refused((ctx) => draw.circle(ctx, { center: P(0, 0, 0), radius: '1' } as never));
        expect(message).toBe('operands.center must be an [x, y, z] array, not an { x, y, z } object. One more operand is wrong as well.');
        const radius = await refused((ctx) => draw.circle(ctx, { center: [0, 0, 0], radius: '1' } as never));
        expect(radius).toBe('operands.radius must be a number, not the string "1".');
    });

    it('draw.rectangle with { x, y, z } corners says so (was "every number must be finite")', async () => {
        const message = await refused((ctx) => draw.rectangle(ctx, { corners: SQUARE.map(([x, y, z]) => P(x, y, z)) } as never));
        expect(message).toMatch(/^operands\.corners\[0\] must be an \[x, y, z\] array, not an \{ x, y, z \} object\./);
        expect(message).not.toMatch(/finite/);
    });

    it('a missing field, a non-finite number, and operands that are not an object', async () => {
        expect(await refused((ctx) => draw.circle(ctx, { center: [0, 0, 0] } as never))).toBe('operands.radius is missing.');
        expect(await refused((ctx) => draw.circle(ctx, { center: [0, NaN, 0], radius: 1 }))).toBe('operands.center[1] is NaN, not a finite number.');
        expect(await refused((ctx) => draw.line(ctx, null as never))).toBe('The operands must be an object, not null.');
    });

    it('a dry run refuses the same way', async () => {
        const message = await refused((ctx) => draw.line(ctx, { points: [P(0, 0, 0), P(1, 0, 0)] } as never, { dryRun: true }));
        expect(message).toMatch(/^operands\.points\[0\]/);
    });
});

describe('a field the verb does not take refuses', () => {
    it('at the top level (offset, draw.rectangle)', async () => {
        expect(await refused((ctx) => offset(ctx, { mode: 'push', faceIds: ['f'], distance: 1, bogus: 1 } as never)))
            .toBe('operands.bogus is not an operand offset takes.');
        expect(await refused((ctx) => draw.rectangle(ctx, { corners: SQUARE, color: 'red' } as never)))
            .toBe('operands.color is not an operand draw.rectangle takes.');
    });

    it('inside a nested operand, and in a verb with several forms', async () => {
        expect(await refused((ctx) => revolve(ctx, {
            profile: { kind: 'face', faceId: 'f', extra: true }, axis: { from: [0, 0, 0], to: [0, 0, 1] }, degrees: 90,
        } as never))).toBe('operands.profile.extra is not an operand revolve takes.');
        expect(await refused((ctx) => fillet(ctx, { kind: 'edge', edgeId: 'e', radius: 1, bogus: 2 } as never)))
            .toBe('operands.bogus is not an operand fillet takes.');
    });

    it('a field set to undefined is a field left out', async () => {
        const mesh = new HalfEdgeMesh();
        const r = await draw.line(meshVerbContext(mesh), { points: [[0, 0, 0], [1, 0, 0]], closed: undefined, surfaceHostFaceId: undefined });
        expect(r.ok).toBe(true);
    });
});

describe('canRun parses the same operands', () => {
    it('refuses an extra field and a wrong shape', async () => {
        const ctx = meshVerbContext(new HalfEdgeMesh());
        const extra = await canRun(ctx, 'draw.rectangle', { corners: SQUARE, color: 'red' } as never);
        expect(extra).toMatchObject({ ok: false, error: { code: 'invalid-operands', message: 'operands.color is not an operand draw.rectangle takes.' } });
        const shape = await canRun(ctx, 'draw.line', { points: [P(0, 0, 0), P(1, 0, 0)] } as never);
        expect(shape).toMatchObject({ ok: false, error: { code: 'invalid-operands' } });
    });

    it('still lets the amount be left out', () => {
        expect(fault('revolve', { profile: { kind: 'face', faceId: 'f' }, axis: { from: [0, 0, 0], to: [0, 0, 1] } }, { canRun: true })).toBeNull();
        expect(fault('fillet', { kind: 'edge', edgeId: 'e' }, { canRun: true })).toBeNull();
        expect(fault('offset', { mode: 'push', faceIds: ['f'] }, { canRun: true })).toBeNull();
        expect(fault('revolve', { profile: { kind: 'face', faceId: 'f' }, axis: { from: [0, 0, 0], to: [0, 0, 1] } }))
            .toBe('operands.degrees is missing.');
    });
});

describe('the shapes each verb took before still pass', () => {
    it('a three.js Matrix4, a plain { elements } and a typed array (move, transformEntities)', () => {
        expect(fault('move', { matrix: new Matrix4().makeTranslation(1, 0, 0) })).toBeNull();
        expect(fault('move', { matrix: { elements: new Float64Array(new Matrix4().elements) } })).toBeNull();
        expect(fault('transformEntities', { entityIds: ['v'], matrix: { elements: [...new Matrix4().elements] }, options: { bend: 'flat' } })).toBeNull();
        expect(fault('move', { matrix: { elements: [1, 0, 0] } })).toBe("operands.matrix.elements must be the matrix's 16 numbers, column by column.");
        expect(fault('transformEntities', { entityIds: ['v'], matrix: new Matrix4(), options: { bend: 'bent' } })).toMatch(/^operands\.options\.bend/);
    });

    it('fillet\'s { x, y, z } sides, a Vector3 among them', () => {
        expect(fault('fillet', { kind: 'corner', firstEdgeId: 'a', secondEdgeId: 'b', radius: 1, firstSide: P(1, 0, 0), secondSide: new Vector3(0, 1, 0) })).toBeNull();
        expect(fault('fillet', { kind: 'corner', firstEdgeId: 'a', secondEdgeId: 'b', radius: 1, firstSide: [1, 0, 0] })).toMatch(/^operands\.firstSide/);
    });

    it('a Boolean\'s other solid is a mesh', async () => {
        expect(fault('unite', { other: new HalfEdgeMesh() })).toBeNull();
        expect(await refused((ctx) => unite(ctx, { other: {} } as never))).toBe('operands.other must be a model.');
    });

    it('a first argument that is not a model is refused, never thrown', async () => {
        const cuboid = { base: { kind: 'rectangle', corners: [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]] }, height: 1 } as never;
        for (const [subject, sentence] of [
            [null, 'The first argument of draw.cuboid must be a model, not null.'],
            [undefined, 'The first argument of draw.cuboid must be a model, not undefined.'],
            [{}, 'The first argument of draw.cuboid must be a model, not an object.'],
            ['model', 'The first argument of draw.cuboid must be a model, not the string "model".'],
        ] as const) {
            const r = await draw.cuboid(subject as never, cuboid);
            expect(r.ok).toBe(false);
            expect(r.error?.code).toBe('invalid-operands');
            expect(r.error?.message).toBe(sentence);
        }
        const r = await unite(null as never, { other: new HalfEdgeMesh() });
        expect(r.error).toMatchObject({ code: 'invalid-operands', message: 'The first argument of unite must be a model, not null.' });
        expect((await draw.cuboid(meshVerbContext(new HalfEdgeMesh()), cuboid)).ok).toBe(true);
    });

    it('transformEntities refuses with its own typed codes', async () => {
        const r = await transformEntities(meshVerbContext(new HalfEdgeMesh()), { entityIds: [], matrix: new Matrix4() });
        expect(r.ok).toBe(false);
    });
});

describe('kind names the form of a verb whose operands come in several', () => {
    it('is required, and accepted when it agrees with the fields, refused when it does not', () => {
        expect(fault('fillet', { kind: 'edge', edgeId: 'h1', radius: 1 })).toBeNull();
        expect(fault('fillet', { edgeId: 'h1', radius: 1 })).not.toBeNull();
        expect(fault('fillet', { kind: 'corner', edgeId: 'h1', radius: 1 })).not.toBeNull();
        expect(fault('regrain', { kind: 'flip', faceIds: ['f1'] })).toBeNull();
        expect(fault('regrain', { kind: 'all' })).toBeNull();
        expect(fault('regrain', { kind: 'flip' })).not.toBeNull();
        expect(fault('regrain', { kind: 'propagate', faceIds: ['f1'] })).not.toBeNull();
        expect(fault('patch', { kind: 'frame', edgeIds: ['a', 'b', 'c', 'd'] })).toBeNull();
        expect(fault('patch', { kind: 'bicubic', edgeIds: ['a', 'b', 'c', 'd'] })).not.toBeNull();
    });

    it('draw.cuboid takes its base by kind', async () => {
        const corners = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]] as const;
        expect(fault('draw.cuboid', { base: { kind: 'rectangle', corners }, height: 1 })).toBeNull();
        expect(fault('draw.cuboid', { base: { shape: 'rectangle', corners }, height: 1 })).not.toBeNull();
        expect(fault('draw.cuboid', { base: { corners }, height: 1 })).not.toBeNull();
        expect(fault('draw.cuboid', { base: { kind: 'sector', corners }, height: 1 })).not.toBeNull();
        const mesh = new HalfEdgeMesh();
        const r = await draw.cuboid(meshVerbContext(mesh), { base: { kind: 'rectangle', corners }, height: 1 });
        expect(r.ok).toBe(true);
        expect(mesh.faces.size).toBe(6);
    });
});
