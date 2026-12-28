/**
 * A plane's section of an imported patch stays on the plane between the
 * march's nodes, also where the patch has a crease. Each point between two
 * nodes goes back on the plane by the step least in `(u, v)`, unless that
 * misses somewhere along the chain, when the whole chain is stepped square to
 * the curve. On ABC 00062121's patch (13 × 67 controls, the first columns
 * kept here) the step missed over a crease for a fortieth of the way between
 * two nodes, and no probe at an eighth met it: points stood 4e-7 off the
 * plane, and a box subtraction was refused
 * `imprint:surface-kind-unsupported`. Where the steps are long the chain is
 * probed finer.
 */
import { expect, it } from 'vitest';
import { Vector3 } from './linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import type { NurbsSurfaceBicubic } from './NurbsSurfaceMath';
import { intersectPlaneFace } from './PlaneFaceIntersection';
import fixture from './PlaneFaceIntersection.sectionCrease.fixture.json';

it('the section of a creased patch by a box\'s flat side is on the plane all along, its points in order', () => {
    const surface: NurbsSurfaceBicubic = { ...fixture, uCount: fixture.countU, vCount: fixture.countV, degreeU: 3, degreeV: 3, controls: fixture.controls.map(([x, y, z]) => new Vector3(x, y, z)) };
    const face = new HalfEdgeMesh().makeNurbsSurfaceBicubicFace(surface);
    expect(face).toBeTruthy();
    const plane = { point: new Vector3(0, 0, -0.012634493402620755), normal: new Vector3(0, 0, 1) };
    const res = intersectPlaneFace(plane, face!);
    expect(res.kind).toBe('intersection');
    if (res.kind !== 'intersection') return;
    expect(res.curves.length).toBeGreaterThan(0);
    let worst = 0;
    for (const c of res.curves) {
        const points = Array.from({ length: 4001 }, (_, i) => c.point(i / 4000));
        for (const p of points) worst = Math.max(worst, Math.abs(p.z - plane.point.z));
        // Evenly along the curve but for the bends between nodes: no point jumps past others, or back.
        const steps = points.slice(1).map((p, i) => p.distanceTo(points[i]));
        const whole = steps.reduce((a, b) => a + b, 0);
        expect(Math.max(...steps)).toBeLessThan((4 * whole) / 4000);
    }
    // 1e-9 of the part's size (0.07).
    expect(worst).toBeLessThan(7e-11);
});
