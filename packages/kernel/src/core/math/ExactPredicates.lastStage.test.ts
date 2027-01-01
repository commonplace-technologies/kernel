/**
 * The last stage of each adaptive predicate, against the BigInt oracle.
 *
 * `orient2d` and `orient3d` answer from a floating estimate wherever an
 * error bound allows, and only past the last bound sum every product
 * exactly. Planting faults in ExactPredicates.ts (scripts/mutation/run.mjs)
 * showed that no test reached that last stage with an answer other than
 * zero: the exact 3D sum could return zero always and every test passed.
 *
 * The inputs here are made to get there: points within a few units in the
 * last place of one line or one plane, where one point sits at another
 * binary scale than the rest on some axes, so that coordinate differences
 * round and the sign hangs on the products of what the rounding dropped.
 * Each block also shows its inputs are that hard: the plain double
 * determinant gets the sign wrong, or reads zero, on a stated share of them
 * (more than half where every axis rounds).
 */
import { describe, expect, it } from 'vitest';
import { Vector2, Vector3 } from './linear';
import { orient2d, orient2dXY, orient3d, planeSide } from './ExactPredicates';
import { big, rng, sgn } from './ExactOracle.testutil';

const ulp = (x: number): number => (x === 0 ? 0 : 2 ** (Math.floor(Math.log2(Math.abs(x))) - 52));

function det3(m: bigint[][]): bigint {
    return m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1])
        - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0])
        + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
}
const exact3 = (a: Vector3, b: Vector3, c: Vector3, d: Vector3): -1 | 0 | 1 =>
    sgn(-det3([a, b, c].map((p) => [big(p.x) - big(d.x), big(p.y) - big(d.y), big(p.z) - big(d.z)])));
const exact2 = (a: Vector2, b: Vector2, c: Vector2): -1 | 0 | 1 =>
    sgn((big(a.x) - big(c.x)) * (big(b.y) - big(c.y)) - (big(a.y) - big(c.y)) * (big(b.x) - big(c.x)));

/** The determinant as plain doubles give it, in the predicate's sign convention. */
function plain3(a: Vector3, b: Vector3, c: Vector3, d: Vector3): number {
    const [ax, ay, az, bx, by, bz, cx, cy, cz] = [a.x - d.x, a.y - d.y, a.z - d.z, b.x - d.x, b.y - d.y, b.z - d.z, c.x - d.x, c.y - d.y, c.z - d.z];
    return -(ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx));
}
const plain2 = (a: Vector2, b: Vector2, c: Vector2): number => (a.x - c.x) * (b.y - c.y) - (a.y - c.y) * (b.x - c.x);

/** A point of the plane through `o` along `u` and `w`, within `spread` of `o`, each coordinate moved by −1, 0 or 1 units in its last place. */
function nearPlane(next: () => number, o: Vector3, u: Vector3, w: Vector3, spread: number): Vector3 {
    const p = o.clone().addScaledVector(u, (next() * 4 - 2) * spread).addScaledVector(w, (next() * 4 - 2) * spread);
    p.x += (Math.floor(next() * 3) - 1) * ulp(p.x);
    p.y += (Math.floor(next() * 3) - 1) * ulp(p.y);
    p.z += (Math.floor(next() * 3) - 1) * ulp(p.z);
    return p;
}

