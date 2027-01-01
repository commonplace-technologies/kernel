// The kernel MCP server, driven as an MCP host drives it: JSON-RPC
// messages in, results out, a real model built and written to disk.
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { draw, loadKernel, query, reconcile, type ModelDocument } from '@commonplace-technologies/kernel';
import { setMeshPostconditionGate } from '../../kernel/src/core/commands/MeshPostconditionGate';
import { openSession } from './main';
import type { McpServer, ToolResult } from './protocol';
import { createServer } from './server';
import type { Session } from './tools';
import { z } from 'zod';
import { VERB_OPERANDS } from '../../kernel/src/core/kernelOperands';
import { Scene } from './scene';
import { meshOf } from '../../kernel/src/core/half-edge/ModelTable';
import { bezierThrough } from './geometry';

let dir: string;
let server: McpServer;
let nextId = 1;

async function rpc(method: string, params: unknown = {}): Promise<{ result?: any; error?: { code: number; message: string } }> {
    const response = await server.handle({ jsonrpc: '2.0', id: nextId++, method, params });
    return response as never;
}

async function call(name: string, args: Record<string, unknown> = {}): Promise<ToolResult & { data: any }> {
    const r = await rpc('tools/call', { name, arguments: args });
    if (r.error) throw new Error(`${name}: ${r.error.message}`);
    const result = r.result as ToolResult;
    return { ...result, data: result.structuredContent };
}

async function ok(name: string, args: Record<string, unknown> = {}): Promise<any> {
    const r = await call(name, args);
    if (r.isError) throw new Error(`${name} refused: ${(r.content[0] as { text: string }).text}`);
    return r.data;
}

beforeAll(async () => {
    await loadKernel();
    setMeshPostconditionGate(true);
    dir = mkdtempSync(join(tmpdir(), 'kernel-mcp-'));
    server = createServer(await openSession(join(dir, 'scene.json'), true));
}, 60_000);

afterAll(() => {
    setMeshPostconditionGate(false);
    rmSync(dir, { recursive: true, force: true });
});

describe('bezierThrough', () => {
    it('gives controls whose curve passes through the points at t = 1/3 and 2/3', () => {
        const q: [number, number, number][] = [[0, 0, 0], [1, 2, 0], [3, 2, 1], [4, 0, 0]];
        const c = bezierThrough(q as never);
        const at = (t: number) => [0, 1, 2].map((k) => (1 - t) ** 3 * c[0][k] + 3 * (1 - t) ** 2 * t * c[1][k] + 3 * (1 - t) * t ** 2 * c[2][k] + t ** 3 * c[3][k]);
        at(1 / 3).forEach((v, k) => expect(v).toBeCloseTo(q[1][k], 12));
        at(2 / 3).forEach((v, k) => expect(v).toBeCloseTo(q[2][k], 12));
    });
});

