/**
 * A plane through one rail of a twisted side (a loft from a rectangle to
 * the same rectangle turned 45° and moved: each side a quad between two
 * straight rails, not flat). Such a side is `S(u, v) = (1 − v)·A(u) +
 * v·B(u)` with both rails straight, so where the plane holds one rail it
 * meets the side along that rail and along one line `v = v₀`, straight
 * too. The section was read as a trace there, a curve with no exact edge,
 * and a box standing on that plane was refused in one frame (fuzz hunt
 * fb9ff3ce53, run 104, seed 1711460806, case 4). It is a segment.
 *
 * Fixture: the loft as the hunt built it (`HalfEdgeMesh.toJSON`).
 */
import { beforeAll, expect, it } from 'vitest';
import { Vector3 } from './linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { loadKernel } from '../kernelLoad';
import { intersectPlaneFace } from './PlaneFaceIntersection';
import loft from './PlaneFaceIntersection.twistedSide.fixture.json' with { type: 'json' };

beforeAll(async () => { await loadKernel(); });

it('a plane through a rail of a twisted side meets it in straight lines', () => {
    const mesh = new HalfEdgeMesh();
    mesh.fromJSON(loft as Parameters<HalfEdgeMesh['fromJSON']>[0]);
    const side = [...mesh.faces.values()].find((f) => f.id.endsWith('_b8y'))!;
    const r = intersectPlaneFace({ point: new Vector3(0, 1.5, 0), normal: new Vector3(0, 1, 0) }, side, { faces: mesh.faces });
    expect(r.kind).toBe('intersection');
    if (r.kind !== 'intersection') return;
    const curves = r.curves.filter((c) => c.start.distanceTo(c.end) > 1e-6);
    expect(curves.length).toBeGreaterThan(0);
    for (const c of curves) {
        expect(['segment', 'ruling']).toContain(c.kind);
        // On the plane and straight between its ends.
        for (const s of [0.25, 0.5, 0.75]) {
            const p = c.point(s);
            expect(Math.abs(p.y - 1.5)).toBeLessThan(1e-9);
            expect(p.distanceTo(c.start.clone().lerp(c.end, s))).toBeLessThan(1e-9);
        }
    }
});
