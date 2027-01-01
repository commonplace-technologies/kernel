// `view`: the public lines and faces seen from a direction (`viewApi.ts`).
// The hidden-line pass itself is held by `analysis/view/HiddenLine*.test.ts`;
// these hold the words: the frame, lines by edge and silhouette with
// `hidden`, `curve` and `depth`, each face's visible part, the cut and its
// section, `beyond`, `within`, `unchecked`, and the refusals.
import { beforeAll, describe, expect, it } from 'vitest';
import { Model, draw, loadKernel, view, type View, type ViewLine } from '../kernel/index';
import { modelOf } from './Model';
import { meshOf } from './half-edge/ModelTable';
import { monogonHost } from './bsp/TrimmedRailRefit.testutil';
import { loadDevelopedArcEvaluator } from './half-edge/DevelopedArcCore';

beforeAll(async () => {
    await loadKernel();
    await loadDevelopedArcEvaluator();
});

const box = async (x0: number, y0: number, x1: number, y1: number, height: number, z = 0): Promise<Model> => {
    const model = new Model();
    const r = await draw.cuboid(model, { base: { kind: 'rectangle', corners: [[x0, y0, z], [x1, y0, z], [x1, y1, z], [x0, y1, z]] as never }, height });
    if (!r.ok) throw new Error(r.error?.message);
    return model;
};
const at = (x: number, y = 0, z = 0) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];
const span = (l: ViewLine, k: 0 | 1) => [Math.min(...l.points.map((p) => p[k])), Math.max(...l.points.map((p) => p[k]))];

