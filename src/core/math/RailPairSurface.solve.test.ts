/**
 * ADR-108 K4 — `solvePointOnSurfaces`: the point near a seed that lies on
 * every given rail-pair surface and plane at once (the re-fit's cut
 * vertex where walls with parallel rulings, three walls, or more planes
 * than a curve needs meet).
 *
 * Truth is closed form: cylinders `x² + y² = R²` about their own axes,
 * planes, and the points where they meet. Three frames.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from './linear';
import { TOLERANCES } from './KernelTolerances';
import { solvePointOnSurfaces, type RailPairValue } from './RailPairSurface';

interface Frame { name: string; k: number; origin: Vector3; tilt: number }
const FRAMES: Frame[] = [
    { name: 'axis-aligned', k: 1, origin: new Vector3(), tilt: 0 },
    { name: 'rotated, off-origin', k: 1, origin: new Vector3(40, -25, 12), tilt: 0.7 },
    { name: 'building scale, rotated, off-origin', k: 25, origin: new Vector3(300, -200, 40), tilt: 1.9 },
];
const SPIN = new Vector3(1, 2, 3).normalize();
const D = (f: Frame, x: number, y: number, z: number) => new Vector3(x, y, z).applyAxisAngle(SPIN, f.tilt);
const P = (f: Frame, x: number, y: number, z: number) => D(f, x, y, z).multiplyScalar(f.k).add(f.origin);

/** A full cylinder (local), radius `r`, axis through `(cx, cy, cz)` along `axis`, length `h`. */
function cylinder(f: Frame, r: number, c: [number, number, number], axis: [number, number, number], h: number) {
    const a = new Vector3(...axis).normalize();
    const ref = Math.abs(a.x) < 0.9 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0);
    ref.addScaledVector(a, -ref.dot(a)).normalize();
    const base = new Vector3(...c);
    const circle = (shift: number) => ({
        type: 'arc' as const,
        center: P(f, base.x + a.x * shift, base.y + a.y * shift, base.z + a.z * shift),
        normal: D(f, a.x, a.y, a.z),
        refAxis: D(f, ref.x, ref.y, ref.z),
        radius: r * f.k,
        startAngle: 0,
        sweepAngle: 2 * Math.PI,
    });
    const rails: RailPairValue = { railA: circle(0), railB: circle(h) };
    const center = P(f, base.x, base.y, base.z), dir = D(f, a.x, a.y, a.z);
    const off = (p: Vector3): number => {
        const q = p.clone().sub(center);
        return Math.abs(q.addScaledVector(dir, -q.dot(dir)).length() - r * f.k);
    };
    return { rails, off };
}

const plane = (f: Frame, p: [number, number, number], n: [number, number, number]) =>
    ({ point: P(f, ...p), normal: D(f, ...n) });

