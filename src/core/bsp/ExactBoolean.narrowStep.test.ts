/**
 * A torus with a quarter of its tube pushed in 2.5e-6, united with a
 * second torus that crosses the step the push left (the verb fuzzer's
 * revolve-push soak, seed 14). The step's faces are 2.5e-6 wide, under
 * the imprint's tolerance (1e-4 here), so the other torus crosses them
 * uncut: the step joins the pieces of the pushed torus inside the other
 * to those outside, every piece read as outside, and the sew found a seam
 * kept on one side only (`sew:unbalanced-seam`). The BSP engine did not
 * close either, so the union was a numerical failure, asking the user to
 * move a solid slightly. The classification now finds the pieces beside
 * a seam on two sides (`classify:seams-do-not-divide`), and where the
 * BSP engine fails too, the union is the stated refusal for a face
 * narrower than the kernel can cut at this size.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { meshFromJSON } from '../half-edge/HalfEdgeMeshIO';
import { loadKernel } from '../kernelLoad';
import { exactBoolean } from './ExactBoolean';
import { withOperandWeld } from './BooleanScale';
import { meshDifference, meshIntersection, meshUnion } from './MeshBoolean';
import { NARROW_FACE_DETAIL } from './ExactBooleanPolicy';

beforeAll(async () => {
    await loadKernel();
}, 120_000);

function operands(): [HalfEdgeMesh, HalfEdgeMesh] {
    const d = JSON.parse(readFileSync(new URL('./ExactBoolean.narrowStep.fixture.json', import.meta.url), 'utf-8'));
    const a = new HalfEdgeMesh(), b = new HalfEdgeMesh();
    meshFromJSON(a, d.a);
    meshFromJSON(b, d.b);
    return [a, b];
}

describe('a torus crossing a 2.5e-6 step pushed into another', () => {
    for (const op of ['union', 'difference', 'intersection'] as const) {
        it(`the exact engine refuses the ${op}: the seams do not divide the pushed torus`, () => {
            const [a, b] = operands();
            const r = withOperandWeld([a, b], () => exactBoolean(a, b, op));
            expect(r.kind === 'refused' && `${r.stage}:${r.reason}`).toBe('classify:seams-do-not-divide');
        }, 60_000);
    }

    for (const [name, run] of [['union', meshUnion], ['difference', meshDifference], ['intersection', meshIntersection]] as const) {
        it(`the ${name} is the stated refusal, not a numerical failure`, () => {
            const [a, b] = operands();
            const r = run(a, b, { exactFirst: true });
            expect(r.ok ? 'ok' : `${r.reason}: ${r.detail}`).toBe(`unsupported-input: ${NARROW_FACE_DETAIL}`);
        }, 120_000);
    }
});
