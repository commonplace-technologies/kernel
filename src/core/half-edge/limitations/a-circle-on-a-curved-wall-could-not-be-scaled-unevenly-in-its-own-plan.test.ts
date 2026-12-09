// Regression for docs/limitations/retired/a-circle-on-a-curved-wall-could-not-be-scaled-unevenly-in-its-own-plan.md
import { describe, it, expect } from 'vitest';
import { Matrix4, Vector3 } from '../../math/linear';
import { HalfEdgeMesh } from '../HalfEdgeMesh';
import { validateMesh, computeSignedVolume } from '../MeshValidator';
import { hasRails } from '../FaceSurface';
import { tessellateHalfEdge } from '../EdgeTessellation';
import type { EllipseCurve } from '../EdgeCurve';
import { carryGeometryWithVertices, carryWouldStretch } from '../CarryTransform';
import { nearestPointOnEllipse } from '../../math/EllipseMath';
import { buildMonogonSolid } from '../DevelopedArcTrim.testutil';

// ---------------------------------------------------------------------------
// A circle on a curved wall cannot be scaled unevenly in its plane
// (decision 2026-10-03; narrowed by ADR-107 slice 1, 2026-10-04;
// CLOSED by ADR-107 slice 2, 2026-10-04)
// ---------------------------------------------------------------------------
// The limitations list: "A circle on a curved wall cannot be scaled unevenly
// in its own plane". Its image is an ellipse. Slice 1 gave the kernel an
// edge that is one (a free circle, a disc); slice 2 lets an ellipse be a
// RAIL, so a cylinder's rim is carried too and the wall is the image of the
// wall (ADR-107 D4). What is still refused is narrower and has its own
// entry below: a wall that hosts a circle drawn on it.
describe('regression: a circle on a curved wall cannot be scaled unevenly in its own plane (decision 2026-10-03; narrowed by ADR-107 slice 1) — CLOSED 2026-10-04 (ADR-107 slice 2)', () => {
    const FRAMES = [
        { name: 'XY at the origin', center: new Vector3(), axis: new Vector3(0, 0, 1), R: 5 },
        {
            name: 'building scale, tilted, off-origin',
            center: new Vector3(250, -130, 12), axis: new Vector3(-0.4, 0.3, 0.86).normalize(), R: 40,
        },
    ];
    /** The scale by 2 along a direction in the plane normal to `axis`, about `center`. */
    function stretchAbout(center: Vector3, axis: Vector3): Matrix4 {
        const a = new Vector3(1, 0, 0).cross(axis).normalize();
        return new Matrix4().makeTranslation(center.x, center.y, center.z)
            .multiply(new Matrix4().set(
                1 + a.x * a.x, a.x * a.y, a.x * a.z, 0,
                a.y * a.x, 1 + a.y * a.y, a.y * a.z, 0,
                a.z * a.x, a.z * a.y, 1 + a.z * a.z, 0,
                0, 0, 0, 1,
            ))
            .multiply(new Matrix4().makeTranslation(-center.x, -center.y, -center.z));
    }
    /** A circle, and the scale by 2 along a direction in its plane, about its center. */
    function stretchedCircle(frame: typeof FRAMES[number]) {
        const mesh = new HalfEdgeMesh();
        const { vertex, edge } = mesh.makeCircleEdge(frame.center, frame.R, frame.axis);
        return { mesh, vertex, edge, stretch: stretchAbout(frame.center, frame.axis) };
    }

    for (const frame of FRAMES) {
        it(`CLOSED by ADR-107 slice 1: a free circle is carried to the ellipse it becomes (${frame.name})`, () => {
            const { mesh, vertex, edge, stretch } = stretchedCircle(frame);
            const want = tessellateHalfEdge(edge).map((p) => p.clone().applyMatrix4(stretch));
            vertex.position.applyMatrix4(stretch);
            expect(carryGeometryWithVertices(mesh, new Set([vertex.id]), stretch).stretched).toBe(0);
            // Every point the old circle had went onto the new curve, and
            // the edge is drawn on it (its samples are on the curve too).
            const curve = [...mesh.halfEdges.values()][0].curve;
            expect(curve.type).toBe('ellipse');
            const e = curve as EllipseCurve;
            const worst = Math.max(...want.map((w) => nearestPointOnEllipse(e, w).distance));
            expect(worst).toBeLessThan(1e-9 * (frame.R + frame.center.length()));
            const drawn = tessellateHalfEdge([...mesh.halfEdges.values()][0]);
            expect(Math.max(...drawn.map((p) => nearestPointOnEllipse(e, p).distance)))
                .toBeLessThan(1e-9 * (frame.R + frame.center.length()));
        });

        it(`CLOSED by ADR-107 slice 2: a cylinder's rim is carried to an ellipse rail; the wall is the image of the wall (${frame.name})`, () => {
            // The former "today" half: the probe counted the rim (1) and
            // the carry left it as it was.
            const { mesh, wall } = buildMonogonSolid({ center: frame.center, axis: frame.axis, radius: frame.R, height: frame.R });
            const top = frame.center.clone().addScaledVector(frame.axis, frame.R);
            const moved = new Set([...mesh.vertices.values()]
                .filter((v) => v.position.clone().sub(frame.center).dot(frame.axis) > frame.R / 2).map((v) => v.id));
            const stretch = stretchAbout(top, frame.axis);
            const before = JSON.stringify(mesh.toJSON());
            expect(carryWouldStretch(mesh, moved, stretch)).toBe(0);
            expect(JSON.stringify(mesh.toJSON())).toBe(before);
            for (const v of mesh.vertices.values()) if (moved.has(v.id)) v.position.applyMatrix4(stretch);
            expect(carryGeometryWithVertices(mesh, moved, stretch)).toEqual({ curves: 1, surfaces: 0, stretched: 0 });
            if (!hasRails(wall.surface)) throw new Error('no rails');
            expect([wall.surface.railA.curve.type, wall.surface.railB.curve.type].sort()).toEqual(['arc', 'ellipse']);
            expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
            // Sections are ellipses of area πR²(1 + v): the volume is 3πR³/2 (H = R).
            const want = 1.5 * Math.PI * frame.R ** 3;
            expect(computeSignedVolume(mesh)).toBeLessThanOrEqual(want * (1 + 1e-6));
            expect(computeSignedVolume(mesh)).toBeGreaterThan(want * 0.99);
        });
    }

    it('control: the same scale ALONG the circle\'s axis stretches nothing', () => {
        const mesh = new HalfEdgeMesh();
        const { vertex } = mesh.makeCircleEdge(new Vector3(1, 2, 3), 5, new Vector3(0, 0, 1));
        expect(carryWouldStretch(mesh, new Set([vertex.id]), new Matrix4().makeScale(1, 1, 2))).toBe(0);
    });
});