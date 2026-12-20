/**
 * The Green's-theorem measure of a trimmed region on a cylinder or cone
 * (`CircularRegionMeasure.ts`) against the surface integrated over the
 * region directly (a fan of triangles in `(u, v)`, each on a 12 × 12
 * Gauss product rule), and against the closed forms of a whole band.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import type { ArcCurve } from './EdgeCurve';
import { circularRailPair } from '../math/RailPairCircular';
import { railPairPartials, railPairPoint, type RailPairValue } from '../math/RailPairEval';
import { circularRegion } from './CircularRegionMeasure';
import { MOMENT_COUNT, M_AREA, M_Q, M_VEC, addMomentVectors, newMoments } from './SurfaceMoments';

type UV = [number, number];

const arc = (center: Vector3, radius: number, normal: Vector3, refAxis: Vector3, startAngle: number, sweepAngle: number): ArcCurve =>
    ({ type: 'arc', center, radius, normal, refAxis, startAngle, sweepAngle }) as ArcCurve;

/** A tilted, off-origin axis frame. */
const N = new Vector3(0.3, -0.5, 0.8).normalize();
const E = new Vector3(1, 0, 0).addScaledVector(N, -N.x).normalize();
const O = new Vector3(2, -1, 0.5);

const cylinder: RailPairValue = {
    railA: arc(O.clone(), 1.5, N, E, 0.4, 2.2),
    railB: arc(O.clone().addScaledVector(N, 3), 1.5, N, E, 0.4, 2.2),
};
const frustum: RailPairValue = {
    railA: arc(O.clone(), 2, N, E, -1, 2 * Math.PI),
    railB: arc(O.clone().addScaledVector(N, 2.5), 0.75, N, E, -1, 2 * Math.PI),
};

// 12-point Gauss–Legendre on [0, 1].
const GL = (() => {
    const n = 12, x: number[] = [], w: number[] = [];
    for (let i = 1; i <= n; i++) {
        let z = Math.cos(Math.PI * (i - 0.25) / (n + 0.5)), dp = 0;
        for (let it = 0; it < 100; it++) {
            let p0 = 1, p1 = z;
            for (let k = 2; k <= n; k++) { const p2 = ((2 * k - 1) * z * p1 - (k - 1) * p0) / k; p0 = p1; p1 = p2; }
            dp = n * (z * p1 - p0) / (z * z - 1);
            const dz = p1 / dp;
            z -= dz;
            if (Math.abs(dz) < 1e-16) break;
        }
        x.push((1 - z) / 2); w.push(1 / ((1 - z * z) * dp * dp));
    }
    return { x, w };
})();

/** The region's moments by direct quadrature: each ring fanned from its first point, signed by its winding (holes wound the other way subtract). */
function direct(rails: RailPairValue, rings: UV[][], o: Vector3) {
    const m = newMoments();
    const n = new Vector3();
    rings.forEach((ring, r) => {
        const s = r === 0 ? 1 : -1;
        for (let i = 1; i + 1 < ring.length; i++) {
            const [a, b, c] = [ring[0], ring[i], ring[i + 1]];
            const jac = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]);
            for (let p = 0; p < GL.x.length; p++) {
                for (let q = 0; q < GL.x.length; q++) {
                    // Duffy: (ξ, η) = (x, y(1 − x)) on the unit triangle.
                    const xi = GL.x[p], eta = GL.x[q] * (1 - xi), wt = GL.w[p] * GL.w[q] * (1 - xi);
                    const u = a[0] + xi * (b[0] - a[0]) + eta * (c[0] - a[0]);
                    const v = a[1] + xi * (b[1] - a[1]) + eta * (c[1] - a[1]);
                    const { su, sv } = railPairPartials(rails, u, v);
                    n.crossVectors(su, sv);
                    const k = s * Math.abs(jac) * wt;
                    addMomentVectors(m, railPairPoint(rails, u, v).sub(o), n.clone().multiplyScalar(k), k * n.length());
                }
            }
        }
    });
    return m;
}

function expectClose(a: Float64Array, b: Float64Array, rel: number): void {
    let scale = 0;
    for (let i = 0; i < MOMENT_COUNT; i++) scale = Math.max(scale, Math.abs(b[i]));
    for (let i = 0; i < MOMENT_COUNT; i++) expect(Math.abs(a[i] - b[i])).toBeLessThanOrEqual(rel * scale);
}

describe('circularRegion', () => {
    it('recognizes the cylinder and the frustum, and nothing else', () => {
        expect(circularRegion(cylinder)).not.toBeNull();
        expect(circularRegion(frustum)).not.toBeNull();
        const skew: RailPairValue = { railA: cylinder.railA, railB: arc(O.clone().addScaledVector(N, 3).add(new Vector3(0.1, 0, 0)), 1.5, N, E, 0.4, 2.2) };
        expect(circularRailPair(skew)).toBeNull();
    });

    for (const [name, rails] of [['a cylinder', cylinder], ['a frustum', frustum]] as const) {
        it(`${name}: a convex region with a hole, every moment as the region integrated directly`, () => {
            const outer: UV[] = [[0.1, 0.05], [0.8, 0.1], [0.9, 0.7], [0.55, 0.95], [0.15, 0.8]];
            const hole: UV[] = [[0.4, 0.4], [0.5, 0.6], [0.6, 0.4]];
            const o = new Vector3(0.7, 0.2, -0.4);
            const m = newMoments();
            const got = circularRegion(rails)!([outer, hole], o, m);
            const want = direct(rails, [outer, hole], o);
            expectClose(m, want, 1e-12);
            expect(got.area).toBeCloseTo(want[M_AREA], 12);
            expect(got.flux).toBeCloseTo(want[M_Q], 12);
            expect(got.vectorArea.distanceTo(new Vector3(want[M_VEC], want[M_VEC + 1], want[M_VEC + 2]))).toBeLessThan(1e-12);
        });
    }

    it('the whole frustum band: its lateral area π(r₁ + r₂)·slant, and with the caps the volume', () => {
        const band: UV[] = [[0, 0], [1, 0], [1, 1], [0, 1]];
        const m = circularRegion(frustum)!([band], new Vector3(), undefined);
        const [r1, r2, h] = [2, 0.75, 2.5];
        expect(m.area).toBeCloseTo(Math.PI * (r1 + r2) * Math.hypot(h, r1 - r2), 11);
        // About a point on the axis the caps' flux is ±(their height)·(their area); the band's is the rest of 3V.
        const c = O.clone().addScaledVector(N, 1);
        const flux = circularRegion(frustum)!([band], c, undefined).flux;
        const volume = (Math.PI * h / 3) * (r1 * r1 + r1 * r2 + r2 * r2);
        const caps = 1 * Math.PI * r1 * r1 + (h - 1) * Math.PI * r2 * r2;
        expect(Math.abs(Math.abs(flux) + caps - 3 * volume)).toBeLessThan(1e-11 * volume);
    });
});
