/**
 * The union a hunt guard's frame check made on moved copies (fuzz hunt
 * bucket fb9ff3ce53, run 104, seed 1434233637): a solid of 20 faces, far
 * from the origin, three of whose curved edges are only 3e-5 to 3e-4 long.
 *
 * The volume's edge quadrature halves a panel of a curved edge until its
 * derivatives close on its chord (`edgeGaussSamples`). On those edges the
 * miss left is the rounding of points about 15 from the origin and the
 * noise of the solved crossing curves, which halving does not shrink, so
 * each panel was halved to the narrowest width allowed: about 30,000
 * panels, and 46 s to measure the volume once. A panel no longer than the
 * linear tolerance can hide nothing the model holds, so it is not halved.
 *
 * The volume is the union's: 5.0493066 here and in the unmoved frame.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { computeSignedVolume } from './MeshValidator';
import { loadKernel } from '../kernelLoad';

beforeAll(async () => {
    await loadKernel();
}, 120_000);

describe('a solid with curved edges 3e-5 to 3e-4 long, far from the origin', () => {
    it('measures its volume without halving those edges to the narrowest panel', () => {
        const mesh = new HalfEdgeMesh();
        mesh.fromJSON(JSON.parse(readFileSync(new URL('./FaceArea.tinyCurvedEdges.fixture.json', import.meta.url), 'utf-8')));
        const start = performance.now();
        const volume = computeSignedVolume(mesh);
        const seconds = (performance.now() - start) / 1000;
        expect(Math.abs(volume - 5.0493066) / 5.0493066).toBeLessThan(1e-7);
        // 46 s before, 2.5 s after on one core; the bound leaves room for a loaded runner.
        expect(seconds).toBeLessThan(20);
    }, 120_000);
});
