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
        faces: q.faceIds().map((id) => `${q.face(id).area?.toFixed(9) ?? null} ${q.face(id).surface}`).sort(),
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

    it("a corner on a hole's outline that nothing else needs heals, and the hole stays open", async () => {
        // Extracting the face leaves the line out of the copy: the corner it
        // made heals there (the collinear heal at a flat rectangle's side),
        // and the hole stays open.
        const { m, before } = await holeWithLine();
        const copy = extract(m, { entityIds: query(m).faceIds() });
        expect(copy.ok).toBe(true);
        if (!copy.ok) return;
        expect(cornerAt(copy.model, T)).toBe(false);
        expect(shape(copy.model)).toEqual(before);
        const q = query(copy.model);
        expect(q.faceIds().map((id) => q.face(id).holes.length)).toEqual([1]);
    });
});

describe('extract heals an edge split by what it leaves out', () => {
    beforeAll(async () => {
        await loadKernel();
    });

    for (const [target, make] of Object.entries(touched)) {
        for (const [tool, touch] of Object.entries(touching)) {
            it(`a ${target} a ${tool} touched comes out whole when the ${tool} is left out`, async () => {
                const m = new Model();
                await make(m);
                const before = shape(m);
                const toucher = new Set(await touch(m));
                expect(cornerAt(m, T)).toBe(true);
                // Everything but the line or arc that touched.
                const q = query(m);
                const rest = q.edgeIds().filter((e) => !toucher.has(e));
                const copy = extract(m, { entityIds: [...rest, ...q.faceIds()] });
                expect(copy.ok).toBe(true);
                if (!copy.ok) return;
                expect(cornerAt(copy.model, T)).toBe(false);
                expect(shape(copy.model)).toEqual(before);
                // The model it was copied from keeps its split.
                expect(cornerAt(m, T)).toBe(true);
            });
        }
    }

    it('a corner named in the extract is kept', async () => {
        const m = new Model();
        await touched.line(m);
        await touching.line(m);
        const q = query(m);
        const corner = q.vertexIds().find((v) => Math.hypot(...q.position(v).map((x, i) => x - T[i])) < 1e-7)!;
        const sides = q.edgeIds().filter((e) => [q.edge(e).start, q.edge(e).end].includes(corner) && q.position(q.edge(e).start)[1] === q.position(q.edge(e).end)[1]);
        expect(sides).toHaveLength(2);
        const copy = extract(m, { entityIds: [...sides, corner] });
        expect(copy.ok && cornerAt(copy.model, T)).toBe(true);
    });
});

describe('erasing a line two sheets share heals where it ended on a side', () => {
    beforeAll(async () => {
        await loadKernel();
    });

    it('a flat rectangle through an upright one: erasing their crossing heals both sides', async () => {
        const m = new Model();
        await draw.rectangle(m, { corners: [[0, 0, 0], [6, 0, 0], [6, 6, 0], [0, 6, 0]] });
        await draw.rectangle(m, { corners: [[2, -1, -1], [2, 3, -1], [2, 3, 3], [2, -1, 3]] });
        const q = query(m);
        const onCrossing = (v: string) => Math.abs(q.position(v)[0] - 2) < 1e-9 && Math.abs(q.position(v)[2]) < 1e-9;
        const crossing = q.edgeIds().filter((e) => onCrossing(q.edge(e).start) && onCrossing(q.edge(e).end));
        expect(crossing).toHaveLength(1);
        expect(cornerAt(m, [2, 3, 0])).toBe(true);
        expect((await erase(m, { entityIds: crossing })).ok).toBe(true);
        // The flat rectangle's side and the upright rectangle's side are each one edge again.
        expect(cornerAt(m, [2, 0, 0])).toBe(false);
        expect(cornerAt(m, [2, 3, 0])).toBe(false);
        // Each face is a four-sided face again, as it was drawn.
        const alone = new Model();
        await draw.rectangle(alone, { corners: [[0, 0, 0], [6, 0, 0], [6, 6, 0], [0, 6, 0]] });
        const kinds = (x: Model) => query(x).faceIds().map((id) => query(x).face(id).surface);
        expect(new Set(kinds(m))).toEqual(new Set(kinds(alone)));
    });
});