describe('kernel MCP server', () => {
    it('initializes and lists its tools with object schemas', async () => {
        const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } });
        expect(init.result.protocolVersion).toBe('2025-06-18');
        expect(init.result.capabilities.tools).toBeDefined();
        expect(init.result.instructions).toMatch(/Z up/);
        expect(await server.handle({ jsonrpc: '2.0', method: 'notifications/initialized' })).toBeNull();

        const list = await rpc('tools/list');
        const names = list.result.tools.map((t: { name: string }) => t.name);
        for (const name of ['make_box', 'offset', 'unite', 'subtract', 'intersect', 'view', 'export_scene', 'export_paper_pattern', 'save', 'undo']) {
            expect(names).toContain(name);
        }
        expect(names).not.toContain('combine');
        for (const tool of list.result.tools) {
            expect(tool.inputSchema.type).toBe('object');
            expect(tool.inputSchema.$schema).toBeUndefined();
        }
        expect((await rpc('nope')).error?.code).toBe(-32601);
    });

    it('reports bad input as a tool error the agent can read', async () => {
        const r = await call('make_box', { corner: [0, 0], size: [1, 1, 1] });
        expect(r.isError).toBe(true);
        expect((r.content[0] as { text: string }).text).toMatch(/corner/);
        const missing = await call('offset', { model: 'nowhere', faceIds: ['x'], distance: 1 });
        expect(missing.isError).toBe(true);
        expect(missing.data.code).toBe('unknown-model');
    });

    it('builds a box, finds its top, and pushes a circle drawn on it through as a hole', async () => {
        const box = await ok('make_box', { corner: [0, 0, 0], size: [4, 3, 1] });
        expect(box.created.faces).toHaveLength(6);

        const top = await ok('list_faces', { facing: [0, 0, 1] });
        expect(top.faces).toHaveLength(1);
        expect(top.faces[0].center).toEqual([2, 1.5, 1]);

        const circle = await ok('draw_circle', { center: [1, 1.5, 1], radius: 0.4, hostFaceId: top.faces[0].id });
        const disc = circle.faces.find((f: { area: number }) => Math.abs(f.area - Math.PI * 0.16) < 1e-3);
        expect(disc).toBeDefined();
        await ok('offset', { mode: 'push', faceIds: [disc.id], distance: -1 });

        const m = await ok('measure', { model: 'main' });
        expect(m.closed).toBe(true);
        expect(m.valid).toBe(true);
        expect(m.volume).toBeCloseTo(12 - Math.PI * 0.16, 3);
    });

    it('cuts a plan through the box with its hole: one area with a round hole, nothing changed', async () => {
        const plan = await ok('section', { origin: [0, 0, 0.5], normal: [0, 0, 1] });
        expect(plan.frame.uAxis).toEqual([1, 0, 0]);
        expect(plan.regions).toHaveLength(1);
        expect(plan.regions[0].model).toBe('main');
        expect(plan.regions[0].holes).toHaveLength(1);
        expect(plan.regions[0].area).toBeCloseTo(12 - Math.PI * 0.16, 6);
        expect(plan.traces).toEqual([]);
        expect((await ok('section', { origin: [0, 0, 5], normal: [0, 0, 1] })).regions).toEqual([]);
        const zero = await call('section', { origin: [0, 0, 0], normal: [0, 0, 0] });
        expect(zero.isError).toBe(true);
        expect(zero.data.code).toBe('invalid-operands');
    });

    it('reads a view\'s lines: the hole\'s walls hidden from the front, a plan cut with its section, nothing changed', async () => {
        const front = await ok('view_lines', { view: 'front' });
        expect(front.frame).toEqual({ right: [1, 0, 0], up: [0, 0, 1], forward: [0, 1, 0] });
        expect(front.lines.length).toBeGreaterThan(0);
        expect(front.lines.some((l: { hidden: boolean; kind: string }) => l.hidden && l.kind === 'silhouette')).toBe(true);
        expect(front.faces.length).toBeGreaterThan(0);
        expect(front.section).toBeUndefined();
        expect(front.unchecked).toEqual({ models: [], faces: [] });
        const plan = await ok('view_lines', { view: 'top', cut: { origin: [0, 0, 0.5], normal: [0, 0, 1] } });
        expect(plan.section.regions).toHaveLength(1);
        expect(plan.section.regions[0].area).toBeCloseTo(12 - Math.PI * 0.16, 6);
        const across = await call('view_lines', { view: 'front', cut: { origin: [0, 0, 0], normal: [0, 0, 1] } });
        expect(across.isError).toBe(true);
        expect(across.data.code).toBe('invalid-operands');
    });

    it('subtracts a cutter model, keeps the cutter, and undoes and redoes it', async () => {
        await ok('make_cylinder', { model: 'cutter', center: [3, 1.5, -1], radius: 0.5, height: 3 });
        const asked = await ok('subtract', { model: 'main', other: 'cutter', dryRun: true });
        expect(asked.wouldRun).toBe(true);
        let m = await ok('measure', { model: 'main' });
        expect(m.volume).toBeCloseTo(12 - Math.PI * 0.16, 3);

        const cut = await ok('subtract', { model: 'main', other: 'cutter' });
        expect(cut.engine).toBeUndefined();
        m = await ok('measure', { model: 'main' });
        expect(m.volume).toBeCloseTo(12 - Math.PI * 0.16 - Math.PI * 0.25, 3);

        let summary = await ok('scene_summary');
        expect(summary.models.map((b: { name: string }) => b.name).sort()).toEqual(['cutter', 'main']);
        await ok('delete_model', { model: 'cutter' });

        await ok('undo');
        await ok('undo');
        summary = await ok('scene_summary');
        expect(summary.models.find((b: { name: string }) => b.name === 'main').volume).toBeCloseTo(12 - Math.PI * 0.16, 3);
        await ok('redo');
        summary = await ok('scene_summary');
        expect(summary.models.find((b: { name: string }) => b.name === 'main').volume).toBeCloseTo(12 - Math.PI * 0.41, 3);
        await ok('redo');
        summary = await ok('scene_summary');
        expect(summary.models.map((b: { name: string }) => b.name)).toEqual(['main']);
    });

    it('cuts and joins bodies named within one model', async () => {
        await ok('make_box', { model: 'posts', corner: [0, 0, 0], size: [6, 4, 0.3] });
        await ok('make_box', { model: 'posts', corner: [1, 1, -1], size: [0.4, 0.4, 3] });
        await ok('make_box', { model: 'posts', corner: [4.5, 2.5, -1], size: [0.4, 0.4, 3] });
        await ok('make_box', { model: 'posts', corner: [-0.5, 0.8, 1.3], size: [7, 2.3, 0.35] });
        const bodiesOf = async () => (await ok('scene_summary')).models.find((b: { name: string }) => b.name === 'posts');
        const before = await bodiesOf();
        expect(before.bodyIds).toHaveLength(4);
        const volume = before.volume;
        // Bodies are listed oldest first: slab, post 1, post 2, beam.
        const named = before.bodyIds as string[];

        // The beam cuts post 1 only and is used up.
        await ok('subtract', { model: 'posts', bodyIds: [named[1]], cutterBodyIds: [named[3]] });
        const after = await bodiesOf();
        expect(after.volume).toBeCloseTo(volume - 7 * 2.3 * 0.35 - 0.4 * 0.4 * 0.35, 3);
        await ok('undo');

        // keepCutter leaves the beam in place.
        await ok('subtract', { model: 'posts', bodyIds: [named[1]], cutterBodyIds: [named[3]], keepCutter: true });
        expect((await bodiesOf()).volume).toBeCloseTo(volume - 0.4 * 0.4 * 0.35, 3);
        await ok('undo');

        const unknown = await call('subtract', { model: 'posts', bodyIds: ['no-such-body'], cutterBodyIds: [named[3]] });
        expect(unknown.structuredContent).toMatchObject({ code: 'unknown-body', kind: 'reference' });
        await ok('delete_model', { model: 'posts' });
    });

    it('passes the kernel\'s refusal whole, with its kind', async () => {
        const r = await call('subtract', { model: 'main', other: 'main' });
        expect(r.isError).toBe(true);
        expect(r.structuredContent).toMatchObject({ code: 'same-operand', kind: 'reference' });
        const bad = await call('make_box', { corner: [0, 0], size: [1, 1, 1] });
        expect(bad.structuredContent).toMatchObject({ code: 'invalid-operands', kind: 'operands' });
        const missing = await call('erase', { model: 'main', entityIds: ['no-such-id'] });
        expect(missing.isError).toBe(true);
        expect(typeof missing.structuredContent?.code).toBe('string');
        expect(typeof missing.structuredContent?.message).toBe('string');
    });

    it('mirrors a copy of a body: two bodies, twice the volume, and the summary lists them', async () => {
        await ok('make_cylinder', { model: 'half', center: [3, 0, 0], radius: 1, height: 2 });
        const before = (await ok('scene_summary')).models.find((b: { name: string }) => b.name === 'half');
        expect(before.bodyIds).toHaveLength(1);
        const dry = await ok('mirror', { model: 'half', plane: { origin: [0, 0, 0], normal: [1, 0, 0] }, copy: true, dryRun: true });
        expect(dry).toBeDefined();
        await ok('mirror', { model: 'half', plane: { origin: [0, 0, 0], normal: [1, 0, 0] }, bodyIds: before.bodyIds, copy: true });
        const after = (await ok('scene_summary')).models.find((b: { name: string }) => b.name === 'half');
        expect(after.bodyIds).toHaveLength(2);
        expect(after.volume).toBeCloseTo(2 * before.volume, 4);
        expect(after.bounds.min[0]).toBeCloseTo(-4, 2);
        const zero = await call('mirror', { model: 'half', plane: { origin: [0, 0, 0], normal: [0, 0, 0] } });
        expect(zero.structuredContent).toMatchObject({ code: 'zero-normal' });
        await ok('delete_model', { model: 'half' });
    });

    it('reads a cylinder\'s caps and side at their true areas', async () => {
        const made = await ok('make_cylinder', { model: 'drum', center: [20, 0, 0], radius: 1, height: 2 });
        const faces = await ok('list_faces', { model: 'drum' });
        expect(faces.faces).toHaveLength(made.created.faces.length);
        const areas = faces.faces.map((f: { area: number }) => f.area).sort((x: number, y: number) => x - y);
        expect(areas[0]).toBeCloseTo(Math.PI, 2);
        expect(areas[1]).toBeCloseTo(Math.PI, 2);
        expect(areas.at(-1)).toBeCloseTo(4 * Math.PI, 1);
        const caps = faces.faces.filter((f: { flat: boolean }) => f.flat);
        expect(caps.map((f: { normal: number[] }) => Math.abs(f.normal[2]))).toEqual([1, 1]);
        await ok('delete_model', { model: 'drum' });
    });

    it('leaves the scene unchanged when the kernel refuses', async () => {
        const before = await ok('scene_summary');
        const r = await call('fillet', { edgeId: 'no-such-edge', radius: 0.1 });
        expect(r.isError).toBe(true);
        const after = await ok('scene_summary');
        expect(after.models).toEqual(before.models);
        expect(after.undo).toEqual(before.undo);
    });

    it('copies and turns a model', async () => {
        await ok('make_box', { model: 'column', corner: [6, 0, 0], size: [0.3, 0.3, 2] });
        await ok('transform_model', { model: 'column', translate: [1, 0, 0], copyTo: 'column 2' });
        await ok('transform_model', { model: 'column 2', rotate: { axis: [0, 0, 1], degrees: 45 }, about: [7.15, 0.15, 0] });
        const summary = await ok('scene_summary');
        const copy = summary.models.find((b: { name: string }) => b.name === 'column 2');
        expect(copy.volume).toBeCloseTo(0.18, 6);
        expect(copy.bounds.min[0]).toBeCloseTo(7.15 - 0.15 * Math.SQRT2, 6);
    });

    it('makes a paper sheet from a rail through given points, and lays one side flat as the blank', async () => {
        const sheet = await ok('develop', {
            model: 'vault',
            rail: { kind: 'through', points: [[0, 0, 2], [1, 0, 2.5], [2, 0, 2.5], [3, 0, 2]] },
            family: { kind: 'cylindrical', offset: [0, 4, 0] },
        });
        const face = sheet.created.faces[0];
        const rail = await ok('list_edges', { model: 'vault', faceId: face });
        const arc = rail.edges.find((e: { curve: string }) => e.curve !== 'line');
        expect(arc).toBeDefined();
        await ok('offset', { model: 'vault', mode: 'wall', faceIds: [face], distance: -0.03 });
        const blank = await ok('export_paper_pattern', { model: 'vault', faceIds: [face], format: 'svg' });
        expect(blank.parts).toBe(1);
        expect(blank.refused).toEqual([]);
        const [piece] = blank.pieces;
        expect(piece.exact).toBe(true);
        // Unrolled, the sheet is the rail's length by the 4 m it was swept.
        expect([piece.width, piece.height].sort((a, b) => a - b)).toEqual([expect.closeTo(arc.length, 3), expect.closeTo(4, 3)].sort());
        expect(readFileSync(blank.files[0], 'utf-8')).toMatch(/<svg/);
        await ok('delete_model', { model: 'vault' });
    });

    it('sweeps a round profile along a path and reads the end caps at their true area', async () => {
        const path = await ok('draw_line', { model: 'rail', points: [[0, 10, 0], [0, 13, 1], [1, 13, 1]] });
        const ring = await ok('draw_circle', { model: 'rail', center: [0, 10, 0], radius: 0.025, normal: [0, 3, 1] });
        await ok('sweep', { model: 'rail', profileFaceId: ring.created.faces[0], pathEdgeIds: path.created.edges });
        const faces = (await ok('list_faces', { model: 'rail' })).faces.filter((f: { flat: boolean }) => f.flat);
        expect(faces).toHaveLength(2);
        for (const cap of faces) expect(cap.area).toBeCloseTo(Math.PI * 0.025 ** 2, 5);
        await ok('delete_model', { model: 'rail' });
    });

    it('folds a sheet to its marked creases', async () => {
        await ok('draw_rectangle', { model: 'screen', corners: [[0, 20, 0], [1.5, 20, 0], [1.5, 20, 1.8], [0, 20, 1.8]] });
        const a = await ok('draw_line', { model: 'screen', points: [[0.5, 20, 0], [0.5, 20, 1.8]] });
        const b = await ok('draw_line', { model: 'screen', points: [[1, 20, 0], [1, 20, 1.8]] });
        const crease = (r: { created: { edges: string[] } }) => r.created.edges[r.created.edges.length - 1];
        await ok('mark_crease', { model: 'screen', edgeIds: [crease(a)], kind: 'mountain', degrees: 60 });
        await ok('mark_crease', { model: 'screen', edgeIds: [crease(b)], kind: 'valley', degrees: 60 });
        const faces = (await ok('list_faces', { model: 'screen', near: [0, 20, 0.9] })).faces.map((f: { id: string }) => f.id);
        const folded = await ok('fold', { model: 'screen', faceIds: faces, groundFaceId: faces[0], followMarks: true });
        expect(Object.values(folded.value.angles).map((x) => Math.abs(x as number))).toEqual([expect.closeTo(60, 6), expect.closeTo(60, 6)]);
        await ok('delete_model', { model: 'screen' });
    });

    it('draws a picture of the scene', async () => {
        const r = await call('view', { view: 'iso', size: 200 });
        expect(r.isError).toBeFalsy();
        const image = r.content.find((c) => c.type === 'image') as { data: string; mimeType: string };
        expect(image.mimeType).toBe('image/png');
        const bytes = Buffer.from(image.data, 'base64');
        expect([...bytes.subarray(1, 4)].map((b) => String.fromCharCode(b)).join('')).toBe('PNG');
        expect(bytes.readUInt32BE(16)).toBe(200);
    });

    it('exports STEP, STL, OBJ and a paper pattern beside the scene file', async () => {
        const step = await ok('export_scene', { format: 'step', models: ['main'] });
        expect(readFileSync(step.file, 'utf-8')).toMatch(/^ISO-10303-21;/);
        const stl = await ok('export_scene', { format: 'stl' });
        const bytes = readFileSync(stl.file);
        expect(bytes.length).toBe(84 + 50 * bytes.readUInt32LE(80));
        // The file's numbers are the model's, in its units: the column spans x 6 to 6.3 and z 0 to 2.
        const column = readFileSync((await ok('export_scene', { format: 'stl', models: ['column'], path: 'column.stl' })).file);
        const xs: number[] = [], zs: number[] = [];
        for (let t = 0; t < column.readUInt32LE(80); t++) for (let k = 0; k < 3; k++) {
            xs.push(column.readFloatLE(84 + 50 * t + 12 + 12 * k));
            zs.push(column.readFloatLE(84 + 50 * t + 20 + 12 * k));
        }
        expect([Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)]).toEqual([expect.closeTo(6, 5), expect.closeTo(6.3, 5), expect.closeTo(0, 5), expect.closeTo(2, 5)]);
        const obj = await ok('export_scene', { format: 'obj', path: 'out/model.obj' });
        expect(obj.file).toBe(join(dir, 'out/model.obj'));
        expect(readFileSync(obj.file, 'utf-8')).toMatch(/^o main$/m);
        expect(readFileSync(obj.file, 'utf-8')).toMatch(/^g .+\n(?:usemtl .+\n)?f \d+\/\/\d+ /m);
        const outside = await call('export_scene', { format: 'obj', path: '../escape.obj' });
        expect(outside.isError).toBe(true);

        const paper = await ok('export_paper_pattern', { model: 'column' });
        expect(paper.parts).toBeGreaterThan(0);
        expect(readFileSync(paper.files[0]).subarray(0, 5).toString('latin1')).toBe('%PDF-');
    });

    it('saves, and a new session opens what was saved', async () => {
        await ok('set_units', { units: 'mm' });
        // The numbers are millimeters now: STEP says so and keeps them as they are.
        const step = await ok('export_scene', { format: 'step', models: ['column'], path: 'column-mm.step' });
        const text = readFileSync(step.file, 'utf-8');
        expect(text).toMatch(/SI_UNIT\(\.MILLI\.,\.METRE\.\)/);
        expect(text).toMatch(/CARTESIAN_POINT\('',\(6\.3,0\.3,2\.\)\)/);
        await ok('save');
        expect(existsSync(join(dir, 'scene.json'))).toBe(true);
        const reopened = createServer(await openSession(join(dir, 'scene.json'), false));
        const r = await reopened.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'scene_summary', arguments: {} } });
        const data = (r!.result as ToolResult).structuredContent as any;
        expect(data.units).toBe('mm');
        expect(data.models.map((b: { name: string }) => b.name)).toEqual(['main', 'column', 'column 2']);
        const tools = await reopened.handle({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
        expect((tools!.result as { tools: { name: string }[] }).tools.map((t) => t.name)).not.toContain('make_box');
    });

    it('lets a read-only session export, and refuses to write over the scene file', async () => {
        const reader = createServer(await openSession(join(dir, 'scene.json'), false));
        const r = await reader.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'export_scene', arguments: { format: 'stl', path: 'read-only.stl' } } });
        expect((r!.result as ToolResult).isError).toBeFalsy();
        expect(existsSync(join(dir, 'read-only.stl'))).toBe(true);

        const before = readFileSync(join(dir, 'scene.json'), 'utf-8');
        expect((await call('export_scene', { format: 'obj', path: 'scene.json' })).isError).toBe(true);
        expect((await call('export_scene', { format: 'obj', path: 'scene.json.saving' })).isError).toBe(true);
        expect(readFileSync(join(dir, 'scene.json'), 'utf-8')).toBe(before);
    });

    it('refuses a rotation about an axis with no length', async () => {
        const r = await call('transform_model', { model: 'main', rotate: { axis: [0, 0, 0], degrees: 30 } });
        expect(r.isError).toBe(true);
        expect((r.content[0] as { text: string }).text).toMatch(/no length/);
    });

    it('undoes and redoes a change of units', async () => {
        const units = async () => (await ok('scene_summary')).units;
        expect(await units()).toBe('mm');
        await ok('set_units', { units: 'in' });
        expect(await units()).toBe('in');
        await ok('undo');
        expect(await units()).toBe('mm');
        await ok('redo');
        expect(await units()).toBe('in');
        await ok('undo');
        expect(await units()).toBe('mm');
    });

    it('fits a millimeter model to the page at its real size', async () => {
        // 60 x 40 x 20 mm: at its real size the net fits A4 at 1:1.
        await ok('make_box', { model: 'card', corner: [0, 0, 0], size: [60, 40, 20] });
        const paper = await ok('export_paper_pattern', { model: 'card', format: 'svg' });
        expect(paper.ratio).toBe(1);
        const widest = Math.max(...paper.pieces.map((p: { width: number; height: number }) => Math.max(p.width, p.height)));
        expect(widest).toBeGreaterThanOrEqual(60 - 1e-6);
        expect(widest).toBeLessThan(1000);
        const area = paper.pieces.reduce((a: number, p: { area: number }) => a + p.area, 0);
        expect(area).toBeCloseTo(2 * (60 * 40 + 60 * 20 + 40 * 20), 3);
    });
});

