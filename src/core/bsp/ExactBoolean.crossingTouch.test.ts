/**
 * A tube that grazes the inner wall of a half ring and crosses it on both
 * sides of the point it touches (a Bake union the verb fuzzer found).
 * The seams of the cut cross at that point: B's imprint holds one
 * vertex there and A's two, one on each pair of opposite pieces, and each
 * kept piece of the tube runs between both of A's. A face of the result
 * would touch itself there. The union was refused `numerical-failure`
 * (the exact engine's `sew:seam-sense`, then the BSP engine's soup did not
 * close). The exact engine refuses it `seams-cross`, which is not a
 * verdict (the imprint may have split one vertex in two): the BSP engine
 * is still asked, and where it fails too, the Boolean is the stated
 * refusal for a result touching itself.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { meshFromJSON } from '../half-edge/HalfEdgeMeshIO';
import { loadKernel } from '../kernelLoad';
import { exactBoolean } from './ExactBoolean';
import { withOperandWeld } from './BooleanScale';
import { meshUnion } from './MeshBoolean';
import { PINCHED_RESULT_DETAIL } from './ExactBooleanPolicy';

beforeAll(async () => {
    await loadKernel();
}, 120_000);

function operands(): [HalfEdgeMesh, HalfEdgeMesh] {
    const d = JSON.parse(readFileSync(new URL('./ExactBoolean.crossingTouch.fixture.json', import.meta.url), 'utf-8'));
    const a = new HalfEdgeMesh(), b = new HalfEdgeMesh();
    meshFromJSON(a, d.a);
    meshFromJSON(b, d.b);
    return [a, b];
}

describe('seams that cross where the solids touch', () => {
    it('the exact engine refuses the union: the seams cross', () => {
        const [a, b] = operands();
        const r = withOperandWeld([a, b], () => exactBoolean(a, b, 'union'));
        expect(r.kind === 'refused' && `${r.stage}:${r.reason}`).toBe('sew:seams-cross');
    }, 60_000);

    it('the union is the stated refusal, not a numerical failure', () => {
        const [a, b] = operands();
        const r = meshUnion(a, b, { exactFirst: true });
        expect(r.ok ? 'ok' : `${r.reason}: ${r.detail}`).toBe(`non-manifold-result: ${PINCHED_RESULT_DETAIL}`);
    }, 60_000);
});
