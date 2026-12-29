/**
 * The 3MF package's surface (`threeMfApi.ts`): kernel bodies written as a
 * 3MF file, a ZIP archive whose model part holds one closed, outward-wound
 * mesh object per model in the unit asked for, a sheet as a surface, and
 * face colors as base materials. The archive is read back here with a
 * small reader of its own. Run with `THREE_MF_CHECK_DIR` set, the suite
 * also leaves each `.3mf` file beside a `.json` of what it should hold,
 * for an independent reader, the 3MF Consortium's lib3mf
 * (`python scripts/3mf/check.py DIR`).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Model, draw, loadKernel, query } from '@commonplace-technologies/kernel';
import { meshOf } from '../../kernel/src/core/half-edge/ModelTable';
import { readStep } from '../../kernel-step/src/stepApi';
import { write3mf } from './threeMfApi';
import { crc32 } from './zip';

/** The entries of a ZIP archive whose entries are stored, checked against their CRC-32 and the central directory. */
function unzip(bytes: Uint8Array): Map<string, string> {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const end = bytes.length - 22;
    expect(view.getUint32(end, true)).toBe(0x06054b50);
    const count = view.getUint16(end + 10, true);
    let at = view.getUint32(end + 16, true);
    const out = new Map<string, string>();
    const decoder = new TextDecoder();
    for (let i = 0; i < count; i++) {
        expect(view.getUint32(at, true)).toBe(0x02014b50);
        const size = view.getUint32(at + 24, true);
        const nameLength = view.getUint16(at + 28, true);
        const local = view.getUint32(at + 42, true);
        const name = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength));
        expect(view.getUint32(local, true)).toBe(0x04034b50);
        expect(view.getUint16(local + 8, true)).toBe(0);
        const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
        const data = bytes.subarray(start, start + size);
        expect(crc32(data)).toBe(view.getUint32(at + 16, true));
        out.set(name, decoder.decode(data));
        at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
    }
    return out;
}

interface ObjectRead {
    id: string;
    type: string;
    name: string;
    pid?: string;
    pindex?: string;
    v: [number, number, number][];
    t: { v: [number, number, number]; p1?: string }[];
}

interface ModelRead {
    unit: string;
    title?: string;
    bases: { name: string; color: string }[];
    objects: ObjectRead[];
    items: string[];
}

/** What the independent reader must find in a file: its unit, each part in order, and the colors of its base materials. */
interface CheckExpect {
    unit: string;
    /** `triangleColors`: how many triangles of the part take each color (`none` for no material). */
    parts: { name: string; type: 'model' | 'surface'; triangles: number; volume?: number; triangleColors?: Record<string, number> }[];
    colors: string[];
}

const CHECK_DIR = process.env.THREE_MF_CHECK_DIR;

/** Leaves the file and what it should hold for `scripts/3mf/check.py`, when `THREE_MF_CHECK_DIR` is set. */
function leaveForCheck(name: string, bytes: Uint8Array, expected: CheckExpect): void {
    if (!CHECK_DIR) return;
    mkdirSync(CHECK_DIR, { recursive: true });
    writeFileSync(join(CHECK_DIR, `${name}.3mf`), bytes);
    writeFileSync(join(CHECK_DIR, `${name}.json`), JSON.stringify(expected, null, 2));
}

const attr = (tag: string, name: string): string | undefined => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];

