/**
 * An arc wedge whose curved wall grazes a box's top edge (verb soak: a box
 * and a wedge revolved 135 degrees, the wedge's wall within a nanometer of
 * the box's edge). Along the edge the two surfaces stay within the band
 * for a while, so each operand ends the cut along that edge where its own
 * solve left the band: the two ends came out a little more than one band
 * apart, the seams went unpartnered, and the BSP engine answered. Seams
 * left lonely are now paired with their ends within two bands
 * (`SeamPairing.pairAcrossTwoBands`).
 *
 * The fixture is the exact Boolean as the soak asked it, by `meshToJSON`:
 * `op` (intersection), A and B.
 */
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { meshFromJSON } from '../half-edge/HalfEdgeMeshIO';
import { validateMesh } from '../half-edge/MeshValidator';
import { computeMassProperties } from '../half-edge/MassProperties';
import { loadKernel } from '../kernelLoad';
import { exactBoolean, type ExactBooleanOp } from './ExactBoolean';
import { withOperandWeld } from './BooleanScale';

beforeAll(async () => {
    await loadKernel();
}, 120_000);

function operands(): [HalfEdgeMesh, HalfEdgeMesh] {
    const d = JSON.parse(readFileSync(new URL('./ExactBoolean.grazingWedge.fixture.json', import.meta.url), 'utf-8'));
    const a = new HalfEdgeMesh(), b = new HalfEdgeMesh();
    meshFromJSON(a, d.a);
    meshFromJSON(b, d.b);
    return [a, b];
}

function run(op: ExactBooleanOp) {
    const [a, b] = operands();
    const va = computeMassProperties(a).volume!, vb = computeMassProperties(b).volume!;
    return { va, vb, r: withOperandWeld([a, b], () => exactBoolean(a, b, op)) };
}

describe('an arc wedge grazing a box edge', () => {
    it('the intersection is empty, not refused at the imprint', () => {
        const { r } = run('intersection');
        expect(r.kind === 'refused' ? `${r.stage}:${r.reason}` : r.kind).toBe('select:empty-result');
    });

    it('the union keeps both, touching along the edge', () => {
        const { va, vb, r } = run('union');
        expect(r.kind).toBe('exact');
        if (r.kind !== 'exact') return;
        expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(computeMassProperties(r.mesh).volume).toBeCloseTo(va + vb, 6);
    });

    it('the difference leaves the box as it was', () => {
        const { va, r } = run('difference');
        expect(r.kind).toBe('exact');
        if (r.kind !== 'exact') return;
        expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(computeMassProperties(r.mesh).volume).toBeCloseTo(va, 6);
    });
});
