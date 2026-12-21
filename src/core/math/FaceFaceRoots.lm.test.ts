/**
 * The Levenberg–Marquardt step of the face × face march (`lmNormals`,
 * `lmDirectionInto` in `FaceFaceRoots.ts`) gives the same bits as the
 * array form it replaced, with coordinates held and damping varied; and
 * a solve nested inside another takes scratch of its own.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from './linear';
import { lmDirectionInto, lmNormals, lmScratchGive, lmScratchTake, solveLinear } from './FaceFaceRoots';

/** The step as `lmSolve` wrote it before: columns, `J`, `JJ`, damped rows, `solveLinear`, `Jᵀ·y`. */
function asArrays(su: Vector3, sv: Vector3, ss: Vector3, st: Vector3, held: boolean[], mu: number, F: Vector3): { jj: number[][]; dx: number[] | null } {
    const cols = [su, sv, ss.clone().negate(), st.clone().negate()].map((c, i) => (held[i] ? new Vector3() : c));
    const J = [0, 1, 2].map((r) => cols.map((c) => c.getComponent(r)));
    const JJ = [0, 1, 2].map((r) => [0, 1, 2].map((s) => J[r].reduce((acc, _, k) => acc + J[r][k] * J[s][k], 0)));
    const y = solveLinear(JJ.map((row, r) => row.map((val, s) => val + (r === s ? mu : 0))), [F.x, F.y, F.z]);
    return { jj: JJ, dx: y && [0, 1, 2, 3].map((c) => J[0][c] * y[0] + J[1][c] * y[1] + J[2][c] * y[2]) };
}

/** A seeded linear congruential generator, so a failure reproduces. */
function rng(seed: number): () => number {
    let s = seed >>> 0;
    return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32) * 2 - 1;
}

describe('Levenberg–Marquardt step in scratch', () => {
    it('gives the array form\'s bits, singular steps included', () => {
        const r = rng(685), v = () => new Vector3(r() * 10, r() * 10, r() * 10);
        const J = new Float64Array(12), JJ = new Float64Array(9), y = new Float64Array(3), dx = new Float64Array(4);
        let compared = 0, singular = 0;
        for (let n = 0; n < 4000; n++) {
            const su = v(), sv = n % 7 === 0 ? su.clone().multiplyScalar(2) : v(), ss = v(), st = n % 11 === 0 ? new Vector3() : v(), F = v();
            const held = [0, 1, 2, 3].map((i) => ((n >> i) & 1) === 1 && n % 3 === 0);
            const mu = [0, 1e-12, 1e-3, 0.5, 4096][n % 5];
            const want = asArrays(su, sv, ss, st, held, mu, F);
            lmNormals(su, sv, ss, st, held, J, JJ);
            expect([...JJ]).toEqual(want.jj.flat());
            const ok = lmDirectionInto(J, JJ, mu, F.x, F.y, F.z, y, dx);
            expect(ok).toBe(want.dx !== null);
            if (want.dx) { expect([...dx]).toEqual(want.dx); compared++; } else singular++;
        }
        expect(compared).toBeGreaterThan(3000);
        expect(singular).toBeGreaterThan(0);
    });

    it('hands a nested solve scratch of its own, and keeps one for the next', () => {
        const outer = lmScratchTake(), inner = lmScratchTake();
        expect(inner).not.toBe(outer);
        lmScratchGive(inner);
        lmScratchGive(outer);
        expect(lmScratchTake()).toBe(outer);
    });
});
