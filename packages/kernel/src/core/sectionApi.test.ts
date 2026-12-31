// `section`: the public cut of placed models by a plane (`sectionApi.ts`).
// The cut itself is held exact by `analysis/SectionCut.test.ts`; these hold
// the words: the frame, regions with their holes and exact areas, pieces
// naming faces with `CurveDef`s, traces for open sheets, `within`, the
// refusals of a bad plane, and a model edited between two calls.
import { beforeAll, describe, expect, it } from 'vitest';
import { Model, draw, loadKernel, move, section, type Section, type SectionLoop } from '../kernel/index';
import { modelOf } from './Model';
import { meshOf } from './half-edge/ModelTable';
import { Vector3 } from './math/linear';
import { monogonHost } from './bsp/TrimmedRailRefit.testutil';
import { meshDifference } from './bsp/MeshBoolean';
import { addCuboidShell } from './half-edge/CuboidBuilder';
import { HalfEdgeMesh } from './half-edge/HalfEdgeMesh';
import { loadDevelopedArcEvaluator } from './half-edge/DevelopedArcCore';

beforeAll(async () => {
    await loadKernel();
    await loadDevelopedArcEvaluator();
});

const box = async (corners: [number, number][], height: number, z = 0): Promise<Model> => {
    const model = new Model();
    const r = await draw.cuboid(model, { base: { kind: 'rectangle', corners: corners.map(([x, y]) => [x, y, z]) as never }, height });
    if (!r.ok) throw new Error(r.error?.message);
    return model;
};
const square = (x0: number, y0: number, x1: number, y1: number): [number, number][] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];

function polygonArea(points: readonly (readonly [number, number])[]): number {
    let a = 0;
    for (let i = 0, j = points.length - 1; i < points.length; j = i++) a += (points[j][0] - points[i][0]) * (points[j][1] + points[i][1]);
    return a / 2;
}
const faceIds = (l: SectionLoop) => l.pieces.map((p) => p.faceId);

