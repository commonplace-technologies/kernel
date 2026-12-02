import { describe, expect, it } from 'vitest';
import { principalMoments, type Tensor3 } from './MassProperties';

/** `Σ λ_k e_k e_kᵀ`, the tensor the decomposition stands for. */
function rebuild(p: ReturnType<typeof principalMoments>): number[][] {
    return [0, 1, 2].map((i) => [0, 1, 2].map((j) => p.moments.reduce((s, l, k) => s + l * p.axes[k][i] * p.axes[k][j], 0)));
}

describe('principalMoments', () => {
    it('rebuilds a full symmetric tensor from ascending moments and a right-handed frame', () => {
        let seed = 7;
        const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
        for (let n = 0; n < 50; n++) {
            const [a, b, c, d, e, f] = [rand(), rand(), rand(), rand(), rand(), rand()].map((x) => x * 100);
            const t: Tensor3 = [[a, d, f], [d, b, e], [f, e, c]];
            const p = principalMoments(t);
            expect(p.moments[0]).toBeLessThanOrEqual(p.moments[1]);
            expect(p.moments[1]).toBeLessThanOrEqual(p.moments[2]);
            const r = rebuild(p);
            for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) expect(r[i][j]).toBeCloseTo(t[i][j], 10);
            const [e0, e1, e2] = p.axes;
            const det = e0[0] * (e1[1] * e2[2] - e1[2] * e2[1]) - e0[1] * (e1[0] * e2[2] - e1[2] * e2[0]) + e0[2] * (e1[0] * e2[1] - e1[1] * e2[0]);
            expect(det).toBeCloseTo(1, 12);
        }
    });

    it('takes a diagonal or repeated tensor as it is', () => {
        expect(principalMoments([[3, 0, 0], [0, 1, 0], [0, 0, 2]]).moments).toEqual([1, 2, 3]);
        const p = principalMoments([[2, 0, 0], [0, 2, 0], [0, 0, 2]]);
        expect(p.moments).toEqual([2, 2, 2]);
    });
});