describe('Scene units and saved state', () => {
    it('a model made here and undone is still saved as the first version, so copies of the save reconcile by running edits again', async () => {
        const line = (scene: Scene, x: number, z: number) => scene.step('line', ['main'], async () => {
            const r = await draw.line(scene.ensure('main').model, { points: [[x, 0, z], [x, 1, z]] });
            return { changed: r.ok, result: r.ok };
        });
        const saved = (scene: Scene): ModelDocument => JSON.parse(JSON.stringify(scene.toFile().models[0].mesh));
        const scene = new Scene();
        await scene.step('box', ['main'], async () => {
            const r = await draw.cuboid(scene.ensure('main').model, { base: { kind: 'rectangle', corners: [[0, 0, 0], [2, 0, 0], [2, 1, 0], [0, 1, 0]] }, height: 3 });
            return { changed: r.ok, result: r.ok };
        });
        expect(await line(scene, 1, 3)).toBe(true);
        scene.undo();
        const base = saved(scene);
        expect(base.since).toBeUndefined();

        const copies: ModelDocument[] = [];
        for (const [x, z] of [[1.5, 0], [0.5, 3]]) {
            const copy = Scene.fromFile(JSON.parse(JSON.stringify(base)));
            expect(await line(copy, x, z)).toBe(true);
            // Undone and put back, the copy still says which save it came from.
            copy.undo();
            expect(saved(copy).since?.version).toBe(base.version);
            copy.redo();
            copies.push(saved(copy));
            expect(copies.at(-1)!.since?.version).toBe(base.version);
        }
        const merged = await reconcile(base, copies[0], copies[1]);
        expect(merged.ok).toBe(true);
        expect(merged.ran.map((e) => e.verb)).toEqual(['draw.line']);
    });

    it('sets units as one undoable step, and clears dirty with markSaved', async () => {
        const scene = new Scene();
        expect(scene.units).toBe('m');
        expect(scene.dirty).toBe(false);
        await scene.setUnits('mm');
        expect(scene.units).toBe('mm');
        expect(scene.dirty).toBe(true);
        scene.markSaved();
        expect(scene.dirty).toBe(false);
        scene.undo();
        expect(scene.units).toBe('m');
    });

    it('reads a version 1 file, whose models were named bodies', async () => {
        await loadKernel();
        const scene = new Scene();
        expect((await draw.line(scene.ensure('wall').model, { points: [[0, 0, 0], [1, 0, 0]] })).ok).toBe(true);
        const written = scene.toFile();
        expect(written.version).toBe(2);
        const v1 = { format: written.format, version: 1, units: 'mm', bodies: written.models };
        const read = Scene.fromFile(v1);
        expect(read.units).toBe('mm');
        expect(read.list().map((m) => m.name)).toEqual(['wall']);
        expect(query(read.get('wall')!.model).counts().edgeCount).toBe(1);
    });
});

