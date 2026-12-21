/**
 * A sheet's curved sides as samples carried by their panel: NIST CTC 03's
 * sheet (`SheetFromPart`) has round holes; densified, each hole is a ring
 * of samples, and folded flat each panel's samples keep their distances.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { readStepBodies } from '../io/generated-import/stepBodies';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import '../half-edge/CurvedSurfaceBuilders';
import { loadKernel } from '../kernelLoad';
import { meshOf } from '../half-edge/ModelTable';
import { kernelQuery } from '../half-edge/KernelQuery';
import { readSheet } from '../analysis/SheetReading';
import { sheetFromPart } from '../analysis/SheetFromPart';
import { readFoldSheet } from './FoldSheet';
import { planFold } from './planFold';
import { denseSheet } from './DenseSheet';

beforeAll(async () => { await Promise.all([loadDevelopedArcEvaluator(), loadKernel()]); }, 60_000);

describe('denseSheet', () => {
    it('carries the round holes of CTC 03 with their panels', async () => {
        const r = await readStepBodies(new Uint8Array(readFileSync('test-models/cases/files/public/nist/nist_ctc_03_asme1_rc.stp')));
        if (!r.ok) throw new Error('read');
        const part = r.bodies.map((b) => meshOf(b.model)).sort((a, b) => b.faces.size - a.faces.size)[0];
        const reading = readSheet(part);
        if (!reading.ok) throw new Error(reading.reason);
        const s = sheetFromPart(part, reading.sheet);
        if (!s.ok) throw new Error(s.reason);
        const q = kernelQuery(s.mesh);
        const read = readFoldSheet(q, q.faceIds());
        if (!read.ok) throw new Error(read.reason);
        const sheet = read.sheet;
        expect(sheet.panelCurvedEdges.some((e) => e.length > 0)).toBe(true);
        const dense = denseSheet(sheet);
        if (!dense) throw new Error('no dense sheet');
        expect(dense.sheet.panelCurvedEdges.every((e) => e.length === 0)).toBe(true);
        expect(dense.sheet.vertexIds.length).toBeGreaterThan(sheet.vertexIds.length);
        // Every hole has at least three points: a circle is no longer its one vertex.
        for (const holes of dense.sheet.panelHoles) for (const h of holes) expect(h.length).toBeGreaterThanOrEqual(3);

        const flat = planFold(q, { faceIds: q.faceIds(), progress: 0 });
        if (!flat.ok) throw new Error(flat.message);
        const before = dense.sheet.positions;
        const after = dense.expand(flat.solver.positions());
        const d = (p: Float64Array, i: number, j: number) => Math.hypot(p[3 * i] - p[3 * j], p[3 * i + 1] - p[3 * j + 1], p[3 * i + 2] - p[3 * j + 2]);
        let worst = 0;
        dense.sheet.panelVertices.forEach((loop, p) => {
            const all = [...loop, ...dense.sheet.panelHoles[p].flat()];
            for (const i of all) for (const j of all) worst = Math.max(worst, Math.abs(d(after, i, j) - d(before, i, j)));
        });
        expect(worst).toBeLessThan(1e-9);
    }, 120_000);
});