describe('orient3d past its last error bound', () => {
    /**
     * `axes`: the coordinates on which one point stands far from the other three, along the plane
     * (so its differences on those axes round, and the others are exact).
     */
    function cases(seed: number, count: number, axes: readonly [boolean, boolean, boolean]): [Vector3, Vector3, Vector3, Vector3][] {
        const next = rng(seed);
        const out: [Vector3, Vector3, Vector3, Vector3][] = [];
        for (let t = 0; t < count; t++) {
            const o = new Vector3((next() - 0.5) * 8, (next() - 0.5) * 8, (next() - 0.5) * 8);
            const u = new Vector3(axes[0] ? next() - 0.5 : 0, axes[1] ? next() - 0.5 : 0, axes[2] ? next() - 0.5 : 0);
            const w = new Vector3(next() - 0.5, next() - 0.5, next() - 0.5);
            const spread = 2 ** Math.floor(next() * 40 - 30);
            const four = [0, 1, 2].map(() => nearPlane(next, o, u, w, spread));
            const far = o.clone().addScaledVector(u, (next() < 0.5 ? -1 : 1) * 2 ** (10 + Math.floor(next() * 30)));
            // The far point takes each place in turn: far as the fourth, every difference on those axes rounds;
            // far as one of the first three, only that point's do.
            four.splice(t % 4, 0, nearPlane(next, far, u, w, spread));
            out.push(four as [Vector3, Vector3, Vector3, Vector3]);
        }
        return out;
    }

    // Past each end of the range where a product of three differences is a normal double, and of the coordinates' own.
    const SCALES_3D = [2 ** -200, 2 ** -240, 2 ** -300, 2 ** -340, 2 ** 200, 2 ** 240, 2 ** 300, 2 ** 330];
    const AXES: [string, readonly [boolean, boolean, boolean]][] = [
        ['every axis', [true, true, true]],
        ['x only', [true, false, false]],
        ['y only', [false, true, false]],
        ['z only', [false, false, true]],
        ['x and y', [true, true, false]],
        ['y and z', [false, true, true]],
        ['x and z', [true, false, true]],
    ];
    for (const [name, axes] of AXES) {
        it(`keeps the sign where one point is far along the plane on ${name}`, () => {
            // One axis alone leaves one or three differences rounded: more cases, so that each of the nine is the deciding one.
            const all = cases(20270101, axes.filter(Boolean).length === 1 ? 9000 : 3000, axes);
            let hard = 0;
            let nonzero = 0;
            const wrong: number[] = [];
            all.forEach(([a, b, c, d], i) => {
                const truth = exact3(a, b, c, d);
                if (truth !== 0) nonzero++;
                if (sgn(plain3(a, b, c, d)) !== truth) hard++;
                if (sgn(orient3d(a, b, c, d)) !== truth) wrong.push(i);
                // The sign turns with an odd permutation and holds with an even one.
                if (sgn(orient3d(b, a, c, d)) !== -truth) wrong.push(i);
                if (sgn(orient3d(b, c, a, d)) !== truth) wrong.push(i);
                // The same four points where the products leave the range doubles hold (a power of two scales exactly).
                if (i % 8 === 0) {
                    for (const k of SCALES_3D) {
                        const [as, bs, cs, ds] = [a, b, c, d].map((p) => p.clone().multiplyScalar(k));
                        if (sgn(orient3d(as, bs, cs, ds)) !== exact3(as, bs, cs, ds) || exact3(as, bs, cs, ds) !== truth) wrong.push(i);
                    }
                }
            });
            expect(wrong).toEqual([]);
            // The inputs are what this file is for: mostly off the plane by less than doubles can tell.
            expect(nonzero).toBeGreaterThan(all.length / 2);
            expect(hard).toBeGreaterThan(all.length / 50);
        });
    }

    it('reads zero for four points of one plane at two scales', () => {
        // Exact by construction: small integers times powers of two.
        const next = rng(5);
        for (let t = 0; t < 500; t++) {
            const int = () => Math.floor(next() * 2001) - 1000;
            const o = new Vector3(int() * 2 ** 30, int() * 2 ** 30, int());
            const u = new Vector3(int(), int(), int() * 2 ** -30);
            const w = new Vector3(int(), int(), int() * 2 ** -30);
            const at = (i: number, j: number) => new Vector3(o.x + i * u.x + j * w.x, o.y + i * u.y + j * w.y, o.z + i * u.z + j * w.z);
            const [a, b, c, d] = [at(1, 0), at(0, 1), at(3, -2), at(-5, 7)];
            expect(exact3(a, b, c, d)).toBe(0);
            expect(sgn(orient3d(a, b, c, d))).toBe(0);
        }
    });
});

