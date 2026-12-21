/**
 * ADR-122 D3 — a flat rail-pair face's model builds its surface when first
 * evaluated (`surfaceOnFirstUse`), not when the face is read.
 *
 * The surface it builds is the surface the eager read kept: the same
 * domain and scale, and every point, partials and subdivision box equal
 * (`toEqual`, `Object.is` on every number) to `railPairSurface` of the
 * model's own rail value; and a pick reports the same `(u, v)` with the
 * face model cache on and off.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from './linear';
import '../half-edge/CurvedSurfaceBuilders';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { faceModel, intersectCurveFace } from './CurveSurfaceIntersection';
import { railPairSurface } from './CurveSurfaceSolve';
import { setFaceModelCacheEnabled } from './FaceModelCache';

function box(): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    addCuboidShell(m, { min: new Vector3(0.25, -1.5, 0.125), max: new Vector3(2.75, 1.25, 1.9) });
    return m;
}

describe('a flat rail-pair face builds its surface when first evaluated', () => {
    it('the surface is the eager one, value for value', () => {
        const m = box();
        let flat = 0;
        for (const face of m.faces.values()) {
            const model = faceModel(face, { faces: m.faces });
            if (typeof model === 'string' || !model.plane || !model.surf || !model.railValue) continue;
            flat++;
            const eager = railPairSurface(model.railValue, model.surf.closedU);
            const s = model.surf;
            expect([s.u0, s.u1, s.v0, s.v1, s.closedU, s.scale]).toEqual([eager.u0, eager.u1, eager.v0, eager.v1, eager.closedU, eager.scale]);
            for (const [u, v] of [[0, 0], [0.3, 0.7], [1, 0.5], [0.875, 0.125]]) {
                expect(s.point(u, v)).toEqual(eager.point(u, v));
                expect(s.partials(u, v)).toEqual(eager.partials(u, v));
            }
            const boxes = (ns: ReturnType<typeof s.nodes>) => ns.flatMap((n) => [n.box, ...n.split().map((k) => k.box)]);
            expect(boxes(s.nodes())).toEqual(boxes(eager.nodes()));
        }
        expect(flat).toBe(6);
    });

    it('a pick reports the same (u, v) with the cache on and off', () => {
        const m = box();
        const origin = new Vector3(-3, -4, 5);
        for (const face of m.faces.values()) {
            const target = new Vector3();
            for (const v of [face.outerLoop!.vertex, face.outerLoop!.next!.next!.vertex]) target.addScaledVector(v.position, 0.5);
            const ray = { type: 'ray' as const, origin, direction: target.clone().sub(origin).normalize() };
            setFaceModelCacheEnabled(false);
            const fresh = intersectCurveFace(ray, face, { faces: m.faces });
            setFaceModelCacheEnabled(true);
            intersectCurveFace(ray, face, { faces: m.faces });
            expect(intersectCurveFace(ray, face, { faces: m.faces })).toEqual(fresh);
        }
    });
});
