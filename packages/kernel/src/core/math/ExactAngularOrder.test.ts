/**
 * The exact angular order against a BigInt oracle: directions that `atan2` rounds to one angle, or swaps, are
 * ordered by the exact sign of their projections' cross product.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from './linear';
import { compareByAtan2, compareCcwFrom, crossSign, exactChord, exactOfVector, ExactPlaneFrame } from './ExactAngularOrder';
import { big, rng, sgn } from './ExactOracle.testutil';

type V = { x: number; y: number; z: number };

/** The exact projection of `to − from` onto `(u, v)`, as BigInt, scaled by 2^2200. */
function bigProject(from: V, to: V, u: V, v: V): [bigint, bigint] {
    const d = [big(to.x) - big(from.x), big(to.y) - big(from.y), big(to.z) - big(from.z)];
    const dot = (w: V) => d[0] * big(w.x) + d[1] * big(w.y) + d[2] * big(w.z);
    return [dot(u), dot(v)];
}

/** The `atan2` order, exactly: half-planes, then the cross product's sign. */
function bigAtan2Compare(p: [bigint, bigint], q: [bigint, bigint]): number {
    const cls = ([x, y]: [bigint, bigint]) => (y < 0n ? 0 : y > 0n ? 2 : x >= 0n ? 1 : 3);
    const cp = cls(p), cq = cls(q);
    if (cp !== cq) return Math.sign(cp - cq);
    if (cp === 1 || cp === 3) return 0;
    return sgn(p[1] * q[0] - p[0] * q[1]);
}

describe('ExactAngularOrder', () => {
    const u = new Vector3(1, 0, 0), v = new Vector3(0, 1, 0);
    const frame = new ExactPlaneFrame(u, v);
    const o = new Vector3(0, 0, 0);

    it('orders two directions atan2 rounds to one angle (the float sort tied them)', () => {
        const d1 = new Vector3(1.5141868219539103, 0.3993818547258212, 0);
        const d2 = new Vector3(1.9594606781558583, 0.5168272689722448, 0);
        expect(Math.atan2(d1.y, d1.x)).toBe(Math.atan2(d2.y, d2.x));
        const oracle = bigAtan2Compare(bigProject(o, d1, u, v), bigProject(o, d2, u, v));
        expect(oracle).toBe(-1);
        expect(Math.sign(compareByAtan2(frame.project(exactChord(o, d1)), frame.project(exactChord(o, d2))))).toBe(oracle);
    });

    it('agrees with the oracle on near-collinear chords, far from the origin, in skew frames', () => {
        const next = rng(1125);
        const wrong: string[] = [];
        for (let t = 0; t < 5000; t++) {
            const s = 2 ** Math.floor(next() * 40 - 20);
            const base = new Vector3(next() - 0.5, next() - 0.5, next() - 0.5).multiplyScalar(s * 1e5);
            const n = new Vector3(next() - 0.5, next() - 0.5, next() - 0.5).normalize();
            const fu = new Vector3(next() - 0.5, next() - 0.5, next() - 0.5).cross(n).normalize();
            const fv = new Vector3().crossVectors(n, fu);
            const fr = new ExactPlaneFrame(fu, fv);
            const dir = new Vector3(next() - 0.5, next() - 0.5, next() - 0.5).multiplyScalar(s);
            const a = base.clone().addScaledVector(dir, 1 + next());
            const b = base.clone().addScaledVector(dir, 1 + next());
            b.x += (next() - 0.5) * Math.abs(b.x) * 4e-16;
            const c = base.clone().addScaledVector(dir, -(1 + next()));
            const pa = bigProject(base, a, fu, fv), pb = bigProject(base, b, fu, fv), pc = bigProject(base, c, fu, fv);
            const ea = fr.project(exactChord(base, a)), eb = fr.project(exactChord(base, b)), ec = fr.project(exactChord(base, c));
            if (Math.sign(compareByAtan2(ea, eb)) !== bigAtan2Compare(pa, pb)) wrong.push(`atan2 ab ${t}`);
            if (Math.sign(compareByAtan2(ea, ec)) !== bigAtan2Compare(pa, pc)) wrong.push(`atan2 ac ${t}`);
            if (crossSign(ea, eb) !== sgn(pa[0] * pb[1] - pa[1] * pb[0])) wrong.push(`cross ${t}`);
        }
        expect(wrong).toEqual([]);
    });

    it('compareCcwFrom orders by the counter-clockwise turn from a reference', () => {
        const p = (x: number, y: number) => frame.project(exactOfVector({ x, y, z: 0 }));
        const ref = p(0, 1);
        const order = [p(0, 2), p(-1, 1), p(-1, 0), p(0, -1), p(1, -1e-300), p(1, 0), p(1, 1)];
        for (let i = 0; i < order.length; i++) {
            for (let j = 0; j < order.length; j++) {
                const expected = i === j ? 0 : Math.sign(i - j);
                expect(Math.sign(compareCcwFrom(ref, order[i], order[j])), `${i} vs ${j}`).toBe(expected);
            }
        }
    });

    it('reads a direction projecting to the origin as +u, as atan2(0, 0) did', () => {
        const zero = frame.project(exactOfVector({ x: 0, y: 0, z: 5 }));
        expect(compareByAtan2(zero, frame.project(exactOfVector({ x: 3, y: 0, z: 0 })))).toBe(0);
    });
});