function read(bytes: Uint8Array): ModelRead {
    const files = unzip(bytes);
    expect([...files.keys()]).toEqual(['[Content_Types].xml', '_rels/.rels', '3D/3dmodel.model']);
    expect(files.get('_rels/.rels')).toContain('Target="/3D/3dmodel.model"');
    const text = files.get('3D/3dmodel.model') ?? '';
    const model: ModelRead = { unit: attr(/<model[^>]*>/.exec(text)?.[0] ?? '', 'unit') ?? '', bases: [], objects: [], items: [] };
    model.title = /<metadata name="Title">([^<]*)<\/metadata>/.exec(text)?.[1];
    for (const b of text.matchAll(/<base [^>]*>/g)) model.bases.push({ name: attr(b[0], 'name') ?? '', color: attr(b[0], 'displaycolor') ?? '' });
    for (const o of text.matchAll(/<object [^>]*>[\s\S]*?<\/object>/g)) {
        const head = /<object [^>]*>/.exec(o[0])?.[0] ?? '';
        const obj: ObjectRead = { id: attr(head, 'id') ?? '', type: attr(head, 'type') ?? '', name: attr(head, 'name') ?? '', pid: attr(head, 'pid'), pindex: attr(head, 'pindex'), v: [], t: [] };
        for (const v of o[0].matchAll(/<vertex [^>]*>/g)) obj.v.push(['x', 'y', 'z'].map((k) => Number(attr(v[0], k))) as [number, number, number]);
        for (const t of o[0].matchAll(/<triangle [^>]*>/g)) obj.t.push({ v: ['v1', 'v2', 'v3'].map((k) => Number(attr(t[0], k))) as [number, number, number], p1: attr(t[0], 'p1') });
        model.objects.push(obj);
    }
    for (const i of text.matchAll(/<item [^>]*>/g)) model.items.push(attr(i[0], 'objectid') ?? '');
    return model;
}

/** The volume the triangles enclose (divergence theorem): positive when they wind outward. */
function signedVolume(o: ObjectRead): number {
    let six = 0;
    for (const t of o.t) {
        const [a, b, c] = t.v.map((i) => o.v[i]);
        six += a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
    }
    return six / 6;
}

/** Every edge of the triangles is met once each way, by vertex number: closed and consistently wound. */
function closed(o: ObjectRead): boolean {
    const count = new Map<string, number>();
    for (const t of o.t) {
        for (let j = 0; j < 3; j++) {
            const key = `${t.v[j]} ${t.v[(j + 1) % 3]}`;
            count.set(key, (count.get(key) ?? 0) + 1);
        }
    }
    for (const [k, n] of count) {
        const [a, b] = k.split(' ');
        if (n !== 1 || count.get(`${b} ${a}`) !== 1) return false;
    }
    return true;
}

const cube = async (size = 1): Promise<Model> => {
    const m = new Model();
    const r = await draw.cuboid(m, { base: { kind: 'rectangle', corners: [[0, 0, 0], [size, 0, 0], [size, size, 0], [0, size, 0]] }, height: size });
    if (!r.ok) throw new Error('draw.cuboid refused the cube');
    return m;
};

/** A cylinder of radius 0.5 and height 2, its axis on z. */
const cylinder = async (): Promise<Model> => {
    const m = new Model();
    const r = await draw.cuboid(m, { base: { kind: 'sector', center: [0, 0, 0], rim: [0.5, 0, 0], normal: [0, 0, 1], sweepDegrees: 360 }, height: 2 });
    if (!r.ok) throw new Error('draw.cuboid refused the cylinder');
    return m;
};

beforeAll(async () => {
    await loadKernel();
});

