/**
 * Two walls on one cylinder that overlap round it in a strip only 1° wide.
 * An L-shaped block's top is turned past the half turn round the edge at
 * its inner corner, the part beside the hinge and the part past the line
 * both 1 long: the rising wedges are joined, and the last half turn of the
 * sinking part's wedge (radius 1 about the same line) is cut out. That
 * wedge's wall runs 1° past where the raised wall ends. The solve reads
 * the two walls only as touching along rulings across that strip, so the
 * strip went uncut where the wedge's end crosses it and the imprint
 * refused, `unpartnered`. Both lie within the band of one cylinder
 * (`cosurfaceBands`, round the axis past the arcs' ends), and are imprinted
 * as overlapping.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { meshFromJSON } from '../half-edge/HalfEdgeMeshIO';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { loadKernel } from '../kernelLoad';
import { meshDifference } from './MeshBoolean';

beforeAll(async () => {
    await loadKernel();
}, 120_000);

const fixture = JSON.parse(readFileSync(new URL('./ExactBoolean.coaxialStrip.fixture.json', import.meta.url), 'utf-8'));

describe('two walls on one cylinder overlapping in a thin strip', () => {
    // The turn's total sweep: the operands are from the turn of 181° and of 241°.
    for (const deg of [181, 241]) {
        it(`the sinking wedge of a ${deg}° turn is cut exactly`, () => {
            const a = new HalfEdgeMesh(), b = new HalfEdgeMesh();
            meshFromJSON(a, fixture[deg].a);
            meshFromJSON(b, fixture[deg].b);
            const r = meshDifference(a, b, { exactFirst: true, exactOnly: true });
            if (!r.ok) throw new Error(`${r.reason}: ${r.detail}`);
            expect(r.engine?.used).toBe('exact');
            expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
            // The block (3) and the half of each slab the turn leaves solid: 3 + θ/2.
            expect(computeSignedVolume(r.mesh)).toBeCloseTo(3 + (deg * Math.PI) / 360, 9);
        }, 60_000);
    }
});
