/**
 * A box's side cut across the straight edge two cones share (ABC 00068452:
 * a cone 0.0127 across lying in one 0.069 across, tangent along a ruling;
 * the corpus box takes a corner off the ring). Each imprint put the cut's
 * point there its own way: A's on the shared line, 6.9e-10 off the box's
 * side; B's on the side and on the large cone, 3.7e-11 off the small one,
 * whose band is 2e-11. The sew took B's (`validate:invalid`, and the BSP
 * engine answered). The seam's vertex now takes the line's crossing with
 * the side, which lies on the side and on the line as A has it
 * (`SeamVertexPoint.ts`).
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

beforeAll(async () => {
    await loadKernel();
}, 120_000);

function operands(): [HalfEdgeMesh, HalfEdgeMesh] {
    const d = JSON.parse(readFileSync(new URL('./ExactBoolean.lineCrossesSide.fixture.json', import.meta.url), 'utf-8'));
    const a = new HalfEdgeMesh(), b = new HalfEdgeMesh();
    meshFromJSON(a, d.a);
    meshFromJSON(b, d.b);
    return [a, b];
}

const volume = (m: HalfEdgeMesh): number => computeMassProperties(m).volume!;

describe('a box side across the line two cones share (ABC 00068452)', () => {
    it('the difference is exact, valid, and A less what the two share', () => {
        const [a, b] = operands();
        const va = volume(a);
        const r = withOperandWeld([a, b], () => exactBoolean(a, b, 'difference'));
        if (r.kind !== 'exact') throw new Error(`refused at ${r.stage}: ${r.reason} — ${r.message}`);
        expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
        const [a2, b2] = operands();
        const shared = withOperandWeld([a2, b2], () => exactBoolean(a2, b2, 'intersection'));
        if (shared.kind !== 'exact') throw new Error(`the intersection refused at ${shared.stage}: ${shared.reason}`);
        expect(Math.abs(volume(r.mesh) - (va - volume(shared.mesh)))).toBeLessThan(1e-9 * va);
    }, 120_000);
});
