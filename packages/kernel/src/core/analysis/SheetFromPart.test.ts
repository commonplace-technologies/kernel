/**
 * The sheet of a part read as one: NIST CTC 03 (a bent bracket) gives a
 * sheet of 8 panels and 7 creases whose plate (ADR-135) is the part;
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
import { sheetMaterialFrom, sheetPlate } from '../folding/SheetPlate';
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

/** Farthest any corner of the sheet's plate lies from a vertex of the part. */
function plateMiss(part: HalfEdgeMesh, sheetMesh: HalfEdgeMesh, material: Parameters<typeof sheetMaterialFrom>[0]): number {
    const read = readFoldSheet(kernelQuery(sheetMesh), [...sheetMesh.faces.keys()]);
    if (!read.ok) throw new Error(read.reason);
    // Corners only: SheetPlate reads a panel's outline as its corners.
    const sheet = { ...read.sheet, panelCurvedEdges: read.sheet.panelCurvedEdges.map(() => []) };
    const plate = sheetPlate(sheet, sheet.positions, sheetMaterialFrom(material));
    if (!plate.ok) throw new Error(plate.code);
    const corners = [...part.vertices.values()].map((v) => v.position);
    let worst = 0;
    for (const panel of plate.panels) {
        for (let i = 0; i < panel.outline.length; i += 3) {
            const [x, y, z] = [panel.outline[i], panel.outline[i + 1], panel.outline[i + 2]];
            worst = Math.max(worst, Math.min(...corners.map((c) => Math.hypot(c.x - x, c.y - y, c.z - z))));
        }
    }
    return worst;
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
        expect(plateMiss(mesh, s.mesh, s.material)).toBeLessThan(0.01 * reading.thickness);
    }, 120_000);

    it('gives NIST FTC 09 as one panel, its own skin', async () => {
        const { mesh, s } = await sheetOf('nist_ftc_09_asme1_rd.stp');
        if (!s.ok) return;
        expect(s.mesh.faces.size).toBe(1);
        expect(s.creaseEdgeIds).toHaveLength(0);
        expect(plateMiss(mesh, s.mesh, s.material)).toBe(0);
    }, 120_000);
});
