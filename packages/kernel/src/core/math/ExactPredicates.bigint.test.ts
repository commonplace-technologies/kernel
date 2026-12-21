/**
 * The exact predicates against an independent exact oracle: every
 * double is an integer multiple of 2^-1074, so scaling by 2^1100 makes
 * the determinants integer BigInt arithmetic, whose sign is the truth.
 */
import { describe, expect, it } from 'vitest';
import { Vector2, Vector3 } from './linear';
import { orient2d, orient2dXY, orient3d, planeSide } from './ExactPredicates';
import { EXACT_RANGE_MAX, EXACT_RANGE_MIN, rangeScale, timesPowerOfTwo } from './ExactRange';
import { signedAreaSign } from '../arrangement/predicates';
import { big, rng, sgn } from './ExactOracle.testutil';

function det3(m: bigint[][]): bigint {
    return m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1])
        - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0])
        + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
}

/** The exact signs, in this kernel's conventions (each checked on a plain case below). */
const exact = {
    orient2d(a: Vector2, b: Vector2, c: Vector2): -1 | 0 | 1 {
        return sgn((big(a.x) - big(c.x)) * (big(b.y) - big(c.y)) - (big(a.y) - big(c.y)) * (big(b.x) - big(c.x)));
    },
    orient3d(a: Vector3, b: Vector3, c: Vector3, d: Vector3): -1 | 0 | 1 {
        const rows = [a, b, c].map((p) => [big(p.x) - big(d.x), big(p.y) - big(d.y), big(p.z) - big(d.z)]);
        return sgn(-det3(rows));
    },
};

describe('exact predicates against a BigInt oracle', () => {
    it('the oracle\'s conventions match the predicates on plain cases', () => {
        const v2 = (x: number, y: number) => new Vector2(x, y);
        const v3 = (x: number, y: number, z: number) => new Vector3(x, y, z);
        expect(sgn(orient2d(v2(0, 0), v2(1, 0), v2(0, 1)))).toBe(exact.orient2d(v2(0, 0), v2(1, 0), v2(0, 1)));
        const t = [v3(0, 0, 0), v3(1, 0, 0), v3(0, 1, 0), v3(0, 0, 1)] as const;
        expect(sgn(orient3d(...t))).toBe(exact.orient3d(...t));
        expect(exact.orient3d(...t)).not.toBe(0);
    });

    it('near-degenerate cases, far from the origin (inexact differences, stage C and D)', () => {
        const next = rng(20261124);
        const wrong: string[] = [];
        for (let t = 0; t < 4000; t++) {
            const scale = 2 ** Math.floor(next() * 60 - 30);
            const o = new Vector3((next() - 0.5) * scale * 1e3, (next() - 0.5) * scale * 1e3, (next() - 0.5) * scale * 1e3);
            const dir = new Vector3(next() - 0.5, next() - 0.5, next() - 0.5);
            const along = (k: number) => o.clone().addScaledVector(dir, k * scale);
            const nudge = (p: Vector3) => {
                p.x += (next() - 0.5) * Math.abs(p.x) * 4e-16;
                return p;
            };
            // Collinear in the plane, coplanar in space, nudged by an ulp or so.
            const [a2, b2, c2] = [0, 1, 2].map(() => nudge(along(next() * 4 - 2)));
            const p2 = (p: Vector3) => new Vector2(p.x, p.y);
            if (sgn(orient2d(p2(a2), p2(b2), p2(c2))) !== exact.orient2d(p2(a2), p2(b2), p2(c2))) wrong.push(`orient2d ${t}`);
            if (sgn(orient2dXY(a2.x, a2.y, b2.x, b2.y, c2.x, c2.y)) !== exact.orient2d(p2(a2), p2(b2), p2(c2))) wrong.push(`orient2dXY ${t}`);
            const w = new Vector3(next() - 0.5, next() - 0.5, next() - 0.5);
            const inPlane = (k: number, j: number) => nudge(o.clone().addScaledVector(dir, k * scale).addScaledVector(w, j * scale));
            const [a3, b3, c3, d3] = [0, 1, 2, 3].map(() => inPlane(next() * 4 - 2, next() * 4 - 2));
            if (sgn(orient3d(a3, b3, c3, d3)) !== exact.orient3d(a3, b3, c3, d3)) wrong.push(`orient3d ${t}`);
        }
        expect(wrong).toEqual([]);
    });
});

