/**
 * A sheared box whose sides are ruled faces between straight rails, flat
 * but for a corner a few ulps off the plane, less a cylinder standing on
 * its floor (a Bake subtract the verb fuzzer found). The floor's circle
 * touches three of the box's floor edges.
 *
 * A ray against such a side found one coordinate of `D̂ × W` zero but for
 * rounding, and its root search did not settle, so the ray was not
 * certified. Every ray out of the box crossed that side, so no point in
 * it could be classified, the cylinder's floor (which lies on the box's)
 * could not be told which way it faced, and the Boolean was refused
 * `numerical-failure`. A coordinate clear of zero over the whole surface
 * now settles it: no ruling runs along the ray.
 *
 * The cut then reaches its true verdict: the box's floor would be left
 * touching itself at the points where the circle touches its edges.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { meshFromJSON } from '../half-edge/HalfEdgeMeshIO';
import { faceModel, intersectCurveFace } from '../math/CurveSurfaceIntersection';
import { loadKernel } from '../kernelLoad';
import { exactBoolean } from './ExactBoolean';
import { withOperandWeld } from './BooleanScale';
import { meshDifference } from './MeshBoolean';
import { PINCHED_RESULT_DETAIL } from './ExactBooleanPolicy';

beforeAll(async () => {
    await loadKernel();
}, 120_000);

function operands(): [HalfEdgeMesh, HalfEdgeMesh] {
    const d = JSON.parse(readFileSync(new URL('./ExactBoolean.flatRuledSide.fixture.json', import.meta.url), 'utf-8'));
    const a = new HalfEdgeMesh(), b = new HalfEdgeMesh();
    meshFromJSON(a, d.a);
    meshFromJSON(b, d.b);
    return [a, b];
}

describe('a flat ruled side a few ulps off its plane', () => {
    it('a ray across the side is certified', () => {
        const [a] = operands();
        const side = a.faces.get('4v6vmlry_2v')!;
        const ray = { type: 'ray' as const, origin: new Vector3(0.5, 0.78, 0.1), direction: new Vector3(1, 0.3, 0.2).normalize() };
        const model = faceModel(side, { faces: a.faces });
        if (typeof model === 'string') throw new Error(model);
        const r = intersectCurveFace(ray, side, { faces: a.faces }, model, new Map());
        expect(r.kind === 'intersection' && r.certified).toBe(true);
    });

    it('the exact engine reaches the verdict: the floor would touch itself', () => {
        const [a, b] = operands();
        const r = withOperandWeld([a, b], () => exactBoolean(a, b, 'difference'));
        expect(r.kind === 'refused' && `${r.stage}:${r.reason}`).toBe('validate:pinched');
    }, 60_000);

    it('the difference is the stated refusal, not a numerical failure', () => {
        const [a, b] = operands();
        const r = meshDifference(a, b, { exactFirst: true });
        expect(r.ok ? 'ok' : `${r.reason}: ${r.detail}`).toBe(`non-manifold-result: ${PINCHED_RESULT_DETAIL}`);
    }, 60_000);
});
