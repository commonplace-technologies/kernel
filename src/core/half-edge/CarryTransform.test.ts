/**
 * `CarryTransform` — an edge whose every endpoint takes a transform takes
 * it too: its arc (or control points) is the image of the old one.
 */
import { describe, it, expect } from 'vitest';
import { Matrix4, Vector3 } from '../math/linear';

import { HalfEdgeMesh } from './HalfEdgeMesh';
import type { ArcCurve, BezierCurve, EllipseCurve } from './EdgeCurve';
import { pointOnEllipse } from '../math/EllipseMath';
import { attachDecal, buildMonogonSolid } from './DevelopedArcTrim.testutil';
import { arcFromThreePoints, pointOnArc } from '../math/ArcMath';
import { pointOnBezier } from '../math/BezierMath';
import { carryGeometryWithVertices, carryProbe, carryWouldStretch } from './CarryTransform';
import { carryArc } from './ConicCarry';
import { developedArcTrimPointsAt } from './DevelopedArcTrim';
import { imprintDevelopedCircle } from './DevelopedCircleImprint';
import { validateMesh } from './MeshValidator';

function arc(): ArcCurve {
    return arcFromThreePoints(
        new Vector3(13.7, -4.2, 6.9),
        new Vector3(15.1, -2.9, 8.4),
        new Vector3(16.8, -4.9, 7.7),
    );
}

function cloneArc(a: ArcCurve): ArcCurve {
    return { ...a, center: a.center.clone(), normal: a.normal.clone(), refAxis: a.refAxis.clone() };
}

function about(pivot: Vector3, linear: Matrix4): Matrix4 {
    return new Matrix4().makeTranslation(pivot.x, pivot.y, pivot.z)
        .multiply(linear)
        .multiply(new Matrix4().makeTranslation(-pivot.x, -pivot.y, -pivot.z));
}

const PIVOT = new Vector3(3, -7, 2);
const AXIS = new Vector3(0.31, -0.52, 0.79).normalize();

/** Every point of the carried arc is the image of the same point of the old one. */
function expectImage(before: ArcCurve, after: ArcCurve, m: Matrix4, tol = 1e-12): void {
    const scale = before.center.length() + before.radius;
    for (const t of [0, 0.13, 0.5, 0.77, 1]) {
        const want = pointOnArc(before, t).applyMatrix4(m);
        expect(pointOnArc(after, t).distanceTo(want)).toBeLessThan(tol * scale * 10);
    }
}

describe('carryArc', () => {
    it('a translation moves the center and keeps the basis and radius bit for bit', () => {
        const before = arc();
        const after = cloneArc(before);
        const m = new Matrix4().makeTranslation(250, -130, 12);
        expect(carryArc(after, m)).toBe(true);
        expect(after.center.equals(before.center.clone().add(new Vector3(250, -130, 12)))).toBe(true);
        expect(after.normal.equals(before.normal)).toBe(true);
        expect(after.refAxis.equals(before.refAxis)).toBe(true);
        expect(after.radius).toBe(before.radius);
        expectImage(before, after, m);
    });

    it('a rotation about a line off the arc carries every point, and keeps the radius exactly', () => {
        for (const angle of [0.3, Math.PI / 2, -2.618, Math.PI]) {
            const before = arc();
            const after = cloneArc(before);
            const m = about(PIVOT, new Matrix4().makeRotationAxis(AXIS, angle));
            expect(carryArc(after, m)).toBe(true);
            expect(after.radius).toBe(before.radius);
            expect(after.startAngle).toBe(before.startAngle);
            expect(after.sweepAngle).toBe(before.sweepAngle);
            expect(Math.abs(after.normal.length() - 1)).toBeLessThan(1e-14);
            expect(Math.abs(after.normal.dot(after.refAxis))).toBeLessThan(1e-14);
            expectImage(before, after, m);
        }
    });

    it('an even scale scales the radius and keeps the basis', () => {
        const before = arc();
        const after = cloneArc(before);
        const m = about(PIVOT, new Matrix4().makeScale(2.5, 2.5, 2.5));
        expect(carryArc(after, m)).toBe(true);
        expect(after.radius).toBeCloseTo(before.radius * 2.5, 12);
        expect(after.normal.equals(before.normal)).toBe(true);
        expect(after.refAxis.equals(before.refAxis)).toBe(true);
        expectImage(before, after, m);
    });

    it('a mirror and a point reflection carry every point', () => {
        for (const linear of [new Matrix4().makeScale(-1, 1, 1), new Matrix4().makeScale(-1, -1, -1)]) {
            const before = arc();
            const after = cloneArc(before);
            const m = about(PIVOT, linear);
            expect(carryArc(after, m)).toBe(true);
            expectImage(before, after, m);
        }
    });

    it('a stretch along the arc normal moves the center only', () => {
        const before: ArcCurve = {
            type: 'arc', center: new Vector3(1, 2, 3), normal: new Vector3(0, 0, 1),
            refAxis: new Vector3(1, 0, 0), radius: 2, startAngle: 0.2, sweepAngle: 1.9,
        };
        const after = cloneArc(before);
        const m = new Matrix4().makeScale(1, 1, 3);
        expect(carryArc(after, m)).toBe(true);
        expect(after.center.toArray()).toEqual([1, 2, 9]);
        expect(after.radius).toBe(2);
        expectImage(before, after, m);
    });

    it('a stretch in the arc plane is refused and leaves the arc untouched', () => {
        for (const m of [new Matrix4().makeScale(2, 1, 1), new Matrix4().makeScale(1.001, 1, 1), new Matrix4().makeShear(0, 0, 0.3, 0, 0, 0)]) {
            const before: ArcCurve = {
                type: 'arc', center: new Vector3(1, 2, 3), normal: new Vector3(0, 0, 1),
                refAxis: new Vector3(1, 0, 0), radius: 2, startAngle: 0.2, sweepAngle: 1.9,
            };
            const after = cloneArc(before);
            expect(carryArc(after, m)).toBe(false);
            expect(after).toEqual(before);
        }
    });

    it('a flattening map is refused', () => {
        const after = arc();
        const before = cloneArc(after);
        expect(carryArc(after, new Matrix4().makeScale(0, 0, 0))).toBe(false);
        expect(after).toEqual(before);
    });
});

