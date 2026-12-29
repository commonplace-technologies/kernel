/**
 * A difference where a pocket in the first solid has a lip resting along a
 * wall of the second: the pocket's round wall is tangent to that wall along
 * the lip, and its mouth meets the wall square. The two solids only touch
 * there, and a touch shares nothing (decided 2026-12-19), but the line was
 * left on the wall as a loose wire from the wall's edge to the pocket's end,
 * and the difference was refused (sew:reverse-unsupported; fuzz hunt
 * fb9ff3ce53, run 104, seed 1822365628, case 52). Both faces at the lip lie
 * wholly on one side of the flat wall, so the wire is taken out.
 *
 * Fixture: the two operands as the hunt built them.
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
    const d = JSON.parse(readFileSync(new URL('./ExactBoolean.lipOnWall.fixture.json', import.meta.url), 'utf-8'));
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
