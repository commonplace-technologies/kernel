/**
 * The glTF package's surface (`gltfApi.ts`): kernel bodies written as
 * binary glTF, a well-formed GLB, closed where the body is, wound outward,
 * in meters with Y up, one node per model, smooth normals on curved
 * faces, face colors as materials, and open sheets drawn on both sides.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { Model, draw, loadKernel, query } from '@commonplace-technologies/kernel';
import { meshOf } from '../../kernel/src/core/half-edge/ModelTable';
import { writeGltf } from './gltfApi';

/* eslint-disable @typescript-eslint/no-explicit-any -- the parsed glTF JSON is read loosely, as a viewer reads it */

interface Triangle {
    /** The corners in the file's frame, the node's translation added. */
    p: [number, number, number][];
    /** The corners' normals. */
    n: [number, number, number][];
    /** The corners' indices within their primitive, and the primitive's key. */
    i: number[];
    prim: string;
    node: string;
    material: any;
}

interface Parsed {
    json: any;
    triangles: Triangle[];
}

const CHECK_DIR = process.env.GLTF_CHECK_DIR;
/** Leave a written file for the independent check (scripts/gltf/check.mjs, the Khronos glTF validator). */
function leave(name: string, bytes: Uint8Array): Uint8Array {
    if (CHECK_DIR) {
        mkdirSync(CHECK_DIR, { recursive: true });
        writeFileSync(join(CHECK_DIR, `${name}.glb`), bytes);
    }
    return bytes;
}

/** A GLB read as a viewer reads it: header, JSON chunk, binary chunk, and every primitive's triangles. */
function parse(bytes: Uint8Array): Parsed {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    expect(view.getUint32(0, true)).toBe(0x46546c67);
    expect(view.getUint32(4, true)).toBe(2);
    expect(view.getUint32(8, true)).toBe(bytes.byteLength);
    expect(bytes.byteLength % 4).toBe(0);
    const jsonLength = view.getUint32(12, true);
    expect(view.getUint32(16, true)).toBe(0x4e4f534a);
    expect(jsonLength % 4).toBe(0);
    const json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLength)));
    let bin: Uint8Array | undefined;
    if (20 + jsonLength < bytes.byteLength) {
        const at = 20 + jsonLength;
        const binLength = view.getUint32(at, true);
        expect(view.getUint32(at + 4, true)).toBe(0x004e4942);
        expect(binLength % 4).toBe(0);
        bin = bytes.subarray(at + 8, at + 8 + binLength);
        expect(json.buffers[0].byteLength).toBe(binLength);
    }
    const read = (accessor: number): number[] => {
        const a = json.accessors[accessor];
        const bv = json.bufferViews[a.bufferView];
        const start = (bin as Uint8Array).byteOffset + bv.byteOffset + (a.byteOffset ?? 0);
        const width = a.type === 'VEC3' ? 3 : 1;
        const n = a.count * width;
        const buf = (bin as Uint8Array).buffer;
        if (a.componentType === 5126) return Array.from(new Float32Array(buf.slice(start, start + 4 * n)));
        if (a.componentType === 5125) return Array.from(new Uint32Array(buf.slice(start, start + 4 * n)));
        return Array.from(new Uint16Array(buf.slice(start, start + 2 * n)));
    };
    const triangles: Triangle[] = [];
    for (const node of json.nodes ?? []) {
        const t = node.translation ?? [0, 0, 0];
        json.meshes[node.mesh].primitives.forEach((prim: any, k: number) => {
            expect(prim.mode ?? 4).toBe(4);
            const pos = read(prim.attributes.POSITION);
            const nor = read(prim.attributes.NORMAL);
            const idx = read(prim.indices);
            for (let j = 0; 3 * j < idx.length; j++) {
                const i = [idx[3 * j], idx[3 * j + 1], idx[3 * j + 2]];
                triangles.push({
                    p: i.map((v) => [pos[3 * v] + t[0], pos[3 * v + 1] + t[1], pos[3 * v + 2] + t[2]]) as [number, number, number][],
                    n: i.map((v) => [nor[3 * v], nor[3 * v + 1], nor[3 * v + 2]]) as [number, number, number][],
                    i,
                    prim: `${node.name}/${k}`,
                    node: node.name,
                    material: json.materials[prim.material],
                });
            }
        });
    }
    return { json, triangles };
}

/** The volume the triangles enclose (divergence theorem): positive when they wind outward. */
function signedVolume(ts: readonly Triangle[]): number {
    let six = 0;
    for (const { p: [a, b, c] } of ts) {
        six += a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
    }
    return six / 6;
}

