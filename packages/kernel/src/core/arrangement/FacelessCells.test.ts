/**
 * A face erased from a flat sheet leaves an opening. On the ground (z = 0),
 * lines drawn or erased elsewhere gave it a face again: every closed loop
 * with no face got one at each change. Only a loop the change closes, divides or
 * draws again does.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { loadKernel } from '../kernelLoad';
import { meshVerbContext, type MeshHostContext } from '../commands/MeshHistory';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { computeFaceSurfaceArea } from '../half-edge/FaceArea';
import { validateMesh } from '../half-edge/MeshValidator';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { activeMesh } from '../verbs/VerbCore';
import { drawArc } from '../verbs/arcVerb';
import { eraseEntities } from '../verbs/eraseEntitiesVerb';
import { drawPolyline } from '../verbs/lineVerb';

type P = [number, number, number];
type Place = (x: number, y: number) => P;

beforeAll(async () => { await loadKernel(); await loadCurveIntersectionSolver(); }, 60_000);

const areas = (ctx: MeshHostContext): number[] => {
    const mesh = activeMesh(ctx);
    expect(validateMesh(mesh, '+1')).toEqual([]);
    return [...mesh.faces.values()].map((f) => Number(computeFaceSurfaceArea(mesh, f).toFixed(6))).sort((a, b) => b - a);
};
const line = async (ctx: MeshHostContext, points: P[], closed = false): Promise<string[]> => {
    const r = await drawPolyline(ctx, { points, closed });
    expect(r.ok).toBe(true);
    return r.value!.halfEdgeIds;
};
const erase = async (ctx: MeshHostContext, entityIds: string[]) => expect((await eraseEntities(ctx, { entityIds })).ok).toBe(true);
const square = (at: Place, x: number, y: number, a: number): P[] => [at(x, y), at(x + a, y), at(x + a, y + a), at(x, y + a)];

/** A 10 by 10 sheet with a 2 by 2 opening in its middle: the inner face, drawn and erased. */
async function opened(at: Place): Promise<MeshHostContext> {
    const ctx = meshVerbContext(new HalfEdgeMesh());
    await line(ctx, square(at, -5, -5, 10), true);
    await line(ctx, square(at, -1, -1, 2), true);
    const mesh = activeMesh(ctx);
    await erase(ctx, [[...mesh.faces.values()].find((f) => Math.abs(computeFaceSurfaceArea(mesh, f) - 4) < 1e-9)!.id]);
    expect(areas(ctx)).toEqual([96]);
    return ctx;
}

const planes: Array<[string, Place]> = [
    ['on the ground', (x, y) => [x, y, 0]],
    ['upright', (x, y) => [x, 0, y]],
    ['leaning', (x, y) => [x, 0.6 * y, 0.8 * y]],
];

describe.each(planes)('an opening left by an erased face, %s', (_name, at) => {
    it.each([
        ['a line elsewhere in the face', [at(3, 3), at(4, 4)]],
        ['a line outside the face', [at(7, 7), at(8, 8)]],
        ["a line from the opening's corner", [at(1, 1), at(3, 3)]],
        ['a line inside the opening, touching nothing', [at(-0.5, 0), at(0.5, 0)]],
    ])('stays open when %s is drawn, and when it is erased', async (_what, points) => {
        const ctx = await opened(at);
        const drawn = await line(ctx, points);
        expect(areas(ctx)).toEqual([96]);
        await erase(ctx, drawn);
        expect(areas(ctx)).toEqual([96]);
    });

    it('stays open when the face is divided beside it, and a closed shape drawn there is a face', async () => {
        const ctx = await opened(at);
        await line(ctx, [at(-5, 3), at(5, 3)]);
        expect(areas(ctx)).toEqual([76, 20]);
        await line(ctx, square(at, 2, -4, 1.5), true);
        expect(areas(ctx)).toEqual([73.75, 20, 2.25]);
    });

    it('stays open when an arc is drawn in the face', async () => {
        const ctx = await opened(at);
        expect((await drawArc(ctx, { start: at(2, 3), through: at(3, 4), end: at(4, 3) })).ok).toBe(true);
        expect(areas(ctx)).toEqual([96]);
    });

    it('fills when a line is drawn across it', async () => {
        const ctx = await opened(at);
        await line(ctx, [at(-1, 0), at(1, 0)]);
        expect(areas(ctx)).toEqual([96, 2, 2]);
    });
});

