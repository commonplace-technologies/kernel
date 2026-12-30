/**
 * `writeObj` on the OpenCASCADE-made STEP test parts (test-models/import/step/occt):
 * every solid written closes, each edge met once each way, and its
 * triangles enclose its volume to within the chord tolerance. A sheet is
 * written open, as it is. The same check, run by hand on the NIST parts
 * with outside readers, is in EXPECTATIONS.md.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { loadKernel, query } from '@commonplace-technologies/kernel';
import { loadMassProperties } from '../../kernel/src/core/half-edge/KernelQuery';
import { readStep } from '../../kernel-step/src/stepApi';
import { writeObj } from './objApi';

const DIR = 'test-models/import/step/occt';

/** Each object's corners and triangles, by name. */
function objects(text: string): Map<string, number[][]> {
    const v: number[][] = [];
    const out = new Map<string, number[][]>();
    let cur: number[][] = [];
    for (const line of text.split('\n')) {
        const p = line.split(' ');
        if (p[0] === 'v') v.push(p.slice(1).map(Number));
        else if (p[0] === 'o') out.set(p[1], (cur = []));
        else if (p[0] === 'f') cur.push(...p.slice(1).map((c) => v[Number(c.split('//')[0]) - 1]), [NaN]);
    }
    return out;
}

/** Whether every edge of the triangles is met once each way, and the volume they enclose. */
function closedVolume(flat: number[][]): { closed: boolean; volume: number } {
    const key = (p: number[]) => p.join(' ');
    const edges = new Map<string, number>();
    let six = 0;
    for (let i = 0; i + 3 < flat.length + 1; i += 4) {
        const t = flat.slice(i, i + 3);
        for (let j = 0; j < 3; j++) {
            const e = `${key(t[j])}|${key(t[(j + 1) % 3])}`;
            edges.set(e, (edges.get(e) ?? 0) + 1);
        }
        const [a, b, c] = t;
        six += a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
    }
    let closed = true;
    for (const [e, n] of edges) {
        const [a, b] = e.split('|');
        if (n !== 1 || edges.get(`${b}|${a}`) !== 1) closed = false;
    }
    return { closed, volume: six / 6 };
}

beforeAll(async () => {
    await loadKernel();
    await loadMassProperties();
});

describe('writeObj on the OpenCASCADE test parts', () => {
    const files = readdirSync(DIR).filter((f) => f.endsWith('.step')).sort();
    it.each(files)('%s: every solid closes and holds its volume', async (file) => {
        const read = await readStep(readFileSync(`${DIR}/${file}`));
        if (!read.ok) return; // The reader's to explain; nothing to write.
        const written = objects(writeObj(read.bodies, { units: 'mm' }).text);
        expect(written.size).toBe(read.bodies.length);
        read.bodies.forEach((b, i) => {
            const got = closedVolume(written.get(`body${i + 1}`) ?? []);
            const volume = query(b.model).massProperties()?.volume;
            if (volume === undefined || volume === null) return; // a sheet: written open, as it is
            expect(got.closed).toBe(true);
            const m = b.matrix;
            const det = m ? m[0] * (m[5] * m[10] - m[9] * m[6]) - m[4] * (m[1] * m[10] - m[9] * m[2]) + m[8] * (m[1] * m[6] - m[5] * m[2]) : 1;
            expect(Math.abs(got.volume / (volume * Math.abs(det) * 1e9) - 1)).toBeLessThan(0.01);
        });
        // A large part takes several seconds to read, more than a host's default test timeout.
    }, 60_000);
});
