/**
 * `intersectLineArc` in 3D: a hit is a point on the LINE that is on the
 * circle, not a point whose shadow on the arc's plane is.
 *
 * Until 2026-10-03 the plane test compared each root against the larger
 * end distance and so never rejected: a line 5 units above a circle "hit"
 * it twice, and so did a line slanting through the plane at its center.
 * The cutter then split the arc (and the line) at points neither passes.
 */
import { describe, it, expect } from 'vitest';
import { Matrix4, Quaternion, Vector3 } from './linear';
import type { ArcCurve } from '../half-edge/EdgeCurve';
import { intersectLineArc, pointOnArc } from './ArcMath';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';

/** A frame turned about a skew axis and set well off the origin. */
const FRAME = new Matrix4().compose(
    new Vector3(140, -75, 30),
    new Quaternion().setFromAxisAngle(new Vector3(1, 2, 3).normalize(), 0.7),
    new Vector3(1, 1, 1),
);
const ROT = new Quaternion().setFromRotationMatrix(FRAME);
const at = (x: number, y: number, z: number) => new Vector3(x, y, z).applyMatrix4(FRAME);

/** A circle of radius 2 about the frame's origin, in the frame's xy plane. */
const CIRCLE: ArcCurve = {
    type: 'arc',
    center: at(0, 0, 0),
    normal: new Vector3(0, 0, 1).applyQuaternion(ROT),
    refAxis: new Vector3(1, 0, 0).applyQuaternion(ROT),
    radius: 2,
    startAngle: 0,
    sweepAngle: 2 * Math.PI * 0.999,
};

const WELD = 1e-4;

describe('intersectLineArc — in 3D', () => {
    it('control: a line in the plane meets the circle twice', () => {
        const hits = intersectLineArc(at(-3, 0.5, 0), at(3, 0.5, 0), CIRCLE, undefined, WELD);
        expect(hits).toHaveLength(2);
        for (const h of hits) expect(h.point.distanceTo(CIRCLE.center)).toBeCloseTo(2, 9);
    });

    it('a line parallel to the plane, clear of it, meets nothing', () => {
        expect(intersectLineArc(at(-3, 0.5, 5), at(3, 0.5, 5), CIRCLE, undefined, WELD)).toEqual([]);
        // Just past the tolerance.
        expect(intersectLineArc(at(-3, 0.5, 2 * WELD), at(3, 0.5, 2 * WELD), CIRCLE, undefined, WELD)).toEqual([]);
    });

    it('a line slanting through the plane inside the circle meets nothing', () => {
        expect(intersectLineArc(at(-3, 0, -3), at(3, 0, 3), CIRCLE, undefined, WELD)).toEqual([]);
    });

    it('a line slanting through the plane ON the circle meets it once, there', () => {
        const onCircle = at(2, 0, 0);
        const hits = intersectLineArc(at(1, -1, -2), at(3, 1, 2), CIRCLE, undefined, WELD);
        expect(hits).toHaveLength(1);
        expect(hits[0].point.distanceTo(onCircle)).toBeLessThan(1e-9);
        expect(hits[0].tLine).toBeCloseTo(0.5, 9);
    });

    it('a line perpendicular to the plane, through the rim, meets it once; through the middle, not at all', () => {
        const rim = pointOnArc(CIRCLE, 0.3);
        const n = CIRCLE.normal;
        const hits = intersectLineArc(rim.clone().addScaledVector(n, -1), rim.clone().addScaledVector(n, 3), CIRCLE, undefined, WELD);
        expect(hits).toHaveLength(1);
        expect(hits[0].point.distanceTo(rim)).toBeLessThan(1e-9);
        expect(hits[0].tLine).toBeCloseTo(0.25, 9);
        expect(hits[0].tArc).toBeCloseTo(0.3, 9);
        const mid = CIRCLE.center;
        expect(intersectLineArc(mid.clone().addScaledVector(n, -1), mid.clone().addScaledVector(n, 1), CIRCLE, undefined, WELD)).toEqual([]);
    });
});

describe('the cutter no longer splits an arc a line passes over', () => {
    it('a line drawn 1 unit above an arc wire leaves the arc whole', () => {
        const mesh = new HalfEdgeMesh();
        const a = mesh.addVertex(pointOnArc(CIRCLE, 0));
        const b = mesh.addVertex(pointOnArc(CIRCLE, 0.5));
        const arc: ArcCurve = { ...CIRCLE, sweepAngle: Math.PI };
        mesh.makeArcEdge(a, b, arc);
        const arcPairsBefore = [...mesh.halfEdges.values()].filter((h) => h.curve.type === 'arc').length;
        // Above the half-circle, crossing its shadow twice.
        const p = mesh.addVertex(at(-3, 1, 1));
        const q = mesh.addVertex(at(3, 1, 1));
        sketchDrawSegment(mesh, p, q);
        expect([...mesh.halfEdges.values()].filter((h) => h.curve.type === 'arc').length).toBe(arcPairsBefore);
        expect(mesh.vertices.size).toBe(4);
    });
});
