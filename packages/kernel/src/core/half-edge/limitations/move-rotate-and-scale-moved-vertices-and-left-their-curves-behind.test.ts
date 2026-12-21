// Regression for docs/limitations/retired/move-rotate-and-scale-moved-vertices-and-left-their-curves-behind.md
import { describe, it, expect } from 'vitest';
import { Matrix4, Vector3 } from '../../math/linear';
import { HalfEdgeMesh, type Face } from '../HalfEdgeMesh';
import { validateMesh, computeSignedVolume } from '../MeshValidator';
import { closeBottomFromNullFaceLoop } from '../CuboidBuilder';
import type { ArcCurve } from '../EdgeCurve';
import { pointOnArc } from '../../math/ArcMath';
import { carryGeometryWithVertices } from '../CarryTransform';
import { halfEdgeToMeshGL } from '../MeshGLConverter';
import { projectPointToRuledUV } from '../PointLocation';

// ---------------------------------------------------------------------------
// Move / Rotate / Scale left the curves behind — CLOSED 2026-10-02
// ---------------------------------------------------------------------------
// The limitations list: "Move, Rotate and Scale moved vertices and left their
// curves behind". The gizmo's own paths are in
// a host test; this pins the kernel half: a
// top rim turned past a quarter turn is still the same-way-round wall in
// every reader.
describe('regression: a cylinder\'s top rim turned 150° is one hyperboloid in the soup, the inverse and the normal — CLOSED 2026-10-02', () => {
    const R = 2;
    const H = 3;
    const THETA = (-150 * Math.PI) / 180;

    function twisted(): { mesh: HalfEdgeMesh; wall: Face } {
        const mesh = new HalfEdgeMesh();
        const { face: disk } = mesh.makeCircleEdge(new Vector3(), R, new Vector3(0, 0, 1));
        const baseOuterTwin = disk.outerLoop!.twin!;
        mesh.extrudeFace(disk, H);
        closeBottomFromNullFaceLoop(mesh, baseOuterTwin);
        const top = [...mesh.vertices.values()].find((v) => v.position.z > H / 2)!;
        const turn = new Matrix4().makeRotationZ(THETA);
        top.position.applyMatrix4(turn);
        carryGeometryWithVertices(mesh, new Set([top.id]), turn);
        mesh.fromJSON(mesh.toJSON());
        return { mesh, wall: [...mesh.faces.values()].find((f) => f.surface.kind === 'ruled')! };
    }

    /** Distance of `p` from the hyperboloid, across the axis. */
    const off = (p: Vector3): number => {
        const v = p.z / H;
        return Math.abs(Math.hypot(p.x, p.y) - R * Math.sqrt((1 - v) ** 2 + v ** 2 + 2 * v * (1 - v) * Math.cos(THETA)));
    };

    it('the carried rim still starts on its vertex, and the solid is valid with the closed-form volume', () => {
        const { mesh } = twisted();
        for (const he of mesh.halfEdges.values()) {
            if (he.curve.type !== 'arc') continue;
            expect(pointOnArc(he.curve as ArcCurve, 0).distanceTo(he.vertex.position)).toBeLessThan(1e-12);
        }
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        const want = (Math.PI * R * R * H * (2 + Math.cos(THETA))) / 3;
        expect(computeSignedVolume(mesh)).toBeGreaterThan(want * 0.99);
        expect(computeSignedVolume(mesh)).toBeLessThanOrEqual(want * (1 + 1e-6));
    });

    // Before: the pairing was chosen by ruling length, the crossed one past
    // a quarter turn; soup points stood up to 1.5 (of R = 2) off the wall
    // and the inverse missed a point of the wall by 0.14.
    it('the compose soup and the (u, v) inverse are on the wall', () => {
        const { mesh, wall } = twisted();
        const soup = halfEdgeToMeshGL(mesh, 0);
        for (let i = 0; i < soup.vertProperties.length; i += 3) {
            const p = new Vector3(soup.vertProperties[i], soup.vertProperties[i + 1], soup.vertProperties[i + 2]);
            if (p.z < 0.01 || p.z > H - 0.01) continue;
            expect(off(p)).toBeLessThan(1e-5);
        }
        const a = new Vector3(R * Math.cos(1.1), R * Math.sin(1.1), 0);
        const b = new Vector3(R * Math.cos(1.1 + THETA), R * Math.sin(1.1 + THETA), H);
        const uv = projectPointToRuledUV(a.clone().lerp(b, 0.4), wall)!;
        expect(Math.sqrt(uv.distSq)).toBeLessThan(1e-6);
        expect(uv.v).toBeCloseTo(0.4, 6);
    });
});