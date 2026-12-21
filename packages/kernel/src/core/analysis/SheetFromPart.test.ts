/**
 * The sheet of a part read as one: NIST CTC 03 (a bent bracket) gives a
 * sheet of 8 panels and 7 creases whose plate (ADR-135) is the part, and
 * a reading the plate does not match is refused;
 * FTC 09 (a flat plate) gives one panel.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { readStepBodies } from '../io/generated-import/stepBodies';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import '../half-edge/CurvedSurfaceBuilders';
import { loadKernel } from '../kernelLoad';
import type { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { meshOf } from '../half-edge/ModelTable';
import { kernelQuery } from '../half-edge/KernelQuery';
import { readFoldSheet } from '../folding/FoldSheet';
import { planFold } from '../folding/planFold';
import { sheetMaterialFrom } from '../folding/SheetPlate';
import { readSheet } from './SheetReading';
import { sheetFromPart } from './SheetFromPart';

const NIST = 'test-models/cases/files/public/nist';

beforeAll(async () => { await Promise.all([loadDevelopedArcEvaluator(), loadKernel()]); }, 60_000);

async function part(name: string): Promise<HalfEdgeMesh> {
    const r = await readStepBodies(new Uint8Array(readFileSync(`${NIST}/${name}`)));
    if (!r.ok) throw new Error(`${name} did not read`);
    return r.bodies.map((b) => meshOf(b.model)).sort((a, b) => b.faces.size - a.faces.size)[0];
}

async function sheetOf(name: string) {
    const mesh = await part(name);
    const reading = readSheet(mesh);
    if (!reading.ok) throw new Error(`${name}: ${reading.reason}`);
    const before = JSON.stringify(mesh.toJSON());
    const s = sheetFromPart(mesh, reading.sheet);
    expect(JSON.stringify(mesh.toJSON())).toBe(before);
    if (!s.ok) throw new Error(`${name}: ${s.reason}`);
    return { mesh, reading: reading.sheet, s };
}

describe('sheetFromPart', () => {
    it('gives NIST CTC 03 as 8 panels and 7 creases whose plate is the part', async () => {
        const { mesh, reading, s } = await sheetOf('nist_ctc_03_asme1_rc.stp');
        if (!s.ok) return;
        const read = readFoldSheet(kernelQuery(s.mesh), [...s.mesh.faces.keys()]);
        expect(read.ok && read.sheet.panelIds.length).toBe(8);
        expect(s.creaseEdgeIds).toHaveLength(7);
        expect(s.material).toMatchObject({ side: 'front', joint: 'bend' });
        expect(s.material.thickness).toBe(reading.thickness);
        expect(s.material.radius).toBeCloseTo(0.25 * 0.0254, 5);
        // Within the part's own departure from a constant thickness.
        expect(s.miss).toBeLessThan(0.01 * reading.thickness);
        expect(mesh.faces.size).toBeGreaterThan(0);
    }, 120_000);

    it('refuses a sheet whose plate is not the part', async () => {
        const mesh = await part('nist_ctc_03_asme1_rc.stp');
        const reading = readSheet(mesh);
        if (!reading.ok) throw new Error(reading.reason);
        // Read 10% too thick: the plates stand off the part's other skin.
        const s = sheetFromPart(mesh, { ...reading.sheet, thickness: 1.1 * reading.sheet.thickness });
        expect(s.ok ? 'sheet' : s.reason).toBe('plate-not-part');
    }, 120_000);

    it('unfolds CTC 03 flat along its marks, its plates clear of each other', async () => {
        const { s } = await sheetOf('nist_ctc_03_asme1_rc.stp');
        if (!s.ok) return;
        const q = kernelQuery(s.mesh);
        const read = readFoldSheet(q, q.faceIds());
        if (!read.ok) throw new Error(read.reason);
        expect(read.sheet.creases.every((c) => c.mark && Math.abs((c.mark.angle ?? NaN) - Math.abs(c.angle0 * 180 / Math.PI)) < 1e-9)).toBe(true);
        // Contact by the plates, their holes and curved sides as samples (DenseSheet).
        const flat = planFold(q, { faceIds: q.faceIds(), progress: 0, material: sheetMaterialFrom(s.material) });
        expect(flat.ok ? flat.outcome : `${flat.code}: ${flat.message}`).toBe('reached');
        if (!flat.ok) return;
        // Every panel in one plane.
        const p = flat.solver.positions();
        const normal = (loop: readonly number[]) => {
            const n = [0, 0, 0];
            for (let i = 0; i < loop.length; i++) {
                const a = loop[i] * 3, b = loop[(i + 1) % loop.length] * 3;
                n[0] += (p[a + 1] - p[b + 1]) * (p[a + 2] + p[b + 2]);
                n[1] += (p[a + 2] - p[b + 2]) * (p[a] + p[b]);
                n[2] += (p[a] - p[b]) * (p[a + 1] + p[b + 1]);
            }
            const l = Math.hypot(n[0], n[1], n[2]);
            return n.map((x) => x / l);
        };
        const n0 = normal(read.sheet.panelVertices[0]);
        for (const loop of read.sheet.panelVertices) {
            const n = normal(loop);
            expect(Math.abs(n[0] * n0[0] + n[1] * n0[1] + n[2] * n0[2])).toBeGreaterThan(1 - 1e-9);
        }
    }, 120_000);

    it('gives NIST FTC 09 as one panel, its own skin', async () => {
        const { mesh, s } = await sheetOf('nist_ftc_09_asme1_rd.stp');
        if (!s.ok) return;
        expect(s.mesh.faces.size).toBe(1);
        expect(s.creaseEdgeIds).toHaveLength(0);
        expect(s.miss).toBe(0);
        expect(mesh.faces.size).toBeGreaterThan(0);
    }, 120_000);
});

describe('readStepBodies reads sheet-metal parts as sheets', () => {
    it('gives CTC 03 its sheet and says so in the ledger; FTC 07 none', async () => {
        const bytes = new Uint8Array(readFileSync(`${NIST}/nist_ctc_03_asme1_rc.stp`));
        const r = await readStepBodies(bytes);
        if (!r.ok) throw new Error('read');
        const withSheet = r.bodies.filter((b) => b.sheet);
        expect(withSheet).toHaveLength(1);
        const sheet = withSheet[0].sheet!;
        expect(meshOf(sheet.model).faces.size).toBe(8);
        expect(sheet.material.side).toBe('front');
        expect(sheet.deviation).toBeLessThan(0.01 * sheet.material.thickness);
        expect(r.ledger.some((e) => e.subject === 'sheets' && /read as a sheet/.test(e.detail))).toBe(true);

        const off = await readStepBodies(bytes, { sheets: false });
        expect(off.ok && off.bodies.some((b) => b.sheet)).toBe(false);

        const machined = await readStepBodies(new Uint8Array(readFileSync(`${NIST}/nist_ftc_07_asme1_rd.stp`)));
        expect(machined.ok && machined.bodies.some((b) => b.sheet)).toBe(false);
    }, 180_000);
});
