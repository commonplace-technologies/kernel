/**
 * `CoaxialRevolution.ts`: two faces on surfaces of revolution about one
 * axis meet in parallels, read in closed form; the exact Boolean of a
 * cylinder with a coaxial sphere or torus, against the closed-form volume.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from './linear';
import type { Face, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { cylinder, placed, sphere, torus } from '../half-edge/RevolvedSolids.testutil';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { loadHostPatchImpl } from '../half-edge/HostPatchCore';
import { loadFaceArea } from '../half-edge/FaceAreaCore';
import { loadCurveIntersectionSolver } from './CurveIntersection';
import { faceFaceCurves, loadFaceIntersectionSolver } from './FaceIntersection';
import { buildMonogonSolid } from '../half-edge/DevelopedArcTrim.testutil';
import { exactBoolean } from '../bsp/ExactBoolean';
import { withOperandWeld } from '../bsp/BooleanScale';
import { validateMesh } from '../half-edge/MeshValidator';
import { computeMassProperties } from '../half-edge/MassProperties';

beforeAll(async () => {
    await Promise.all([loadDevelopedArcEvaluator(), loadCurveIntersectionSolver(), loadFaceIntersectionSolver(), loadHostPatchImpl(), loadFaceArea()]);
}, 120_000);

const T = 120_000;

/** Both operands turned about y by `tilt` and moved by `shift`, so the axis is no world axis. */
function pose(m: HalfEdgeMesh, tilt: number, shift: Vector3): HalfEdgeMesh {
    return placed(m, { rotateY: tilt, translate: shift });
}

function common(a: HalfEdgeMesh, b: HalfEdgeMesh): HalfEdgeMesh {
    const res = withOperandWeld([a, b], () => exactBoolean(a, b, 'intersection'));
    if (res.kind !== 'exact') throw new Error(`refused at ${res.stage}: ${res.reason} — ${res.message}`);
    expect(validateMesh(res.mesh, '+1', { expectClosed: true })).toEqual([]);
    return res.mesh;
}