it('an opening on the ground fills when its edge is drawn again', async () => {
    const at = planes[0][1];
    const ctx = await opened(at);
    await line(ctx, [at(-1, -1), at(1, -1)]);
    expect(areas(ctx)).toEqual([96, 4]);
});

it.each(planes)('an opening %s stays open round a shape drawn inside it', async (_, at) => {
    const ctx = await opened(at);
    await line(ctx, square(at, -0.5, -0.5, 1), true);
    expect(areas(ctx)).toEqual([96, 1]);
    await line(ctx, [at(3, 3), at(4, 4)]);
    expect(areas(ctx)).toEqual([96, 1]);
});

describe.each(planes)('shapes drawn inside an opening, %s', (_name, at) => {
    it('each get a face, one inside another too', async () => {
        const ctx = await opened(at);
        await line(ctx, square(at, -0.75, -0.75, 1.5), true);
        await line(ctx, square(at, -0.25, -0.25, 0.5), true);
        expect(areas(ctx)).toEqual([96, 2, 0.25]);
    });
});

/** A box 10 by 10 by 4 with a 2 by 2 square erased from its top, and from its bottom when `through`, the hole then walled. */
async function openedBox(through: boolean): Promise<MeshHostContext> {
    const ctx = meshVerbContext(new HalfEdgeMesh());
    const level = (z: number): Place => (x, y) => [x, y, z];
    const levels = through ? [0, -4] : [0];
    const walls = async (a: number) => { for (const [x, y] of square(level(0), -a, -a, 2 * a)) await line(ctx, [[x, y, 0], [x, y, -4]]); };
    for (const z of [0, -4]) await line(ctx, square(level(z), -5, -5, 10), true);
    await walls(5);
    for (const z of levels) await line(ctx, square(level(z), -1, -1, 2), true);
    const mesh = activeMesh(ctx);
    for (const f of [...mesh.faces.values()]) if (Math.abs(computeFaceSurfaceArea(mesh, f) - 4) < 1e-9) await erase(ctx, [f.id]);
    if (through) await walls(1);
    return ctx;
}

it.each([
    ['in the top of a box, which is a sheet there', false, 1],
    ['in the mouth of a hole through a block', true, 0],
])('a shape drawn inside an opening %s: %#', async (_what, through, faces) => {
    const ctx = await openedBox(through);
    const before = areas(ctx).length;
    await line(ctx, square((x, y) => [x, y, 0], -0.75, -0.75, 1.5), true);
    await line(ctx, square((x, y) => [x, y, 0], -0.25, -0.25, 0.5), true);
    expect(areas(ctx).length - before).toBe(2 * faces);
});

it('a loop of loose lines on a face is part of the face, not an opening', async () => {
    const ctx = meshVerbContext(new HalfEdgeMesh());
    // Two upright sheets, the floor they stand on, and a loop on the floor
    // that passes through the foot of one: lines alone, until the last line.
    await line(ctx, [[1, 4, 2], [1, 6, 2], [1, 5, -2]], true);
    await line(ctx, [[1, 4, 2], [1, 7, 2], [1, 7, 1], [1, 4, 1]], true);
    await line(ctx, [[1, 4, 2], [3.6328, 5.4382, 2], [1.7152, 8.9486, 2], [-0.9176, 7.5104, 2]], true);
    await line(ctx, [[1.1788, 5.23715, 2], [2.4952, 5.95625, 2], [1.5364, 7.71145, 2], [0.22, 6.99235, 2]], true);
    const floor = () => {
        const mesh = activeMesh(ctx);
        return [...mesh.faces.values()].filter((f) => mesh.getFaceVertices(f).every((v) => v.position.z === 2))
            .reduce((sum, f) => sum + computeFaceSurfaceArea(mesh, f), 0);
    };
    const before = floor();
    await line(ctx, [[1, 4, 2], [1.1788, 5.23715, 2]]);
    expect(areas(ctx)).toHaveLength(7);
    expect(floor()).toBeCloseTo(before, 9);
});
