/**
 * ADR-107 — conic × conic in closed form: ellipse × arc and ellipse ×
 * ellipse, in three frames.
 *
 * Truth never comes from the solver: a crossing must satisfy both conics'
 * implicit definitions (`x² + y² = 1` in the source circle's frame, read
 * through an independent inverse of `[U V N]`, and on the plane), and the
 * counts are the ones the fixtures are built to have. A seeded sweep of
 * coplanar pairs is checked against a dense count of sign changes.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Matrix3, Matrix4, Quaternion, Vector3 } from './linear';
import { intersectCurves, loadCurveIntersectionSolver, type CurveIntersectionResult, type CurveRef } from './CurveIntersection';
import type { ArcCurve, EllipseCurve } from '../half-edge/EdgeCurve';
import { pointOnArc } from './ArcMath';
import { pointOnEllipse } from './EllipseMath';

interface Frame {
    name: string;
    m: Matrix4;
    s: number;
}

const FRAMES: Frame[] = [
    { name: 'axis-aligned', m: new Matrix4(), s: 1 },
    {
        name: 'skew-rotated, off origin',
        m: new Matrix4().compose(
            new Vector3(140, -75, 30),
            new Quaternion().setFromAxisAngle(new Vector3(1, 2, 3).normalize(), 0.7),
            new Vector3(1, 1, 1),
        ),
        s: 1,
    },
    {
        name: 'building scale',
        m: new Matrix4().compose(
            new Vector3(-350, 420, 75),
            new Quaternion().setFromAxisAngle(new Vector3(-2, 1, 4).normalize(), 2.1),
            new Vector3(60, 60, 60),
        ),
        s: 60,
    },
];

type V3 = [number, number, number];
const P = (f: Frame, p: V3) => new Vector3(...p).applyMatrix4(f.m);
const D = (f: Frame, d: V3) => new Vector3(...d).applyMatrix3(new Matrix3().setFromMatrix4(f.m));
const local = (f: Frame, p: Vector3) => p.clone().applyMatrix4(f.m.clone().invert());
/** The truth band: 1e-9 of the fixture's extent (~10 local units). */
const band = (f: Frame) => 1e-9 * 10 * f.s;

function ellipse(f: Frame, c: V3, u: V3, v: V3, start = 0, sweep = 2 * Math.PI): EllipseCurve {
    return { type: 'ellipse', center: P(f, c), axisU: D(f, u), axisV: D(f, v), startAngle: start, sweepAngle: sweep };
}

function circle(f: Frame, c: V3, r: number, normal: V3 = [0, 0, 1], ref: V3 = [1, 0, 0], start = 0, sweep = 2 * Math.PI): ArcCurve {
    return {
        type: 'arc', center: P(f, c), normal: D(f, normal).normalize(), refAxis: D(f, ref).normalize(),
        radius: r * f.s, startAngle: start, sweepAngle: sweep,
    };
}

const ref = (c: EllipseCurve | ArcCurve): CurveRef => {
    const at = (t: number) => (c.type === 'arc' ? pointOnArc(c, t) : pointOnEllipse(c, t));
    return { curve: c, start: at(0), end: at(1) };
};

function ok(r: CurveIntersectionResult) {
    if (r.kind !== 'ok') throw new Error(`expected an answer, got ${r.reason}: ${r.message}`);
    expect(r.method).toBe('closed-form');
    return r;
}

/** The conic's implicit residual, in world units: radial (scaled by the major semi-axis) and off the plane. */
function residual(c: EllipseCurve | ArcCurve, p: Vector3): number {
    let center: Vector3, U: Vector3, V: Vector3;
    if (c.type === 'arc') {
        center = c.center;
        U = c.refAxis.clone().multiplyScalar(c.radius);
        V = new Vector3().crossVectors(c.normal, c.refAxis).multiplyScalar(c.radius);
    } else ({ center, axisU: U, axisV: V } = c);
    const N = new Vector3().crossVectors(U, V).normalize();
    const M = new Matrix3().set(U.x, V.x, N.x, U.y, V.y, N.y, U.z, V.z, N.z).invert();
    const w = p.clone().sub(center).applyMatrix3(M);
    return Math.max(Math.abs(Math.hypot(w.x, w.y) - 1) * Math.max(U.length(), V.length()), Math.abs(w.z));
}

let rounds = 0;
beforeAll(async () => {
    await loadCurveIntersectionSolver();
    rounds++;
});

