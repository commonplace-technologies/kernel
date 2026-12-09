/**
 * The tangent developable's unroll is accurate, and
 * its `maxDistortion` measures what it got wrong.
 *
 * A plane directrix spans a plane surface, which develops onto itself: the
 * pattern must be congruent to the surface. The 16-step forward walk this
 * replaced was 5 % out on the case below while reporting a distortion of
 * 2e-16 (it measured only the edges its construction made exact).
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from './linear';
import { unfoldTangentDevelopable } from './TangentDevelopableUnfold';
import { pointOnTangentDevelopable, type TangentDevelopableSurface } from './TangentDevelopableMath';

const plane: TangentDevelopableSurface = {
    type: 'tangent-developable',
    directrix: { type: 'bezier-cubic', controls: [new Vector3(0, 0, 0), new Vector3(1, 1, 0), new Vector3(2, 1, 0), new Vector3(3, 0, 0)] },
    sRange: [0.2, 1],
};

/** Largest relative difference between surface and pattern distances over every pair of grid points. */
function worstPairError(surface: TangentDevelopableSurface, N: number, S: number): number {
    const r = unfoldTangentDevelopable(surface, N, S);
    const [s0, s1] = surface.sRange;
    const pts3 = [], pts2 = r.uv;
    for (let i = 0; i <= N; i++) for (let j = 0; j <= S; j++) pts3.push(pointOnTangentDevelopable(surface, i / N, s0 + ((s1 - s0) * j) / S));
    let worst = 0;
    for (let a = 0; a < pts3.length; a++) {
        for (let b = a + 1; b < pts3.length; b++) {
            const d3 = pts3[a].distanceTo(pts3[b]);
            if (d3 > 0) worst = Math.max(worst, Math.abs(pts2[a].distanceTo(pts2[b]) - d3) / d3);
        }
    }
    return worst;
}

describe('tangent developable unroll accuracy', () => {
    it('a plane surface develops congruent to itself', () => {
        expect(worstPairError(plane, 16, 1)).toBeLessThan(1e-12);
        expect(worstPairError(plane, 4, 3)).toBeLessThan(1e-12);
    });

    it('maxDistortion is measured on every edge and diagonal, and is small', () => {
        const r = unfoldTangentDevelopable(plane, 16, 1);
        expect(r.maxDistortion).toBeLessThan(1e-12);
        const twisted: TangentDevelopableSurface = {
            type: 'tangent-developable',
            directrix: { type: 'bezier-cubic', controls: [new Vector3(0, 0, 0), new Vector3(1, 1, 0.3), new Vector3(2, 1, 0.7), new Vector3(3, 0, 1)] },
            sRange: [0.2, 1],
        };
        const t = unfoldTangentDevelopable(twisted, 16, 2);
        expect(t.maxDistortion).toBeLessThan(1e-6);
    });
});