describe('orient2d past its last error bound', () => {
    /** `axes`: the coordinates on which one point stands far from the other two, along the line. */
    function cases(seed: number, count: number, axes: readonly [boolean, boolean]): [Vector2, Vector2, Vector2][] {
        const next = rng(seed);
        const out: [Vector2, Vector2, Vector2][] = [];
        for (let t = 0; t < count; t++) {
            const o = new Vector2((next() - 0.5) * 8, (next() - 0.5) * 8);
            const u = new Vector2(axes[0] ? next() - 0.5 : 0, axes[1] ? next() - 0.5 : 0);
            const spread = 2 ** Math.floor(next() * 40 - 30);
            const near = (from: Vector2) => {
                const k = (next() * 4 - 2) * spread;
                const p = new Vector2(from.x + u.x * k, from.y + u.y * k);
                p.x += (Math.floor(next() * 3) - 1) * ulp(p.x);
                p.y += (Math.floor(next() * 3) - 1) * ulp(p.y);
                return p;
            };
            const k = (next() < 0.5 ? -1 : 1) * 2 ** (10 + Math.floor(next() * 30));
            const three = [near(o), near(o)];
            three.splice(t % 3, 0, near(new Vector2(o.x + u.x * k, o.y + u.y * k)));
            out.push(three as [Vector2, Vector2, Vector2]);
        }
        return out;
    }

    // Past each end of the range where a product of two differences is a normal double, and of the coordinates' own.
    const SCALES_2D = [2 ** -200, 2 ** -460, 2 ** -490, 2 ** -520, 2 ** 200, 2 ** 460, 2 ** 490, 2 ** 510];
    for (const [name, axes] of [['both axes', [true, true]], ['x only', [true, false]], ['y only', [false, true]]] as const) {
        it(`keeps the sign where one point is far along the line on ${name}`, () => {
            const all = cases(20270102, 5000, axes);
            let hard = 0;
            let nonzero = 0;
            const wrong: number[] = [];
            all.forEach(([a, b, c], i) => {
                const truth = exact2(a, b, c);
                if (truth !== 0) nonzero++;
                if (sgn(plain2(a, b, c)) !== truth) hard++;
                if (sgn(orient2d(a, b, c)) !== truth) wrong.push(i);
                if (sgn(orient2dXY(a.x, a.y, b.x, b.y, c.x, c.y)) !== truth) wrong.push(i);
                if (sgn(orient2d(b, a, c)) !== -truth) wrong.push(i);
                if (i % 8 === 0) {
                    for (const k of SCALES_2D) {
                        const [as, bs, cs] = [a, b, c].map((p) => p.clone().multiplyScalar(k));
                        if (sgn(orient2d(as, bs, cs)) !== exact2(as, bs, cs) || exact2(as, bs, cs) !== truth) wrong.push(i);
                    }
                }
            });
            expect(wrong).toEqual([]);
            expect(nonzero).toBeGreaterThan(all.length / 2);
            expect(hard).toBeGreaterThan(all.length / 200);
        });
    }
});

describe('orient2d where only what the rounding dropped decides', () => {
    // Three points of one line through the origin, on a lattice: `c = −n·g`, `a = 2^47·j·g`, and the third at
    // the origin. `a − c = (2^47·j + n)·g` needs about ninety bits, so both its differences round, and the whole
    // determinant is zero until the third point moves off the origin by a few steps of a small power of two.
    // The sign is then below every floating bound: only the fully exact sum has it.
    it('keeps the sign, in every order of the three points', () => {
        const next = rng(20270105);
        const int = (bits: number) => Math.floor(next() * 2 ** bits) + 1;
        const wrong: number[] = [];
        let nonzero = 0;
        const count = 6000;
        for (let t = 0; t < count; t++) {
            const g1 = int(40) * (next() < 0.5 ? -1 : 1);
            const g2 = int(40) * (next() < 0.5 ? -1 : 1);
            const n = int(12);
            const j = int(10);
            const step = 2 ** -(1 + Math.floor(next() * 50));
            const c = new Vector2(-n * g1, -n * g2);
            const a = new Vector2(2 ** 47 * j * g1, 2 ** 47 * j * g2);
            const b = new Vector2((Math.floor(next() * 9) - 4) * step, (Math.floor(next() * 9) - 4) * step);
            const points = [a, b, c];
            const [p, q, r] = [points[t % 3], points[(t + 1) % 3], points[(t + 2) % 3]];
            const truth = exact2(p, q, r);
            if (truth !== 0) nonzero++;
            if (sgn(orient2d(p, q, r)) !== truth) wrong.push(t);
            if (sgn(orient2d(q, p, r)) !== -truth) wrong.push(t);
            if (sgn(orient2dXY(p.x, p.y, q.x, q.y, r.x, r.y)) !== truth) wrong.push(t);
        }
        expect(wrong).toEqual([]);
        expect(nonzero).toBeGreaterThan(count * 0.9);
    });

    it('reads zero on the line itself', () => {
        const next = rng(20270106);
        const int = (bits: number) => Math.floor(next() * 2 ** bits) + 1;
        for (let t = 0; t < 500; t++) {
            const [g1, g2, n, j] = [int(40), -int(40), int(12), int(10)];
            const c = new Vector2(-n * g1, -n * g2);
            const a = new Vector2(2 ** 47 * j * g1, 2 ** 47 * j * g2);
            const b = new Vector2(0, 0);
            expect(exact2(a, b, c)).toBe(0);
            expect(sgn(orient2d(a, b, c))).toBe(0);
            expect(sgn(orient2d(c, a, b))).toBe(0);
        }
    });
});

