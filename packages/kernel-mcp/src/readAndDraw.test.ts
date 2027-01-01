// The five tools no other test calls: describe, pick, draw_arc, draw_curve
// and transform_entities, each driven through JSON-RPC on a fresh scene and
// checked against what the geometry must be.
import { beforeAll, describe, expect, it } from 'vitest';
import { loadKernel } from '@commonplace-technologies/kernel';
import { bezierThrough } from './geometry';
import type { ToolResult } from './protocol';
import { Scene } from './scene';
import { createServer } from './server';

beforeAll(async () => { await loadKernel(); }, 60_000);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Data = any;

function freshServer() {
    const server = createServer({
        scene: new Scene(), path: 'scene.json', editable: true,
        save: async () => {}, writeExport: async (asked: string | undefined) => asked ?? 'out', encodePng: async () => new Uint8Array(),
    } as never);
    let id = 1;
    const call = async (name: string, args: Record<string, unknown> = {}): Promise<ToolResult & { data: Data }> => {
        const r = await server.handle({ jsonrpc: '2.0', id: id++, method: 'tools/call', params: { name, arguments: args } }) as { result?: ToolResult; error?: { message: string } };
        if (!r.result) throw new Error(`${name}: ${r.error?.message}`);
        return { ...r.result, data: r.result.structuredContent };
    };
    const ok = async (name: string, args: Record<string, unknown> = {}): Promise<Data> => {
        const r = await call(name, args);
        if (r.isError) throw new Error(`${name} refused: ${JSON.stringify(r.data)}`);
        return r.data;
    };
    return { call, ok };
}

async function boxWithTop() {
    const s = freshServer();
    await s.ok('make_box', { corner: [0, 0, 0], size: [2, 2, 1] });
    const top = (await s.ok('list_faces', { facing: [0, 0, 1] })).faces[0];
    return { ...s, top };
}

describe('describe', () => {
    it('reads a face: its record, its exact plane, and its summary', async () => {
        const { ok, top } = await boxWithTop();
        const d = await ok('describe', { id: top.id });
        expect(d.kind).toBe('face');
        expect(d.record.id).toBe(top.id);
        expect(d.record.flat).toBe(true);
        expect(d.record.area).toBeCloseTo(4, 12);
        expect(d.record.outline).toHaveLength(4);
        expect(d.record.edgeIds).toHaveLength(4);
        expect(d.surface.kind).toBe('plane');
        expect(d.surface.normal).toEqual([0, 0, 1]);
        expect(d.surface.origin[2]).toBeCloseTo(1, 12);
        expect(d.geometry).toEqual(top);
    });

    it('reads an edge of the face and a vertex of its outline, by the ids the face gives', async () => {
        const { ok, top } = await boxWithTop();
        const face = await ok('describe', { id: top.id });
        for (const e of face.record.edgeIds) {
            const d = await ok('describe', { id: e });
            expect(d.kind).toBe('edge');
            expect(d.record.faceIds).toContain(top.id);
            expect(d.record.wire).toBe(false);
            expect(d.length).toBeCloseTo(2, 12);
        }
        const v = await ok('describe', { id: face.record.outline[0] });
        expect(v.kind).toBe('vertex');
        expect(v.record.id).toBe(face.record.outline[0]);
    });

    it('refuses an id the model does not have, and a model the scene does not have', async () => {
        const { call } = await boxWithTop();
        const r = await call('describe', { id: 'no-such-id' });
        expect(r.isError).toBe(true);
        expect(r.data).toMatchObject({ code: 'unknown-entity', kind: 'reference' });
        expect((await call('describe', { model: 'nowhere', id: 'x' })).isError).toBe(true);
    });
});

describe('pick', () => {
    it('finds the face on top from above, at the point and distance the ray meets it', async () => {
        const { ok, top } = await boxWithTop();
        const d = await ok('pick', { from: [0.5, 1.5, 10], direction: [0, 0, -1] });
        expect(d.hit).toEqual({ faceId: top.id, point: [0.5, 1.5, 1], distance: 9 });
        expect(d.face).toEqual(top);
    });

    it('does not care how long the direction is', async () => {
        const { ok } = await boxWithTop();
        const a = await ok('pick', { from: [1, 1, 10], direction: [0, 0, -1] });
        const b = await ok('pick', { from: [1, 1, 10], direction: [0, 0, -1000] });
        expect(b.hit).toEqual(a.hit);
    });

    it('finds the side face first along a slanting ray', async () => {
        const { ok } = await boxWithTop();
        const d = await ok('pick', { from: [-1, 1, 0.5], direction: [1, 0, 0] });
        expect(d.face.normal).toEqual([-1, 0, 0]);
        expect(d.hit.point).toEqual([0, 1, 0.5]);
        expect(d.hit.distance).toBeCloseTo(1, 9);
    });

    it('says when the ray meets nothing: past the box, or looking away from it', async () => {
        const { ok } = await boxWithTop();
        expect((await ok('pick', { from: [5, 5, 10], direction: [0, 0, -1] })).hit).toBeNull();
        expect((await ok('pick', { from: [1, 1, 10], direction: [0, 0, 1] })).hit).toBeNull();
    });
});