describe.each(FRAMES)('ADR-108 K4 — solvePointOnSurfaces — $name', (f) => {
    const scale = 20 * f.k + f.origin.length();
    const tol = TOLERANCES.refitSnapResidualRel * scale + 64 * Number.EPSILON * scale;
    const exact = 1e-9 * scale;
    const reach = 0.05 * scale;
    const SIN = TOLERANCES.ruledIntersectionNearTangentSin;

    it('two walls with parallel rulings and a cap plane: the point on their shared ruling, in the plane', () => {
        const A = cylinder(f, 5, [0, 0, 0], [0, 0, 1], 8);
        const B = cylinder(f, 3, [5.5, 0, 2], [0, 0, 1], 8);
        // The circles' crossing: x = (5.5² + 5² − 3²) / 11, y = √(25 − x²).
        const x = (30.25 + 25 - 9) / 11, y = Math.sqrt(25 - x * x);
        const res = solvePointOnSurfaces(P(f, x + 0.01, y - 0.02, 5.003), [A.rails, B.rails], [plane(f, [0, 0, 5], [0, 0, 1])], tol, reach, SIN);
        expect(res.kind).toBe('point');
        const p = (res as { point: Vector3 }).point;
        expect(p.distanceTo(P(f, x, y, 5))).toBeLessThan(exact);
    });

    it('two walls with parallel rulings and no plane: a point of the shared ruling, moved square to it', () => {
        const A = cylinder(f, 5, [0, 0, 0], [0, 0, 1], 8);
        const B = cylinder(f, 3, [5.5, 0, 2], [0, 0, 1], 8);
        const seed = P(f, 4.21, 2.69, 4.4);
        const res = solvePointOnSurfaces(seed, [A.rails, B.rails], [], tol, reach, SIN);
        expect(res.kind).toBe('point');
        const p = (res as { point: Vector3 }).point;
        expect(A.off(p)).toBeLessThan(exact);
        expect(B.off(p)).toBeLessThan(exact);
        // The shortest move: none of it along the rulings.
        expect(Math.abs(p.clone().sub(seed).dot(D(f, 0, 0, 1)))).toBeLessThan(exact);
    });

    it('three crossing walls: the point on all three', () => {
        const Z = cylinder(f, 5, [0, 0, -10], [0, 0, 1], 20);
        const X = cylinder(f, 4.5, [-10, 0, 0], [1, 0, 0], 20);
        const Y = cylinder(f, 4, [0, -10, 0], [0, 1, 0], 20);
        const truth = P(f, Math.sqrt(10.375), Math.sqrt(14.625), Math.sqrt(5.625));
        const res = solvePointOnSurfaces(truth.clone().add(D(f, 0.02, -0.01, 0.015).multiplyScalar(f.k)), [Z.rails, X.rails, Y.rails], [], tol, reach, SIN);
        expect(res.kind).toBe('point');
        expect((res as { point: Vector3 }).point.distanceTo(truth)).toBeLessThan(exact);
    });

    it('a wall and three planes whose corner is on it: that corner; a corner off it: none', () => {
        const Z = cylinder(f, 5, [0, 0, 0], [0, 0, 1], 8);
        const c = [3, 4, 2] as const;
        const planes = [plane(f, [...c], [1, 0, 0]), plane(f, [...c], [0, 1, 0]), plane(f, [...c], [0, 0, 1])];
        const res = solvePointOnSurfaces(P(f, 3.01, 3.99, 2.01), [Z.rails], planes, tol, reach, SIN);
        expect(res.kind).toBe('point');
        expect((res as { point: Vector3 }).point.distanceTo(P(f, ...c))).toBeLessThan(exact);
        const off = [plane(f, [3.02, 4, 2], [1, 0, 0]), planes[1], planes[2]];
        expect(solvePointOnSurfaces(P(f, 3.01, 3.99, 2.01), [Z.rails], off, tol, reach, SIN).kind).toBe('none');
    });

    it('one surface given twice counts once', () => {
        const A = cylinder(f, 5, [0, 0, 0], [0, 0, 1], 8);
        const res = solvePointOnSurfaces(P(f, 5.01, 0.02, 3), [A.rails, A.rails], [plane(f, [0, 0, 3], [0, 0, 1])], tol, reach, SIN);
        // Two constraints left (the wall and the plane): a point of the circle, near the seed.
        expect(res.kind).toBe('point');
        expect(A.off((res as { point: Vector3 }).point)).toBeLessThan(exact);
    });

    it('two walls crossing at a grazing angle are reported tangent', () => {
        // Two equal cylinders whose axes meet at right angles touch at the
        // points where the axes' common normal meets the walls.
        const A = cylinder(f, 5, [0, 0, -10], [0, 0, 1], 20);
        const B = cylinder(f, 5, [-10, 0, 0], [1, 0, 0], 20);
        const res = solvePointOnSurfaces(P(f, 0.001, 5.0001, 0.001), [A.rails, B.rails], [plane(f, [0, 0, 0], [1, 0, 0])], tol, reach, SIN);
        expect(res.kind).not.toBe('point');
    });
});