describe('write3mf', () => {
    it('writes a cube in millimeters: one closed part, eight corners, twelve triangles', async () => {
        const w = write3mf([{ model: await cube() }]);
        expect(w.ok).toBe(true);
        const m = read(w.bytes);
        expect(m.unit).toBe('millimeter');
        expect(m.bases).toEqual([]);
        expect(m.objects).toHaveLength(1);
        const [o] = m.objects;
        expect(o).toMatchObject({ type: 'model', name: 'body1', pid: undefined });
        expect(o.v).toHaveLength(8);
        expect(o.t).toHaveLength(12);
        expect(closed(o)).toBe(true);
        expect(signedVolume(o)).toBeCloseTo(1e9, 3);
        expect(m.items).toEqual([o.id]);
        expect(w.ledger.find((e) => e.subject === 'units')?.detail).toBe('Lengths are written in millimeters.');
        expect(w.ledger[0].detail).toMatch(/^Written as 12 triangles/);
        expect(w.ledger.some((e) => e.subject === 'models')).toBe(false);
        leaveForCheck('cube', w.bytes, { unit: 'millimeter', parts: [{ name: 'body1', type: 'model', triangles: 12, volume: 1e9 }], colors: [] });
    });

    it('states the unit asked for', async () => {
        for (const [units, name, scale] of [['m', 'meter', 1], ['cm', 'centimeter', 100], ['in', 'inch', 1 / 0.0254], ['ft', 'foot', 1 / 0.3048]] as const) {
            const w = write3mf([{ model: await cube() }], { units });
            const m = read(w.bytes);
            expect(m.unit).toBe(name);
            expect(signedVolume(m.objects[0]) / scale ** 3).toBeCloseTo(1, 9);
            leaveForCheck(`cube-${units}`, w.bytes, { unit: name, parts: [{ name: 'body1', type: 'model', triangles: 12, volume: scale ** 3 }], colors: [] });
        }
    });

    it('writes a cylinder closed and wound outward, its seam shared', async () => {
        const w = write3mf([{ model: await cylinder() }], { units: 'm' });
        const [o] = read(w.bytes).objects;
        expect(o.type).toBe('model');
        expect(closed(o)).toBe(true);
        const exact = Math.PI * 0.25 * 2;
        const v = signedVolume(o);
        expect(v).toBeGreaterThan(0);
        expect(Math.abs(v / exact - 1)).toBeLessThan(0.01);
        // Each corner once: a point of the file is one vertex.
        expect(new Set(o.v.map((p) => p.join(' '))).size).toBe(o.v.length);
        leaveForCheck('cylinder', w.bytes, { unit: 'meter', parts: [{ name: 'body1', type: 'model', triangles: o.t.length, volume: v }], colors: [] });
    });

    it('keeps a mirrored placement wound outward', async () => {
        const mirror = [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
        const w = write3mf([{ model: await cube(), matrix: mirror }], { units: 'm' });
        const [o] = read(w.bytes).objects;
        leaveForCheck('mirrored', w.bytes, { unit: 'meter', parts: [{ name: 'body1', type: 'model', triangles: 12, volume: 1 }], colors: [] });
        expect(closed(o)).toBe(true);
        expect(signedVolume(o)).toBeCloseTo(1, 12);
        expect(Math.min(...o.v.map((c) => c[0]))).toBe(-1);
    });

    it('writes each model as a part of its own, named', async () => {
        const moved = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 3, 0, 0, 1];
        const w = write3mf([{ model: await cube() }, { model: await cube(), matrix: moved }], { units: 'm', names: ['left <box> & "lid"'], name: 'Two boxes' });
        const m = read(w.bytes);
        leaveForCheck('two-parts', w.bytes, { unit: 'meter', parts: [{ name: 'left <box> & "lid"', type: 'model', triangles: 12, volume: 1 }, { name: 'body2', type: 'model', triangles: 12, volume: 1 }], colors: [] });
        expect(m.title).toBe('Two boxes');
        expect(m.objects.map((o) => o.name)).toEqual(['left &lt;box&gt; &amp; &quot;lid&quot;', 'body2']);
        expect(m.items).toEqual(m.objects.map((o) => o.id));
        for (const o of m.objects) {
            expect(closed(o)).toBe(true);
            expect(signedVolume(o)).toBeCloseTo(1, 12);
        }
        expect(Math.min(...m.objects[1].v.map((c) => c[0]))).toBe(3);
    });

    it('writes a sheet that is not closed as a surface, and says so', async () => {
        const sheet = new Model();
        expect((await draw.rectangle(sheet, { corners: [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]] })).ok).toBe(true);
        const w = write3mf([{ model: sheet }, { model: await cube(), matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 3, 0, 0, 1] }]);
        const m = read(w.bytes);
        expect(m.objects.map((o) => o.type)).toEqual(['surface', 'model']);
        expect(m.objects[0].t.length).toBeGreaterThan(0);
        const open = w.ledger.find((e) => e.subject === 'models');
        expect(open?.count).toBe(1);
        expect(open?.detail).toMatch(/^Not closed, so written as surfaces/);
        leaveForCheck('sheet-and-cube', w.bytes, { unit: 'millimeter', parts: [{ name: 'body1', type: 'surface', triangles: m.objects[0].t.length }, { name: 'body2', type: 'model', triangles: 12, volume: 1e9 }], colors: [] });
    });

    it('writes face colors as base materials, the part defaulting to its most common color', async () => {
        const model = await cube();
        const ids = [...query(model).faceIds()];
        meshOf(model).setFaceColor(ids[0], '#ff0000');
        meshOf(model).setFaceColor(ids[1], 'red');
        meshOf(model).setFaceColor(ids[2], 'rgb(0, 128, 255)');
        const w = write3mf([{ model }, { model: await cube(), matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 3, 0, 0, 1] }]);
        const m = read(w.bytes);
        expect(m.bases).toEqual([
            { name: '#FF0000', color: '#FF0000' },
            { name: '#0080FF', color: '#0080FF' },
            { name: '#CCCCCC', color: '#CCCCCC' },
        ]);
        const [colored, plain] = m.objects;
        // Three faces have no color (6 triangles), two are red (4), one blue (2): gray is the part's own.
        expect(colored).toMatchObject({ pid: '1', pindex: '2' });
        const counts = new Map<string | undefined, number>();
        for (const t of colored.t) counts.set(t.p1, (counts.get(t.p1) ?? 0) + 1);
        expect(Object.fromEntries(counts)).toEqual({ undefined: 6, 0: 4, 1: 2 });
        // A part with no colors names no material.
        expect(plain.pid).toBeUndefined();
        expect(plain.t.every((t) => t.p1 === undefined)).toBe(true);
        // Two colors written: red (two faces, as `#ff0000` and as `red`) and blue.
        expect(w.ledger.find((e) => e.subject === 'colors')?.count).toBe(2);
        leaveForCheck('colors', w.bytes, {
            unit: 'millimeter',
            parts: [
                { name: 'body1', type: 'model', triangles: 12, volume: 1e9, triangleColors: { '#CCCCCC': 6, '#FF0000': 4, '#0080FF': 2 } },
                { name: 'body2', type: 'model', triangles: 12, volume: 1e9, triangleColors: { none: 12 } },
            ],
            colors: ['#FF0000', '#0080FF', '#CCCCCC'],
        });
    });

    it('closes curved parts read from STEP, every edge shared by vertex number, within the chord tolerance of their volume', async () => {
        // OpenCASCADE's own parts and volumes (test-models/import/step/occt). A 3MF part closes by vertex numbers,
        // not by position: the tessellation's seams and the curved edges two faces share must be one vertex each.
        for (const name of ['box-cross-holes', 'box-filleted', 'cone-frustum', 'slanted-hole', 'torus', 'sphere', 'revolve-spline', 'loft-cubic']) {
            const step = await readStep(readFileSync(`test-models/import/step/occt/${name}.step`));
            if (!step.ok) throw new Error(step.error.message);
            const expected = JSON.parse(readFileSync(`test-models/import/step/occt/${name}.json`, 'utf8')) as { volume_mm3: number };
            const w = write3mf(step.bodies, { maxDeviation: 0.01 });
            const m = read(w.bytes);
            const volume = m.objects.reduce((sum, o) => sum + signedVolume(o), 0);
            expect([name, m.objects.every((o) => o.type === 'model' && closed(o))]).toEqual([name, true]);
            expect([name, Math.abs(volume / expected.volume_mm3 - 1) < 0.005]).toEqual([name, true]);
            leaveForCheck(`step-${name}`, w.bytes, { unit: 'millimeter', parts: m.objects.map((o, i) => ({ name: `body${i + 1}`, type: 'model', triangles: o.t.length, volume: signedVolume(o) })), colors: m.bases.map((b) => b.color) });
        }
    }, 60_000);

    it('writes an empty build for no models, the same bytes every time', () => {
        const w = write3mf([], { name: 'empty' });
        const m = read(w.bytes);
        expect(m.objects).toEqual([]);
        expect(m.items).toEqual([]);
        expect(write3mf([], { name: 'empty' }).bytes).toEqual(w.bytes);
        leaveForCheck('empty', w.bytes, { unit: 'millimeter', parts: [], colors: [] });
    });
});
