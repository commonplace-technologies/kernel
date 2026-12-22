/**
 * The kernel's math classes (ADR-132 §4) against three.js 0.181.2, the
 * release they were ported from: the same calls on the same seeded inputs
 * give the same numbers, to the bit. three calls the engine's sine, cosine
 * and their inverses, which each engine rounds its own way; the kernel calls
 * its own (`../fdlibm.ts`), so three is given those for the comparison and
 * what is compared is every formula. three stays a development dependency
 * for this check (and the testbed); the kernel never imports it.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as T from 'three';
import * as K from './index';
import * as libm from '../fdlibm';

/** A seeded stream of numbers in [-2, 2). */
function stream(seed: number): () => number {
    let s = seed >>> 0;
    return () => {
        s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
        return (s / 2 ** 32) * 4 - 2;
    };
}

/** Equal to the bit, NaN and the sign of zero included. */
const same = (a: readonly number[], b: readonly number[]) => a.length === b.length && a.every((x, i) => Object.is(x, b[i]));

/** One scenario run on either library: the numbers it produces, in order. */
function scenario(L: typeof T, seed: number): number[] {
    const r = stream(seed);
    const out: number[] = [];
    const v = () => new L.Vector3(r(), r(), r());
    for (let i = 0; i < 200; i++) {
        const a = v();
        const b = v();
        const c = v();
        const q = new L.Quaternion().setFromAxisAngle(v().normalize(), r() * Math.PI);
        const e = new L.Euler(r(), r(), r(), (['XYZ', 'YXZ', 'ZXY', 'ZYX', 'YZX', 'XZY'] as const)[i % 6]);
        const m = new L.Matrix4().compose(a, q, new L.Vector3(1 + r() / 4, 1 + r() / 4, 1 + r() / 4));
        const n = new L.Matrix4().makeRotationFromEuler(e).multiply(new L.Matrix4().makeTranslation(r(), r(), r()));
        const mn = m.clone().multiply(n);
        out.push(...mn.elements, m.determinant(), ...m.clone().invert().elements);
        out.push(...a.clone().applyMatrix4(mn).toArray(), ...a.clone().applyQuaternion(q).toArray(), ...b.clone().applyEuler(e).toArray());
        out.push(a.dot(b), a.length(), a.distanceTo(b), a.angleTo(b), ...a.clone().cross(b).toArray(), ...a.clone().normalize().toArray());
        out.push(...a.clone().lerp(b, r()).toArray(), ...a.clone().projectOnPlane(b.clone().normalize()).toArray(), ...a.clone().reflect(b.clone().normalize()).toArray());
        const p = new L.Vector3(); const pq = new L.Quaternion(); const ps = new L.Vector3();
        mn.decompose(p, pq, ps);
        out.push(...p.toArray(), ...pq.toArray(), ...ps.toArray());
        const qe = new L.Euler().setFromQuaternion(q, e.order);
        out.push(qe.x, qe.y, qe.z, ...new L.Quaternion().setFromEuler(e).toArray(), ...q.clone().slerp(new L.Quaternion().setFromEuler(e), r() / 4 + 0.5).toArray());
        out.push(...new L.Quaternion().setFromUnitVectors(a.clone().normalize(), b.clone().normalize()).toArray());
        const m3 = new L.Matrix3().getNormalMatrix(mn);
        out.push(...m3.elements, m3.determinant(), ...c.clone().applyMatrix3(m3).toArray());
        const box = new L.Box3().setFromPoints([a, b, c]);
        out.push(...box.min.toArray(), ...box.max.toArray(), box.distanceToPoint(v()), Number(box.intersectsTriangle({ a, b, c } as T.Triangle)));
        const sphere = box.getBoundingSphere(new L.Sphere());
        out.push(...sphere.center.toArray(), sphere.radius);
        const plane = new L.Plane().setFromCoplanarPoints(a, b, c);
        out.push(...plane.normal.toArray(), plane.constant, plane.distanceToPoint(v()), ...plane.clone().applyMatrix4(mn).normal.toArray());
        const line = new L.Line3(a, b);
        out.push(line.closestPointToPointParameter(c, i % 2 === 0), ...line.closestPointToPoint(c, true, new L.Vector3()).toArray());
        const ray = new L.Ray(v(), v().normalize());
        const hit = ray.intersectTriangle(a, b, c, i % 3 === 0, new L.Vector3());
        out.push(...(hit ? hit.toArray() : [NaN]), ray.distanceSqToSegment(a, b), ...(ray.intersectBox(box, new L.Vector3())?.toArray() ?? [NaN]));
        const w = new L.Vector2(r(), r());
        out.push(...w.clone().rotateAround(new L.Vector2(r(), r()), r()).toArray(), w.angle(), ...w.clone().applyMatrix3(new L.Matrix3().setUvTransform(r(), r(), 1, 1, r(), 0, 0)).toArray());
    }
    return out;
}

describe('the kernel\'s math classes are three.js 0.181.2\'s', () => {
    afterEach(() => { vi.restoreAllMocks(); });

    it.skipIf(!T.REVISION.startsWith('181'))('give the same numbers as three.js r181, to the bit', () => {
        for (const fn of ['sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'atan2'] as const) {
            vi.spyOn(Math, fn).mockImplementation(libm[fn] as (...args: number[]) => number);
        }
        for (const seed of [1, 2, 3]) {
            // The kernel's classes driven through three's types: they are interchangeable.
            const kernel = scenario(K as unknown as typeof T, seed);
            const three = scenario(T, seed);
            expect(kernel.length).toBe(three.length);
            expect(same(kernel, three)).toBe(true);
        }
    });

    it('read three.js values where they read values, and three.js reads theirs', () => {
        const k = new K.Vector3(1, 2, 3).applyMatrix4(new T.Matrix4().makeTranslation(1, 0, 0));
        expect(k.toArray()).toEqual([2, 2, 3]);
        const t = new T.Vector3(1, 2, 3).applyMatrix4(new K.Matrix4().makeTranslation(1, 0, 0));
        expect(t.toArray()).toEqual([2, 2, 3]);
        expect(K.isVector3(new T.Vector3())).toBe(true);
        expect(K.isVector3({ x: 0, y: 0, z: 0 })).toBe(false);
        // Interchangeable as types: these lines compile.
        const asThree: T.Vector3 = new K.Vector3();
        const asKernel: K.Matrix4 = new T.Matrix4();
        expect(asThree.isVector3 && asKernel.isMatrix4).toBe(true);
    });
});
