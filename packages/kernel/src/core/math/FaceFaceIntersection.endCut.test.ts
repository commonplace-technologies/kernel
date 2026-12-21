/**
 * The clip of a face × face curve where a cut falls a rounding step from
 * the curve's end (`clipTracks`, FaceFaceIntersection.ts). ABC 00070328:
 * a sliver face of the plate crosses the cutter's wall over its last
 * 5.5e-5; the flat face's clip put its second cut at 1 − 1e-16, the
 * piece after it had no inside its samples agreed on, and the re-split
 * lost the short piece, so the wall's cut line stopped short of its edge
 * and the difference refused (`sew:reverse-unsupported`, a loose wire).
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from './linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { handFace } from './CurveSurfaceIntersection.testutil';
import { makeQuadRuledSurface } from '../half-edge/FaceSurface';
import { faceFaceCurvesNow } from './FaceFaceIntersection';

const v = (p: number[]) => new Vector3(p[0], p[1], p[2]);

describe('a face × face clip with a cut a rounding step from the end', () => {
    it('keeps the short piece before it', () => {
        const sliver = handFace(new HalfEdgeMesh(), [
            [-0.04198899906367, 0.04, -0.0435], [-0.044125, 0.04, -0.0435], [-0.046, 0.032, -0.0385], [-0.04386399906367, 0.032, -0.0385],
        ].map(v), () => ({ kind: 'planar' }));
        const wall = handFace(new HalfEdgeMesh(), [
            [-0.042, 0.04, -0.0465], [-0.042, -0.015, -0.0465], [-0.042, -0.015, -0.03340911202478439], [-0.042, 0.04, -0.03340911202478439],
        ].map(v), (ring) => makeQuadRuledSurface(ring));
        const res = faceFaceCurvesNow(sliver, wall);
        if (res.kind !== 'intersection') throw new Error(res.message);
        expect(res.curves).toHaveLength(1);
        const c = res.curves[0];
        const ends = [c.point(0), c.point(1)].sort((p, q) => p.y - q.y);
        expect(ends[1].distanceTo(new Vector3(-0.042, 0.04, -0.0435))).toBeLessThan(1e-9);
        expect(ends[0].distanceTo(ends[1])).toBeGreaterThan(5e-5);
    });
});
