// Regression for docs/limitations/live/the-exact-predicates-hold-only-within-a-range-of-magnitudes.md
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../../math/linear';
import { insphere, orient2dXY, orient3d } from '../../math/ExactPredicates';
import { big, rng, sgn } from '../../math/ExactOracle.testutil';

/** Exact orientation of (a, b, c) in the plane, the sign of the BigInt determinant. */
function exact2(ax: number, ay: number, bx: number, by: number, cx: number, cy: number): -1 | 0 | 1 {
    return sgn((big(ax) - big(cx)) * (big(by) - big(cy)) - (big(ay) - big(cy)) * (big(bx) - big(cx)));
}

/** Exact orient3d, in this kernel's sign convention (the negated determinant of the rows a−d, b−d, c−d). */
function exact3(a: Vector3, b: Vector3, c: Vector3, d: Vector3): -1 | 0 | 1 {
    const m = [a, b, c].map((p) => [big(p.x) - big(d.x), big(p.y) - big(d.y), big(p.z) - big(d.z)]);
    const det = m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1])
        - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0])
        + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
    return sgn(-det);
}

describe('regression: the exact predicates hold only within a range of magnitudes', () => {
    it('is exact at every power of ten from 1e-50 to 1e50, on nearly degenerate points', () => {
        const next = rng(2112);
        for (let k = -50; k <= 50; k += 5) {
            const s = 10 ** k;
            for (let i = 0; i < 40; i++) {
                // Three points nearly on a line, then nudged by an ulp or so.
                const t = [next(), next(), next()];
                const p = t.map((u) => [s * u, s * (0.3 + 0.7 * u)]);
                p[2][1] += (next() - 0.5) * s * 2 ** -52;
                const [[ax, ay], [bx, by], [cx, cy]] = p;
                expect(Math.sign(orient2dXY(ax, ay, bx, by, cx, cy))).toBe(exact2(ax, ay, bx, by, cx, cy));
                const q = [0, 1, 2, 3].map(() => new Vector3(s * next(), s * next(), 0));
                q[3].z += (next() - 0.5) * s * 2 ** -52;
                expect(Math.sign(orient3d(q[0], q[1], q[2], q[3]))).toBe(exact3(q[0], q[1], q[2], q[3]));
            }
            // insphere's fifth powers at the ends of the range.
            const cube = [new Vector3(s, 0, 0), new Vector3(0, s, 0), new Vector3(0, 0, s), new Vector3(-s, 0, 0)];
            expect(insphere(cube[0], cube[1], cube[2], cube[3], new Vector3(0, 0, 0))).not.toBe(0);
        }
    });

    it.fails('keeps the sign where the determinant underflows (1e-200)', () => {
        expect(orient2dXY(1e-200, 0, 0, 1e-200, 0, 0)).toBeGreaterThan(0);
    });

    it.fails('keeps the sign where the determinant overflows (1e200)', () => {
        const r = orient2dXY(1e200, 0, 0, 1e200, 0, 0);
        expect(Number.isFinite(r) && r > 0).toBe(true);
    });
});
