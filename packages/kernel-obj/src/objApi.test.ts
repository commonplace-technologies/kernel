/**
 * The OBJ package's surface (`objApi.ts`): kernel bodies written as
 * Wavefront OBJ, closed where the body is, wound outward, in the unit
 * asked for, one group per face, smooth normals on curved faces, and face
 * colors as materials.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Model, draw, loadKernel, query } from '@commonplace-technologies/kernel';
import { meshOf } from '../../kernel/src/core/half-edge/ModelTable';
import { writeObj } from './objApi';

interface Parsed {
    v: [number, number, number][];
    vn: [number, number, number][];
    /** Each triangle: its corners' vertex and normal numbers (0-based), and its group. */
    f: { v: number[]; n: number[]; group: string; material?: string }[];
    groups: string[];
    objects: string[];
    mtllib?: string;
}

function parse(text: string): Parsed {
    const out: Parsed = { v: [], vn: [], f: [], groups: [], objects: [] };
    let group = '';
    let material: string | undefined;
    for (const line of text.split('\n')) {
        const [k, ...rest] = line.split(' ');
        if (k === 'v') out.v.push(rest.map(Number) as [number, number, number]);
        else if (k === 'vn') out.vn.push(rest.map(Number) as [number, number, number]);
        else if (k === 'g') { group = rest.join(' '); out.groups.push(group); }
        else if (k === 'o') out.objects.push(rest.join(' '));
        else if (k === 'usemtl') material = rest[0];
        else if (k === 'mtllib') out.mtllib = rest[0];
        else if (k === 'f') {
            const corners = rest.map((c) => c.split('//').map((x) => Number(x) - 1));
            out.f.push({ v: corners.map((c) => c[0]), n: corners.map((c) => c[1]), group, material });
        }
    }
    return out;
}

/** The volume the triangles enclose (divergence theorem): positive when they wind outward. */
function signedVolume(p: Parsed): number {
    let six = 0;
    for (const t of p.f) {
        const [a, b, c] = t.v.map((i) => p.v[i]);
        six += a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
    }
    return six / 6;
}

/** Every edge of the triangles is met once each way: the surface is closed and consistently wound. */
function closed(p: Parsed): boolean {
    const count = new Map<string, number>();
    for (const t of p.f) {
        for (let j = 0; j < 3; j++) {
            const a = t.v[j], b = t.v[(j + 1) % 3];
            count.set(`${a} ${b}`, (count.get(`${a} ${b}`) ?? 0) + 1);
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

describe('writeObj', () => {
    it('writes a cube in meters: eight shared corners, a group for each face, two triangles each', async () => {
        const m = await cube();
        const w = writeObj([{ model: m }]);
        const p = parse(w.text);
        expect(w.ok).toBe(true);
        expect(w.materials).toBeUndefined();
        expect(p.v).toHaveLength(8);
        expect(p.groups.sort()).toEqual([...query(m).faceIds()].sort());
        expect(p.f).toHaveLength(12);
        expect(p.objects).toEqual(['body1']);
        expect(p.mtllib).toBeUndefined();
        expect(w.text).toContain('# Lengths in m.');
        expect(closed(p)).toBe(true);
        expect(signedVolume(p)).toBeCloseTo(1, 12);
        // A flat face has one normal at every corner, its own.
        for (const t of p.f) expect(new Set(t.n).size).toBe(1);
        expect(p.vn).toHaveLength(6);
        expect(w.ledger.find((e) => e.subject === 'units')?.detail).toBe('Lengths are written in meters.');
        expect(w.ledger[0].detail).toMatch(/^Written as 12 triangles/);
    });

    it('writes in the unit asked for', async () => {
        const p = parse(writeObj([{ model: await cube() }], { units: 'mm' }).text);
        expect(Math.max(...p.v.flat())).toBe(1000);
        expect(signedVolume(p)).toBeCloseTo(1e9, 3);
    });

    it('writes a cylinder closed and wound outward, its wall shading round', async () => {
        const m = await cylinder();
        const p = parse(writeObj([{ model: m }]).text);
        expect(closed(p)).toBe(true);
        const exact = Math.PI * 0.25 * 2;
        const v = signedVolume(p);
        expect(v).toBeGreaterThan(0);
        expect(Math.abs(v / exact - 1)).toBeLessThan(0.01);
        // Corners on the rims are shared by the wall and the caps, each with its own normal.
        expect(p.v.length).toBeLessThan(p.f.length);
        for (const t of p.f) {
            const flat = t.v.every((i) => p.v[i][2] === t.v.map((j) => p.v[j][2])[0]);
            for (let j = 0; j < 3; j++) {
                const [x, y] = p.v[t.v[j]];
                const n = p.vn[t.n[j]];
                if (flat) {
                    // A cap: its normal is the axis, out of the solid.
                    expect(Math.abs(n[2])).toBeCloseTo(1, 6);
                } else {
                    // The wall: each corner's normal points straight out from the axis through it.
                    expect(Math.abs(n[2])).toBeLessThan(1e-3);
                    expect((n[0] * x + n[1] * y) / Math.hypot(x, y)).toBeGreaterThan(0.999);
                }
            }
        }
    });

    it('keeps a mirrored placement wound outward', async () => {
        const mirror = [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
        const p = parse(writeObj([{ model: await cube(), matrix: mirror }]).text);
        expect(closed(p)).toBe(true);
        expect(signedVolume(p)).toBeCloseTo(1, 12);
        expect(Math.min(...p.v.map((c) => c[0]))).toBe(-1);
    });

    it('writes one object for each model, numbering the corners on', async () => {
        const moved = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 3, 0, 0, 1];
        const p = parse(writeObj([{ model: await cube() }, { model: await cube(), matrix: moved }]).text);
        expect(p.objects).toEqual(['body1', 'body2']);
        const named = parse(writeObj([{ model: await cube() }, { model: await cube(), matrix: moved }], { names: ['left box'] }).text);
        expect(named.objects).toEqual(['left_box', 'body2']);
        expect(p.v).toHaveLength(16);
        expect(closed(p)).toBe(true);
        expect(signedVolume(p)).toBeCloseTo(2, 12);
    });

    it('writes face colors as materials in the companion MTL file', async () => {
        const m = await cube();
        const ids = [...query(m).faceIds()];
        meshOf(m).setFaceColor(ids[0], '#ff0000');
        meshOf(m).setFaceColor(ids[1], 'red');
        meshOf(m).setFaceColor(ids[2], 'rgb(0, 128, 255)');
        const w = writeObj([{ model: m }], { materialsFile: 'cube parts.mtl' });
        const p = parse(w.text);
        expect(p.mtllib).toBe('cube_parts.mtl');
        expect(w.materials).toContain('newmtl ff0000\nKd 1 0 0');
        expect(w.materials).toContain(`newmtl 0080ff\nKd 0 ${128 / 255} 1`);
        expect(w.materials).toContain('newmtl default');
        const byGroup = new Map(p.f.map((t) => [t.group, t.material]));
        expect(byGroup.get(ids[0])).toBe('ff0000');
        expect(byGroup.get(ids[1])).toBe('ff0000');
        expect(byGroup.get(ids[2])).toBe('0080ff');
        for (const id of ids.slice(3)) expect(byGroup.get(id) ?? 'default').toBe('default');
        expect(w.ledger.find((e) => e.subject === 'colors')?.count).toBe(3);
    });

    it('writes nothing but its header for no models', () => {
        const w = writeObj([], { name: 'empty\nfile' });
        expect(w.text).toBe('# empty file\n# Lengths in m.\n');
    });
});
