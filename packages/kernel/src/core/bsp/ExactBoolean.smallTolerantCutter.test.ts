/**
 * A cutter a push makes from a face of an imported part carries the
 * tolerances of the part's own edges. Rule 35's cap is a fraction of a
 * mesh's size, so a tolerance the part allows was over the cap of its
 * smaller cutter, and the Boolean refused the cutter as not closed
 * (ABC 0007 00070634 push#0.0-). Operands are held to the cap of the
 * larger of the two; the result, to its own.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { loadToleranceRule } from '../half-edge/EntityTolerance';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { loadFaceIntersectionSolver } from '../math/FaceIntersection';
import { exactBoolean } from './ExactBoolean';
import { withOperandWeld } from './BooleanScale';

beforeAll(async () => {
    await Promise.all([loadDevelopedArcEvaluator(), loadCurveIntersectionSolver(), loadFaceIntersectionSolver(), loadToleranceRule()]);
}, 120_000);

const TOL = 1e-4;

/** A 2 × 2 × 1 block, and a 0.1 cube standing through its top, its edges tolerant to `TOL`: over the cube's cap (5.2e-5), under the block's (9e-4). */
function operands(): [HalfEdgeMesh, HalfEdgeMesh] {
    const a = new HalfEdgeMesh();
    addCuboidShell(a, { min: new Vector3(0, 0, 0), max: new Vector3(2, 2, 1) });
    const b = new HalfEdgeMesh();
    addCuboidShell(b, { min: new Vector3(1, 1, 0.95), max: new Vector3(1.1, 1.1, 1.05) });
    for (const h of b.halfEdges.values()) h.tol = TOL;
    return [a, b];
}

describe('exact Boolean: a cutter whose tolerance its own size would not allow', () => {
    it('the cube alone is over its cap', () => {
        expect(validateMesh(operands()[1], '+1', { expectClosed: true }).join('\n')).toMatch(/over the cap/);
    });

    for (const [op, want] of [['difference', 4 - 0.0005], ['union', 4 + 0.0005]] as const) {
        it(`${op}: held to the block's cap`, () => {
            const [a, b] = operands();
            const r = withOperandWeld([a, b], () => exactBoolean(a, b, op));
            if (r.kind !== 'exact') throw new Error(`refused at ${r.stage}: ${r.reason}: ${r.message}`);
            expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
            expect(computeSignedVolume(r.mesh)).toBeCloseTo(want, 9);
            expect([...b.halfEdges.values()].every((h) => h.tol === TOL)).toBe(true);
        });
    }

    it('a result too small for the tolerance is not returned', () => {
        const [a, b] = operands();
        const r = withOperandWeld([a, b], () => exactBoolean(a, b, 'intersection'));
        if (r.kind === 'exact') expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
    });
});
