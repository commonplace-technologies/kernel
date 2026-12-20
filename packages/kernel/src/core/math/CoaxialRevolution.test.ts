/**
 * `CoaxialRevolution.ts`: two faces on surfaces of revolution about one
 * axis meet in parallels, read in closed form; the exact Boolean of a
 * cylinder with a coaxial sphere or torus, against the closed-form volume.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from './linear';
import type { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { cylinder, placed, sphere, torus } from '../half-edge/RevolvedSolids.testutil';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { loadHostPatchImpl } from '../half-edge/HostPatchCore';
import { loadFaceArea } from '../half-edge/FaceAreaCore';
import { loadCurveIntersectionSolver } from './CurveIntersection';
import { faceFaceCurves, loadFaceIntersectionSolver } from './FaceIntersection';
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
