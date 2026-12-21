/**
 * A curve ending a hair past a closed band's seam (verb soak: the union
 * of a 135-degree wedge of a cylinder standing on z and a whole cylinder
 * lying along y, radius 1.25, whose seam line runs along its top). The
 * wedge's end side stands 1e-6 to one side of that seam line, so the
 * curve where the two walls meet crosses the seam a millionth of a turn
 * before it ends. The chart read its end as on the seam and moved it
 * there, 1e-6 off the lying cylinder, and validator rule 37 refused the
 * imprint (`imprint:invalid`); the BSP engine answered.
 *
 * The fixture is the exact Boolean as the soak asked it, by `meshToJSON`:
 * `op`, A and B.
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
    const d = JSON.parse(readFileSync(new URL('./ExactBoolean.endPastSeam.fixture.json', import.meta.url), 'utf-8'));
    const a = new HalfEdgeMesh(), b = new HalfEdgeMesh();
    meshFromJSON(a, d.a);
    meshFromJSON(b, d.b);
    return [a, b];
}

describe('a curve ending a hair past a closed band\'s seam', () => {
    it('the union is exact: the two less what they share', () => {
        const [a, b] = operands();
        const va = computeMassProperties(a).volume!, vb = computeMassProperties(b).volume!;
        const r = withOperandWeld([a, b], () => exactBoolean(a, b, 'union'));
        if (r.kind !== 'exact') throw new Error(`refused at ${r.stage}: ${r.reason} — ${r.message}`);
        expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
        const [a2, b2] = operands();
        const shared = withOperandWeld([a2, b2], () => exactBoolean(a2, b2, 'intersection'));
        if (shared.kind !== 'exact') throw new Error(`the intersection refused at ${shared.stage}: ${shared.reason}`);
        const vs = computeMassProperties(shared.mesh).volume!;
        expect(Math.abs(computeMassProperties(r.mesh).volume! - (va + vb - vs))).toBeLessThan(1e-9);
    }, 120_000);
});
