/**
 * ADR-309 D1, a region of pieces whose sample lies on the other solid only
 * to within a tolerance (`regionReadsOn`): read on it unless its pieces,
 * read one by one, give `on` and the sample's own side and nothing else.
 * ABC 0007 73215's first push is the case: a 0.3 mm triangle within the
 * weld of a wall it does not lie on, beside four pieces read `in`; read
 * `on`, the region was sewn piece by piece and refused (`sew:unbalanced-seam`).
 * The corpus record of that push is the end-to-end check.
 */
import { describe, expect, it } from 'vitest';
import type { Face } from './HalfEdgeMesh';
import { regionReadsOn } from './ImprintOnTolerance';

type Read = { side?: string; kind?: string };

function region(...reads: Read[]): [Face[], (f: Face) => Read] {
    const faces = reads.map(() => ({}) as Face);
    const at = new Map(faces.map((f, i) => [f, reads[i]]));
    return [faces, (f) => at.get(f)!];
}

describe('regionReadsOn', () => {
    it('keeps the bare side when only the sample reads on', () => {
        expect(regionReadsOn(...region({ side: 'in' }, { side: 'on' }, { side: 'in' }, { side: 'in' }), 'in')).toBe(false);
    });

    it('reads a region on the other solid when every piece is on it', () => {
        expect(regionReadsOn(...region({ side: 'on' }, { side: 'on' }), 'out')).toBe(true);
    });

    it('leaves a third side or a refusal to the caller', () => {
        expect(regionReadsOn(...region({ side: 'in' }, { side: 'on' }, { side: 'out' }), 'in')).toBe(true);
        expect(regionReadsOn(...region({ side: 'in' }, { kind: 'refused' }), 'in')).toBe(true);
    });
});