/** Every edge of the triangles is met once each way, by position: the surface is closed and consistently wound. */
function closed(ts: readonly Triangle[]): boolean {
    const key = (q: number[]): string => q.map((x) => x.toFixed(5)).join(',');
    const count = new Map<string, number>();
    for (const t of ts) {
        for (let j = 0; j < 3; j++) {
            const k = `${key(t.p[j])} ${key(t.p[(j + 1) % 3])}`;
            count.set(k, (count.get(k) ?? 0) + 1);
        }
    }
    for (const [k, n] of count) {
        const [a, b] = k.split(' ');
        if (n !== 1 || count.get(`${b} ${a}`) !== 1) return false;
    }
    return true;
}

const cube = async (size = 1, at: [number, number, number] = [0, 0, 0]): Promise<Model> => {
    const m = new Model();
    const [x, y, z] = at;
    const r = await draw.cuboid(m, { base: { kind: 'rectangle', corners: [[x, y, z], [x + size, y, z], [x + size, y + size, z], [x, y + size, z]] }, height: size });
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

describe('writeGltf', () => {
    it('writes a cube as one node, closed, wound outward, its corners split at the edges', async () => {
        const m = await cube();
        const w = writeGltf([{ model: m }]);
        expect(w.ok).toBe(true);
        const { json, triangles } = parse(leave('cube', w.bytes));
        expect(json.asset).toEqual({ version: '2.0', generator: 'Commonplace kernel' });
        expect(json.scenes[json.scene]).toEqual({ name: 'Commonplace kernel', nodes: [0] });
        expect(json.nodes.map((n: any) => n.name)).toEqual(['body1']);
        expect(triangles).toHaveLength(12);
        expect(closed(triangles)).toBe(true);
        expect(signedVolume(triangles)).toBeCloseTo(1, 6);
        // Each face has its own four corners, so 24 in all, each with its face's normal.
        expect(json.accessors[json.meshes[0].primitives[0].attributes.POSITION].count).toBe(24);
        for (const t of triangles) for (const n of t.n) expect(n).toEqual(t.n[0]);
        // A closed model is drawn on its outer side only, in the default gray, not metal.
        expect(json.materials).toHaveLength(1);
        expect(json.materials[0].doubleSided).toBeUndefined();
        expect(json.materials[0].pbrMetallicRoughness.metallicFactor).toBe(0);
        expect(w.ledger[0].detail).toMatch(/^Written as 12 triangles/);
        expect(w.ledger.find((e) => e.subject === 'units')?.detail).toBe('Lengths are written in meters.');
        expect(w.ledger.find((e) => e.subject === 'axes')?.detail).toMatch(/^Turned from Z up to Y up/);
    });

    it('turns Z up to Y up: the model\'s z is the file\'s y, its y the file\'s -z', async () => {
        // A box 1 × 2 × 3 (x, y, z) with its corner at (10, 20, 30).
        const m = new Model();
        const r = await draw.cuboid(m, { base: { kind: 'rectangle', corners: [[10, 20, 30], [11, 20, 30], [11, 22, 30], [10, 22, 30]] }, height: 3 });
        expect(r.ok).toBe(true);
        const { json, triangles } = parse(leave('turned', writeGltf([{ model: m }]).bytes));
        const all = triangles.flatMap((t) => t.p);
        const range = (k: number): [number, number] => [Math.min(...all.map((p) => p[k])), Math.max(...all.map((p) => p[k]))];
        expect(range(0)[0]).toBeCloseTo(10, 5);
        expect(range(0)[1]).toBeCloseTo(11, 5);
        expect(range(1)[0]).toBeCloseTo(30, 5);
        expect(range(1)[1]).toBeCloseTo(33, 5);
        expect(range(2)[0]).toBeCloseTo(-22, 5);
        expect(range(2)[1]).toBeCloseTo(-20, 5);
        // The node stands at the box's middle; its corners are written about it.
        expect(json.nodes[0].translation).toEqual([10.5, 31.5, -21]);
        expect(signedVolume(triangles)).toBeCloseTo(6, 5);
    });

    it('keeps a small part far from the origin exact to float32 about its own middle', async () => {
        const far = await cube(0.001, [5000, -3000, 100]);
        const { json, triangles } = parse(leave('far', writeGltf([{ model: far }]).bytes));
        expect(json.nodes[0].translation[0]).toBeCloseTo(5000.0005, 9);
        expect(closed(triangles)).toBe(true);
        expect(signedVolume(triangles) / 1e-9).toBeCloseTo(1, 3);
    });

    it('writes a cylinder closed and wound outward, its wall shading round', async () => {
        const { triangles } = parse(leave('cylinder', writeGltf([{ model: await cylinder() }]).bytes));
        expect(closed(triangles)).toBe(true);
        const exact = Math.PI * 0.25 * 2;
        const v = signedVolume(triangles);
        expect(v).toBeGreaterThan(0);
        expect(Math.abs(v / exact - 1)).toBeLessThan(0.01);
        for (const t of triangles) {
            // The axis is the file's y.
            const cap = t.p.every((p) => p[1] === t.p[0][1]);
            for (let j = 0; j < 3; j++) {
                const [x, , z] = t.p[j];
                const n = t.n[j];
                if (cap) {
                    expect(Math.abs(n[1])).toBeCloseTo(1, 6);
                } else {
                    expect(Math.abs(n[1])).toBeLessThan(1e-3);
                    expect((n[0] * x + n[2] * z) / Math.hypot(x, z)).toBeGreaterThan(0.999);
                }
            }
        }
    });

    it('keeps a mirrored placement wound outward', async () => {
        const mirror = [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
        const { triangles } = parse(leave('mirrored', writeGltf([{ model: await cube(), matrix: mirror }]).bytes));
        expect(closed(triangles)).toBe(true);
        expect(signedVolume(triangles)).toBeCloseTo(1, 6);
        expect(Math.min(...triangles.flatMap((t) => t.p.map((p) => p[0])))).toBeCloseTo(-1, 6);
    });

    it('writes one node for each model, named as asked', async () => {
        const moved = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 3, 0, 0, 1];
        const w = writeGltf([{ model: await cube() }, { model: await cube(), matrix: moved }], { names: ['left box'], name: 'Two boxes' });
        const { json, triangles } = parse(leave('two-boxes', w.bytes));
        expect(json.nodes.map((n: any) => n.name)).toEqual(['left box', 'body2']);
        expect(json.meshes.map((n: any) => n.name)).toEqual(['left box', 'body2']);
        expect(json.scenes[0]).toEqual({ name: 'Two boxes', nodes: [0, 1] });
        expect(closed(triangles)).toBe(true);
        expect(signedVolume(triangles)).toBeCloseTo(2, 6);
    });

    it('writes face colors as materials, in linear light, one for each color', async () => {
        const m = await cube();
        const ids = [...query(m).faceIds()];
        meshOf(m).setFaceColor(ids[0], '#ff0000');
        meshOf(m).setFaceColor(ids[1], 'red');
        meshOf(m).setFaceColor(ids[2], 'rgb(0, 128, 255)');
        const w = writeGltf([{ model: m }]);
        const { json, triangles } = parse(leave('colors', w.bytes));
        const byName = new Map(json.materials.map((x: any) => [x.name, x]));
        expect([...byName.keys()].sort()).toEqual(['0080ff', 'default', 'ff0000']);
        expect((byName.get('ff0000') as any).pbrMetallicRoughness.baseColorFactor).toEqual([1, 0, 0, 1]);
        const blue = (byName.get('0080ff') as any).pbrMetallicRoughness.baseColorFactor;
        // sRGB 128/255 is 0.2158658 in linear light.
        expect(blue[1]).toBeCloseTo(0.2158658, 6);
        expect(json.meshes[0].primitives).toHaveLength(3);
        expect(triangles.filter((t) => t.material.name === 'ff0000')).toHaveLength(4);
        expect(w.ledger.find((e) => e.subject === 'colors')?.count).toBe(3);
        expect(closed(triangles)).toBe(true);
    });

    it('draws an open sheet on both sides', async () => {
        const m = new Model();
        const r = await draw.rectangle(m, { corners: [[0, 0, 0], [2, 0, 0], [2, 1, 0], [0, 1, 0]] });
        expect(r.ok).toBe(true);
        const { json, triangles } = parse(leave('sheet', writeGltf([{ model: m }]).bytes));
        expect(triangles.length).toBeGreaterThan(0);
        expect(json.materials.every((x: any) => x.doubleSided === true)).toBe(true);
        // Flat on the ground: the file's y is 0 everywhere.
        for (const t of triangles) for (const p of t.p) expect(p[1]).toBe(0);
    });

    it('writes an empty scene for no models', () => {
        const w = writeGltf([], { name: 'empty' });
        const { json, triangles } = parse(leave('empty', w.bytes));
        expect(triangles).toHaveLength(0);
        expect(json.scenes).toEqual([{ name: 'empty' }]);
        expect(json.buffers).toBeUndefined();
    });
});
