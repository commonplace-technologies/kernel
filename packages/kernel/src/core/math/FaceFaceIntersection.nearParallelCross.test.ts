/**
 * Two ruled sails whose rulings are far apart over most of the pair but
 * nearly parallel where the faces cross (under 1° near the z axis). The
 * pair's largest ruling angle is large, so the near-parallel fallback did
 * not fire, ADR-106's trace found no branch, and the pair reported no
 * curve: Imprint then said "The two faces do not cross".
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from './linear';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import type { BezierCurve } from '../half-edge/EdgeCurve';
import { LINE_CURVE } from '../half-edge/EdgeCurve';
import { loadHostPatchImpl } from '../half-edge/HostPatchCore';
import { railPairPoint, type RailPairValue } from './RailPairSurface';
import { FRAMES, handFace } from './CurveSurfaceIntersection.testutil';
import { faceFaceCurvesNow } from './FaceFaceIntersection';

beforeAll(async () => { await loadHostPatchImpl(); });

const PLAN: Array<[number, number]> = [[-4, 1.2], [-1, -3], [1, 3], [4, -0.8]];

function bez(pts: Vector3[]): BezierCurve {
    return { type: 'bezier-cubic', controls: [pts[0], pts[1], pts[2], pts[3]] };
}

/** A sail from the rail at z = −2 to the rail scaled `k` at z = 2, plan points mapped by `plan`. */
function sail(map: (p: Vector3) => Vector3, plan: (x: number, y: number) => [number, number], k: number, shift: number): Face {
    const lo = PLAN.map(([x, y]) => { const [a, b] = plan(x, y); return map(new Vector3(a + shift, b, -2)); });
    const hi = PLAN.map(([x, y]) => { const [a, b] = plan(x, y); return map(new Vector3(a * k + shift, b * k, 2)); });
    const rails: RailPairValue = { railA: bez(lo), railB: bez(hi) };
    const S = (u: number, v: number) => railPairPoint(rails, u, v);
    return handFace(
        new HalfEdgeMesh(), [S(0, 0), S(1, 0), S(1, 1), S(0, 1)],
        () => ({ kind: 'trimmed-rail', rails, sourceKind: 'ruled' }),
        { curves: [bez(lo), LINE_CURVE, bez([...hi].reverse()), LINE_CURVE] },
    );
}

describe('ruled sails crossing where their rulings are nearly parallel', () => {
    for (const f of FRAMES) {
        for (const shift of [0, 2]) {
            it(`sail B shifted ${shift} along x crosses sail A (${f.name})`, () => {
                const map = (p: Vector3) => f.map(p);
                const a = sail(map, (x, y) => [x, y], 0.7, 0);
                const b = sail(map, (x, y) => [-y, x], 0.8, shift);
                const res = faceFaceCurvesNow(a, b);
                if (res.kind !== 'intersection') throw new Error(res.kind);
                expect(res.curves.length).toBeGreaterThan(0);
            });
        }
    }
});