describe('one difference rounds, by one unit, and that unit decides', () => {
    // The rounded differences are exactly dependent (one row is 2^60 times another), so every product of them
    // cancels; the one unit a single difference dropped is all that is left of the determinant. Each of the
    // differences takes that place in turn: two points by two axes in the plane, three by three in space.
    it('orient2d', () => {
        const next = rng(20270107);
        const int = (bits: number) => (Math.floor(next() * 2 ** bits) + 1) * (next() < 0.5 ? -1 : 1);
        const wrong: string[] = [];
        for (let t = 0; t < 2000; t++) {
            const axis = t % 2;
            const v = [int(20), int(20)];
            const c = [0, 0];
            c[axis] = next() < 0.5 ? 1 : -1;
            const far = new Vector2(2 ** 60 * v[0], 2 ** 60 * v[1]);
            const near = new Vector2(c[0] + v[0], c[1] + v[1]);
            const third = new Vector2(c[0], c[1]);
            const [a, b] = (t >> 1) % 2 === 0 ? [far, near] : [near, far];
            const truth = exact2(a, b, third);
            if (truth === 0) wrong.push(`${t}: the case is on the line`);
            if (sgn(orient2d(a, b, third)) !== truth) wrong.push(`${t}`);
            if (sgn(orient2dXY(a.x, a.y, b.x, b.y, third.x, third.y)) !== truth) wrong.push(`${t} XY`);
        }
        expect(wrong).toEqual([]);
    });

    it('orient2d, with all four differences rounded and each dropping its own amount', () => {
        // Both far points on one line through the origin, the third a few units off it: the four first-order
        // terms are all there, with different weights, and their sum is the whole determinant.
        const next = rng(20270109);
        const int = (bits: number) => (Math.floor(next() * 2 ** bits) + 1) * (next() < 0.5 ? -1 : 1);
        const wrong: string[] = [];
        let decided = 0;
        const count = 4000;
        for (let t = 0; t < count; t++) {
            const v = [int(20), int(20)];
            const [m, n] = [int(10), int(10)];
            const a = new Vector2(2 ** 60 * m * v[0], 2 ** 60 * m * v[1]);
            const b = new Vector2(2 ** 60 * n * v[0], 2 ** 60 * n * v[1]);
            const c = new Vector2(int(5), int(5));
            const truth = exact2(a, b, c);
            if (truth !== 0) decided++;
            if (sgn(orient2d(a, b, c)) !== truth) wrong.push(`${t}`);
            if (sgn(orient2d(b, a, c)) !== -truth) wrong.push(`${t} swapped`);
            if (sgn(orient2dXY(a.x, a.y, b.x, b.y, c.x, c.y)) !== truth) wrong.push(`${t} XY`);
        }
        expect(wrong).toEqual([]);
        expect(decided).toBeGreaterThan(count * 0.95);
    });

    it('orient3d', () => {
        const next = rng(20270108);
        const int = (bits: number) => (Math.floor(next() * 2 ** bits) + 1) * (next() < 0.5 ? -1 : 1);
        const wrong: string[] = [];
        let decided = 0;
        const count = 4500;
        for (let t = 0; t < count; t++) {
            const axis = t % 3;
            const v = [int(20), int(20), int(20)];
            const w = [int(20), int(20), int(20)];
            const d = [0, 0, 0];
            d[axis] = next() < 0.5 ? 1 : -1;
            const far = new Vector3(2 ** 60 * v[0], 2 ** 60 * v[1], 2 ** 60 * v[2]);
            const along = new Vector3(d[0] + v[0], d[1] + v[1], d[2] + v[2]);
            const other = new Vector3(d[0] + w[0], d[1] + w[1], d[2] + w[2]);
            const fourth = new Vector3(d[0], d[1], d[2]);
            const three = [along, other];
            three.splice(Math.floor(t / 3) % 3, 0, far);
            const [a, b, c] = three;
            const truth = exact3(a, b, c, fourth);
            if (truth !== 0) decided++;
            if (sgn(orient3d(a, b, c, fourth)) !== truth) wrong.push(`${t}`);
            if (sgn(orient3d(b, a, c, fourth)) !== -truth) wrong.push(`${t} swapped`);
        }
        expect(wrong).toEqual([]);
        // Zero only where the other two rows happen to be dependent off that axis.
        expect(decided).toBeGreaterThan(count * 0.99);
    });
});

