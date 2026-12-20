/**
 * A cut ending on a wire an earlier cut left in the face (DeepCAD
 * 0031-00316496, the union of a push: a tube round a post whose top holds
 * a block). The tube's flat top is cut first by a side of the block, which
 * ends inside the top and stays a wire, then by the post's rim, which ends
 * on that wire. The rim's end was read as free and given a vertex of its
 * own beside the wire, so the rim never closed a piece of the top: the
 * band where the post's top and the tube's top lie on each other was kept
 * twice (`sew:unbalanced-seam`), and the BSP engine answered.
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
    const d = JSON.parse(readFileSync(new URL('./ExactBoolean.cutEndsOnWire.fixture.json', import.meta.url), 'utf-8'));
    const a = new HalfEdgeMesh(), b = new HalfEdgeMesh();
    meshFromJSON(a, d.a);
    meshFromJSON(b, d.b);
    return [a, b];
}

describe('a cut ending on a wire an earlier cut left (DeepCAD 0031-00316496)', () => {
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
        expect(Math.abs(computeMassProperties(r.mesh).volume! - (va + vb - vs))).toBeLessThan(1e-12);
        expect(computeMassProperties(r.mesh).shells.length).toBe(1);
    }, 120_000);
});
