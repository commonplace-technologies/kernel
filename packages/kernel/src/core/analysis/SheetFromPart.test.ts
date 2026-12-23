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
import { placeFeatures, sheetFromPart } from './SheetFromPart';
import { loadUnfolding } from './UnfoldingCore';
import { unfoldFaces } from './Unfolding';
import { unfold } from '../kernelApi';

const NIST = 'test-models/cases/files/public/nist';

beforeAll(async () => { await Promise.all([loadDevelopedArcEvaluator(), loadKernel(), loadUnfolding()]); }, 60_000);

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
        // Its engraved logo, a third of the way into the plate, on one panel.
        const engraved = s.features.filter((f) => f.kind === 'engraving');
        expect(engraved).toHaveLength(reading.engraved.length);
        for (const f of engraved) {
            expect(f.depth).toBeGreaterThan(0.2 * reading.thickness);
            expect(f.depth).toBeLessThan(0.5 * reading.thickness);
        }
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
        // Its 4 countersinks (the file splits each cone in two halves), all from one side, and its engraving.
        const sinks = s.features.filter((f) => f.kind === 'countersink');
        expect(sinks).toHaveLength(4);
        expect(new Set(sinks.map((f) => f.side)).size).toBe(1);
        for (const f of sinks) if (f.kind === 'countersink') {
            expect(f.degrees).toBeGreaterThan(60);
            expect(f.degrees).toBeLessThan(120);
        }
        expect(s.features.filter((f) => f.kind === 'engraving')).toHaveLength(2);
        expect(mesh.faces.size).toBeGreaterThan(0);
    }, 120_000);
});

describe('placeFeatures', () => {
    /** Whether `p` is inside the polygon `ring` (even–odd). */
    const inside = (ring: readonly (readonly [number, number])[], p: readonly [number, number]) => {
        let c = false;
        for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
            const [ax, ay] = ring[i], [bx, by] = ring[j];
            if ((ay > p[1]) !== (by > p[1]) && p[0] < ((bx - ax) * (p[1] - ay)) / (by - ay) + ax) c = !c;
        }
        return c;
    };

    it('lays FTC 09\u2019s countersinks on its holes, and its engraving inside the plate', async () => {
        const { s } = await sheetOf('nist_ftc_09_asme1_rd.stp');
        if (!s.ok) return;
        const pattern = unfoldFaces(s.mesh, [...s.mesh.faces.keys()]);
        const placed = placeFeatures(s.mesh, pattern, s.features);
        expect(placed).toHaveLength(s.features.length);
        const piece = pattern.islands[0].pieces[0];
        // Each countersink is centered on a hole of the piece.
        const holes = piece.loops.slice(1).map((l) => {
            const c = l.reduce((a, p) => [a[0] + p[0] / l.length, a[1] + p[1] / l.length], [0, 0]);
            return c;
        });
        for (const f of placed) if (f.kind === 'countersink') {
            const gap = Math.min(...holes.map((c) => Math.hypot(c[0] - f.center[0], c[1] - f.center[1])));
            expect(gap).toBeLessThan(0.01 * f.diameter);
        }
        for (const f of placed) if (f.kind === 'engraving') {
            for (const p of f.outline) expect(inside(piece.loops[0], p)).toBe(true);
        }
    }, 120_000);

    it('lays CTC 03\u2019s engraving inside its piece of the flat pattern', async () => {
        const { s } = await sheetOf('nist_ctc_03_asme1_rc.stp');
        if (!s.ok) return;
        const pattern = unfoldFaces(s.mesh, [...s.mesh.faces.keys()]);
        const placed = placeFeatures(s.mesh, pattern, s.features);
        expect(placed.length).toBe(s.features.length);
        const loops = new Map(pattern.islands.flatMap((i) => i.pieces.map((p) => [p.faceId, p.loops[0]] as const)));
        for (const f of placed) if (f.kind === 'engraving') for (const p of f.outline) expect(inside(loops.get(f.faceId)!, p)).toBe(true);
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

    it('takes the shop\'s K-factor or bend table: the plate is still the part, the blank is the shop\'s', async () => {
        const mesh = await part('nist_ctc_03_asme1_rc.stp');
        const reading = readSheet(mesh);
        if (!reading.ok) throw new Error(reading.reason);
        const t = reading.sheet.thickness;
        const blank = (shop?: Parameters<typeof sheetFromPart>[2]) => {
            const s = sheetFromPart(mesh, reading.sheet, shop);
            if (!s.ok) throw new Error(s.reason);
            const pieces = unfoldFaces(s.mesh, [...s.mesh.faces.keys()]).islands.flatMap((i) => i.pieces);
            const area = pieces.reduce((sum, piece) => sum + Math.abs(piece.loops[0].reduce((a, q, i, ring) => {
                const r = ring[(i + 1) % ring.length];
                return a + q[0] * r[1] - r[0] * q[1];
            }, 0)) / 2, 0);
            return { s, area };
        };
        const din = blank();
        const half = blank({ kFactor: 0.5 });
        expect(half.s.ok && half.s.material.kFactor).toBe(0.5);
        // DIN 6935 puts CTC 03's neutral layer below the middle (r/t ≈ 3.3), so ½ lengthens every bend.
        expect(half.area).toBeGreaterThan(din.area);
        // A bend table whose rows are K = ½ at every bend's angle lays out the same blank.
        const radius = half.s.ok ? half.s.material.radius ?? 0 : 0;
        const bendTable = [30, 90, 150].map((degrees) => ({ degrees, radius, allowance: (degrees * Math.PI / 180) * (radius + 0.5 * t) }));
        const table = blank({ bendTable });
        expect(table.area).toBeCloseTo(half.area, 9);
        expect(table.s.ok && table.s.material.bendTable).toEqual(bendTable);
    }, 120_000);

    it('gives FTC 09\u2019s sheet its features, and unfold lays them on the flat pattern', async () => {
        const r = await readStepBodies(new Uint8Array(readFileSync(`${NIST}/nist_ftc_09_asme1_rd.stp`)));
        if (!r.ok) throw new Error('read');
        const sheet = r.bodies.find((b) => b.sheet)?.sheet;
        if (!sheet) throw new Error('no sheet');
        const kinds = sheet.features.map((f) => f.kind);
        expect(kinds.filter((k) => k === 'countersink')).toHaveLength(4);
        expect(kinds.filter((k) => k === 'engraving')).toHaveLength(2);
        for (const f of sheet.features) if (f.kind === 'countersink') expect(Math.abs(f.degrees - 90)).toBeLessThan(1e-6);
        const pattern = unfold(sheet.model, undefined, { features: sheet.features });
        expect(pattern.features).toHaveLength(sheet.features.length);
        expect(unfold(sheet.model).features).toBeUndefined();
    }, 180_000);
});
