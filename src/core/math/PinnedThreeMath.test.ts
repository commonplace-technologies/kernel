/**
 * The kernel's copies of the three.js math routines whose answers changed
 * after three 0.181.2 (`PinnedThreeMath.ts`) answer what 0.181.2 answers,
 * to the bit, whichever three is installed.
 *
 * The digest below was taken with three 0.181.2 calling its own methods
 * (`Matrix4.determinant`, `invert`, `decompose`, `Ray.intersectTriangle`,
 * `Line3.closestPointToPoint`) on the same seeded inputs: a third of the
 * matrices singular affine transforms (a sixth with a zero-length column), a fifth of the triangles degenerate, a seventh of the
 * segments of zero length. With 0.181.x installed the test also checks
 * the copies against three directly.
 */
import { describe, expect, it } from 'vitest';
import { Line3, Matrix4, Quaternion, Ray, Vector3 } from './linear';
import { REVISION } from 'three';
import { closestPointOnLine, decomposeMatrix4, invertMatrix4, matrix4Determinant, rayTriangle } from './PinnedThreeMath';

/** A seeded stream of numbers in [-2, 2). */
function stream(seed: number): () => number {
    let s = seed >>> 0;
    return () => {
        s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
        return (s / 2 ** 32) * 4 - 2;
    };
}

interface Run { pinned: number[]; three: number[] }

function run(): Run {
    const r = stream(7);
    const pinned: number[] = [];
    const three: number[] = [];
    const v = () => new Vector3(r(), r(), r());
    for (let i = 0; i < 300; i++) {
        const m = new Matrix4().fromArray(Array.from({ length: 16 }, () => r()));
        const e = m.elements;
        // Two in three affine; of those, one singular: its third column the
        // sum of the first two, or (every sixth matrix) of length zero.
        if (i % 3 !== 2) { e[3] = e[7] = e[11] = 0; e[15] = 1; }
        if (i % 6 === 0) { e[8] = e[9] = e[10] = 0; } else if (i % 3 === 0) { e[8] = e[0] + e[4]; e[9] = e[1] + e[5]; e[10] = e[2] + e[6]; }
        pinned.push(matrix4Determinant(m));
        three.push(m.determinant());
        pinned.push(...invertMatrix4(m.clone()).elements);
        three.push(...m.clone().invert().elements);
        const p = new Vector3();
        const q = new Quaternion();
        const s = new Vector3();
        decomposeMatrix4(m, p, q, s);
        pinned.push(p.x, p.y, p.z, q.x, q.y, q.z, q.w, s.x, s.y, s.z);
        m.decompose(p, q, s);
        three.push(p.x, p.y, p.z, q.x, q.y, q.z, q.w, s.x, s.y, s.z);

        const ray = new Ray(v(), v().normalize());
        const a = v();
        const b = v();
        const c = i % 5 === 0 ? a.clone().lerp(b, 0.5) : v();
        const t1 = new Vector3(NaN, NaN, NaN);
        const t2 = new Vector3(NaN, NaN, NaN);
        const h1 = rayTriangle(ray, a, b, c, i % 2 === 0, t1);
        const h2 = ray.intersectTriangle(a, b, c, i % 2 === 0, t2);
        pinned.push(h1 ? 1 : 0, t1.x, t1.y, t1.z);
        three.push(h2 ? 1 : 0, t2.x, t2.y, t2.z);

        const line = new Line3(a, i % 7 === 0 ? a.clone() : b);
        const pt = v();
        pinned.push(...closestPointOnLine(line, pt, i % 2 === 0, new Vector3()).toArray());
        three.push(...line.closestPointToPoint(pt, i % 2 === 0, new Vector3()).toArray());
    }
    return { pinned, three };
}

/**
 * FNV-1a over the bits of every number, in order. A NaN is hashed as the
 * one quiet NaN: which sign bit an engine gives a NaN it makes (a 0/0 in
 * optimized code, or in the interpreter) is not the answer's.
 */
function digest(xs: readonly number[]): string {
    const words = new Uint32Array(new Float64Array(xs).buffer);
    for (let i = 0; i < xs.length; i++) {
        if (Number.isNaN(xs[i])) { words[2 * i] = 0; words[2 * i + 1] = 0x7ff80000; }
    }
    let h = 2166136261;
    for (const w of words) h = Math.imul(h ^ w, 16777619) >>> 0;
    return h.toString(16);
}

describe('PinnedThreeMath', () => {
    const { pinned, three } = run();

    it('answers what three 0.181.2 answers, to the bit', () => {
        expect(pinned).toHaveLength(10200);
        expect(digest(pinned)).toBe('2c3d3d21');
    });

    it('with three 0.181.x installed, matches three itself', () => {
        // On a later three the methods differ, which is why the copies exist.
        if (REVISION !== '181') return;
        expect(pinned.every((x, i) => Object.is(x, three[i]))).toBe(true);
    });

    it('reads a singular matrix as it is, not as the identity', () => {
        // A miter's placement: the third column lies in the plane of the first two.
        const m = new Matrix4().set(1, 0, 1, 3, 0, 2, 2, 4, 0, 0, 0, 5, 0, 0, 0, 1);
        expect(matrix4Determinant(m)).toBe(0);
        const p = new Vector3();
        const q = new Quaternion();
        const s = new Vector3();
        decomposeMatrix4(m, p, q, s);
        expect(p.toArray()).toEqual([3, 4, 5]);
        expect(s.toArray()).toEqual([1, 2, Math.sqrt(5)]);
        // The columns divided by their lengths, read as a rotation: not the identity.
        expect(q.equals(new Quaternion())).toBe(false);
        expect(q.toArray().every(Number.isFinite)).toBe(true);
        expect(invertMatrix4(m.clone()).elements.every((x) => x === 0)).toBe(true);
    });

    it('misses a triangle the ray lies in, and one facing away when culling', () => {
        const a = new Vector3(0, 0, 0);
        const b = new Vector3(1, 0, 0);
        const c = new Vector3(0, 1, 0);
        const hit = new Vector3();
        expect(rayTriangle(new Ray(new Vector3(-1, 0.2, 0), new Vector3(1, 0, 0)), a, b, c, false, hit)).toBeNull();
        const down = new Ray(new Vector3(0.2, 0.2, 1), new Vector3(0, 0, -1));
        expect(rayTriangle(down, a, b, c, false, hit)?.toArray()).toEqual([0.2, 0.2, 0]);
        const up = new Ray(new Vector3(0.2, 0.2, -1), new Vector3(0, 0, 1));
        expect(rayTriangle(up, a, b, c, true, hit)).toBeNull();
    });
});
