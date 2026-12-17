/**
 * A thin pin through a cylinder's wall where the wall's seam runs
 * (DeepCAD 0090-00904404, the push of a hole's cap: the model less the
 * pin). The curve the two walls meet in crosses the wall's seam twice,
 * and its chart holds each crossing as a span of no length: one point, at
 * `u` 0 and at 1. The search for a point the curve passes twice refined
 * onto the two ends of such a span and split the curve into the whole
 * curve and a loop of no length, which the imprint could not cut
 * (`imprint:imprint-refused`, curve-unsplittable). The BSP engine
 * answered, and removed half of what it should.
 *
 * The fixture is the exact Boolean as the corpus run asked it, by
 * `meshToJSON`: `op`, A and B.
 */
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { meshFromJSON } from '../half-edge/HalfEdgeMeshIO';
import { validateMesh } from '../half-edge/MeshValidator';
import { computeMassProperties } from '../half-edge/MassProperties';
import { loadKernel } from '../kernelLoad';
import { exactBoolean } from './ExactBoolean';
import { withOperandWeld } from './BooleanScale';
import { meshIntersection } from './MeshBoolean';

beforeAll(async () => {
    await loadKernel();
}, 120_000);

function operands(): [HalfEdgeMesh, HalfEdgeMesh] {
    const d = JSON.parse(readFileSync(new URL('./ExactBoolean.seamSpanLoop.fixture.json', import.meta.url), 'utf-8'));
    const a = new HalfEdgeMesh(), b = new HalfEdgeMesh();
    meshFromJSON(a, d.a);
    meshFromJSON(b, d.b);
    return [a, b];
}

describe('a pin through a cylinder wall across its seam (DeepCAD 0090-00904404)', () => {
    it('the model less the pin is exact and removes what the two share', () => {
        const [a, b] = operands();
        const va = computeMassProperties(a).volume!;
        const r = withOperandWeld([a, b], () => exactBoolean(a, b, 'difference'));
        if (r.kind !== 'exact') throw new Error(`refused at ${r.stage}: ${r.reason} — ${r.message}`);
        expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
        const removed = va - computeMassProperties(r.mesh).volume!;
        // What the two share, by the faceted (BSP) intersection: the
        // exact difference removes it, to the facets' error.
        const [a2, b2] = operands();
        const shared = meshIntersection(a2, b2);
        if (!shared.ok) throw new Error('the intersection refused');
        const vs = computeMassProperties(shared.mesh).volume!;
        expect(Math.abs(removed - vs) / vs).toBeLessThan(1e-3);
    }, 120_000);
});