describe('view', () => {
    it('two boxes seen from the front: the frame, the back box\'s edge hidden where the front box covers it, faces by what shows', async () => {
        const front = await box(0, 0, 2, 1, 2);
        const back = await box(1, 3, 4, 4, 3);
        const v: View = view([{ model: front }, { model: back }], { direction: [0, 1, 0] });
        expect(v.frame).toEqual({ right: [1, 0, 0], up: [0, 0, 1], forward: [0, 1, 0] });
        expect(v.section).toBeUndefined();
        expect(v.unchecked).toEqual({ bodies: [], faces: [] });
        // Edges seen end-on are left out: a box seen square on shows its eight front and back outline edges.
        expect(v.lines.filter((l) => l.body === 0)).toHaveLength(8);
        for (const l of v.lines) {
            expect(l.kind).toBe('edge');
            expect(l.curve.kind).toBe('line');
            if (l.kind === 'edge') expect(meshOf(l.body === 0 ? front : back).halfEdges.has(l.edgeId)).toBe(true);
        }
        // The back box's left edge (u = 1) is hidden up to the front box's top (v = 2) and seen above it.
        const left = v.lines.filter((l) => l.body === 1 && span(l, 0)[0] === 1 && span(l, 0)[1] === 1 && l.depth[0] === 3);
        expect(left.map((l) => [l.hidden, ...span(l, 1)]).sort()).toEqual([[false, 2, 3], [true, 0, 2]]);
        expect(left[0].depth).toEqual([3, 3]);
        // Faces: the front box's front face whole, the back box's less what the front box covers.
        expect(v.faces.map((f) => [f.body, Number(f.area.toFixed(9))])).toEqual([[0, 4], [1, 7]]);
        const [f0] = v.faces;
        expect(f0.at).toEqual([1, 1]);
        expect(f0.clearance).toBeCloseTo(1, 9);
        expect(f0.holes).toEqual([]);
    });

    it('a plan cut through a box: the section in the view\'s own frame, its poché hides the floor', async () => {
        const model = await box(0, 0, 2, 1, 2);
        const v = view(model, { direction: [0, 0, -1], cut: { origin: [5, 5, 1], normal: [0, 0, 1] } });
        expect(v.frame).toEqual({ right: [1, 0, 0], up: [0, 1, 0], forward: [0, 0, -1] });
        expect(v.section?.regions).toHaveLength(1);
        expect(v.section?.regions[0].area).toBeCloseTo(2, 12);
        expect(v.section?.frame).toEqual({ origin: [0, 0, 1], normal: [0, 0, 1], uAxis: [1, 0, 0], vAxis: [0, 1, 0] });
        const us = v.section!.regions[0].outline.points.map((p) => p[0]);
        expect([Math.min(...us), Math.max(...us)]).toEqual([0, 2]);
        // What lies in front of the cut (the top) is not seen; the floor is under the poché.
        expect(v.lines.every((l) => l.depth[0] >= -1)).toBe(true);
        expect(v.faces).toEqual([]);
        // Facing the other way round, the cut's normal still lies along the direction.
        expect(view(model, { direction: [0, 0, -1], cut: { origin: [0, 0, 1], normal: [0, 0, -3] } }).section?.regions).toHaveLength(1);
    });

    it('beyond: a box past the far limit is not seen; within: a strip keeps part of each line and face', async () => {
        const near = await box(0, 0, 4, 1, 1);
        const far = await box(0, 10, 4, 11, 1);
        const scene = [{ model: near }, { model: far }];
        const whole = view(scene, { direction: [0, 1, 0], cut: { origin: [0, -1, 0], normal: [0, 1, 0] } });
        expect(new Set(whole.lines.map((l) => l.body))).toEqual(new Set([0, 1]));
        const limited = view(scene, { direction: [0, 1, 0], cut: { origin: [0, -1, 0], normal: [0, 1, 0] }, beyond: 5 });
        expect(new Set(limited.lines.map((l) => l.body))).toEqual(new Set([0]));
        expect(limited.faces.map((f) => f.body)).toEqual([0]);
        const strip = view(near, { direction: [0, 1, 0], within: { u: [1, 2.5] } });
        for (const l of strip.lines) {
            const [lo, hi] = span(l, 0);
            expect(lo).toBeGreaterThanOrEqual(1);
            expect(hi).toBeLessThanOrEqual(2.5);
        }
        const bottom = strip.lines.find((l) => span(l, 1)[1] === 0 && l.depth[0] === 0)!;
        expect(bottom.curve).toEqual({ kind: 'line', start: [1, 0, 0], end: [2.5, 0, 0] });
        expect(strip.faces.map((f) => Number(f.area.toFixed(9)))).toEqual([1.5]);
    });

    it('a cylinder from the side: its outline is exact lines; from above, its rims are circular arcs', () => {
        const model = modelOf(monogonHost('c', { radius: 2, height: 4 }).mesh);
        const side = view(model, { direction: [0, 1, 0] });
        const sils = side.lines.filter((l) => l.kind === 'silhouette' && !l.hidden);
        expect(sils.length).toBeGreaterThan(0);
        for (const s of sils) {
            expect(s.curve.kind).toBe('line');
            expect(Math.abs(span(s, 0)[0])).toBeCloseTo(2, 9);
        }
        // Each side's outline is drawn once: by a silhouette, or by the seam edge lying there.
        const upright = side.lines.filter((l) => span(l, 1)[0] === 0 && span(l, 1)[1] === 4);
        expect(upright.map((l) => Math.round(span(l, 0)[0])).sort()).toEqual([-2, 2]);
        const top = view([{ model, matrix: at(10) }], { direction: [0, 0, -1] });
        const rims = top.lines.filter((l) => l.kind === 'edge');
        expect(rims.length).toBeGreaterThan(0);
        for (const r of rims) {
            expect(r.curve.kind).toBe('arc');
            if (r.curve.kind !== 'arc') continue;
            expect(r.curve.radius).toBeCloseTo(2, 12);
            expect(r.curve.center[0]).toBeCloseTo(10, 12);
        }
        expect(top.faces.reduce((s, f) => s + f.area, 0)).toBeCloseTo(4 * Math.PI, 1);
    });

    it('a small box far from the origin keeps its lines: the tolerance follows the view\'s extent, not its distance', async () => {
        const model = await box(0, 0, 0.5, 0.5, 0.5);
        const v = view([{ model, matrix: at(1e9) }], { direction: [0, 1, 0] });
        expect(v.lines).toHaveLength(8);
        expect(v.faces).toHaveLength(1);
    });

    it('refuses what is not a view: a zero or missing direction, a cut across the view, beyond without a cut, a bad strip', async () => {
        const model = await box(0, 0, 1, 1, 1);
        expect(() => view(model, { direction: [0, 0, 0] })).toThrow(TypeError);
        expect(() => view(model, {} as never)).toThrow(TypeError);
        expect(() => view(model, { direction: [0, 1, 0], cut: { origin: [0, 0, 0], normal: [0, 0, 1] } })).toThrow(/along direction/);
        expect(() => view(model, { direction: [0, 1, 0], beyond: 3 })).toThrow(/needs a cut/);
        expect(() => view(model, { direction: [0, 1, 0], cut: { origin: [0, 0, 0], normal: [0, 1, 0] }, beyond: 0 })).toThrow(TypeError);
        expect(() => view(model, { direction: [0, 1, 0], within: { u: [2, 1] } })).toThrow(/lower, upper/);
    });
});
