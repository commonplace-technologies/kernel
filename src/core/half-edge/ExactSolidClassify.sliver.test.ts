/**
 * `interiorSamplePoint` on a sliver: a strip of a flat face narrower than
 * the sag of the chords the search reads its curved edges through. The
 * fixture is the host of a push-in of a trimmed NURBS dome beside a notch
 * (`nurbsDomeBox(FRAMES[0])` minus a notch box, the dome pushed 0.4 in by
 * `FreeformShift`), imprinted with the shift's sweep: the notch wall keeps
 * a strip 7.5e-3 across between the dome's rim and the cutter's cap, and
 * 48 chords to an edge sagged 4.7e-3, leaving no clearance
 * (`classify:no-interior`). The search reads finer chords where their sag
 * alone left none.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { interiorSamplePoint } from './ExactSolidClassify';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { loadHostPatchImpl } from './HostPatchCore';
import fixture from './ExactSolidClassify.sliver.fixture.json';

beforeAll(async () => { await Promise.all([loadDevelopedArcEvaluator(), loadHostPatchImpl()]); });

describe('interiorSamplePoint on a sliver under coarse chords', () => {
    it('finds a point inside the strip, clear of its boundary', () => {
        const mesh = new HalfEdgeMesh();
        mesh.fromJSON(fixture as Parameters<HalfEdgeMesh['fromJSON']>[0]);
        const face = mesh.faces.get('ouesog8t_1em000000000be3')!;
        expect(face.surface.kind).toBe('planar');
        const s = interiorSamplePoint(face, { faces: mesh.faces });
        expect(s.kind).toBe('sample');
        if (s.kind !== 'sample') return;
        expect(s.clearance).toBeGreaterThan(1e-4);
        expect(s.clearance).toBeLessThan(7.5e-3);
    });
});