describe('draw_arc', () => {
    it('draws one wire through the three points: a half circle of radius 1 is π long', async () => {
        const { ok } = freshServer();
        const d = await ok('draw_arc', { model: 'path', start: [0, 0, 0], through: [1, 1, 0], end: [2, 0, 0] });
        expect(d.created.edges).toHaveLength(1);
        expect(d.created.faces).toEqual([]);
        const edges = (await ok('list_edges', { model: 'path' })).edges;
        expect(edges).toHaveLength(1);
        expect(edges[0].wire).toBe(true);
        expect(edges[0].start).toEqual([0, 0, 0]);
        expect(edges[0].end).toEqual([2, 0, 0]);
        expect(edges[0].length).toBeCloseTo(Math.PI, 5);
        const e = await ok('describe', { model: 'path', id: edges[0].id });
        expect(e.length).toBeCloseTo(Math.PI, 9);
    });

    it('refuses three points in a line, and leaves the scene as it was', async () => {
        const { call, ok } = freshServer();
        const before = await ok('scene_summary');
        const r = await call('draw_arc', { model: 'path', start: [0, 0, 0], through: [1, 0, 0], end: [2, 0, 0] });
        expect(r.isError).toBe(true);
        expect(r.data.code).toBe('collinear-points');
        expect(await ok('scene_summary')).toEqual(before);
    });

    it('answers a dry run without drawing', async () => {
        const { call, ok } = freshServer();
        const before = await ok('scene_summary');
        const r = await call('draw_arc', { model: 'path', start: [0, 0, 0], through: [1, 1, 0], end: [2, 0, 0], dryRun: true });
        expect(r.isError).toBeFalsy();
        expect(await ok('scene_summary')).toEqual(before);
    });
});

describe('draw_curve', () => {
    it('draws a Bézier curve from its four control points, as given', async () => {
        const { ok } = freshServer();
        const points = [[0, 0, 0], [1, 2, 0], [2, 2, 1], [3, 0, 0]];
        const d = await ok('draw_curve', { model: 'rail', curve: { kind: 'controls', points } });
        const e = await ok('describe', { model: 'rail', id: d.created.edges[0] });
        expect(e.record.curve).toBe('bezier-cubic');
        expect(e.record.wire).toBe(true);
        expect(e.curve.kind).toBe('bezier');
        expect(e.curve.controls).toEqual(points);
    });

    it('draws a curve through four points: its controls are the ones bezierThrough gives', async () => {
        const { ok } = freshServer();
        const points: [number, number, number][] = [[0, 0, 0], [1, 1, 0], [2, 1, 0], [3, 0, 0]];
        const d = await ok('draw_curve', { model: 'rail', curve: { kind: 'through', points } });
        const e = await ok('describe', { model: 'rail', id: d.created.edges[0] });
        const want = bezierThrough(points as never);
        e.curve.controls.forEach((c: number[], i: number) => c.forEach((x, k) => expect(x).toBeCloseTo(want[i][k], 12)));
        // A Bézier curve is never shorter than its chord, nor longer than its control polygon.
        const dist = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
        expect(e.length).toBeGreaterThan(3);
        expect(e.length).toBeLessThan(dist(want[0], want[1]) + dist(want[1], want[2]) + dist(want[2], want[3]));
    });
});

describe('transform_entities', () => {
    it('lifts the top face of a box and the sides stretch to follow', async () => {
        const { ok, top } = await boxWithTop();
        await ok('transform_entities', { entityIds: [top.id], translate: [0, 0, 1] });
        const m = await ok('measure');
        expect(m).toMatchObject({ closed: true, valid: true, volume: 8, bounds: { min: [0, 0, 0], max: [2, 2, 2] } });
    });

    it('scales the top about its center into a frustum, and undo brings the box back', async () => {
        const { ok, top } = await boxWithTop();
        await ok('transform_entities', { entityIds: [top.id], scale: [0.5, 0.5, 1], about: [1, 1, 1] });
        const m = await ok('measure');
        expect(m.valid).toBe(true);
        // A frustum of height 1 between squares of area 4 and 1: (h / 3)(A1 + A2 + √(A1 A2)).
        expect(m.volume).toBeCloseTo((4 + 1 + 2) / 3, 5);
        await ok('undo');
        expect((await ok('measure')).volume).toBeCloseTo(4, 9);
    });

    it('leans a box by moving its top sideways: the volume stays the same', async () => {
        const { ok, top } = await boxWithTop();
        await ok('transform_entities', { entityIds: [top.id], translate: [0.5, 0, 0] });
        const m = await ok('measure');
        expect(m.valid).toBe(true);
        expect(m.volume).toBeCloseTo(4, 9);
        expect(m.bounds.max[0]).toBeCloseTo(2.5, 9);
    });

    it('refuses an empty list and an unknown id, and changes nothing', async () => {
        const { call, ok } = await boxWithTop();
        const before = await ok('scene_summary');
        expect((await call('transform_entities', { entityIds: [], translate: [0, 0, 1] })).isError).toBe(true);
        expect((await call('transform_entities', { entityIds: ['no-such-id'], translate: [0, 0, 1] })).isError).toBe(true);
        expect(await ok('scene_summary')).toEqual(before);
    });
});
