/**
 * Two sheets share the line they cross along (`SharedLines.ts`). Erasing it
 * heals a side it had split. Drawing does not: a draw that divides one sheet
 * makes the line again under other ids, and a corner the other sheet was
 * drawn with, at the line's end, stays.
 */
import { beforeAll, expect, it } from 'vitest';
import { Model, draw, loadKernel, query, validate } from '../../kernel/core';

type P = [number, number, number];
beforeAll(async () => { await loadKernel(); }, 60000);

/** A flat sheet, and an upright disc of two arcs that meet at (1, 1, 0), inside the sheet, and at (1, 5, 0). `under`: a sheet drawn first. */
async function discInSheet(under?: P[]): Promise<Model> {
    const model = new Model();
    if (under) expect((await draw.line(model, { points: under, closed: true })).ok).toBe(true);
    expect((await draw.line(model, { points: [[0, 1, 0], [2.6328, 2.4382, 0], [4.071, -0.1946, 0], [1.4382, -1.6328, 0]], closed: true })).ok).toBe(true);
    expect((await draw.arc(model, { start: [1, 1, 0], through: [1, 3, 2], end: [1, 5, 0] })).ok).toBe(true);
    expect((await draw.arc(model, { start: [1, 5, 0], through: [1, 3, -2], end: [1, 1, 0] })).ok).toBe(true);
    return model;
}
const arcs = (model: Model): number => query(model).edgeIds().filter((id) => query(model).edge(id).curve !== 'line').length;
const area = (model: Model): number => query(model).faceIds().reduce((sum, id) => sum + query(model).face(id)!.area!, 0);

it.each<[string, P[]]>([
    ['a triangle from the corner', [[1, 1, 0], [3, 1, 0], [2, 2, 0]]],
    ['a square across the line they share', [[0.8, 1.2, 0], [1.2, 1.2, 0], [1.2, 1.4, 0], [0.8, 1.4, 0]]],
])('a draw on one sheet keeps the corner of the other: %s', async (_name, points) => {
    const model = await discInSheet();
    expect(arcs(model)).toBe(2);
    expect((await draw.line(model, { points, closed: true })).ok).toBe(true);
    expect(arcs(model)).toBe(2);
    expect(validate(model).ok).toBe(true);
}, 60000);

it('a sheet drawn through that corner later gets its face', async () => {
    const model = await discInSheet([[1, 1, 0], [2, 1, 0], [1, 1, -3]]);
    await draw.line(model, { points: [[1, 1, 0], [3, 1, 0], [2, 2, 0]], closed: true });
    const before = area(model);
    expect((await draw.line(model, { points: [[1, -1, 0], [1, 4, 0], [-2, 4, -1.5], [-2, -1, -1.5]], closed: true })).ok).toBe(true);
    expect(area(model) - before).toBeCloseTo(5 * Math.hypot(3, 1.5), 6);
    expect(validate(model).ok).toBe(true);
}, 60000);
