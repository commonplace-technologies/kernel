/**
 * Reading a solid as a sheet: NIST's bent bracket (CTC 03) and flat
 * plate (FTC 09) read as sheets with their thickness, bends, cut faces
 * and features; machined parts (CTC 01, FTC 07, FTC 08) do not, and say why.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { readStepBodies } from '../io/generated-import/stepBodies';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import '../half-edge/CurvedSurfaceBuilders';
import { loadKernel } from '../kernelLoad';
import type { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { meshOf } from '../half-edge/ModelTable';
import { readSheet } from './SheetReading';

const NIST = 'test-models/cases/files/public/nist';

beforeAll(async () => { await Promise.all([loadDevelopedArcEvaluator(), loadKernel()]); }, 60_000);

/** The part's largest body. */
async function part(name: string): Promise<HalfEdgeMesh> {
    const r = await readStepBodies(new Uint8Array(readFileSync(`${NIST}/${name}`)));
    if (!r.ok) throw new Error(`${name} did not read`);
    const meshes = r.bodies.map((b) => meshOf(b.model));
    return meshes.sort((a, b) => b.faces.size - a.faces.size)[0];
}

describe('readSheet', () => {
    it('reads NIST CTC 03 as a bent sheet', async () => {
        const r = readSheet(await part('nist_ctc_03_asme1_rc.stp'));
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        const s = r.sheet;
        expect(s.thickness).toBeCloseTo(0.0751 * 0.0254, 4);
        expect(s.bends.length).toBe(7);
        expect(s.bends.every((b) => Math.abs(b.radius - 0.25 * 0.0254) < 1e-6)).toBe(true);
        expect(s.engraved.length).toBe(2);
        expect(s.countersunk.length).toBe(0);
        expect(s.inside.length).toBe(s.outside.length);
        expect(s.deviation).toBeLessThan(0.011 * s.thickness);
    }, 60_000);

    it('reads NIST FTC 09 as a flat sheet with countersinks', async () => {
        const r = readSheet(await part('nist_ftc_09_asme1_rd.stp'));
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        const s = r.sheet;
        expect(s.bends.length).toBe(0);
        expect(s.inside.length).toBe(1);
        expect(s.outside.length).toBe(1);
        expect(s.countersunk.length).toBe(8);
        expect(s.engraved.length).toBe(2);
    }, 60_000);

    it('reads no other NIST part as a sheet, and says why', async () => {
        const why = async (name: string) => { const r = readSheet(await part(name)); return r.ok ? 'sheet' : r.reason; };
        expect(await why('nist_ctc_01_asme1_rd.stp')).toBe('too-thick');
        expect(await why('nist_ftc_07_asme1_rd.stp')).toBe('faces-outside-thickness');
        expect(await why('nist_ftc_08_asme1_rc.stp')).toBe('faces-outside-thickness');
    }, 120_000);
});
