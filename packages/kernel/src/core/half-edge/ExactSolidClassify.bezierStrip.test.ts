/**
 * `interiorSamplePoint` on a trimmed patch whose trim is a strip between
 * two Bezier sides: ABC 0007 00070148's face `_ge`, some 9e-4 across in
 * its domain. The boundary the search measures reads each `bez` side
 * through chords, each chord's sag taken off the clearance; at 16 chords
 * a side the sag left no point of the strip any clearance, and the exact
 * Boolean refused the push-in beside it `classify:no-interior`. The search
 * reads finer chords where their sag alone left none.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { interiorSamplePoint } from './ExactSolidClassify';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { loadHostPatchImpl } from './HostPatchCore';
import { ABC_70148_RIBBON } from './ExactSolidClassify.bezierStrip.testutil';

beforeAll(async () => { await Promise.all([loadDevelopedArcEvaluator(), loadHostPatchImpl()]); });

describe('interiorSamplePoint on a strip between Bezier sides', () => {
    it('finds a point inside the strip, clear of both sides', () => {
        const mesh = new HalfEdgeMesh();
        mesh.fromJSON(ABC_70148_RIBBON);
        const face = mesh.faces.get('afec1sse_ge')!;
        expect(face.surface.kind).toBe('trimmed-patch');
        const s = interiorSamplePoint(face, { faces: mesh.faces });
        expect(s.kind).toBe('sample');
        if (s.kind !== 'sample') return;
        // The rims lie some 1.2e-5 apart: the best point is a few 1e-6 clear.
        expect(s.clearance).toBeGreaterThan(1e-6);
        expect(s.clearance).toBeLessThan(1.2e-5);
    });
});
