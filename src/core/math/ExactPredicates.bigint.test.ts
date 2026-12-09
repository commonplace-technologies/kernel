/**
 * The four exact predicates against an independent exact oracle: every
 * double is an integer multiple of 2^-1074, so scaling by 2^1100 makes
 * the determinants integer BigInt arithmetic, whose sign is the truth.
 *
 * The insphere case is the engineering audit's counterexample (2026-11-24):
 * the stage-A/B error bound left out the `(|bexdey| + |dexbey|)·|cez|`
 * term of `alift`'s permanent, so the filter certified a wrong sign.
 */
import { describe, expect, it } from 'vitest';
import { Vector2, Vector3 } from './linear';
import { incircle, insphere, orient2d, orient2dXY, orient3d } from './ExactPredicates';
import { big, rng, sgn } from './ExactOracle.testutil';

function det3(m: bigint[][]): bigint {
    return m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1])
        - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0])
        + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
}

function det4(m: bigint[][]): bigint {
    let d = 0n;
    for (let j = 0; j < 4; j++) {
        const minor = m.slice(1).map((r) => r.filter((_, k) => k !== j));
        d += (j % 2 ? -1n : 1n) * m[0][j] * det3(minor);
    }
    return d;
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
    incircle(a: Vector2, b: Vector2, c: Vector2, d: Vector2): -1 | 0 | 1 {
        const rows = [a, b, c].map((p) => {
            const x = big(p.x) - big(d.x), y = big(p.y) - big(d.y);
            return [x, y, x * x + y * y];
        });
        return sgn(det3(rows));
    },
    insphere(a: Vector3, b: Vector3, c: Vector3, d: Vector3, e: Vector3): -1 | 0 | 1 {
        const rows = [a, b, c, d].map((p) => {
            const x = big(p.x) - big(e.x), y = big(p.y) - big(e.y), z = big(p.z) - big(e.z);
            return [x, y, z, x * x + y * y + z * z];
        });
        return sgn(-det4(rows));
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
        const c = [v2(1, 0), v2(0, 1), v2(-1, 0), v2(0, 0.1)] as const;
        expect(sgn(incircle(...c))).toBe(exact.incircle(...c));
        const s = [v3(1, 0, 0), v3(0, 1, 0), v3(0, 0, 1), v3(-1, 0, 0), v3(0, 0, 0.1)] as const;
        expect(sgn(insphere(...s))).toBe(exact.insphere(...s));
        expect(exact.insphere(...s)).not.toBe(0);
    });

    it('insphere: the audit\'s counterexample has the exact sign', () => {
        const u = 2 ** -54;
        const e = new Vector3(-1, -1, 0);
        const a = new Vector3(-1, -1, 1e8);
        const c = new Vector3(-1, -1, 1e-2);
        const b = new Vector3(3 * u, 2 * u, 0);
        const d = new Vector3(5 * u, 3 * u, 0);
        expect(exact.insphere(a, b, c, d, e)).toBe(1);
        expect(sgn(insphere(a, b, c, d, e))).toBe(1);
    });

    it('insphere: every vertex order of the counterexample has the exact sign', () => {
        const u = 2 ** -54;
        const pts = [new Vector3(-1, -1, 1e8), new Vector3(3 * u, 2 * u, 0), new Vector3(-1, -1, 1e-2), new Vector3(5 * u, 3 * u, 0)];
        const e = new Vector3(-1, -1, 0);
        const wrong: string[] = [];
        const perm = (xs: number[], rest: number[]): void => {
            if (rest.length === 0) {
                const [a, b, c, d] = xs.map((i) => pts[i]);
                if (sgn(insphere(a, b, c, d, e)) !== exact.insphere(a, b, c, d, e)) wrong.push(xs.join(''));
                return;
            }
            for (const r of rest) perm([...xs, r], rest.filter((x) => x !== r));
        };
        perm([], [0, 1, 2, 3]);
        expect(wrong).toEqual([]);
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
            // On one circle / sphere about o, nudged.
            const r = scale;
            const onCircle = () => { const th = next() * 2 * Math.PI; return new Vector2(o.x + r * Math.cos(th), o.y + r * Math.sin(th)); };
            const [ca, cb, cc, cd] = [0, 1, 2, 3].map(() => { const p = onCircle(); p.x += (next() - 0.5) * Math.abs(p.x) * 4e-16; return p; });
            if (sgn(incircle(ca, cb, cc, cd)) !== exact.incircle(ca, cb, cc, cd)) wrong.push(`incircle ${t}`);
            const onSphere = () => {
                const z = next() * 2 - 1, th = next() * 2 * Math.PI, s = Math.sqrt(1 - z * z);
                return nudge(new Vector3(o.x + r * s * Math.cos(th), o.y + r * s * Math.sin(th), o.z + r * z));
            };
            const [sa, sb, sc, sd, se] = [0, 1, 2, 3, 4].map(onSphere);
            if (sgn(insphere(sa, sb, sc, sd, se)) !== exact.insphere(sa, sb, sc, sd, se)) wrong.push(`insphere ${t}`);
        }
        expect(wrong).toEqual([]);
    });
});
