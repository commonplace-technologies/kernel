/**
 * The imprint's clip reads each face's containment once for the pass that
 * solves every pair, not once per curve it clips: no face is cut before
 * every pair is solved. ABC 00061923's push carve clipped hundreds of
 * curves to each winding patch of a thread body, and each clip prepared
 * the patch's containment afresh, writing the patch's whole content key
 * (its loops' trims carry their surfaces by value) to check its rings.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { loadHostPatchImpl } from './HostPatchCore';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { loadFaceIntersectionSolver } from '../math/FaceIntersection';
import { imprintSolids } from './SolidImprint';
import { sphere } from './RevolvedSolids.testutil';
import { gridPatchImplOrNull } from './TrimmedPatchCore';

beforeAll(async () => {
    await Promise.all([loadDevelopedArcEvaluator(), loadHostPatchImpl(), loadCurveIntersectionSolver(), loadFaceIntersectionSolver()]);
});

describe('imprintSolids: a patch face\'s containment', () => {
    it('is prepared once per face for the pass, however many curves are clipped to it', () => {
        const A = new HalfEdgeMesh();
        addCuboidShell(A, { min: new Vector3(-0.45, -0.4, 0.1), max: new Vector3(0.55, 0.6, 2) });
        const B = sphere(1);
        const impl = gridPatchImplOrNull()!;
        const prepared = new Map<unknown, number>();
        const prepare = impl.prepareContains.bind(impl);
        Error.stackTraceLimit = 64;
        const spy = vi.spyOn(impl, 'prepareContains').mockImplementation((face) => {
            // The pair pass's reads; step 3 plans each cut on faces it may have changed (`Imprint.planContainment.test.ts`).
            if (!/\bplanCurve\b/.test(new Error().stack ?? '')) prepared.set(face, (prepared.get(face) ?? 0) + 1);
            return prepare(face);
        });
        try {
            const r = imprintSolids(A, B);
            expect('refused' in r && r.refused).toBeFalsy();
        } finally {
            spy.mockRestore();
        }
        expect(prepared.size).toBeGreaterThan(0);
        expect(Math.max(...prepared.values())).toBe(1);
    }, 60_000);
});
