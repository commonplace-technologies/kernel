/**
 * A whole cone with one seam: its rim a full circle (one self-loop), then
 * up the seam to the apex and back down (NIST CTC 01's drill point, as the
 * STEP reader builds it). Its loop goes once round the band in `u`; the
 * apex takes up the turn (`TrimmedRail.apexEnds`), so the face is read,
 * where it was refused as "The face boundary cannot be read".
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from './linear';
import { newEntityId } from '../half-edge/EntityId';
import { HalfEdgeMesh, type Face, type HalfEdge } from '../half-edge/HalfEdgeMesh';
import type { ArcCurve, EdgeCurve } from '../half-edge/EdgeCurve';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { writeRingFromThreading } from '../half-edge/VertexRing';
import { intersectCurveFace } from './CurveSurfaceIntersection';

beforeAll(async () => { await loadDevelopedArcEvaluator(); });

const half = (mesh: HalfEdgeMesh, to: HalfEdgeMesh['vertices'] extends Map<string, infer V> ? V : never, curve: EdgeCurve): HalfEdge => {
    const h: HalfEdge = { id: newEntityId(), vertex: to, twin: null, next: null, prev: null, rotationNext: null, radialNext: null, face: null, curve };
    mesh.halfEdges.set(h.id, h);
    return h;
};

/** The cone over the circle of radius `r` about +z at the origin, apex at height `h`. */
function seamedCone(r: number, h: number): { mesh: HalfEdgeMesh; face: Face } {
    const mesh = new HalfEdgeMesh();
    const p = mesh.addVertex(new Vector3(r, 0, 0));
    const a = mesh.addVertex(new Vector3(0, 0, h));
    const rim: ArcCurve = {
        type: 'arc', center: new Vector3(), normal: new Vector3(0, 0, 1), radius: r,
        startAngle: 0, sweepAngle: 2 * Math.PI, refAxis: new Vector3(1, 0, 0),
    };
    const line: EdgeCurve = { type: 'line' };
    const arc = half(mesh, p, rim), arcTwin = half(mesh, p, rim);
    const up = half(mesh, a, line), down = half(mesh, p, line);
    arc.twin = arcTwin; arcTwin.twin = arc;
    up.twin = down; down.twin = up;
    arc.next = up; up.next = down; down.next = arc;
    arc.prev = down; up.prev = arc; down.prev = up;
    arcTwin.next = arcTwin; arcTwin.prev = arcTwin;
    p.halfEdge = arc; a.halfEdge = down;
    const face: Face = {
        id: newEntityId(), outerLoop: arc, innerLoops: [],
        surface: {
            kind: 'trimmed-rail',
            rails: { railA: { ...rim, center: rim.center.clone(), normal: rim.normal.clone(), refAxis: rim.refAxis.clone() }, railB: { type: 'segment', a: a.position.clone(), b: a.position.clone() } },
            sourceKind: 'ruled',
        },
    } as Face;
    for (const x of [arc, up, down]) x.face = face;
    mesh.faces.set(face.id, face);
    writeRingFromThreading([arc, up, down, arcTwin]);
    return { mesh, face };
}

describe('a whole cone with one seam is read', () => {
    for (const k of [1, 1e-2, 50]) {
        it(`scale ${k}: a line across it meets it twice, inside`, () => {
            const { mesh, face } = seamedCone(k, 2 * k);
            // At half height the cone's radius is k / 2.
            const res = intersectCurveFace(
                { type: 'line', start: new Vector3(-2 * k, 0.1 * k, k), end: new Vector3(2 * k, 0.1 * k, k) },
                face, { faces: mesh.faces },
            );
            if (res.kind !== 'intersection') throw new Error(`${res.reason}: ${res.message}`);
            expect(res.points.length).toBe(2);
            expect(res.points.every((q) => q.inside)).toBe(true);
            const xs = res.points.map((q) => q.point.x).sort((x, y) => x - y);
            const want = Math.sqrt((k / 2) ** 2 - (0.1 * k) ** 2);
            expect(Math.abs(xs[0] + want) / k).toBeLessThan(1e-9);
            expect(Math.abs(xs[1] - want) / k).toBeLessThan(1e-9);
        });
    }
});

/**
 * The same cone with its rim in two arcs, the loop starting at the far
 * one: the seam's two ends are both read at the `u` the loop reached them
 * by, and only the turn the loop makes tells them apart (ABC 00064576, a
 * drill point cut by a plane short of its seam). The turn is taken at the
 * apex.
 */
function seamedConeFromFarSide(r: number, h: number): { mesh: HalfEdgeMesh; face: Face } {
    const mesh = new HalfEdgeMesh();
    const p = mesh.addVertex(new Vector3(r, 0, 0));
    const q = mesh.addVertex(new Vector3(-r, 0, 0));
    const a = mesh.addVertex(new Vector3(0, 0, h));
    const arcOf = (start: number): ArcCurve => ({
        type: 'arc', center: new Vector3(), normal: new Vector3(0, 0, 1), radius: r,
        startAngle: start, sweepAngle: Math.PI, refAxis: new Vector3(1, 0, 0),
    });
    const line: EdgeCurve = { type: 'line' };
    const lower = arcOf(Math.PI), upper = arcOf(0);
    // q → p (π..2π), p → apex, apex → p, p → q (0..π).
    const qp = half(mesh, p, lower), pq0 = half(mesh, q, lower);
    const up = half(mesh, a, line), down = half(mesh, p, line);
    const pq = half(mesh, q, upper), qp0 = half(mesh, p, upper);
    qp.twin = pq0; pq0.twin = qp; up.twin = down; down.twin = up; pq.twin = qp0; qp0.twin = pq;
    const loop = [qp, up, down, pq];
    loop.forEach((x, i) => { x.next = loop[(i + 1) % 4]; x.prev = loop[(i + 3) % 4]; });
    pq0.next = qp0; qp0.next = pq0; pq0.prev = qp0; qp0.prev = pq0;
    p.halfEdge = up; q.halfEdge = qp; a.halfEdge = down;
    const face: Face = {
        id: newEntityId(), outerLoop: qp, innerLoops: [],
        surface: {
            kind: 'trimmed-rail',
            rails: { railA: { ...upper, sweepAngle: 2 * Math.PI, center: new Vector3(), normal: new Vector3(0, 0, 1), refAxis: new Vector3(1, 0, 0) }, railB: { type: 'segment', a: a.position.clone(), b: a.position.clone() } },
            sourceKind: 'ruled',
        },
    } as Face;
    for (const x of loop) x.face = face;
    mesh.faces.set(face.id, face);
    writeRingFromThreading([...loop, pq0, qp0]);
    return { mesh, face };
}

describe('a whole cone whose loop reaches its seam from the far side is read', () => {
    for (const k of [1, 1e-2, 50]) {
        it(`scale ${k}: a line across it meets it twice, inside`, () => {
            const { mesh, face } = seamedConeFromFarSide(k, 2 * k);
            const res = intersectCurveFace(
                { type: 'line', start: new Vector3(-2 * k, 0.1 * k, k), end: new Vector3(2 * k, 0.1 * k, k) },
                face, { faces: mesh.faces },
            );
            if (res.kind !== 'intersection') throw new Error(`${res.reason}: ${res.message}`);
            expect(res.points.length).toBe(2);
            expect(res.points.every((x) => x.inside)).toBe(true);
        });
    }
});
