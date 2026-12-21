/**
 * The imprint plans every face before it changes any, so a face's
 * containment is read once for its plan, not once per point of each curve
 * it places. ABC 00061923's push carve planned hundreds of curves on each
 * winding patch of a thread body, and each point's test rewrote the
 * patch's whole ring key (its loops' trims carry their surfaces by value)
 * to find its rings kept.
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

describe('imprint: a patch face\'s plan', () => {
    it('reads the face\'s containment prepared, not point by point', () => {
        const A = new HalfEdgeMesh();
        addCuboidShell(A, { min: new Vector3(-0.45, -0.4, 0.1), max: new Vector3(0.55, 0.6, 2) });
        const B = sphere(1);
        const impl = gridPatchImplOrNull()!;
        const contains = impl.contains.bind(impl);
        let single = 0;
        Error.stackTraceLimit = 64;
        const spy = vi.spyOn(impl, 'contains').mockImplementation((face, p) => {
            // A point at a time from a plan (the cut pieces after it are new faces, read as such).
            if (/\bplanCurve\b/.test(new Error().stack ?? '')) single++;
            return contains(face, p);
        });
        try {
            const r = imprintSolids(A, B);
            expect('refused' in r && r.refused).toBeFalsy();
        } finally {
            spy.mockRestore();
        }
        expect(single).toBe(0);
    }, 60_000);
});
