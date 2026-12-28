/**
 * A difference whose cut ends a hair past one face's edge: the point the
 * curve is charted from at that end lies past the rail the face ends on,
 * projects onto that rail on the one surface, and onto the other surface
 * beside it, the two feet 1.4e-8 apart where a node is held to 2.4e-9.
 * The imprint failed the node check (validator rule 37) and the
 * difference was refused in one frame (fuzz hunt fb9ff3ce53, run 104,
 * seed 69095926, case 26). The feet are projected onto each other's
 * surface until they meet, where the curve reaches the edge.
 *
 * Fixture: the two operands as the hunt built them in that frame.
 */
import { beforeAll, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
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
    const d = JSON.parse(readFileSync(new URL('./ExactBoolean.cutEndPastEdge.fixture.json', import.meta.url), 'utf-8'));
    const a = new HalfEdgeMesh(), b = new HalfEdgeMesh();
    meshFromJSON(a, d.a);
    meshFromJSON(b, d.b);
    return [a, b];
}

const exactly = (op: 'difference' | 'intersection') => {
    const [a, b] = operands();
    const r = withOperandWeld([a, b], () => exactBoolean(a, b, op));
    if (r.kind !== 'exact') throw new Error(`refused at ${r.stage}: ${r.reason} — ${r.message}`);
    expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
    return computeMassProperties(r.mesh).volume!;
};

it('the difference is exact, and with the intersection makes up the first operand', () => {
    const whole = computeMassProperties(operands()[0]).volume!;
    const less = exactly('difference');
    const both = exactly('intersection');
    expect(Math.abs(less + both - whole) / whole).toBeLessThan(1e-6);
}, 120_000);