describe('coaxial surfaces of revolution meet in parallels', () => {
    it('a cylinder wall and a coaxial sphere: circles, from the plane sections', () => {
        const ball = sphere(2), can = placed(cylinder(1, 6), { translate: new Vector3(0, 0, -3) });
        const wall = [...can.faces.values()].find((f) => f.surface.kind !== 'planar')!;
        let n = 0;
        for (const patch of ball.faces.values()) {
            const r = faceFaceCurves(wall, patch);
            if (r.kind !== 'intersection') continue;
            for (const c of r.curves) {
                n++;
                expect(r.method).toBe('plane-section');
                for (let i = 0; i <= 8; i++) {
                    const p = c.point(i / 8);
                    expect(Math.abs(Math.hypot(p.x, p.y) - 1)).toBeLessThan(1e-12);
                    expect(Math.abs(Math.abs(p.z) - Math.sqrt(3))).toBeLessThan(1e-12);
                }
            }
        }
        expect(n).toBeGreaterThan(0);
    });

    it('a rod and the cone that stands on its end, their rims started a quarter turn apart: one circle, not marched', () => {
        const wall = (r0: number, r1: number, z: number, h: number, seamAxis: Vector3): Face => buildMonogonSolid({ center: new Vector3(0, 0, z), radius: r0, height: h, scale: r1 / r0, seamAxis }).wall;
        const rod = wall(2, 2, 0, 3, new Vector3(1, 0, 0)), cone = wall(2, 1.5, 3, 0.5, new Vector3(0, -1, 0));
        for (const [a, b] of [[rod, cone], [cone, rod]]) {
            const r = faceFaceCurves(a, b);
            if (r.kind !== 'intersection') throw new Error(r.reason);
            expect(r.method).toBe('plane-section');
            expect(r.certified).toBe(true);
            expect(r.curves.length).toBeGreaterThan(0);
            for (const c of r.curves) for (let i = 0; i <= 8; i++) {
                const p = c.point(i / 8);
                expect(Math.abs(Math.hypot(p.x, p.y) - 2)).toBeLessThan(1e-12);
                expect(Math.abs(p.z - 3)).toBeLessThan(1e-12);
            }
        }
    });

    it('two spheres meet in one circle, read in closed form, not marched', () => {
        // Their profiles about the line through both centers are two circles centered
        // on it, crossing once on each side of the axis: the same parallel.
        const a = sphere(2), b = placed(sphere(2), { translate: new Vector3(0.6, -0.5, 1.1) });
        let n = 0;
        const c = new Vector3(0.3, -0.25, 0.55), r = Math.sqrt(4 - c.lengthSq());
        for (const pa of a.faces.values()) {
            for (const pb of b.faces.values()) {
                const res = faceFaceCurves(pa, pb);
                if (res.kind !== 'intersection') continue;
                for (const k of res.curves) {
                    n++;
                    expect(res.method).toBe('plane-section');
                    for (let i = 0; i <= 8; i++) expect(Math.abs(k.point(i / 8).distanceTo(c) - r)).toBeLessThan(1e-12);
                }
            }
        }
        expect(n).toBeGreaterThan(0);
    });

    it('two spheres, tilted and moved: exact, at the lens volume', () => {
        // Equal spheres r 2, centers d apart: V = (π/12)(4r + d)(2r − d)².
        const d = 1.5, tilt = 0.4, shift = new Vector3(0.3, -1, 2);
        const a = pose(sphere(2), tilt, shift), b = pose(placed(sphere(2), { translate: new Vector3(0, 0, d) }), tilt, shift);
        const out = common(a, b);
        const want = (Math.PI / 12) * (8 + d) * (4 - d) ** 2;
        expect([...out.halfEdges.values()].filter((h) => h.curve.type === 'patch-intersection' || h.curve.type === 'surface-intersection')).toEqual([]);
        expect(Math.abs(computeMassProperties(out).volume! - want) / want).toBeLessThan(1e-8);
    }, T);

    it('a sphere through a cylinder on its axis, tilted: exact, at the closed-form volume', () => {
        // Sphere r 2 ∩ the cylinder r 1: V = (4π/3)(R³ − (R² − a²)^{3/2}).
        const tilt = 0.4, shift = new Vector3(0.3, -1, 2);
        const ball = pose(sphere(2), tilt, shift);
        const can = pose(placed(cylinder(1, 6), { translate: new Vector3(0, 0, -3) }), tilt, shift);
        const out = common(ball, can);
        const want = ((4 * Math.PI) / 3) * (8 - 3 * Math.sqrt(3));
        expect([...out.halfEdges.values()].filter((h) => h.curve.type === 'patch-intersection' || h.curve.type === 'surface-intersection')).toEqual([]);
        expect(Math.abs(computeMassProperties(out).volume! - want) / want).toBeLessThan(1e-8);
    }, T);

    it('a torus cut by a coaxial cylinder through its crest: exact, at the closed-form volume', () => {
        // Torus R 4, r 1; the cylinder r 4 from z = −0.5 up past the crest
        // (z = 1, a patch line where the wall crosses the tube square on).
        // The common is the tube's inner half above z = −0.5:
        // V = π ∫ (8s − s²) dz over [−0.5, 1], s = √(1 − z²).
        const ring = torus(4, 1);
        const can = placed(cylinder(4, 2), { translate: new Vector3(0, 0, -0.5) });
        const out = common(ring, can);
        const seg = Math.PI / 4 + (0.5 * Math.sqrt(0.75) + Math.PI / 6) / 2;
        const want = Math.PI * (8 * seg - 1.125);
        expect([...out.halfEdges.values()].filter((h) => h.curve.type === 'patch-intersection' || h.curve.type === 'surface-intersection')).toEqual([]);
        expect(Math.abs(computeMassProperties(out).volume! - want) / want).toBeLessThan(1e-8);
    }, T);
});
