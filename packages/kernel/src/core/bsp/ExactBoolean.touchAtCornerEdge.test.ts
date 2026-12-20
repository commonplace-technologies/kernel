/**
 * A box whose side touches a 270° cylinder wedge along the wedge's corner
 * edge, where its round wall meets its flat wall (the verb fuzzer, seed 3:
 * a box in its own Context and the wedge, Bake Union). The round wall is
 * tangent to the box's side there, so the solids touch along a line and
 * the union is the two solids, as the BSP engine leaves it.
 *
 * The sew merged the box's vertex at the top of that line into the
 * wedge's, though no kept piece crosses the seam there: one shell pinched
 * at a vertex, which the heal then took from the box's top edge, and the
 * exact engine refused (`validate:invalid`). With the box turned a hair
 * (1e-7 rad), the box reaches 1e-7 into the wedge along a strip 4.5e-4
 * wide, within the weld; the BSP fallback's soup could not close there,
 * and the union was refused `numerical-failure`. Only a joined seam's ends
 * are merged now; the solids keep their own vertices where they only
 * touch, two shells.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { meshFromJSON } from '../half-edge/HalfEdgeMeshIO';
import { computeEulerPoincareCounts, computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { loadHostPatchImpl } from '../half-edge/HostPatchCore';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { loadFaceIntersectionSolver } from '../math/FaceIntersection';
import { loadFaceArea } from '../half-edge/FaceAreaCore';
import { withOperandWeld } from './BooleanScale';
import { exactBoolean } from './ExactBoolean';
import fixture from './ExactBoolean.touchAtCornerEdge.fixture.json';

beforeAll(async () => {
    await Promise.all([loadDevelopedArcEvaluator(), loadHostPatchImpl(), loadCurveIntersectionSolver(), loadFaceIntersectionSolver(), loadFaceArea()]);
}, 120_000);

function load(json: unknown): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    meshFromJSON(m, json as never);
    return m;
}

describe('exact Boolean: a box touching a wedge along its corner edge', () => {
    for (const name of ['tangent', 'tilted'] as const) {
        it(`${name}: the union is the two solids`, () => {
            const a = load(fixture[name].a);
            const b = load(fixture[name].b);
            const va = computeSignedVolume(a), vb = computeSignedVolume(b);
            const res = withOperandWeld([a, b], () => exactBoolean(a, b, 'union'));
            if (res.kind !== 'exact') throw new Error(`refused at ${res.stage}: ${res.reason} — ${res.message}`);
            expect(validateMesh(res.mesh, '+1', { expectClosed: true })).toEqual([]);
            expect(computeEulerPoincareCounts(res.mesh).C).toBe(2);
            expect(Math.abs(res.volume - (va + vb)) / (va + vb)).toBeLessThan(1e-6);
        }, 120_000);
    }
});
