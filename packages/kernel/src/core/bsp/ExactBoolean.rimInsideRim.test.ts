/**
 * An intersection of an oblique cone and a right cylinder whose cap lies
 * in the plane of the cone's top, the top's rim touching the cap's rim
 * from inside. The cut where the cylinder's wall meets the cone leaves the
 * touch point along the top rim, a hair off the top's plane; sorted into
 * the top's sector there, it was left a wire, and the cone's side was read
 * as one face round a handle (imprint:invalid; fuzz hunt fb9ff3ce53, run
 * 104, seed 1946514080, case 51). A cut whose points leave a flat face's
 * plane is not placed in that face's sector. At the operands' weld the
 * touch was then solved as four corners of the cylinder within 1.8e-5,
 * joined by pieces of the rims and the cut running along each other, and
 * one of those pieces was left out of the seams (classify:
 * seams-do-not-divide): those corners are one. The side the intersection
 * keeps has a corner of zero angle at the touch point.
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
    const d = JSON.parse(readFileSync(new URL('./ExactBoolean.rimInsideRim.fixture.json', import.meta.url), 'utf-8'));
    const a = new HalfEdgeMesh(), b = new HalfEdgeMesh();
    meshFromJSON(a, d.a);
    meshFromJSON(b, d.b);
    return [a, b];
}

const exactly = (swap: boolean) => {
    const [a, b] = operands();
    const [x, y] = swap ? [b, a] : [a, b];
    const r = withOperandWeld([x, y], () => exactBoolean(x, y, 'intersection'));
    if (r.kind !== 'exact') throw new Error(`swap ${swap} refused at ${r.stage}: ${r.reason} — ${r.message}`);
    expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
    return computeMassProperties(r.mesh).volume!;
};

it('the intersection is exact and valid, and the same with the operands swapped', () => {
    const v = exactly(false);
    expect(v).toBeCloseTo(0.5591534, 6);
    expect(Math.abs(exactly(true) - v) / v).toBeLessThan(1e-6);
}, 120_000);
