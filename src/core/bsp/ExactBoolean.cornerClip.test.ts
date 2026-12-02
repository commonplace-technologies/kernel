/**
 * A cutter's wall clipping the corner of a fillet (ABC 00074564, a push's
 * carve). The wall meets the fillet in 1.3e-4 of curve across the corner,
 * between a point on each of the fillet's two edges there. Every seed of
 * the surface × surface march converged toward the rest of that curve,
 * past the fillet's domain, and stalled on its edge, so the march found no
 * curve; the cutter was left with two imprint wires ending 1.3e-4 apart,
 * and the difference was refused `sew:reverse-unsupported` (B open).
 *
 * A seed that stalls is solved again with each coordinate held at the
 * bound it is pushed against, which lands it where the curve crosses that
 * edge; the march traces the corner's curve from there.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { meshFromJSON } from '../half-edge/HalfEdgeMeshIO';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { loadHostPatchImpl } from '../half-edge/HostPatchCore';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { loadFaceIntersectionSolver } from '../math/FaceIntersection';
import { loadFaceArea } from '../half-edge/FaceAreaCore';
import { withOperandWeld } from './BooleanScale';
import { exactBoolean } from './ExactBoolean';
import fixture from './ExactBoolean.cornerClip.fixture.json';

beforeAll(async () => {
    await Promise.all([loadDevelopedArcEvaluator(), loadHostPatchImpl(), loadCurveIntersectionSolver(), loadFaceIntersectionSolver(), loadFaceArea()]);
}, 120_000);

function load(json: unknown): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    meshFromJSON(m, json as never);
    return m;
}

describe('exact Boolean: a cutter wall clipping a fillet corner', () => {
    it('the difference is exact and valid', () => {
        const a = load(fixture.a);
        const b = load(fixture.b);
        const va = computeSignedVolume(a), vb = computeSignedVolume(b);
        const res = withOperandWeld([a, b], () => exactBoolean(a, b, 'difference'));
        if (res.kind !== 'exact') throw new Error(`refused at ${res.stage}: ${res.reason} — ${res.message}`);
        expect(validateMesh(res.mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(res.volume).toBeLessThan(va);
        expect(res.volume).toBeGreaterThan(va - vb);
    }, 120_000);
});
