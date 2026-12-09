/**
 * `SphereTorusForm.ts`: a sphere or torus piece read back off its exact
 * rational form, the closed-form inversion, and the plane sections.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from './linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { buildRevolvedShell, trialRevolvedShell, type RevolvedShellSpec } from '../half-edge/RevolvedShell';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { loadCurveIntersectionSolver } from './CurveIntersection';
import { loadFaceIntersectionSolver } from './FaceIntersection';
import { loadHostPatchImpl } from '../half-edge/HostPatchCore';
import { loadFaceArea } from '../half-edge/FaceAreaCore';
import { gridSurfaceEval, type GridSurfaceValue } from './GridSurface';
import { RevolvedSurface, arcOf } from '../io/generated-import/readers/stepSurface';
import { shapeDistance, sphereTorusOf, sphereTorusPlaneCircles, sphereTorusUV } from './SphereTorusForm';
import { intersectPlaneFace } from './PlaneFaceIntersection';
import { exactBoolean } from '../bsp/ExactBoolean';
import { withOperandWeld } from '../bsp/BooleanScale';
import { validateMesh } from '../half-edge/MeshValidator';
import { computeMassProperties } from '../half-edge/MassProperties';
import type { ImportNurbsSurface } from '../io/generated-import/ImportIR';
import type { NurbsSurfaceFaceSurface } from '../half-edge/FaceSurface';

beforeAll(async () => {
    await Promise.all([loadDevelopedArcEvaluator(), loadCurveIntersectionSolver(), loadFaceIntersectionSolver(), loadHostPatchImpl(), loadFaceArea()]);
}, 120_000);

const T = 120_000;

function revolved(spec: RevolvedShellSpec): HalfEdgeMesh {
    const trial = trialRevolvedShell(spec);
    if (!trial) throw new Error('the solid did not build');
    const mesh = new HalfEdgeMesh();
    buildRevolvedShell(mesh, spec, trial.reverse);
    return mesh;
}

function patches(mesh: HalfEdgeMesh): GridSurfaceValue[] {
    return [...mesh.faces.values()].map((f) => f.surface).filter((s): s is Extract<GridSurfaceValue, { kind: 'rational-bezier-bicubic-patch' }> => s.kind === 'rational-bezier-bicubic-patch');
}

/** The reader's NURBS form of a STEP sphere or torus over an angle box. */
function stepNurbs(s: RevolvedSurface, th0: number, th1: number, m0: number, m1: number): NurbsSurfaceFaceSurface {
    const n: ImportNurbsSurface = s.nurbs(arcOf(th0, th1 - th0), m0, m1, arcOf(m0, m1 - m0), 0);
    return {
        kind: 'nurbs-surface',
        surface: {
            degreeU: n.degreeU, degreeV: n.degreeV, countU: n.countU, countV: n.countV,
            controls: n.controls.map((p) => new Vector3(p[0], p[1], p[2])), weights: n.weights, knotsU: n.knotsU, knotsV: n.knotsV,
        },
    } as NurbsSurfaceFaceSurface;
}

function checkReading(g: GridSurfaceValue, kind: 'sphere' | 'torus', center: Vector3, ring: number, radius: number): void {
    const surf = gridSurfaceEval(g);
    const f = sphereTorusOf(surf, g);
    expect(f?.kind).toBe(kind);
    expect(f!.center.distanceTo(center)).toBeLessThan(1e-9);
    expect(Math.abs(f!.ring - ring)).toBeLessThan(1e-9);
    expect(Math.abs(f!.radius - radius)).toBeLessThan(1e-9);
    for (let i = 0; i <= 7; i++) {
        for (let j = 0; j <= 7; j++) {
            const u = surf.u0 + ((surf.u1 - surf.u0) * i) / 7, v = surf.v0 + ((surf.v1 - surf.v0) * j) / 7;
            const p = surf.point(u, v);
            const [iu, iv] = sphereTorusUV(f!, p);
            expect(surf.point(iu, iv).distanceTo(p)).toBeLessThan(1e-9);
        }
    }
}

describe('reading a sphere or torus off its rational form', () => {
    it('every patch of a revolved sphere and torus', () => {
        const c = new Vector3(1, -2, 0.5);
        const axis = new Vector3(1, 1, 1).normalize();
        const ref = new Vector3(1, -1, 0).normalize();
        for (const g of patches(revolved({ center: c, axis, refAxis: ref, ring: 0, radius: 3 }))) checkReading(g, 'sphere', c, 0, 3);
        for (const g of patches(revolved({ center: c, axis, refAxis: ref, ring: 5, radius: 2 }))) checkReading(g, 'torus', c, 5, 2);
    });

    it('the STEP reader\'s NURBS form of a part of one, over several arcs each way', () => {
        const frame = { o: [0.5, 0, -1] as [number, number, number], x: [1, 0, 0] as [number, number, number], y: [0, 1, 0] as [number, number, number], z: [0, 0, 1] as [number, number, number] };
        const sph = new RevolvedSurface('SPHERICAL_SURFACE', frame as never, { kind: 'circle', rc: 0, a: 2 });
        checkReading(stepNurbs(sph, -0.3, 4.1, -1.2, 1.4), 'sphere', new Vector3(0.5, 0, -1), 0, 2);
        const tor = new RevolvedSurface('TOROIDAL_SURFACE', frame as never, { kind: 'circle', rc: 4, a: 1 });
        checkReading(stepNurbs(tor, 0.2, 5.9, -2.5, 3.0), 'torus', new Vector3(0.5, 0, -1), 4, 1);
    });

    it('a patch on no sphere or torus reads null', () => {
        // A sphere's patch with one control pulled off it.
        const g = patches(revolved({ center: new Vector3(), axis: new Vector3(0, 0, 1), refAxis: new Vector3(1, 0, 0), ring: 0, radius: 1 }))[0];
        const bent = { ...g, controls: (g as unknown as { controls: Vector3[] }).controls.map((p, k) => (k === 5 ? p.clone().multiplyScalar(1.01) : p.clone())) } as GridSurfaceValue;
        expect(sphereTorusOf(gridSurfaceEval(bent), bent)).toBeNull();
    });
});

