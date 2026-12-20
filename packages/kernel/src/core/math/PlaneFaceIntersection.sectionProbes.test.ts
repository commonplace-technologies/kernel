/**
 * A plane's section of an imported patch stays on the plane between the
 * march's nodes. Each point between two nodes goes back on the plane by
 * the step least in `(u, v)`, unless that step misses the plane somewhere
 * along the chain, when the whole chain takes the step square to the
 * curve. Probing for the miss at quarters of each step found none on ABC
 * 0007 00078866's patch (a NURBS strip 50 × 4 controls, its `u` spanning
 * 7.6e-3), while points between the probes stayed 7.7e-7 off the plane
 * (a band of 8e-11): the push's subtract refused
 * `imprint:surface-kind-unsupported`. Probed at eighths, the chain is
 * stepped square and the section is on the plane all along.
 */
import { expect, it } from 'vitest';
import { Vector3 } from './linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import type { NurbsSurfaceBicubic } from './NurbsSurfaceMath';
import { intersectPlaneFace } from './PlaneFaceIntersection';
import fixture from './PlaneFaceIntersection.sectionProbes.fixture.json';

it('the section of ABC 00078866\'s patch by its flat neighbor\'s plane is on the plane all along', () => {
    const surface: NurbsSurfaceBicubic = { ...fixture, uCount: fixture.countU, vCount: fixture.countV, degreeU: 3, degreeV: 3, controls: fixture.controls.map(([x, y, z]) => new Vector3(x, y, z)) };
    const face = new HalfEdgeMesh().makeNurbsSurfaceBicubicFace(surface);
    expect(face).toBeTruthy();
    const plane = { point: new Vector3(0, 0, 0.01699474724465787), normal: new Vector3(0, 0, 1) };
    const res = intersectPlaneFace(plane, face!);
    expect(res.kind).toBe('intersection');
    if (res.kind !== 'intersection') return;
    expect(res.curves.length).toBeGreaterThan(0);
    let worst = 0;
    for (const c of res.curves) {
        for (let i = 0; i <= 2000; i++) worst = Math.max(worst, Math.abs(c.point(i / 2000).z - plane.point.z));
    }
    // 1e-9 of the part's size (0.04).
    expect(worst).toBeLessThan(4e-11);
});