describe('exact predicates at any finite magnitude', () => {
    const planeSideExact = (p: Vector3, a: Vector3, n: Vector3): -1 | 0 | 1 =>
        sgn((big(p.x) - big(a.x)) * big(n.x) + (big(p.y) - big(a.y)) * big(n.y) + (big(p.z) - big(a.z)) * big(n.z));
    const areaExact = (pts: readonly Vector2[]): -1 | 0 | 1 => {
        let s = 0n;
        for (let i = 0; i < pts.length; i++) {
            const p = pts[i], q = pts[(i + 1) % pts.length];
            s += big(p.x) * big(q.y) - big(p.y) * big(q.x);
        }
        return sgn(s);
    };

    it('keeps the sign where the products overflow or underflow', () => {
        const v2 = (x: number, y: number) => new Vector2(x, y);
        expect(orient2d(v2(-1e200, 1e200), v2(1e200, -1e200), v2(0, 1))).toBe(1);
        expect(orient2d(v2(0, 0), v2(1e-170, 0), v2(0, 1e-170))).toBe(1);
        expect(orient2dXY(1e-200, 0, 0, 1e-200, 0, 0)).toBe(1);
        expect(orient2dXY(1e300, 0, 0, 1e300, 0, 0)).toBe(1);
        expect(orient2dXY(5e-324, 0, 0, 5e-324, 0, 0)).toBe(1);
        expect(orient2dXY(0, 0, 1e300, 1e300, -1e300, -1e300)).toBe(0);
        const t = [new Vector3(1e200, 0, 0), new Vector3(0, 1e200, 0), new Vector3(0, 0, 1e200), new Vector3(0, 0, 0)] as const;
        expect(orient3d(...t)).toBe(exact.orient3d(...t));
        expect(exact.orient3d(...t)).not.toBe(0);
        expect(planeSide(new Vector3(0, 0, 1e-300), new Vector3(0, 0, 0), new Vector3(0, 0, 1e-300))).toBe(1);
        expect(signedAreaSign([v2(0, 0), v2(1e-200, 0), v2(0, 1e-200)])).toBe(1);
        expect(signedAreaSign([v2(0, 0), v2(1e300, 0), v2(0, 1e300)])).toBe(1);
    });

    it('matches the oracle when each axis has its own binary scale (mixed exponents)', () => {
        // x at one scale and y (and z) at another, chosen independently over
        // the whole double range: a span within the range takes the scaled
        // floating-point path, a wider one the integers.
        const next = rng(20261219);
        const wrong: string[] = [];
        const anyScale = () => 2 ** Math.floor(next() * 2097 - 1074);
        const nudge = (x: number) => x + (next() - 0.5) * Math.abs(x) * 4e-16;
        let scaled = 0, integer = 0;
        for (let i = 0; i < 3000; i++) {
            const X = anyScale(), Y = anyScale(), Z = anyScale();
            const ts = [next() - 0.5, next() - 0.5, next() - 0.5];
            // Nearly on the line y/Y = 0.3 + 0.7·x/X.
            const p2 = ts.map((u) => new Vector2(u * X, nudge((0.3 + 0.7 * u) * Y)));
            const [a, b, c] = p2;
            const xs = p2.flatMap((q) => [q.x, q.y]);
            if (!xs.every((x) => x === 0 || (Math.abs(x) >= EXACT_RANGE_MIN && Math.abs(x) <= EXACT_RANGE_MAX))) {
                if (rangeScale(xs) === null) integer++;
                else scaled++;
            }
            if (sgn(orient2d(a, b, c)) !== exact.orient2d(a, b, c)) wrong.push(`orient2d ${X} ${Y}`);
            if (signedAreaSign(p2) !== areaExact(p2)) wrong.push(`signedAreaSign ${X} ${Y}`);
            // Nearly on the plane z/Z = 0.4·x/X − 0.2·y/Y.
            const p3 = [0, 1, 2, 3].map(() => {
                const u = next() - 0.5, v = next() - 0.5;
                return new Vector3(u * X, v * Y, nudge((0.4 * u - 0.2 * v) * Z));
            });
            if (sgn(orient3d(p3[0], p3[1], p3[2], p3[3])) !== exact.orient3d(p3[0], p3[1], p3[2], p3[3])) wrong.push(`orient3d ${X} ${Y} ${Z}`);
            const n = new Vector3((next() - 0.5) * Z, (next() - 0.5) * X, (next() - 0.5) * Y);
            if (planeSide(p3[0], p3[1], n) !== planeSideExact(p3[0], p3[1], n)) wrong.push(`planeSide ${X} ${Y} ${Z}`);
        }
        expect(wrong).toEqual([]);
        // Both fallbacks were exercised.
        expect(scaled).toBeGreaterThan(100);
        expect(integer).toBeGreaterThan(100);
    });

    it('scales by a power of two exactly, or says no single scale fits', () => {
        const next = rng(4242);
        for (let i = 0; i < 2000; i++) {
            const xs = [0, 1, 2].map(() => (next() - 0.5) * 2 ** Math.floor(next() * 2097 - 1074));
            const k = rangeScale(xs);
            const nonzero = xs.filter((x) => x !== 0).map(Math.abs);
            if (k === null) {
                expect(Math.max(...nonzero) / Math.min(...nonzero)).toBeGreaterThan(EXACT_RANGE_MAX / EXACT_RANGE_MIN / 4);
                continue;
            }
            for (const x of xs) {
                const y = timesPowerOfTwo(x, k);
                expect(y === 0 || (Math.abs(y) >= EXACT_RANGE_MIN && Math.abs(y) < EXACT_RANGE_MAX)).toBe(true);
                // Exact: y · 2^-k is x, compared as integers.
                expect(k >= 0 ? big(y) === big(x) * 2n ** BigInt(k) : big(y) * 2n ** BigInt(-k) === big(x)).toBe(true);
            }
        }
        expect(rangeScale([1e300, -1e-300])).toBeNull();
        expect(rangeScale([5e-324, 0])).not.toBeNull();
        expect(rangeScale([0, 0])).toBe(0);
    });

    it('a NaN coordinate still gives NaN, and an infinite one does not throw', () => {
        expect(orient2dXY(NaN, 0, 0, 1e300, 0, 0)).toBeNaN();
        expect(() => orient3d(new Vector3(Infinity, 0, 0), new Vector3(0, 1e300, 0), new Vector3(0, 0, 1), new Vector3(0, 0, 0))).not.toThrow();
    });

    it('matches the oracle on near-degenerate points at every binary scale, and across the range\'s edges', () => {
        const next = rng(20261216);
        const wrong: string[] = [];
        const scales: number[] = [];
        for (let k = -1074; k <= 1020; k += 6) scales.push(2 ** k);
        // Both sides of each edge of the floating-point range.
        for (const edge of [EXACT_RANGE_MIN, EXACT_RANGE_MAX]) for (const f of [0.5, 1, 2]) scales.push(edge * f);
        for (const scale of scales) {
            for (let i = 0; i < 12; i++) {
                // Mostly one scale; sometimes a point of unit size beside it, so differences span both.
                const mix = i % 4 === 3;
                const coord = (u: number) => u * scale + (mix ? next() - 0.5 : 0);
                const nudge = (x: number) => x + (next() - 0.5) * Math.abs(x) * 4e-16;
                // Three points nearly on a line through the origin direction (1, 0.3 + 0.7u).
                const ts = [next() - 0.5, next() - 0.5, next() - 0.5];
                const p2 = ts.map((u) => new Vector2(coord(u), nudge(coord(u * 0.7 + 0.3 * Math.sign(u)))));
                const [a, b, c] = p2;
                const e2 = exact.orient2d(a, b, c);
                if (sgn(orient2d(a, b, c)) !== e2) wrong.push(`orient2d ${scale} ${i}`);
                if (sgn(orient2dXY(a.x, a.y, b.x, b.y, c.x, c.y)) !== e2) wrong.push(`orient2dXY ${scale} ${i}`);
                if (signedAreaSign(p2) !== areaExact(p2)) wrong.push(`signedAreaSign ${scale} ${i}`);
                // Four points nearly on the plane z = 0.4x − 0.2y.
                const p3 = [0, 1, 2, 3].map(() => {
                    const x = coord(next() - 0.5), y = coord(next() - 0.5);
                    return new Vector3(x, y, nudge(0.4 * x - 0.2 * y));
                });
                if (sgn(orient3d(p3[0], p3[1], p3[2], p3[3])) !== exact.orient3d(p3[0], p3[1], p3[2], p3[3])) wrong.push(`orient3d ${scale} ${i}`);
                const n = new Vector3(coord(next() - 0.5), coord(next() - 0.5), coord(next() - 0.5));
                if (planeSide(p3[0], p3[1], n) !== planeSideExact(p3[0], p3[1], n)) wrong.push(`planeSide ${scale} ${i}`);
            }
        }
        expect(wrong).toEqual([]);
    });
});
