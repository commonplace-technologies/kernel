// Regression for docs/limitations/retired/a-nist-part-s-facet-fallback-folds-in-its-own-triangles.md
import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { buildDefinitions } from '../../io/generated-import/buildFromImportIR';
import { readStep } from '../../io/generated-import/readers/stepReader';
import { loadMassProperties } from '../MassPropertiesCore';

beforeAll(async () => { await loadMassProperties(); }, 60_000);

describe("regression: a NIST part's facet fallback folds in its own triangles", () => {
    const { ir } = readStep(new Uint8Array(readFileSync('test-models/cases/files/public/nist/nist_ctc_02_asme1_rc.stp')));
    const shells = ir.definitions.flatMap((d) => (d.shells ?? []).filter((h) => h.faces.length >= 2).map((h) => ({ d, h })));

    it('a fallback refused is refused by rule 20 alone, with its reason, never built folded', () => {
        expect(shells.length).toBeGreaterThan(0);
        for (const { d, h } of shells) {
            const [b] = buildDefinitions({ ...ir, definitions: [{ ...d, faces: [], shells: [h] }] });
            if (b.status === 'built') continue;
            expect(b.reason).toBe('validator');
            // Rule 20's fold, or (since rule 43, 2026-12-15) the one face that pinches to a line.
            expect(b.detail).toMatch(/wound in opposite directions \(a zero-dihedral fold|runs back along edge .* \(rule 43\)$/);
        }
    }, 300_000);

    it('builds every shell closed from its fallback but the one whose face pinches to a line', () => {
        let folded = 0;
        for (const { d, h } of shells) {
            const [b] = buildDefinitions({ ...ir, definitions: [{ ...d, faces: [], shells: [h] }] });
            if (b.status !== 'built' && /\(rule 43\)$/.test(b.detail ?? '')) { folded++; continue; }
            expect(b.status, `${b.reason}: ${b.detail}`).toBe('built');
        }
        expect(folded).toBe(1);
    }, 300_000);
});