describe('planeSide where the dot product rounds to the wrong side', () => {
    it('keeps the side of a point a few last places off the plane', () => {
        const next = rng(20270103);
        let hard = 0;
        let nonzero = 0;
        const wrong: number[] = [];
        const count = 5000;
        for (let t = 0; t < count; t++) {
            const anchor = new Vector3((next() - 0.5) * 8, (next() - 0.5) * 8, (next() - 0.5) * 8);
            const u = new Vector3(next() - 0.5, next() - 0.5, next() - 0.5);
            const w = new Vector3(next() - 0.5, next() - 0.5, next() - 0.5);
            const normal = new Vector3().crossVectors(u, w);
            // Far from the anchor along the plane, so that the differences round.
            const far = anchor.clone().addScaledVector(u, (next() < 0.5 ? -1 : 1) * 2 ** (10 + Math.floor(next() * 30)));
            const p = nearPlane(next, far, u, w, 2 ** Math.floor(next() * 40 - 30));
            const truth = sgn(
                (big(p.x) - big(anchor.x)) * big(normal.x) + (big(p.y) - big(anchor.y)) * big(normal.y) + (big(p.z) - big(anchor.z)) * big(normal.z),
            );
            if (truth !== 0) nonzero++;
            if (sgn((p.x - anchor.x) * normal.x + (p.y - anchor.y) * normal.y + (p.z - anchor.z) * normal.z) !== truth) hard++;
            if (planeSide(p, anchor, normal) !== truth) wrong.push(t);
            if (planeSide(p, anchor, normal.clone().negate()) !== -truth) wrong.push(t);
        }
        expect(wrong).toEqual([]);
        expect(nonzero).toBeGreaterThan(count / 2);
        expect(hard).toBeGreaterThan(count / 20);
    });

    it('keeps the side where one number alone is out of range, and where no one scale fits', () => {
        const side = (p: Vector3, anchor: Vector3, normal: Vector3): -1 | 0 | 1 =>
            sgn((big(p.x) - big(anchor.x)) * big(normal.x) + (big(p.y) - big(anchor.y)) * big(normal.y) + (big(p.z) - big(anchor.z)) * big(normal.z));
        const next = rng(20270104);
        const EXTREMES = [2 ** 300, 2 ** -300, 2 ** 1000, 2 ** -1000, -(2 ** 300), -(2 ** -1000)];
        const wrong: string[] = [];
        for (let t = 0; t < 4000; t++) {
            const nine = Array.from({ length: 9 }, () => (next() - 0.5) * 8);
            // One number out of range (each of the nine in turn), then two at opposite ends.
            nine[t % 9] *= EXTREMES[t % EXTREMES.length];
            if (t % 3 === 0) nine[(t + 4) % 9] *= EXTREMES[(t + 1) % EXTREMES.length];
            if (t % 5 === 0) nine[(t + 7) % 9] *= EXTREMES[(t + 3) % EXTREMES.length];
            const p = new Vector3(nine[0], nine[1], nine[2]);
            const anchor = new Vector3(nine[3], nine[4], nine[5]);
            const normal = new Vector3(nine[6], nine[7], nine[8]);
            if (planeSide(p, anchor, normal) !== side(p, anchor, normal)) wrong.push(`${t}: ${nine.join(' ')}`);
            // On the plane but for the last place of one coordinate.
            const q = anchor.clone();
            q.setComponent(t % 3, q.getComponent(t % 3) + ulp(q.getComponent(t % 3)));
            if (planeSide(q, anchor, normal) !== side(q, anchor, normal)) wrong.push(`${t} near: ${nine.join(' ')}`);
        }
        expect(wrong).toEqual([]);
    });

    it('reads zero on the plane, and for a point equal to the anchor', () => {
        const anchor = new Vector3(2 ** 30, 3, 5 * 2 ** -30);
        const normal = new Vector3(1, -2, 2 ** 40);
        // (2·2^40, 2^40, 0) · normal = 0, and so is any multiple.
        for (const k of [1, -3, 2 ** -20, 7 * 2 ** 10]) {
            expect(planeSide(new Vector3(anchor.x + 2 * 2 ** 40 * k, anchor.y + 2 ** 40 * k, anchor.z), anchor, normal)).toBe(0);
        }
        expect(planeSide(anchor.clone(), anchor, normal)).toBe(0);
    });
});
