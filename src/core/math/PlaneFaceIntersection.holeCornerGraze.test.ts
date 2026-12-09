/**
 * Whether a section with sampled cuts misses a short
 * piece where the plane passes a hair inside a corner of the face's
 * region. Probed on 28 Nov 2026 on a curved ruled face with a
 * triangular hole: the rail-pair section cuts at the hole's edges exactly,
 * so the corner is cut down to 1e-7 inside it. This pins that.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from './linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import type { EdgeCurve } from '../half-edge/EdgeCurve';
import { LINE_CURVE } from '../half-edge/EdgeCurve';
import { loadHostPatchImpl } from '../half-edge/HostPatchCore';
import { handFace } from './CurveSurfaceIntersection.testutil';
import { intersectPlaneFace } from './PlaneFaceIntersection';

beforeAll(async () => { await loadHostPatchImpl(); }, 60_000);

const bz = (C: Vector3[], t: number) => {
    const m = 1 - t;
    return new Vector3().addScaledVector(C[0], m * m * m).addScaledVector(C[1], 3 * m * m * t)
        .addScaledVector(C[2], 3 * m * t * t).addScaledVector(C[3], t * t * t);
};
const a = [new Vector3(0, 0, 0), new Vector3(0.33, 0, 1.333), new Vector3(0.67, 0, 1.333), new Vector3(1, 0, 0)];
const b = [new Vector3(0, 1, 0), new Vector3(0.2, 1, 1.333), new Vector3(0.6, 1, 1.333), new Vector3(1, 1, 0)];
const S = (u: number, v: number) => bz(a, u).multiplyScalar(1 - v).addScaledVector(bz(b, u), v);

describe('plane × face: a plane a hair inside a hole\'s corner cuts the section there', () => {
    const hole = [S(0.4, 0.4), S(0.6, 0.35), S(0.55, 0.6)];
    const face = handFace(new HalfEdgeMesh(), [a[0], a[3], b[3], b[0]], (ring) => ({ kind: 'ruled', railA: ring[0], railB: ring[2] }), {
        curves: [{ type: 'bezier-cubic', controls: a.map((p) => p.clone()) as never } as EdgeCurve, LINE_CURVE,
            { type: 'bezier-cubic', controls: b.slice().reverse().map((p) => p.clone()) as never } as EdgeCurve, LINE_CURVE],
        holes: [hole],
    });
    // hole[1] is the corner of the hole farthest along both normals.
    const corner = hole[1];
    for (const n of [new Vector3(1, 0, 0), new Vector3(1, -0.3, 0).normalize()]) {
        for (const eps of [1e-3, 1e-5, 1e-7]) {
            it(`normal ${n.toArray().map((x) => x.toFixed(2)).join(', ')}: ${eps} inside the corner, two pieces; ${eps} outside, one`, () => {
                const inside = intersectPlaneFace({ point: corner.clone().addScaledVector(n, -eps), normal: n }, face);
                const outside = intersectPlaneFace({ point: corner.clone().addScaledVector(n, eps), normal: n }, face);
                if (inside.kind !== 'intersection' || outside.kind !== 'intersection') throw new Error('refused');
                expect(inside.curves).toHaveLength(2);
                expect(outside.curves).toHaveLength(1);
                expect(inside.certified && outside.certified).toBe(true);
            });
        }
    }
});