for (const f of FRAMES) {
    describe(`conic × conic — ${f.name}`, () => {
        const E = () => ellipse(f, [0, 0, 0], [4, 0, 0], [0, 2, 0]);

        it('ellipse × circle: four crossings on both, in either order', () => {
            const e = E(), c = circle(f, [0, 0, 0], 3);
            for (const [a, b] of [[e, c], [c, e]] as const) {
                const r = ok(intersectCurves(ref(a), ref(b)));
                expect(r.crossings).toHaveLength(4);
                expect(r.overlaps).toEqual([]);
                for (const k of r.crossings) {
                    expect(residual(e, k.point)).toBeLessThan(band(f));
                    expect(residual(c, k.point)).toBeLessThan(band(f));
                    const q = local(f, k.point);
                    expect(Math.abs(q.x * q.x - 20 / 3)).toBeLessThan(1e-9);
                    expect(k.tangent).toBe(false);
                    expect(k.gap).toBeLessThan(band(f));
                }
                for (const k of r.crossings) {
                    const at = (x: EllipseCurve | ArcCurve, t: number) => (x.type === 'arc' ? pointOnArc(x, t) : pointOnEllipse(x, t));
                    expect(at(a, k.tA).distanceTo(k.point)).toBeLessThan(band(f));
                    expect(at(b, k.tB).distanceTo(k.point)).toBeLessThan(band(f));
                }
                expect(r.crossings.map((k) => k.tA)).toEqual([...r.crossings.map((k) => k.tA)].sort((p, q) => p - q));
            }
        });

        it('ellipse × ellipse: a crossed pair meets four times; skewed conjugate diameters too', () => {
            const r = ok(intersectCurves(ref(E()), ref(ellipse(f, [0, 0, 0], [0, 4, 0], [-2, 0, 0]))));
            expect(r.crossings).toHaveLength(4);
            for (const k of r.crossings) {
                const q = local(f, k.point);
                expect(Math.abs(q.x * q.x - 16 / 5)).toBeLessThan(1e-9);
                expect(Math.abs(q.y * q.y - 16 / 5)).toBeLessThan(1e-9);
            }
            // The same second ellipse given by conjugate (not principal) diameters.
            const a = 0.6;
            const U: V3 = [-2 * Math.sin(a), 4 * Math.cos(a), 0], W: V3 = [-2 * Math.cos(a), -4 * Math.sin(a), 0];
            const skew = ok(intersectCurves(ref(E()), ref(ellipse(f, [0, 0, 0], U, W))));
            expect(skew.crossings).toHaveLength(4);
            for (const k of skew.crossings) expect(Math.abs(local(f, k.point).x ** 2 - 16 / 5)).toBeLessThan(1e-9);
        });

        it('touches: inside at the minor and major vertices, outside at one, each flagged tangent', () => {
            const minor = ok(intersectCurves(ref(E()), ref(circle(f, [0, 0, 0], 2))));
            expect(minor.crossings).toHaveLength(2);
            for (const k of minor.crossings) {
                expect(k.tangent).toBe(true);
                expect(Math.abs(Math.abs(local(f, k.point).y) - 2) * f.s).toBeLessThan(1e-6 * f.s);
            }
            const major = ok(intersectCurves(ref(circle(f, [0, 0, 0], 4)), ref(E())));
            expect(major.crossings).toHaveLength(2);
            for (const k of major.crossings) expect(k.tangent).toBe(true);
            const outside = ok(intersectCurves(ref(E()), ref(circle(f, [6, 0, 0], 2))));
            expect(outside.crossings).toHaveLength(1);
            expect(outside.crossings[0].tangent).toBe(true);
            expect(outside.crossings[0].tA).toBeCloseTo(0, 6);
            expect(ok(intersectCurves(ref(E()), ref(circle(f, [7, 0, 0], 2)))).crossings).toEqual([]);
        });

        it('sweeps: a half ellipse keeps the crossings in it; an arc ending on a crossing keeps that end', () => {
            const half = ellipse(f, [0, 0, 0], [4, 0, 0], [0, 2, 0], 0, Math.PI);
            const r = ok(intersectCurves(ref(half), ref(circle(f, [0, 0, 0], 3))));
            expect(r.crossings).toHaveLength(2);
            for (const k of r.crossings) expect(local(f, k.point).y).toBeGreaterThan(0);
            const end = Math.atan2(Math.sqrt(7 / 3), Math.sqrt(20 / 3));
            const toCrossing = ok(intersectCurves(ref(E()), ref(circle(f, [0, 0, 0], 3, [0, 0, 1], [1, 0, 0], 0, end))));
            expect(toCrossing.crossings).toHaveLength(1);
            expect(toCrossing.crossings[0].tB).toBeCloseTo(1, 9);
        });

        it('one conic: an arc of it overlaps it, under a rotated and a reflected description', () => {
            const e = E();
            const part = ok(intersectCurves(ref(e), ref(ellipse(f, [0, 0, 0], [4, 0, 0], [0, 2, 0], 0, Math.PI / 2))));
            expect(part.crossings).toEqual([]);
            expect(part.overlaps).toHaveLength(1);
            expect(part.overlaps[0].a[0]).toBeCloseTo(0, 9);
            expect(part.overlaps[0].a[1]).toBeCloseTo(0.25, 9);
            // The same quarter, described from conjugate diameters rotated by α, starting at −α.
            const a = 0.9;
            const rotated = ellipse(f, [0, 0, 0], [4 * Math.cos(a), 2 * Math.sin(a), 0], [-4 * Math.sin(a), 2 * Math.cos(a), 0], -a, Math.PI / 2);
            const rot = ok(intersectCurves(ref(e), ref(rotated)));
            expect(rot.overlaps).toHaveLength(1);
            expect(rot.overlaps[0].a[0]).toBeCloseTo(0, 9);
            expect(rot.overlaps[0].a[1]).toBeCloseTo(0.25, 9);
            for (const o of rot.overlaps) {
                expect(pointOnEllipse(rotated, o.b[0]).distanceTo(o.points[0])).toBeLessThan(band(f));
                expect(pointOnEllipse(rotated, o.b[1]).distanceTo(o.points[1])).toBeLessThan(band(f));
            }
            // Reflected (V → −V): the quarter below the major axis.
            const reflected = ellipse(f, [0, 0, 0], [4, 0, 0], [0, -2, 0], 0, Math.PI / 2);
            const ref1 = ok(intersectCurves(ref(e), ref(reflected)));
            expect(ref1.overlaps).toHaveLength(1);
            expect(ref1.overlaps[0].a[0]).toBeCloseTo(0.75, 9);
            expect(ref1.overlaps[0].a[1]).toBeCloseTo(1, 9);
            for (const o of ref1.overlaps) {
                expect(pointOnEllipse(reflected, o.b[0]).distanceTo(o.points[0])).toBeLessThan(band(f));
                expect(pointOnEllipse(reflected, o.b[1]).distanceTo(o.points[1])).toBeLessThan(band(f));
            }
        });

        it('in two planes: where the line of the planes meets both, or nothing; parallel planes apart do not meet', () => {
            const across = ok(intersectCurves(ref(E()), ref(circle(f, [0, 0, 0], 2, [1, 0, 0], [0, 1, 0]))));
            expect(across.crossings).toHaveLength(2);
            for (const k of across.crossings) {
                expect(Math.abs(Math.abs(local(f, k.point).y) - 2) * f.s).toBeLessThan(band(f));
                expect(k.tangent).toBe(false);
            }
            expect(ok(intersectCurves(ref(E()), ref(circle(f, [0, 0, 0], 3, [1, 0, 0], [0, 1, 0])))).crossings).toEqual([]);
            const tilted = circle(f, [2, 0, 0], Math.sqrt(3), [1, 0, 1], [0, 1, 0]);
            for (const r of [ok(intersectCurves(ref(E()), ref(tilted))), ok(intersectCurves(ref(tilted), ref(E())))]) {
                expect(r.crossings).toHaveLength(2);
                for (const k of r.crossings) {
                    expect(residual(E(), k.point)).toBeLessThan(band(f));
                    expect(residual(tilted, k.point)).toBeLessThan(band(f));
                }
            }
            const tiltedEllipse = ellipse(f, [2, 0, 0], [0, Math.sqrt(3), 0], [-1, 0, 1]);
            expect(ok(intersectCurves(ref(E()), ref(tiltedEllipse))).crossings).toHaveLength(2);
            expect(ok(intersectCurves(ref(E()), ref(ellipse(f, [0, 0, 1], [4, 0, 0], [0, 2, 0])))).crossings).toEqual([]);
        });
    });
}

