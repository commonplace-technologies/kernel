/**
 * The line overlays (`AnalysisLines.ts`): isocurves on a curved face, and
 * the curvature comb of a curved edge, read off the exact geometry.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { closeBottomFromNullFaceLoop } from '../half-edge/CuboidBuilder';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { kernelTessellation, loadGeometryClass } from '../half-edge/KernelTessellation';
import { arcCurve, bernsteinCurve } from '../math/CurveSurfaceSolve';
import { COMB_FRACTION, COMB_SAMPLES, ISOCURVE_SAMPLES, curvatureCombs, curvatureVector, faceIsocurves } from './AnalysisLines';

beforeAll(async () => { await loadDevelopedArcEvaluator(); await loadGeometryClass(); });

/** A closed cylinder of radius 2 and height 3 on the origin. */
function cylinder(): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    const { face: disk } = mesh.makeCircleEdge(new Vector3(), 2, new Vector3(0, 0, 1));
    const rim = disk.outerLoop!.twin!;
    mesh.extrudeFace(disk, 3);
    closeBottomFromNullFaceLoop(mesh, rim);
    return mesh;
}

/** The segments' ends, as points. */
function ends(xyz: Float32Array): Vector3[] {
    const out: Vector3[] = [];
    for (let i = 0; i < xyz.length; i += 3) out.push(new Vector3(xyz[i], xyz[i + 1], xyz[i + 2]));
    return out;
}

describe('isocurves', () => {
    it('lie on a cylinder wall, a hair to either side, in both directions', () => {
        const mesh = cylinder();
        const wall = [...mesh.faces.values()].find((f) => f.surface.kind === 'ruled')!;
        const lines = faceIsocurves(mesh, wall, 4, 0.001)!;
        // Three lines each way, every step kept (an untrimmed wall), twice.
        expect(lines.length).toBe(2 * 3 * ISOCURVE_SAMPLES * 2 * 6);
        const radii = ends(lines).map((p) => Math.hypot(p.x, p.y));
        // On the wall, off it by the lift (twice the sag) to either side.
        for (const r of radii) expect(Math.abs(r - 2)).toBeLessThan(0.01);
        expect(radii.some((r) => r > 2)).toBe(true);
        expect(radii.some((r) => r < 2)).toBe(true);
        // Rings at three heights, and rulings that run the wall's height.
        const zs = new Set(ends(lines).map((p) => p.z.toFixed(3)));
        for (const z of ['0.750', '1.500', '2.250']) expect(zs.has(z)).toBe(true);
        expect(zs.has('0.000') && zs.has('3.000')).toBe(true);
    });

    it('a flat face has none', () => {
        const mesh = cylinder();
        const cap = [...mesh.faces.values()].find((f) => f.surface.kind === 'planar')!;
        expect(faceIsocurves(mesh, cap, 8, 0.001)!.length).toBe(0);
    });

    it('the kernel query reads them once the module is loaded', () => {
        const mesh = cylinder();
        const tess = kernelTessellation(mesh)!;
        const wall = [...mesh.faces.values()].find((f) => f.surface.kind === 'ruled')!;
        expect(tess.isocurves(wall.id, 4)!.length).toBeGreaterThan(0);
        expect(tess.isocurves('no-such-face', 4)).toBeNull();
    });
});

describe('curvature combs', () => {
    it('an arc\'s curvature vector points at its center, 1/R long', () => {
        const arc = arcCurve({
            type: 'arc', center: new Vector3(1, 2, 0), normal: new Vector3(0, 0, 1), radius: 4,
            startAngle: 0, sweepAngle: Math.PI, refAxis: new Vector3(1, 0, 0),
        });
        for (const t of [0, 0.3, 1]) {
            const k = curvatureVector(arc, t);
            expect(k.length()).toBeCloseTo(0.25, 5);
            const toCenter = new Vector3(1, 2, 0).sub(arc.point(t)).normalize();
            expect(k.clone().normalize().dot(toCenter)).toBeCloseTo(1, 5);
        }
    });

    it('a straight Bézier has none; an S curve changes side at its inflection', () => {
        const straight = bernsteinCurve([new Vector3(0, 0, 0), new Vector3(1, 0, 0), new Vector3(2, 0, 0), new Vector3(3, 0, 0)]);
        expect(curvatureVector(straight, 0.4).length()).toBeLessThan(1e-6);
        const s = bernsteinCurve([new Vector3(0, 0, 0), new Vector3(1, 1, 0), new Vector3(2, -1, 0), new Vector3(3, 0, 0)]);
        expect(Math.sign(curvatureVector(s, 0.2).y)).toBe(-Math.sign(curvatureVector(s, 0.8).y));
    });

    it('hairs stand away from the bend, the longest a tenth of the edge, times the gain', () => {
        const arc = arcCurve({
            type: 'arc', center: new Vector3(), normal: new Vector3(0, 0, 1), radius: 1,
            startAngle: 0, sweepAngle: Math.PI / 2, refAxis: new Vector3(1, 0, 0),
        });
        const length = Math.PI / 2;
        for (const gain of [1, 2]) {
            const segs = ends(curvatureCombs([arc], gain));
            // A hair and (after the first) an envelope piece per sample.
            expect(segs.length).toBe(2 * (2 * COMB_SAMPLES + 1));
            const hair = segs[1].distanceTo(segs[0]);
            expect(hair).toBeCloseTo(gain * COMB_FRACTION * length, 2);
            // Outward: the tip is further from the center than the root.
            expect(segs[1].length()).toBeGreaterThan(segs[0].length());
        }
    });

    it('the kernel query combs the selected edge, or the edges of a selected face', () => {
        const mesh = cylinder();
        const tess = kernelTessellation(mesh)!;
        const cap = [...mesh.faces.values()].find((f) => f.surface.kind === 'planar')!;
        const rim = mesh.getFaceHalfEdges(cap)[0];
        const one = tess.curvatureCombs(new Set([rim.id]), 1).length;
        expect(one).toBeGreaterThan(0);
        expect(tess.curvatureCombs(new Set([cap.id]), 1).length).toBe(one);
        // Every curved edge: both rims.
        expect(tess.curvatureCombs(null, 1).length).toBe(2 * one);
        // A selection of nothing curved: no comb.
        expect(tess.curvatureCombs(new Set(['nothing']), 1).length).toBe(0);
    });
});