describe('carryGeometryWithVertices', () => {
    const M = about(PIVOT, new Matrix4().makeRotationAxis(AXIS, 1.1));

    it('an arc edge with both ends moved is carried once, though its two half-edges share the curve', () => {
        const mesh = new HalfEdgeMesh();
        const a = arc();
        const v1 = mesh.addVertex(pointOnArc(a, 0));
        const v2 = mesh.addVertex(pointOnArc(a, 1));
        const he = mesh.makeArcEdge(v1, v2, a, true);
        expect(he.twin!.curve).toBe(he.curve);
        const before = cloneArc(he.curve as ArcCurve);

        for (const v of [v1, v2]) v.position.applyMatrix4(M);
        const report = carryGeometryWithVertices(mesh, new Set([v1.id, v2.id]), M);
        expect(report).toEqual({ curves: 1, surfaces: 0, stretched: 0 });
        expectImage(before, he.curve as ArcCurve, M);
        // The arc still ends on its vertices.
        const ends = [pointOnArc(he.curve as ArcCurve, 0), pointOnArc(he.curve as ArcCurve, 1)];
        expect(Math.min(ends[0].distanceTo(v1.position), ends[0].distanceTo(v2.position))).toBeLessThan(1e-10);
        expect(Math.min(ends[1].distanceTo(v1.position), ends[1].distanceTo(v2.position))).toBeLessThan(1e-10);
    });

    it('an arc edge with ONE end moved is not carried', () => {
        const mesh = new HalfEdgeMesh();
        const a = arc();
        const v1 = mesh.addVertex(pointOnArc(a, 0));
        const v2 = mesh.addVertex(pointOnArc(a, 1));
        const he = mesh.makeArcEdge(v1, v2, a, true);
        const before = cloneArc(he.curve as ArcCurve);
        v1.position.applyMatrix4(M);
        expect(carryGeometryWithVertices(mesh, new Set([v1.id]), M)).toEqual({ curves: 0, surfaces: 0, stretched: 0 });
        expect(he.curve).toEqual(before);
    });

    it('a circle (one vertex, one self-loop arc) goes with its vertex', () => {
        const mesh = new HalfEdgeMesh();
        const { vertex, edge } = mesh.makeCircleEdge(new Vector3(1, 2, 3), 5, new Vector3(0, 0, 1));
        const before = cloneArc(edge.curve as ArcCurve);
        vertex.position.applyMatrix4(M);
        expect(carryGeometryWithVertices(mesh, new Set([vertex.id]), M).curves).toBe(1);
        expectImage(before, edge.curve as ArcCurve, M);
        expect(pointOnArc(edge.curve as ArcCurve, 0).distanceTo(vertex.position)).toBeLessThan(1e-12);
    });

    it('a Bézier edge takes any affine map on its control points', () => {
        const mesh = new HalfEdgeMesh();
        const controls: BezierCurve['controls'] = [
            new Vector3(0, 0, 0), new Vector3(1, 2, 0), new Vector3(3, 2, 1), new Vector3(4, 0, 1),
        ];
        const v1 = mesh.addVertex(controls[0].clone());
        const v2 = mesh.addVertex(controls[3].clone());
        const he = mesh.makeBezierEdge(v1, v2, { type: 'bezier-cubic', controls });
        const before: BezierCurve = { type: 'bezier-cubic', controls: controls.map((c) => c.clone()) as BezierCurve['controls'] };
        const stretch = about(PIVOT, new Matrix4().makeScale(2, 1, 0.5));
        for (const v of [v1, v2]) v.position.applyMatrix4(stretch);
        expect(carryGeometryWithVertices(mesh, new Set([v1.id, v2.id]), stretch).curves).toBe(1);
        for (const t of [0, 0.3, 0.8, 1]) {
            const want = pointOnBezier(before, t).applyMatrix4(stretch);
            expect(pointOnBezier(he.curve as BezierCurve, t).distanceTo(want)).toBeLessThan(1e-12);
        }
    });

    it('an arc the map would stretch becomes an ellipse (ADR-107); straight edges carry nothing', () => {
        const mesh = new HalfEdgeMesh();
        const { vertex, edge } = mesh.makeCircleEdge(new Vector3(1, 2, 3), 5, new Vector3(0, 0, 1));
        const w1 = mesh.addVertex(new Vector3(20, 0, 0));
        const w2 = mesh.addVertex(new Vector3(21, 0, 0));
        mesh.makeFaceEdge(w1, w2, true);
        const before = cloneArc(edge.curve as ArcCurve);
        const stretch = new Matrix4().makeScale(2, 1, 1);
        expect(carryGeometryWithVertices(mesh, new Set([vertex.id, w1.id, w2.id]), stretch))
            .toEqual({ curves: 1, surfaces: 0, stretched: 0 });
        expect(edge.curve.type).toBe('ellipse');
        // Both halves of the edge hold the one new curve object.
        expect(edge.twin!.curve).toBe(edge.curve);
        // Every point is the image of the old circle's point at the same t.
        for (const t of [0, 0.2, 0.55, 0.9]) {
            const want = pointOnArc(before, t).applyMatrix4(stretch);
            expect(pointOnEllipse(edge.curve as EllipseCurve, t).distanceTo(want)).toBeLessThan(1e-12);
        }
    });

    it('a rim of a CURVED wall (a cylinder\'s cap) stretches into an ellipse rail (ADR-107 slice 2)', () => {
        const { mesh, wall } = buildMonogonSolid({ center: new Vector3(1, 2, 3), axis: new Vector3(0, 0, 1), radius: 2, height: 3 });
        const moved = new Set([...mesh.vertices.values()].filter((v) => v.position.z > 4).map((v) => v.id));
        const stretch = new Matrix4().makeTranslation(1, 2, 6)
            .multiply(new Matrix4().makeScale(2, 1, 1)).multiply(new Matrix4().makeTranslation(-1, -2, -6));
        expect(carryWouldStretch(mesh, moved, stretch)).toBe(0);
        for (const v of mesh.vertices.values()) if (moved.has(v.id)) v.position.applyMatrix4(stretch);
        expect(carryGeometryWithVertices(mesh, moved, stretch)).toEqual({ curves: 1, surfaces: 0, stretched: 0 });
        const rails = wall.surface.kind === 'ruled' ? [wall.surface.railA.curve.type, wall.surface.railB.curve.type].sort() : [];
        expect(rails).toEqual(['arc', 'ellipse']);
    });

    it('a wall that hosts a developed circle takes a stretch (ADR-107 Q3): the decal keeps its center and radius', () => {
        const { mesh, wall } = buildMonogonSolid({ center: new Vector3(1, 2, 3), axis: new Vector3(0, 0, 1), radius: 2, height: 3 });
        const d = attachDecal(mesh, wall, { center: [0.3, 0.5], radius: 0.5 });
        const moved = new Set([...mesh.vertices.values()].map((v) => v.id));
        const before = JSON.stringify(mesh.toJSON());
        const stretch = new Matrix4().makeScale(2, 1, 1);
        expect(carryWouldStretch(mesh, moved, stretch)).toBe(0);
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
        expect(carryWouldStretch(mesh, moved, new Matrix4().makeScale(2, 2, 2))).toBe(0);
        for (const v of mesh.vertices.values()) v.position.applyMatrix4(stretch);
        expect(carryGeometryWithVertices(mesh, moved, stretch)).toMatchObject({ stretched: 0 });
        expect(d.trim.uvCurve).toMatchObject({ center: [0.3, 0.5], radius: 0.5 });
        expect(d.vertex.position.distanceTo(developedArcTrimPointsAt(d.trim, wall, [0])[0])).toBeLessThan(1e-12);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
    });

    it('a scale under which a decal no longer fits is counted, says why, and leaves the mesh as it was', () => {
        const { mesh, wall } = buildMonogonSolid({ center: new Vector3(1, 2, 3), axis: new Vector3(0, 0, 1), radius: 2, height: 3 });
        attachDecal(mesh, wall, { center: [0.3, 0.5], radius: 0.5 });
        const moved = new Set([...mesh.vertices.values()].map((v) => v.id));
        const before = JSON.stringify(mesh.toJSON());
        // A wall 0.6 high cannot hold a circle 1 across.
        const squash = new Matrix4().makeTranslation(0, 0, 3).multiply(new Matrix4().makeScale(2, 1, 0.2))
            .multiply(new Matrix4().makeTranslation(0, 0, -3));
        const probe = carryProbe(mesh, moved, squash);
        // The circle, and the wall's two rails the stretch would have made ellipses.
        expect(probe.stretched).toBe(3);
        expect(probe.refusal).toBeTruthy();
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
        // The carry agrees, and leaves the wall's rails (and the decal) as they were.
        for (const v of mesh.vertices.values()) v.position.applyMatrix4(squash);
        const rails = () => wall.surface.kind === 'ruled' ? [wall.surface.railA.curve, wall.surface.railB.curve].map((c) => JSON.stringify(c)) : [];
        const railsBefore = rails();
        expect(carryGeometryWithVertices(mesh, moved, squash).stretched).toBeGreaterThan(0);
        expect(rails()).toEqual(railsBefore);
        // A mirror that also stretches the wall is refused too (a mirror
        // similarity carries the circle).
        expect(carryProbe(mesh, moved, new Matrix4().makeScale(-1.5, 1, 1)).refusal).toMatch(/mirrored with a stretch/);
    });

    it('a decal on an ELLIPTIC wall (slice 6) is carried through a turn, an even scale and a second stretch', () => {
        const { mesh, wall } = buildMonogonSolid({ center: new Vector3(1, 2, 3), axis: new Vector3(0, 0, 1), radius: 2, height: 3 });
        const all = () => new Set([...mesh.vertices.keys()]);
        const stretch = new Matrix4().makeScale(1.5, 1, 1);
        for (const v of mesh.vertices.values()) v.position.applyMatrix4(stretch);
        carryGeometryWithVertices(mesh, all(), stretch);
        const { trim, vertex } = imprintDevelopedCircle(mesh, wall, [0.3, 0.5], 0.4);
        const turn = new Matrix4().makeRotationAxis(new Vector3(0.3, -0.5, 0.8).normalize(), 0.9).setPosition(4, -1, 2);
        expect(carryWouldStretch(mesh, all(), turn)).toBe(0);
        expect(carryWouldStretch(mesh, all(), new Matrix4().makeScale(2, 2, 2))).toBe(0);
        const second = new Matrix4().makeScale(1, 1.7, 1);
        expect(carryWouldStretch(mesh, all(), second)).toBe(0);
        for (const v of mesh.vertices.values()) v.position.applyMatrix4(second);
        carryGeometryWithVertices(mesh, all(), second);
        expect(trim.uvCurve).toMatchObject({ center: [0.3, 0.5], radius: 0.4 });
        expect(vertex.position.distanceTo(developedArcTrimPointsAt(trim, wall, [0])[0])).toBeLessThan(1e-12);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
    }, 60_000);

    it('moving ONE rim of a decal-hosting wall puts the decal back on the changed wall', () => {
        const { mesh, wall } = buildMonogonSolid({ center: new Vector3(1, 2, 3), axis: new Vector3(0, 0, 1), radius: 2, height: 3 });
        const d = attachDecal(mesh, wall, { center: [0.3, 0.5], radius: 0.5 });
        const top = new Set([...mesh.vertices.values()].filter((v) => v.position.z > 4.5).map((v) => v.id));
        expect(top.size).toBe(1);
        // Slide the top sideways: an oblique cylinder, which still unrolls.
        const slide = new Matrix4().makeTranslation(0.8, 0.3, 0);
        for (const id of top) mesh.vertices.get(id)!.position.applyMatrix4(slide);
        expect(carryGeometryWithVertices(mesh, top, slide).stretched).toBe(0);
        expect(d.trim.uvCurve).toMatchObject({ center: [0.3, 0.5], radius: 0.5, type: 'developed-arc' });
        expect(d.vertex.position.distanceTo(developedArcTrimPointsAt(d.trim, wall, [0])[0])).toBeLessThan(1e-12);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
    });

    it('carryWouldStretch counts the same arcs, and changes nothing', () => {
        const mesh = new HalfEdgeMesh();
        const { vertex } = mesh.makeCircleEdge(new Vector3(1, 2, 3), 5, AXIS);
        const moved = new Set([vertex.id]);
        const before = JSON.stringify(mesh.toJSON());
        // In the circle's plane, uneven: an ellipse.
        const inPlane = new Vector3(1, 0, 0).cross(AXIS).normalize();
        const k = 1.5;
        const stretch = new Matrix4().set(
            1 + k * inPlane.x * inPlane.x, k * inPlane.x * inPlane.y, k * inPlane.x * inPlane.z, 0,
            k * inPlane.y * inPlane.x, 1 + k * inPlane.y * inPlane.y, k * inPlane.y * inPlane.z, 0,
            k * inPlane.z * inPlane.x, k * inPlane.z * inPlane.y, 1 + k * inPlane.z * inPlane.z, 0,
            0, 0, 0, 1,
        );
        // ADR-107: a free circle stretches into an ellipse, so nothing is left behind.
        expect(carryWouldStretch(mesh, moved, stretch)).toBe(0);
        // A similarity, and a vertex set that owns no curve whole, stretch nothing.
        expect(carryWouldStretch(mesh, moved, M)).toBe(0);
        expect(carryWouldStretch(mesh, moved, new Matrix4().makeScale(3, 3, 3))).toBe(0);
        expect(carryWouldStretch(mesh, new Set<string>(), stretch)).toBe(0);
        // A map that flattens the circle's plane cannot be carried.
        const flatten = new Matrix4().makeScale(1, 1, 1).multiply(new Matrix4().set(
            1 - inPlane.x * inPlane.x, -inPlane.x * inPlane.y, -inPlane.x * inPlane.z, 0,
            -inPlane.y * inPlane.x, 1 - inPlane.y * inPlane.y, -inPlane.y * inPlane.z, 0,
            -inPlane.z * inPlane.x, -inPlane.z * inPlane.y, 1 - inPlane.z * inPlane.z, 0,
            0, 0, 0, 1,
        ));
        expect(carryWouldStretch(mesh, moved, flatten)).toBe(1);
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
        // And it agrees with what the carry then reports.
        expect(carryGeometryWithVertices(mesh, moved, stretch).stretched).toBe(0);
    });

    it('an arc with ONE end in the set is nobody\'s to stretch: it is a direct edit, re-fitted elsewhere', () => {
        const mesh = new HalfEdgeMesh();
        const a = mesh.addVertex(new Vector3(5, 0, 0));
        const b = mesh.addVertex(new Vector3(0, 5, 0));
        mesh.makeArcEdge(a, b, arcFromThreePoints(a.position, new Vector3(5, 5, 0).normalize().multiplyScalar(5), b.position));
        expect(carryWouldStretch(mesh, new Set([a.id]), new Matrix4().makeScale(2, 1, 1))).toBe(0);
        // Both ends in the set: the arc is carried, to an ellipse (ADR-107).
        expect(carryWouldStretch(mesh, new Set([a.id, b.id]), new Matrix4().makeScale(2, 1, 1))).toBe(0);
    });

    it('a carried mesh reloads to itself (the arc basis is a serialization fixed point)', () => {
        const mesh = new HalfEdgeMesh();
        const { vertex } = mesh.makeCircleEdge(new Vector3(1, 2, 3), 5, AXIS);
        vertex.position.applyMatrix4(M);
        carryGeometryWithVertices(mesh, new Set([vertex.id]), M);
        const once = JSON.stringify(mesh.toJSON());
        mesh.fromJSON(mesh.toJSON());
        expect(JSON.stringify(mesh.toJSON())).toBe(once);
    });
});
