/**
 * Whether the face × face solve certifies an
 * answer that misses a small closed loop (two resolutions of a coarse grid
 * agreeing on nothing). Probed on 28 Nov 2026 on the cases below,
 * it does not: the ruled trace hands a pair it finds nothing on to the
 * march, which finds the loop. These pin that.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from './linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import type { EdgeCurve } from '../half-edge/EdgeCurve';
import { LINE_CURVE } from '../half-edge/EdgeCurve';
import { buildMonogonSolid } from '../half-edge/DevelopedArcTrim.testutil';
import { loadHostPatchImpl } from '../half-edge/HostPatchCore';
import { handFace } from './CurveSurfaceIntersection.testutil';
import { faceFaceCurvesNow } from './FaceFaceIntersection';

beforeAll(async () => { await loadHostPatchImpl(); }, 60_000);

const cubic = (c: Vector3[]): EdgeCurve => ({ type: 'bezier-cubic', controls: c.map((p) => p.clone()) as [Vector3, Vector3, Vector3, Vector3] });
const rev = (c: Vector3[]) => c.slice().reverse();

/** A ruled face between two cubic rails, `a` along the outline and `b` back. */
function ruledFace(a: Vector3[], b: Vector3[]) {
    const mesh = new HalfEdgeMesh();
    return handFace(mesh, [a[0], a[3], b[3], b[0]], (ring) => ({ kind: 'ruled', railA: ring[0], railB: ring[2] }), {
        curves: [cubic(a), LINE_CURVE, cubic(rev(b)), LINE_CURVE],
    });
}

describe('face × face: a small closed loop near a tangency is found and certified', () => {
    it('a thin cylinder grazing a wide one, 1e-5 inside it', () => {
        const big = buildMonogonSolid({ center: new Vector3(0, 0, -5), axis: new Vector3(0, 0, 1), radius: 4, height: 10 }).wall;
        const r = 0.5, delta = 1e-5;
        const small = buildMonogonSolid({ center: new Vector3(4 + r - delta, -3, 0), axis: new Vector3(0, 1, 0), radius: r, height: 6 }).wall;
        const res = faceFaceCurvesNow(big, small);
        if (res.kind !== 'intersection') throw new Error(res.kind);
        expect(res.curves).toHaveLength(1);
        expect(res.curves[0].closed).toBe(true);
        expect(res.certified).toBe(true);
    });

    it('two cubic-railed ruled faces, a cap 2e-5 below the dome\'s top', () => {
        const dome = ruledFace(
            [new Vector3(0, 0, 0), new Vector3(0.33, 0, 1.333), new Vector3(0.67, 0, 1.333), new Vector3(1, 0, 0)],
            [new Vector3(0, 1, 0), new Vector3(0.2, 1, 1.333), new Vector3(0.6, 1, 1.333), new Vector3(1, 1, 0)],
        );
        // The dome's top reaches 0.98725 of the cap's height parameter (sampled); a cap at
        // 0.98724 crosses it in a loop about 1e-2 across, at 0.99 not at all.
        const cap = (h: number) => ruledFace(
            [new Vector3(-0.2, -0.2, h + 0.05), new Vector3(-0.2, 0.3, h), new Vector3(-0.2, 0.7, h), new Vector3(-0.2, 1.2, h + 0.05)],
            [new Vector3(1.2, -0.2, h + 0.04), new Vector3(1.2, 0.3, h + 0.01), new Vector3(1.2, 0.7, h - 0.01), new Vector3(1.2, 1.2, h + 0.06)],
        );
        const near = faceFaceCurvesNow(dome, cap(0.98724));
        if (near.kind !== 'intersection') throw new Error(near.kind);
        expect(near.curves).toHaveLength(1);
        expect(near.curves[0].closed).toBe(true);
        expect(near.certified).toBe(true);
        const clear = faceFaceCurvesNow(dome, cap(0.99));
        if (clear.kind !== 'intersection') throw new Error(clear.kind);
        expect(clear.curves).toHaveLength(0);
    });
});
