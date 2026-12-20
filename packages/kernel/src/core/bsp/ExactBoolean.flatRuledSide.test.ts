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
 * The cut then reaches its true result: three pieces of the box, touching
 * one another at the points where the circle touches the floor's edges.
 * Since 2026-12-09 they are kept as three solids, each with its own vertex
 * at each touching point (ADR-034 property 4: a point touch is kept, never
 * shared). The volume, 0.26478, matches a midpoint-rule integration of the
 * sheared box less the oblique cylinder over a 400 × 400 × 400 grid.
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
import { computeEulerPoincareCounts, validateMesh } from '../half-edge/MeshValidator';
import { pinchedVertices } from '../half-edge/PinchedVertices';
import { computeMassProperties } from '../half-edge/MassProperties';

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

    it('the exact engine keeps the three pieces, each with its own vertex at the touching points', () => {
        const [a, b] = operands();
        const r = withOperandWeld([a, b], () => exactBoolean(a, b, 'difference'));
        if (r.kind !== 'exact') throw new Error(`refused at ${r.stage}: ${r.reason} — ${r.message}`);
        expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(pinchedVertices(r.mesh)).toEqual([]);
        expect(computeEulerPoincareCounts(r.mesh).C).toBe(3);
        expect(computeMassProperties(r.mesh).volume!).toBeCloseTo(0.26478, 4);
    }, 60_000);

    it('the difference succeeds on the exact engine', () => {
        const [a, b] = operands();
        const r = meshDifference(a, b, { exactFirst: true });
        expect(r.ok ? r.engine?.used : r.reason).toBe('exact');
    }, 60_000);
});
