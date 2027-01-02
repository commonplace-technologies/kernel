/**
 * A line or an arc that ends on another edge splits it at the touch; erasing
 * the line or arc heals the split, whether the edge it touched is straight
 * (a line, a rectangle's side) or curved (a circle, an arc, a face's arc
 * side), as kernel issue
 * https://github.com/commonplace-technologies/kernel/issues/1797 asks. A corner
 * between two straight edges on a hole's outline heals too, and the hole
 * stays open.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Model, draw, erase, extract, loadKernel, query } from '../../kernel/index';

type P = [number, number, number];
const T: P = [0, 2, 0];
const cornerAt = (m: Model, p: P): boolean => {
    const q = query(m);
    return q.vertexIds().some((v) => {
        const x = q.position(v);
        return Math.hypot(x[0] - p[0], x[1] - p[1], x[2] - p[2]) < 1e-7;
    });
};
const shape = (m: Model) => {
    const q = query(m);
    return {
        edges: q.edgeIds().length,
        curves: q.edgeIds().map((id) => q.edge(id).curve).sort(),
        faces: q.faceIds().map((id) => q.face(id).area?.toFixed(9) ?? null).sort(),
    };
};

const touched: Record<string, (m: Model) => Promise<unknown>> = {
    line: (m) => draw.line(m, { points: [[-2, 2, 0], [2, 2, 0]] }),
    circle: (m) => draw.circle(m, { center: [0, 0, 0], radius: 2 }),
    arc: (m) => draw.arc(m, { start: [2, 0, 0], through: [Math.SQRT2, Math.SQRT2, 0], end: [-2, 0, 0] }),
    "rectangle's side": (m) => draw.rectangle(m, { corners: [[-2, -1, 0], [2, -1, 0], [2, 2, 0], [-2, 2, 0]] }),
    "face's arc side": async (m) => {
        await draw.arc(m, { start: [2, 0, 0], through: [Math.SQRT2, Math.SQRT2, 0], end: [-2, 0, 0] });
        await draw.line(m, { points: [[-2, 0, 0], [2, 0, 0]] });
    },
};
const touching: Record<string, (m: Model) => Promise<readonly string[]>> = {
    line: async (m) => (await draw.line(m, { points: [T, [0, 4, 0]] })).value!.halfEdgeIds,
    arc: async (m) => (await draw.arc(m, { start: T, through: [0.6, 3.2, 0], end: [2, 4, 0] })).value!.edgeIds,
};

describe('erase heals the edge a line or arc touched', () => {
    beforeAll(async () => {
        await loadKernel();
    });

    for (const [target, make] of Object.entries(touched)) {
        for (const [tool, touch] of Object.entries(touching)) {
            it(`${tool} touching a ${target}: splits it, and erasing the ${tool} heals it`, async () => {
                const m = new Model();
                await make(m);
                const before = shape(m);
                expect(cornerAt(m, T)).toBe(false);
                const ids = await touch(m);
                expect(cornerAt(m, T)).toBe(true);
                const erased = await erase(m, { entityIds: ids });
                expect(erased.ok).toBe(true);
                expect(cornerAt(m, T)).toBe(false);
                expect(shape(m)).toEqual(before);
            });
        }
    }

    /** A 10 by 10 face with a 2 by 2 hole, a line from the hole's top side out into the face, and the model before the line. */
    async function holeWithLine() {
        const m = new Model();
        const q = query(m);
        await draw.rectangle(m, { corners: [[-5, -5, 0], [5, -5, 0], [5, 5, 0], [-5, 5, 0]] });
        const inner = await draw.rectangle(m, { corners: [[-1, 0, 0], [1, 0, 0], [1, 2, 0], [-1, 2, 0]] });
        await erase(m, { entityIds: inner.created.faces });
        const before = shape(m);
        const line = await draw.line(m, { points: [T, [0, 4, 0]] });
        // Drawing on the hole's outline fills it again: open it once more.
        const fill = q.faceIds().filter((id) => q.face(id).holes.length === 0);
        if (fill.length > 0) await erase(m, { entityIds: fill });
        expect(cornerAt(m, T)).toBe(true);
        expect(q.faceIds().map((id) => q.face(id).holes.length)).toEqual([1]);
        return { m, q, before, line: line.value!.halfEdgeIds };
    }

    it("erasing a corner on a hole's outline that nothing else needs heals it, and the hole stays open", async () => {
        const { m, before } = await holeWithLine();
        const q0 = query(m);
        const copy = extract(m, { entityIds: q0.faceIds() });
        expect(copy.ok).toBe(true);
        if (!copy.ok) return;
        const q = query(copy.model);
        const corner = q.vertexIds().find((v) => Math.hypot(...q.position(v).map((x, i) => x - T[i])) < 1e-7)!;
        expect(corner).toBeDefined();
        expect((await erase(copy.model, { entityIds: [corner] })).ok).toBe(true);
        expect(cornerAt(copy.model, T)).toBe(false);
        expect(shape(copy.model)).toEqual(before);
        expect(q.faceIds().map((id) => q.face(id).holes.length)).toEqual([1]);
    });
});
