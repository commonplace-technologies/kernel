// Regression for docs/limitations/live/an-imported-surface-that-cannot-be-oriented-is-left-out.md
import { describe, it, expect } from 'vitest';
import { buildDefinitions } from '../../io/generated-import/buildFromImportIR';
import type { ImportFace, Vec3 } from '../../io/generated-import/ImportIR';

describe('regression: an imported surface that cannot be oriented is left out (found 2026-10-16, facet-model import)', () => {
    /** A Möbius band of 12 triangles: one connected open piece with no consistent winding. */
    const mobius = (): ImportFace[] => {
        const n = 6, R = 2, w = 0.5;
        const p = (i: number, s: number): Vec3 => {
            const t = (2 * Math.PI * i) / n;
            const c = Math.cos(t / 2) * s * w;
            return [(R + c) * Math.cos(t), (R + c) * Math.sin(t), Math.sin(t / 2) * s * w];
        };
        const a = (i: number) => (i === n ? p(0, -1) : p(i, 1));
        const b = (i: number) => (i === n ? p(0, 1) : p(i, -1));
        const faces: ImportFace[] = [];
        for (let i = 0; i < n; i++) faces.push({ outer: [a(i), a(i + 1), b(i + 1)] }, { outer: [a(i), b(i + 1), b(i)] });
        return faces;
    };

    it('refuses the piece, typed, with its face count, so the ledger can say what was lost', () => {
        const [built] = buildDefinitions({
            irVersion: 1, units: { unit: 'm', basis: 'test' }, format: 'test', instances: [], notLoaded: [],
            definitions: [{ id: 'd', name: 'Band', faces: mobius() }],
        }, { allowOpen: true });
        expect(built).toMatchObject({ status: 'refused', reason: 'non-orientable' });
        expect(built.refusedPieces).toEqual([expect.objectContaining({ reason: 'non-orientable', faces: 12 })]);
    });
});
