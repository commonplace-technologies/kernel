/**
 * A plane's section of a `trimmed-patch` face that is a small region of a
 * large grid surface (ABC 00068663: an imported thread face, a ribbon
 * 3 mm by 0.02 mm cut from a helical net winding round a 40 mm bore).
 * Marched over the whole domain, the levels put a node every few
 * millimeters along the thread and stepped over the region: two coarse
 * levels agreed on nothing, the empty answer was certified, and the
 * section through the ribbon was lost. The box subtract then left B's
 * edges with no partner (`imprint:unpartnered`). The march now runs over
 * the region's own box.
 *
 * The fixture (gzipped, base64) is the exact Boolean the corpus run asked,
 * by `meshToJSON`: A the ribbon (two patches), B a box across it.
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

describe('a plane section of a small region of a large patch', () => {
    it('finds the section across the region', () => {
        const packed = readFileSync(new URL('./PlaneFaceIntersection.smallRegion.fixture.b64', import.meta.url), 'utf-8');
        const d = JSON.parse(gunzipSync(Buffer.from(packed, 'base64')).toString('utf-8'));
        const a = new HalfEdgeMesh(), b = new HalfEdgeMesh();
        meshFromJSON(a, d.a);
        meshFromJSON(b, d.b);
        const thread = a.faces.get('z06km7q2_cdhq')!, side = b.faces.get('z06km7q2_dlyxl')!;
        expect(thread.surface.kind).toBe('trimmed-patch');
        const r = faceFaceCurves(thread, side);
        if (r.kind !== 'intersection') throw new Error(r.kind);
        expect(r.curves).toHaveLength(1);
        // Across the box's side, from one long edge to the other, on the plane x = −6.628e-3.
        const c = r.curves[0];
        const ends = [c.point(0), c.point(1)].sort((p, q) => p.y - q.y);
        expect(ends[0].y).toBeCloseTo(-0.05716549425, 9);
        expect(ends[1].y).toBeCloseTo(-0.05716054706, 9);
        for (let i = 0; i <= 8; i++) {
            const p = c.point(i / 8);
            expect(Math.abs(p.x + 6.628061569909532e-3)).toBeLessThan(1e-12);
            expect(p.z).toBeCloseTo(-0.0188994473, 9);
        }
    }, 60_000);
});
