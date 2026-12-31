import { describe, expect, it } from 'vitest';
import { Model } from '../Model';
import { query } from '../modelApi';
import { draw, intersect, subtract, unite } from '../kernelApi';
import { insert } from '../kernelInsert';
import { undo } from '../commands/ModelHistory';
import { loadKernel } from '../kernelLoad';
import { meshOf } from '../half-edge/ModelTable';
import { computeMassProperties } from '../half-edge/MassProperties';
import { validateMesh } from '../half-edge/MeshValidator';

type Box = readonly [number, number, number, number, number, number];
const SLAB: Box = [0, 0, 0, 6, 4, 0.3];
const COLUMN_1: Box = [1, 1, -1, 0.4, 0.4, 3];
const COLUMN_2: Box = [4.5, 2.5, -1, 0.4, 0.4, 3];
const BEAM: Box = [-0.5, 0.8, 1.3, 7, 2.3, 0.35];
const IDENTITY = { elements: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] };

async function cuboid(model: Model, [x, y, z, sx, sy, sz]: Box): Promise<void> {
    const r = await draw.cuboid(model, { base: { kind: 'rectangle', corners: [[x, y, z], [x + sx, y, z], [x + sx, y + sy, z], [x, y + sy, z]] }, height: sz });
    expect(r.ok).toBe(true);
}

/** One model holding each box as its own body (inserted, so overlapping boxes stay apart), and each body's id. */
async function scene(...boxes: Box[]): Promise<{ model: Model; ids: string[] }> {
    await loadKernel();
    const model = new Model();
    const ids: string[] = [];
    for (const b of boxes) {
        const part = new Model();
        await cuboid(part, b);
        const r = await insert(model, { other: part, matrix: IDENTITY });
        expect(r.ok).toBe(true);
        const face = r.created.faces[0];
        ids.push(query(model).bodies().find((body) => body.faceIds.includes(face as never))!.id);
    }
    return { model, ids };
}

const volume = (model: Model) => computeMassProperties(meshOf(model)).volume;
const boxVolume = (b: Box) => b[3] * b[4] * b[5];
/** A body's faces as saved: its ids and its geometry. */
function bodyJson(model: Model, id: string): string {
    const body = query(model).bodies().find((b) => b.id === id);
    if (!body) return '';
    const mesh = meshOf(model);
    return JSON.stringify(body.faceIds.map((f) => [f, mesh.getFaceVertices(mesh.faces.get(f)!).map((v) => [v.id, v.position.x, v.position.y, v.position.z])]));
}

