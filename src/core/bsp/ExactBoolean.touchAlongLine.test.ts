/**
 * The exact Boolean of a cylinder inside another on a parallel axis,
 * touching its wall along a line, the two seams on that line, and
 * standing out through its top (OCCT `bfuse_complex` J1).
 *
 * - The small wall meets the large cylinder's top in a circle touching
 *   the top's rim from inside. Its two halves leave the touching point
 *   along the rim's own line; the vertex sort now tells them apart by
 *   how they bend (`HalfEdgeMesh.outgoingEdgeDirection`: an arc's
 *   direction is turned toward its center by a step's turn, and a whole
 *   circle's two halves leave by their sense), and the circle bounds a
 *   face of its own (a petal, not a stretch across the top).
 * - The small wall's seam runs along the large wall's, which is longer;
 *   the longer is split at the shorter's ends so the shared piece is a
 *   seam of both (`SolidImprint.splitAlongSeams`).
 *
 * Union and intersection only: the difference is non-manifold along the
 * line (ADR-034).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { validateMesh } from '../half-edge/MeshValidator';
import { buildMonogonSolid } from '../half-edge/DevelopedArcTrim.testutil';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { loadHostPatchImpl } from '../half-edge/HostPatchCore';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { loadFaceIntersectionSolver } from '../math/FaceIntersection';
import { exactBoolean } from './ExactBoolean';
import { withOperandWeld } from './BooleanScale';
import { computeMassProperties } from '../half-edge/MassProperties';
import { loadFaceArea } from '../half-edge/FaceAreaCore';

beforeAll(async () => {
    await Promise.all([loadDevelopedArcEvaluator(), loadCurveIntersectionSolver(), loadFaceIntersectionSolver(), loadHostPatchImpl(), loadFaceArea()]);
}, 120_000);

const T = 120_000;

describe('exact Boolean: a cylinder inside another, touching it along a line', () => {
    // Large: r 1 about z, z ∈ [0, 2]. Small: r 0.5 about x = 0.5, z ∈
    // [1, 3]; both seams on the line x = 1, y = 0. The overlap is the
    // small one's lower half, π/4.
    const big = 2 * Math.PI, small = Math.PI / 2, common = Math.PI / 4;
    const cases = [
        ['union', big + small - common],
        ['intersection', common],
    ] as const;
    for (const [op, want] of cases) {
        it(op, () => {
            const a = buildMonogonSolid({ center: new Vector3(0, 0, 0), radius: 1, height: 2, seamAxis: new Vector3(1, 0, 0) }).mesh;
            const b = buildMonogonSolid({ center: new Vector3(0.5, 0, 1), radius: 0.5, height: 2, seamAxis: new Vector3(1, 0, 0) }).mesh;
            const res = withOperandWeld([a, b], () => exactBoolean(a, b, op));
            if (res.kind !== 'exact') throw new Error(`refused at ${res.stage}: ${res.reason} — ${res.message}`);
            expect(validateMesh(res.mesh, '+1', { expectClosed: true })).toEqual([]);
            const volume = computeMassProperties(res.mesh).volume;
            if (volume === null) throw new Error('the result has no volume');
            expect(Math.abs(volume - want) / want).toBeLessThan(1e-6);
        }, T);
    }

    it('the difference, two faces either side of the line it touches along, is refused', () => {
        // The large wall and the groove the small one leaves meet along
        // the line: an edge with four faces (ADR-034).
        const a = buildMonogonSolid({ center: new Vector3(0, 0, 0), radius: 1, height: 2, seamAxis: new Vector3(1, 0, 0) }).mesh;
        const b = buildMonogonSolid({ center: new Vector3(0.5, 0, 1), radius: 0.5, height: 2, seamAxis: new Vector3(1, 0, 0) }).mesh;
        expect(withOperandWeld([a, b], () => exactBoolean(a, b, 'difference')).kind).toBe('refused');
    }, T);
});
