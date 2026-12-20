import { describe, expect, it } from 'vitest';
import { Vector3 } from './linear';
import type { SurfaceEval } from './CurveSurfaceSolve';
import { projectToSurface } from './SurfaceProjection';

/**
 * A hairpin: a flat ellipse (semi-axes 1 and 0.002) swept along z, its two
 * sheets 0.004 apart, its domain open at `U0`. Each sheet's foot of a point
 * just over the other is a local minimum of the distance.
 */
const U0 = 0.3, U1 = 2 * Math.PI - 0.5, B = 0.002;
const hairpin: SurfaceEval = {
    u0: U0, u1: U1, v0: 0, v1: 10, closedU: false, scale: 10,
    point: (u, v) => new Vector3(Math.cos(u), B * Math.sin(u), v),
    partials: (u) => ({ su: new Vector3(-Math.sin(u), B * Math.cos(u), 0), sv: new Vector3(0, 0, 1) }),
    nodes: () => [],
};

describe('projectToSurface — the coarse grid\'s nearest node in the wrong basin', () => {
    it('finds the foot on the sheet the point lies on, not the one across', () => {
        // A grid node (the 17 × 17 grid) on the lower sheet, and the point
        // straight across from it on the upper one: that node is the nearest
        // (0.004), an upper one 0.14 along, the grid 0.625 apart along z.
        const lower = U0 + (12 * (U1 - U0)) / 16;
        const u = 2 * Math.PI - lower;
        const p = hairpin.point(u, 5);
        const r = projectToSurface(hairpin, p);
        expect(r.dist).toBeLessThan(1e-12);
        expect(r.u).toBeCloseTo(u, 9);
    });

    it('a point off the surface still gets its nearest foot', () => {
        const p = new Vector3(0, 0.01, 5);
        const r = projectToSurface(hairpin, p);
        expect(r.dist).toBeCloseTo(0.01 - B, 9);
    });
});

/**
 * A narrow folded strip (ABC 00062647, faces iot and iov): the cross-section
 * across `u` a cubic loop from x = 0 out past it and back to x = W, its far
 * side slid half a grid row along y. A point on the near side between two
 * grid rows lies W from the far side's nodes, which are all nearer than any
 * near-side node, and the far side's foot is its clamp at `u1`: W off.
 */
const W = 0.0025, H = 0.005, X = 0.02, SLIDE = 1 / 32;
const bez = (a: number, b: number, c: number, d: number, t: number) => {
    const s = 1 - t;
    return s * s * s * a + 3 * s * s * t * b + 3 * s * t * t * c + t * t * t * d;
};
const dbez = (a: number, b: number, c: number, d: number, t: number) => {
    const s = 1 - t;
    return 3 * s * s * (b - a) + 6 * s * t * (c - b) + 3 * t * t * (d - c);
};
const folded: SurfaceEval = {
    u0: 0, u1: 1, v0: 0, v1: 1, closedU: false, scale: 1,
    point: (u, v) => new Vector3(bez(0, -X, W + X, W, u), v + bez(0, 0, 0, SLIDE, u), bez(0, H, H, 0, u)),
    partials: (u) => ({
        su: new Vector3(dbez(0, -X, W + X, W, u), dbez(0, 0, 0, SLIDE, u), dbez(0, H, H, 0, u)),
        sv: new Vector3(0, 1, 0),
    }),
    nodes: () => [],
};

describe('projectToSurface — a strip folded back on itself', () => {
    it('finds a point of one side on that side, not at the far side\'s clamp', () => {
        const p = folded.point(0, 0.5 + SLIDE);
        const r = projectToSurface(folded, p);
        expect(r.dist).toBeLessThan(1e-12);
        expect(r.u).toBeCloseTo(0, 9);
    });

    it('the same from a seed on the far side', () => {
        const p = folded.point(0, 0.5 + SLIDE);
        const r = projectToSurface(folded, p, { u: 1, v: 0.5 });
        expect(r.dist).toBeLessThan(1e-12);
    });
});

/**
 * Half a unit sphere (mixed-surfaces, the sphere's face `…_1h`): its `v`
 * sides are poles, a whole row of the coarse grid at one point. Near a
 * pole that row is the nearest, every node of it equally near, and
 * Gauss–Newton from a node on the wrong meridian stops at the pole (there
 * `S_u = 0`: it can move only along that meridian, away from the point).
 */
const halfSphere: SurfaceEval = {
    u0: 0, u1: Math.PI, v0: -Math.PI / 2, v1: Math.PI / 2, closedU: false, scale: 2,
    point: (u, v) => new Vector3(Math.cos(v) * Math.cos(u), Math.cos(v) * Math.sin(u), Math.sin(v)),
    partials: (u, v) => ({
        su: new Vector3(-Math.cos(v) * Math.sin(u), Math.cos(v) * Math.cos(u), 0),
        sv: new Vector3(-Math.sin(v) * Math.cos(u), -Math.sin(v) * Math.sin(u), Math.cos(v)),
    }),
    nodes: () => [],
};

/** The distance from `p` to the half sphere, in closed form. */
function halfSphereDistance(p: Vector3): number {
    // Nearest point of the closed half sphere `y ≥ 0` of the unit sphere.
    if (p.y >= 0) return Math.abs(p.length() - 1);
    // Behind the cut: the nearest point is on the rim `y = 0` (a unit circle in x–z).
    const r = Math.hypot(p.x, p.z);
    return Math.hypot(r - 1, p.y);
}

describe('projectToSurface — near a pole', () => {
    it('finds a point beside the pole on its own meridian (mixed-surfaces read 0.073 off)', () => {
        // 0.095 from the south pole: before, the foot was the pole itself.
        const u = 0.265 * Math.PI, v = -Math.PI / 2 + 0.095;
        const p = halfSphere.point(u, v);
        const r = projectToSurface(halfSphere, p);
        expect(r.dist).toBeLessThan(1e-12);
        expect(r.u).toBeCloseTo(u, 6);
    });

    it('agrees with the closed-form distance for points on, over and under the surface', () => {
        // A deterministic scatter, denser towards the poles, the points on
        // the surface and 1e-3, 4e-3 and 2e-2 off it either way.
        let worst = 0, at = '';
        for (let i = 0; i < 37; i++) {
            for (let j = 0; j < 41; j++) {
                const u = (Math.PI * (i + 0.5)) / 37;
                const t = (j + 0.5) / 41;
                const v = (Math.PI / 2) * Math.sign(t - 0.5) * (1 - (1 - Math.abs(2 * t - 1)) ** 2) ;
                const q = halfSphere.point(u, v);
                for (const off of [0, 1e-3, -1e-3, 4e-3, -4e-3, 2e-2, -2e-2]) {
                    const p = q.clone().multiplyScalar(1 + off);
                    const err = projectToSurface(halfSphere, p).dist - halfSphereDistance(p);
                    if (err > worst) { worst = err; at = `u ${u}, v ${v}, off ${off}`; }
                }
            }
        }
        expect(worst, at).toBeLessThan(1e-12);
    });
});