describe('conic × conic — a seeded sweep against a dense count', () => {
    let seed = 7;
    const rand = () => {
        seed = (seed * 16807) % 2147483647;
        return seed / 2147483647;
    };
    it('counts match the sign changes of the first conic\'s implicit along the second', () => {
        const f = FRAMES[1];
        let checked = 0;
        for (let i = 0; i < 60; i++) {
            const e1 = ellipse(f, [0, 0, 0], [1 + 4 * rand(), 0, 0], [rand() - 0.5, 1 + 3 * rand(), 0]);
            const e2 = ellipse(f, [4 * rand() - 2, 4 * rand() - 2, 0], [1 + 4 * rand(), 2 * rand() - 1, 0], [2 * rand() - 1, 1 + 3 * rand(), 0]);
            const N = 20000;
            const g = (k: number) => {
                const p = pointOnEllipse(e2, k / N);
                const U = e1.axisU, V = e1.axisV;
                const n = new Vector3().crossVectors(U, V).normalize();
                const w = p.clone().sub(e1.center).applyMatrix3(new Matrix3().set(U.x, V.x, n.x, U.y, V.y, n.y, U.z, V.z, n.z).invert());
                return w.x * w.x + w.y * w.y - 1;
            };
            // Skip a pair that comes near a touch (a dip of |g| without a sign change).
            let changes = 0, nearTouch = false;
            for (let k = 0; k < N; k++) {
                const [o, p, q] = [g(k - 1), g(k), g(k + 1)];
                if (Math.sign(p) !== Math.sign(q)) changes++;
                const dip = Math.abs(p) <= Math.abs(o) && Math.abs(p) <= Math.abs(q);
                if (dip && Math.sign(o) === Math.sign(q) && Math.abs(p) < 0.05) nearTouch = true;
            }
            if (nearTouch) continue;
            const r = ok(intersectCurves(ref(e1), ref(e2)));
            expect(r.crossings.length, `pair ${i}`).toBe(changes);
            for (const k of r.crossings) {
                expect(residual(e1, k.point)).toBeLessThan(1e-9);
                expect(residual(e2, k.point)).toBeLessThan(1e-9);
            }
            checked++;
        }
        expect(checked).toBeGreaterThan(30);
        expect(rounds).toBe(1);
    });
});
