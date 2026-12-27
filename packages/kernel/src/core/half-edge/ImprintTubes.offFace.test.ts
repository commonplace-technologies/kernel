/**
 * `offFaceOf`: the distance of a point from a trimmed-rail face's surface
 * (a push's round wall). `continueLooseEnds` asks it before it follows a cut
 * on past an edge of such a wall, and laid nothing where there was no answer
 * (ABC 00067529).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { handFace } from '../math/CurveSurfaceIntersection.testutil';
import { Vector3 } from '../math/linear';
import { railPairPoint, type RailPairValue } from '../math/RailPairSurface';
import { LINE_CURVE, type ArcCurve } from './EdgeCurve';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { loadHostPatchImpl } from './HostPatchCore';
import { offFaceOf } from './ImprintTubes';

beforeAll(async () => { await loadHostPatchImpl(); });

describe('offFaceOf', () => {
    it('measures from a trimmed-rail wall', () => {
        const arc = (z: number, from: number, sweep: number): ArcCurve => ({
            type: 'arc', center: new Vector3(0, 0, z), normal: new Vector3(0, 0, 1), refAxis: new Vector3(1, 0, 0), radius: 2, startAngle: from, sweepAngle: sweep,
        });
        const turn = Math.PI / 2, rails: RailPairValue = { railA: arc(0, 0, turn), railB: arc(1, 0, turn) };
        const mesh = new HalfEdgeMesh(), S = (u: number, v: number) => railPairPoint(rails, u, v);
        const wall = handFace(mesh, [S(0, 0), S(1, 0), S(1, 1), S(0, 1)], () => ({ kind: 'trimmed-rail', rails, sourceKind: 'ruled' }), {
            curves: [arc(0, 0, turn), LINE_CURVE, arc(1, turn, -turn), LINE_CURVE],
        });
        const off = offFaceOf(mesh, wall)!;
        const out = (r: number) => new Vector3(r * Math.SQRT1_2, r * Math.SQRT1_2, 0.5);
        expect(off(out(2))).toBeCloseTo(0, 9);
        expect(off(out(2.25))).toBeCloseTo(0.25, 9);
        expect(off(out(1.5))).toBeCloseTo(0.5, 9);
    });
});
