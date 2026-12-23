/**
 * A face narrower than the march's coarsest cells lying on the other face
 * (ABC 00062180, an inward push on a round boss). The host's wall has a
 * band 1.5e-5 wide below the pushed disc, and that band lies on the
 * carve cutter's ruled wall, which is the disc's rim arc swept 2.3e-3
 * along the push. Seeded from the centers of cells sized to the cutter
 * wall, the coarse levels converged nowhere and certified an empty answer.
 * The finer seeds at the meeting's size converged onto the band but
 * skipped every point where the normals agree, because that is how a
 * touch reads. The overlap was lost, the band's far edge had no partner
 * on the cutter, and the carve refused `imprint:unpartnered`. The finer
 * seeds now ask, as the levels do, whether such a point lies on one
 * surface.
 *
 * The fixture (gzipped, base64, `meshToJSON`): A is the band alone, as an
 * open sheet; B is the cutter the carve asked for.
 */
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { beforeAll, describe, expect, it } from 'vitest';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { meshFromJSON } from '../half-edge/HalfEdgeMeshIO';
import { loadKernel } from '../kernelLoad';
import { faceFaceCurves } from './FaceIntersection';

beforeAll(async () => {
    await loadKernel();
}, 120_000);

describe('a narrow face lying on a wider one', () => {
    it('reads the overlap, and no other wall of the cutter overlaps it', () => {
        const packed = readFileSync(new URL('./FaceFaceIntersection.narrowBand.fixture.b64', import.meta.url), 'utf-8');
        const d = JSON.parse(gunzipSync(Buffer.from(packed, 'base64')).toString('utf-8'));
        const a = new HalfEdgeMesh(), b = new HalfEdgeMesh();
        meshFromJSON(a, d.a);
        meshFromJSON(b, d.b);
        const band = a.faces.get('z06ljgpd_cat6')!;
        expect(band.surface.kind).toBe('trimmed-patch');
        const overlapping: string[] = [];
        for (const wall of b.faces.values()) {
            const r = faceFaceCurves(band, wall, { faces: b.faces });
            if (r.kind !== 'intersection') throw new Error(`${wall.id}: ${r.kind}`);
            if (r.overlap) overlapping.push(wall.id);
        }
        expect(overlapping).toEqual(['z06lkjm0_b1t']);
        expect(b.faces.get('z06lkjm0_b1t')!.surface.kind).toBe('ruled');
    }, 60_000);
});