describe('section', () => {
    it('a plan through a box: one region, four line pieces naming four side faces, the frame +X/+Y', async () => {
        const model = await box(square(0, 0, 4, 3), 2);
        const s: Section = section(model, { origin: [0, 0, 1], normal: [0, 0, 1] });
        expect(s.frame).toEqual({ origin: [0, 0, 1], normal: [0, 0, 1], uAxis: [1, 0, 0], vAxis: [0, 1, 0] });
        expect(s.traces).toEqual([]);
        expect(s.regions).toHaveLength(1);
        const [r] = s.regions;
        expect(r.body).toBe(0);
        expect(r.holes).toEqual([]);
        expect(r.area).toBeCloseTo(12, 12);
        expect(r.outline.pieces.map((p) => p.curve.kind)).toEqual(['line', 'line', 'line', 'line']);
        const sides = new Set(faceIds(r.outline));
        expect(sides.size).toBe(4);
        const q = s.regions.length && meshOf(model);
        for (const id of sides) expect(q && q.faces.has(id)).toBe(true);
        expect(polygonArea(r.outline.points)).toBeCloseTo(12, 12);
    });

    it('a building section of a wall facing −Y: u runs +X, v runs +Z', async () => {
        const model = await box(square(0, 0, 4, 0.2), 3);
        const s = section(model, { origin: [0, 0.1, 0], normal: [0, -2, 0] });
        expect(s.frame.normal).toEqual([0, -1, 0]);
        expect(s.frame.uAxis).toEqual([1, 0, 0]);
        expect(s.frame.vAxis).toEqual([0, 0, 1]);
        const us = s.regions[0].outline.points.map((p) => p[0]), vs = s.regions[0].outline.points.map((p) => p[1]);
        expect([Math.min(...us), Math.max(...us), Math.min(...vs), Math.max(...vs)]).toEqual([0, 4, 0, 3]);
        expect(s.regions[0].area).toBeCloseTo(12, 12);
    });

    it('a cylinder cut square: one circular arc piece, area πr²; cut tilted: an ellipse', () => {
        const model = modelOf(monogonHost('c', { radius: 2, height: 4 }).mesh);
        const s = section(model, { origin: [0, 0, 1], normal: [0, 0, 1] });
        const piece = s.regions[0].outline.pieces;
        expect(piece.map((p) => p.curve.kind)).toEqual(['arc']);
        const arc = piece[0].curve;
        if (arc.kind !== 'arc') throw new Error('arc');
        expect(arc.radius).toBeCloseTo(2, 12);
        expect(Math.abs(arc.sweepDegrees)).toBeCloseTo(360, 9);
        expect(s.regions[0].area).toBeCloseTo(4 * Math.PI, 9);
        const t = section(model, { origin: [0, 0, 2], normal: [Math.sin(0.3), 0, Math.cos(0.3)] });
        const e = t.regions[0].outline.pieces[0].curve;
        expect(e.kind).toBe('ellipse');
        if (e.kind !== 'ellipse') throw new Error('ellipse');
        expect(Math.hypot(...e.major)).toBeCloseTo(2 / Math.cos(0.3), 9);
        expect(Math.hypot(...e.minor)).toBeCloseTo(2, 9);
        expect(t.regions[0].area).toBeCloseTo((4 * Math.PI) / Math.cos(0.3), 9);
    });

    it('a box with a round tunnel: one region, one hole, area 16 − π·0.81, the hole clockwise', () => {
        const solid = new HalfEdgeMesh();
        addCuboidShell(solid, { min: new Vector3(-2, -2, 0), max: new Vector3(2, 2, 3) });
        const res = meshDifference(solid, monogonHost('d', { radius: 0.9, height: 5, center: new Vector3(0.3, -0.2, -1) }).mesh, { refitCurvedFaces: true });
        if (!res.ok) throw new Error('Boolean');
        const s = section(modelOf(res.mesh), { origin: [0, 0, 1.4], normal: [0, 0, 1] });
        expect(s.regions).toHaveLength(1);
        expect(s.regions[0].holes).toHaveLength(1);
        expect(s.regions[0].holes[0].pieces.map((p) => p.curve.kind)).toEqual(['arc']);
        expect(polygonArea(s.regions[0].holes[0].points)).toBeLessThan(0);
        expect(s.regions[0].area).toBeCloseTo(16 - Math.PI * 0.81, 9);
    });

    it('several placed models: regions by body, placed by their matrices', async () => {
        const a = await box(square(0, 0, 1, 1), 1);
        const b = await box(square(0, 0, 1, 1), 1);
        const at = (x: number) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, 0, 0, 1];
        const s = section([{ model: a }, { model: b, matrix: at(5) }, { model: a, matrix: at(10) }], { origin: [0, 0, 0.5], normal: [0, 0, 1] });
        expect(s.regions.map((r) => r.body)).toEqual([0, 1, 2]);
        expect(s.regions.map((r) => Math.min(...r.outline.points.map((p) => p[0])))).toEqual([0, 5, 10]);
        const line = s.regions[1].outline.pieces[0].curve;
        if (line.kind !== 'line') throw new Error('line');
        expect(line.start[0]).toBeGreaterThanOrEqual(5);
    });

    it('an open sheet across the plane: traces, no region; a plane missing everything: nothing', async () => {
        const sheet = new Model();
        const r = await draw.rectangle(sheet, { corners: [[0, 0, 0], [2, 0, 0], [2, 0, 2], [0, 0, 2]] } as never);
        if (!r.ok) throw new Error(r.error?.message);
        const s = section(sheet, { origin: [0, 0, 1], normal: [0, 0, 1] });
        expect(s.regions).toEqual([]);
        expect(s.traces).toHaveLength(1);
        expect(s.traces[0].body).toBe(0);
        expect(s.traces[0].pieces[0].curve.kind).toBe('line');
        expect(s.traces[0].points.map((p) => p[0]).sort()).toEqual([0, 2]);
        expect(section(sheet, { origin: [0, 0, 5], normal: [0, 0, 1] })).toMatchObject({ regions: [], traces: [] });
    });

    it('within: a strip keeps part of a region; its points and area are the part kept', async () => {
        const model = await box(square(0, 0, 4, 3), 2);
        const s = section(model, { origin: [0, 0, 1], normal: [0, 0, 1] }, { within: { u: [1, 2.5] } });
        expect(s.regions).toHaveLength(1);
        expect(s.regions[0].area).toBeCloseTo(4.5, 12);
        const us = s.regions[0].outline.points.map((p) => p[0]);
        expect([Math.min(...us), Math.max(...us)]).toEqual([1, 2.5]);
        expect(section(model, { origin: [0, 0, 1], normal: [0, 0, 1] }, { within: { v: [-1, 10] } }).regions[0].area).toBeCloseTo(12, 12);
        expect(section(model, { origin: [0, 0, 1], normal: [0, 0, 1] }, { within: { u: [5, 6] } }).regions).toEqual([]);
    });

    it('a model edited between two sections is read again', async () => {
        const model = await box(square(0, 0, 4, 3), 2);
        const plane = { origin: [0, 0, 1], normal: [0, 0, 1] } as const;
        expect(section(model, plane).regions).toHaveLength(1);
        const r = await move(model, { matrix: { elements: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 5, 1] } });
        if (!r.ok) throw new Error(r.error?.message);
        expect(section(model, plane).regions).toEqual([]);
        expect(section(model, { origin: [0, 0, 6], normal: [0, 0, 1] }).regions[0].area).toBeCloseTo(12, 12);
    });

    it('refuses a plane that is not one: a zero normal, a missing or non-finite number', async () => {
        const model = await box(square(0, 0, 1, 1), 1);
        expect(() => section(model, { origin: [0, 0, 0], normal: [0, 0, 0] })).toThrow(TypeError);
        expect(() => section(model, { origin: [0, 0, Number.NaN], normal: [0, 0, 1] })).toThrow(TypeError);
        expect(() => section(model, { origin: [0, 0], normal: [0, 0, 1] } as never)).toThrow(TypeError);
    });
});