describe('plane sections in closed form', () => {
    const shape = { center: new Vector3(0, 0, 0), axis: new Vector3(0, 0, 1), ring: 5, radius: 2 };

    it('a sphere: one circle, a touch, or nothing', () => {
        const s = { ...shape, ring: 0, radius: 3 };
        const n = new Vector3(0, 0.6, 0.8);
        const one = sphereTorusPlaneCircles(s, n, 1, 1e-12)!;
        expect(one.circles).toHaveLength(1);
        expect(one.circles[0].radius).toBeCloseTo(Math.sqrt(8), 12);
        for (let t = 0; t < 6; t += 0.5) {
            const c = one.circles[0];
            const p = c.center.clone().addScaledVector(c.U, Math.cos(t)).addScaledVector(c.V, Math.sin(t));
            expect(Math.abs(shapeDistance(s, p))).toBeLessThan(1e-12);
            expect(Math.abs(n.dot(p) - 1)).toBeLessThan(1e-12);
        }
        expect(sphereTorusPlaneCircles(s, n, 3, 1e-12)!.points).toHaveLength(1);
        expect(sphereTorusPlaneCircles(s, n, 3.5, 1e-12)!.circles).toHaveLength(0);
    });

    it('a torus: two circles square to the axis, two meridians through it, none aslant', () => {
        const flat = sphereTorusPlaneCircles(shape, new Vector3(0, 0, 1), 1, 1e-12)!;
        expect(flat.circles.map((c) => c.radius).sort()).toEqual([5 - Math.sqrt(3), 5 + Math.sqrt(3)].sort());
        const top = sphereTorusPlaneCircles(shape, new Vector3(0, 0, -1), -2, 1e-12)!;
        expect(top.circles).toHaveLength(1);
        expect(top.circles[0].tangent).toBe(true);
        const meridians = sphereTorusPlaneCircles(shape, new Vector3(1, 0, 0), 0, 1e-12)!;
        expect(meridians.circles).toHaveLength(2);
        for (const c of meridians.circles) expect(Math.abs(Math.abs(c.center.y) - 5)).toBeLessThan(1e-12);
        expect(sphereTorusPlaneCircles(shape, new Vector3(1, 0, 1).normalize(), 0, 1e-12)).toBeNull();
        expect(sphereTorusPlaneCircles(shape, new Vector3(1, 0, 0), 1, 1e-12)).toBeNull();
    });

    it('a patch of a sphere cut by a plane: circle records clipped to the patch', () => {
        const mesh = revolved({ center: new Vector3(), axis: new Vector3(0, 0, 1), refAxis: new Vector3(1, 0, 0), ring: 0, radius: 2 });
        let total = 0;
        for (const face of mesh.faces.values()) {
            const r = intersectPlaneFace({ point: new Vector3(0.7, 0, 0), normal: new Vector3(1, 0, 0) }, face);
            expect(r.kind).toBe('intersection');
            if (r.kind !== 'intersection') continue;
            for (const c of r.curves) {
                expect(c.kind).toBe('circle');
                if (c.kind !== 'circle') continue;
                total += Math.abs(c.sweepAngle);
                for (let i = 0; i <= 8; i++) {
                    const p = c.point(i / 8);
                    expect(Math.abs(p.length() - 2)).toBeLessThan(1e-12);
                    expect(Math.abs(p.x - 0.7)).toBeLessThan(1e-12);
                }
            }
        }
        // The circle once round, in pieces on the patches it crosses (each
        // piece runs on to the patch line within the incidence band).
        expect(Math.abs(total - 2 * Math.PI)).toBeLessThan(1e-7);
    });
});

describe('the exact Boolean of a box and a patched sphere', () => {
    function box(min: Vector3, max: Vector3): HalfEdgeMesh {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min, max });
        for (const f of mesh.faces.values()) f.surface = { kind: 'planar' };
        return mesh;
    }

    it('a box face through the sphere off its patch lines: exact, at the closed-form volume', () => {
        // Sphere r 2 at the origin; the box keeps x ≥ 0.7 of it: a cap of height 1.3.
        const ball = () => revolved({ center: new Vector3(), axis: new Vector3(0, 0, 1), refAxis: new Vector3(1, 0, 0), ring: 0, radius: 2 });
        const a = ball(), b = box(new Vector3(0.7, -3, -3), new Vector3(3, 3, 3));
        const res = withOperandWeld([a, b], () => exactBoolean(a, b, 'intersection'));
        if (res.kind !== 'exact') throw new Error(`refused at ${res.stage}: ${res.reason} — ${res.message}`);
        expect(validateMesh(res.mesh, '+1', { expectClosed: true })).toEqual([]);
        const h = 1.3;
        const cap = (Math.PI * h * h * (3 * 2 - h)) / 3;
        // The faces are exact: four trimmed patches bounded by arcs, and a disc.
        expect([...res.mesh.halfEdges.values()].every((he) => he.curve.type === 'arc')).toBe(true);
        const { volume } = computeMassProperties(res.mesh);
        expect(Math.abs(volume! - cap) / cap).toBeLessThan(1e-9);
    }, T);
});
