import { describe, expect, it } from 'vitest';
import type { StepExportSummary } from '../../../../kernel-step/src/StepExporter';
import { foldWriteLedger, stlWriteLedger } from './writeLedger';
import { stepWriteLedger } from '../../../../kernel-step/src/stepWriteLedger';

const summary = (over: Partial<StepExportSummary>): StepExportSummary => ({
    solids: 1, sheets: 0, parts: 1, occurrences: 1, baked: 0, tolerant: 0, pcurves: 0, analytic: 0, offsetSurfaces: 0,
    units: 'mm', faces: { exact: 0, fitted: 0, skipped: 0 }, edges: { exact: 0, fitted: 0, sampled: 0 },
    tolerance: 1e-5, worstFit: 4e-6, skipped: {}, ...over,
});

describe('the ledger a writer returns', () => {
    it('STEP: exact, fitted and left-out faces and edges, each counted, losses one way only in the file', () => {
        const L = stepWriteLedger(summary({ faces: { exact: 5, fitted: 2, skipped: 1 }, edges: { exact: 9, fitted: 3, sampled: 1 } }));
        expect(L.map((e) => [e.effect, e.subject, e.count])).toEqual([
            ['kept', 'faces', 5], ['changed', 'faces', 2], ['lost', 'faces', 1],
            ['kept', 'edges', 9], ['changed', 'edges', 3], ['changed', 'edges', 1], ['kept', 'units', undefined],
        ]);
        expect(L.every((e) => e.stage === 'write')).toBe(true);
        expect(L[1].detail).toMatch(/^Written on surfaces fitted within .+; the largest gap is .+\.$/);
        expect(L[2]).toMatchObject({ reversible: 'from-source', detail: 'Left out of the file: they could not be written as surfaces the format holds.' });
    });

    it('STL: one triangle reads as one; faces with no triangles are lost', () => {
        expect(stlWriteLedger(1, 0, 'mm')[0].detail).toBe('Written as one triangle.');
        const L = stlWriteLedger(40, 2, 'in');
        expect(L.find((e) => e.effect === 'lost' && e.subject === 'faces')).toMatchObject({ count: 2, detail: 'Gave no triangles, so they are not in the file.' });
        expect(L.at(-1)?.detail).toBe('Lengths are written in inches.');
    });

    it('FOLD: the note, when there is one, is what changed', () => {
        expect(foldWriteLedger('The curved crease is written as 8 straight pieces.', 'm')[0]).toMatchObject({ effect: 'changed', subject: 'creases' });
        expect(foldWriteLedger(undefined, 'm')).toHaveLength(1);
    });
});