describe('Booleans on chosen bodies of one model', () => {
    it('subtract cuts only the bodies named, with a cutter body of the same model, and uses the cutter up', async () => {
        const { model, ids: [slab, column1, column2, beam] } = await scene(SLAB, COLUMN_1, COLUMN_2, BEAM);
        const slabBefore = bodyJson(model, slab);
        const column2Before = bodyJson(model, column2);
        const total = volume(model);

        const r = await subtract(model, { bodyIds: [column1], cutterBodyIds: [beam] });
        expect(r.ok).toBe(true);
        expect(validateMesh(meshOf(model), '+1', { expectClosed: true })).toEqual([]);
        // Slab, column 2 and two pieces of column 1; the beam is gone.
        expect(query(model).bodies()).toHaveLength(4);
        expect(bodyJson(model, slab)).toBe(slabBefore);
        expect(bodyJson(model, column2)).toBe(column2Before);
        expect(volume(model)).toBeCloseTo(total - boxVolume(BEAM) - 0.4 * 0.4 * 0.35, 9);
        // Column 1 is kept under its id and split; the beam body is removed, not merged into it.
        const lines = Object.fromEntries(r.became.bodies.map((l) => [l.body, l]));
        expect(lines[column1]?.kind).toBe('kept');
        expect(r.became.bodies.filter((l) => l.kind === 'split').map((l) => l.from)).toEqual([[column1]]);
        expect(lines[beam]?.kind).toBe('removed');
        expect(r.became.bodies.some((l) => l.kind === 'merged')).toBe(false);
        // The hole walls say which beam face they came from.
        expect(r.became.faces.some((l) => (l.fromOther ?? []).length > 0)).toBe(true);

        expect(undo(model)).toBe(true);
        expect(query(model).bodies().map((b) => b.id).sort()).toEqual([slab, column1, column2, beam].sort());
    });

    it('keepCutter leaves the cutter body where it was', async () => {
        const { model, ids: [, column1, , beam] } = await scene(SLAB, COLUMN_1, COLUMN_2, BEAM);
        const beamBefore = bodyJson(model, beam);
        const r = await subtract(model, { bodyIds: [column1], cutterBodyIds: [beam] }, { keepCutter: true });
        expect(r.ok).toBe(true);
        expect(query(model).bodies()).toHaveLength(5);
        expect(bodyJson(model, beam)).toBe(beamBefore);
        expect(r.became.bodies.some((l) => l.body === beam)).toBe(false);
    });

    it('subtract cuts only the bodies named with another model', async () => {
        const { model, ids: [, column1, column2] } = await scene(SLAB, COLUMN_1, COLUMN_2);
        const beam = new Model();
        await cuboid(beam, BEAM);
        const column2Before = bodyJson(model, column2);
        const r = await subtract(model, { bodyIds: [column1], other: beam });
        expect(r.ok).toBe(true);
        expect(query(model).bodies()).toHaveLength(4);
        expect(bodyJson(model, column2)).toBe(column2Before);
    });

    it('subtract with cutter bodies alone cuts every other body', async () => {
        const { model } = await scene(SLAB, COLUMN_1, COLUMN_2, BEAM);
        const beam = query(model).bodies()[3].id;
        const r = await subtract(model, { cutterBodyIds: [beam] });
        expect(r.ok).toBe(true);
        // The slab is untouched (the beam misses it); both columns are cut in two.
        expect(query(model).bodies()).toHaveLength(5);
    });

    it('unite joins the bodies named and leaves the rest apart', async () => {
        const { model, ids: [slab, column1, column2] } = await scene(SLAB, COLUMN_1, COLUMN_2);
        const column2Before = bodyJson(model, column2);
        const r = await unite(model, { bodyIds: [slab, column1] });
        expect(r.ok).toBe(true);
        expect(validateMesh(meshOf(model), '+1', { expectClosed: true })).toEqual([]);
        expect(query(model).bodies()).toHaveLength(2);
        expect(bodyJson(model, column2)).toBe(column2Before);
        const merged = r.became.bodies.filter((l) => l.kind === 'merged');
        expect(merged).toHaveLength(1);
        expect([...merged[0].from].sort()).toEqual([slab, column1].sort());
    });

    it('intersect keeps what the bodies named share', async () => {
        const { model, ids: [slab, column1, column2] } = await scene(SLAB, COLUMN_1, COLUMN_2);
        const r = await intersect(model, { bodyIds: [slab, column1] });
        expect(r.ok).toBe(true);
        expect(query(model).bodies()).toHaveLength(2);
        expect(volume(model)).toBeCloseTo(0.4 * 0.4 * 0.3 + boxVolume(COLUMN_2), 9);
        expect(query(model).bodies().some((b) => b.id === column2)).toBe(true);
    });

    it.each([
        ['an unknown body', { bodyIds: ['no-such-body'], cutterBodyIds: [1] }, 'unknown-body'],
        ['a body as both', { bodyIds: [1], cutterBodyIds: [1] }, 'same-operand'],
        ['no tool at all', {}, 'invalid-operands'],
        ['keepCutter without cutter bodies', { bodyIds: [1], keepCutter: true }, 'invalid-operands'],
    ] as const)('subtract refuses %s', async (_what, given, code) => {
        const { model, ids } = await scene(SLAB, COLUMN_1);
        const params = Object.fromEntries(Object.entries(given).map(([k, v]) => [k, Array.isArray(v) ? v.map((x) => (typeof x === 'number' ? ids[x] : x)) : v]));
        const r = await subtract(model, params as never);
        expect(r.ok).toBe(false);
        expect(r.ok ? null : r.error.code).toBe(code);
    });

    it('unite refuses one body with no other, and cutter bodies', async () => {
        const { model, ids } = await scene(SLAB, COLUMN_1);
        const one = await unite(model, { bodyIds: [ids[0]] });
        expect(one.ok ? null : one.error.code).toBe('invalid-operands');
        const cutter = await unite(model, { bodyIds: [ids[0]], cutterBodyIds: [ids[1]] } as never);
        expect(cutter.ok ? null : cutter.error.code).toBe('invalid-operands');
    });

    it('subtract refuses another model and cutter bodies together', async () => {
        const { model, ids } = await scene(SLAB, COLUMN_1, BEAM);
        const beam = new Model();
        await cuboid(beam, BEAM);
        const r = await subtract(model, { bodyIds: [ids[1]], cutterBodyIds: [ids[2]], other: beam });
        expect(r.ok ? null : r.error.code).toBe('invalid-operands');
    });
});