describe('kernel MCP server, ids listed as enums (opt-in)', () => {
    it('lists the ids that exist on every id field, and says the list changed after an edit', async () => {
        await loadKernel();
        const scene = new Scene();
        const session = { scene, path: join(tmpdir(), 'kernel-mcp-ids'), editable: true, save: async () => {}, writeExport: async () => '', encodePng: async () => new Uint8Array() } as Session;
        const server = createServer(session, { idEnums: true });
        const send = async (method: string, params?: unknown) => (await server.handle({ jsonrpc: '2.0', id: 1, method, params })) as any;
        const init = await send('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } });
        expect(init.result.capabilities.tools.listChanged).toBe(true);
        const made = await send('tools/call', { name: 'make_box', arguments: { corner: [0, 0, 0], size: [1, 1, 1] } });
        expect(made.result.isError).toBeUndefined();
        expect(server.takeNotifications()).toEqual([{ jsonrpc: '2.0', method: 'notifications/tools/list_changed' }]);
        const tools = (await send('tools/list')).result.tools;
        const erase = tools.find((t: { name: string }) => t.name === 'erase');
        const offsetTool = tools.find((t: { name: string }) => t.name === 'offset');
        const faces = made.result.structuredContent.created.faces;
        expect(offsetTool.inputSchema.properties.faceIds.items.enum).toEqual(expect.arrayContaining(faces));
        expect(erase.inputSchema.properties.entityIds.items.enum.length).toBe(6 + 12 + 8);
        expect(server.takeNotifications()).toEqual([]);
    });

    it('writes face colors as materials beside an OBJ, named after it', async () => {
        await loadKernel();
        const scene = new Scene();
        const written = new Map<string, string>();
        const writeExport = async (asked: string | undefined, suffix: string, data: string | Uint8Array) => {
            const file = asked ?? `scene.${suffix}`;
            written.set(file, String(data));
            return file;
        };
        const server = createServer({ scene, path: join(tmpdir(), 'scene.json'), editable: true, save: async () => {}, writeExport, encodePng: async () => new Uint8Array() } as Session);
        const call = async (name: string, args: unknown) => ((await server.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })) as any).result;
        expect((await call('make_box', { corner: [0, 0, 0], size: [1, 1, 1] })).isError).toBeUndefined();
        const plain = await call('export_scene', { format: 'obj', path: 'parts/plain.obj' });
        expect(plain.structuredContent.materials).toBeUndefined();
        expect(written.get('parts/plain.obj')).not.toMatch(/^mtllib/m);
        const box = scene.list()[0];
        meshOf(box.model).setFaceColor(query(box.model).faceIds()[0], 'tan');
        const colored = await call('export_scene', { format: 'obj', path: 'parts/box.obj' });
        expect(colored.structuredContent.materials).toBe('parts/box.mtl');
        expect(written.get('parts/box.obj')).toMatch(/^mtllib box\.mtl$/m);
        expect(written.get('parts/box.mtl')).toContain('newmtl d2b48c');
    });

    it('lists no enums by default', async () => {
        const scene = new Scene();
        const server = createServer({ scene, path: join(tmpdir(), 'kernel-mcp-x'), editable: true, save: async () => {}, writeExport: async () => '', encodePng: async () => new Uint8Array() } as Session);
        const tools = ((await server.handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' })) as any).result.tools;
        const offsetTool = tools.find((t: { name: string }) => t.name === 'offset');
        expect(offsetTool.inputSchema.properties.faceIds.items.enum).toBeUndefined();
    });
});

/** The tools that are one kernel verb, and the kernel verb each runs. */
const MIRRORS: Record<string, keyof typeof VERB_OPERANDS> = {
    draw_line: 'draw.line', draw_rectangle: 'draw.rectangle', draw_circle: 'draw.circle', draw_arc: 'draw.arc',
    offset: 'offset', revolve: 'revolve', loft: 'loft', sweep: 'sweep', skin: 'skin', develop: 'develop', fillet: 'fillet',
    patch: 'patch', erase: 'erase', transform_entities: 'transformEntities', mirror: 'mirror', mark_crease: 'markCrease', fold: 'fold',
};

/**
 * The fields a tool may have that its kernel verb's operands do not:
 * the scene's (`model`, `other`, `dryRun`), the verb's options, and the
 * few conveniences the tool builds an operand from. Every other field
 * has the kernel's name.
 */
const OWN_FIELDS: Record<string, readonly string[]> = {
    '*': ['model', 'dryRun'],
    draw_circle: ['normal'],
    sweep: ['orientation', 'position'],
    transform_entities: ['translate', 'rotate', 'scale', 'about', 'bend'],
    fold: ['followMarks'],
};

/** Every property name a JSON Schema can have, through unions. */
function propertyNames(schema: any, out = new Set<string>()): Set<string> {
    if (!schema || typeof schema !== 'object') return out;
    for (const key of Object.keys(schema.properties ?? {})) out.add(key);
    for (const branch of [...(schema.anyOf ?? []), ...(schema.oneOf ?? []), ...(schema.allOf ?? [])]) propertyNames(branch, out);
    return out;
}

describe('kernel MCP tools name their fields as the kernel does', () => {
    it('gives each field of a tool that is one verb the name the verb\'s operand has', async () => {
        const scene = new Scene();
        const server = createServer({ scene, path: join(tmpdir(), 'kernel-mcp-p'), editable: true, save: async () => {}, writeExport: async () => '', encodePng: async () => new Uint8Array() } as Session);
        const tools = ((await server.handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' })) as any).result.tools as { name: string; inputSchema: unknown }[];
        const strays: string[] = [];
        for (const [tool, verb] of Object.entries(MIRRORS)) {
            const listed = tools.find((t) => t.name === tool);
            expect(listed, tool).toBeDefined();
            const kernel = propertyNames(z.toJSONSchema(VERB_OPERANDS[verb] as z.ZodType, { io: 'input', unrepresentable: 'any' }));
            const own = new Set([...OWN_FIELDS['*'], ...(OWN_FIELDS[tool] ?? [])]);
            for (const field of propertyNames(listed!.inputSchema)) {
                if (!kernel.has(field) && !own.has(field)) strays.push(`${tool}.${field}`);
            }
        }
        expect(strays).toEqual([]);
    });
});


describe('kernel MCP tools describe every field', () => {
    it('gives every field, at any depth, a description', async () => {
        const server = createServer({ scene: new Scene(), path: join(tmpdir(), 'kernel-mcp-d'), editable: true, save: async () => {}, writeExport: async () => '', encodePng: async () => new Uint8Array() } as Session);
        const tools = ((await server.handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' })) as any).result.tools as { name: string; inputSchema: unknown }[];
        const bare: string[] = [];
        const walk = (schema: any, path: string, inBranch: boolean): void => {
            if (!schema || typeof schema !== 'object') return;
            for (const [field, s] of Object.entries<any>(schema.properties ?? {})) {
                const at = `${path}.${field}`;
                // A shape's own `kind` is named by its value.
                if (!s.description && !(inBranch && field === 'kind')) bare.push(at);
                for (const b of [...(s.anyOf ?? []), ...(s.oneOf ?? [])]) walk(b, at, true);
                if (s.properties) walk(s, at, false);
                if (s.items?.properties) walk(s.items, `${at}[]`, false);
            }
        };
        for (const t of tools) walk(t.inputSchema, t.name, false);
        expect(bare).toEqual([]);
    });
});
