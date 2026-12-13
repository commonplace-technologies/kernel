/**
 * Validator rules 8d / 8e on a holed PLANAR face whose outer loop has
 * three or more edges, some of them curved.
 *
 * Rule 8d asked "is the hole inside the outer loop?" against the outer
 * loop's CORNER polygon, and rule 8e tested each edge pair by the chords
 * between their ends. A corner polygon cuts every arc off at its chord, so
 * a hole standing in the part of the face an arc bulges out to tested
 * "outside", and a wide arc's chord "crossed" edges the arc itself goes
 * round. (Loops of one or two edges were already read through their dense
 * boundary: ADR-026 4c-0.)
 *
 * The fixture is a disc with a flat cut across its top: two 157° arcs and
 * a line. Its corner polygon is a thin triangle down the middle.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import type { ArcCurve } from './EdgeCurve';
import { rewriteEdgeCurve } from './EdgeCurveCopy';

const R = 3.773;

function cutDisc(): { mesh: HalfEdgeMesh; face: Face } {
    const mesh = new HalfEdgeMesh();
    const y = Math.sqrt(R * R - 2.25);
    const A = mesh.addVertex(new Vector3(-1.5, y, 0));
    const B = mesh.addVertex(new Vector3(1.5, y, 0));
    const C = mesh.addVertex(new Vector3(0, -R, 0));
    const angle = (p: Vector3): number => Math.atan2(p.y, p.x);
    const sweep = angle(B.position) + Math.PI / 2;
    const arc = (from: Vector3): ArcCurve => ({
        type: 'arc', center: new Vector3(), normal: new Vector3(0, 0, 1), refAxis: new Vector3(1, 0, 0),
        radius: R, startAngle: angle(from), sweepAngle: sweep,
    });
    mesh.makeArcEdge(C, B, arc(C.position));
    mesh.makeFaceEdge(B, A);
    mesh.makeArcEdge(A, C, arc(A.position));
    const face = [...mesh.faces.values()][0];
    expect(mesh.getFaceHalfEdges(face, 'outer').length).toBe(3);
    expect(validateMesh(mesh)).toEqual([]);
    return { mesh, face };
}

const ring = (center: Vector3, radius: number): ArcCurve => ({
    type: 'arc', center, normal: new Vector3(0, 0, 1), refAxis: new Vector3(1, 0, 0),
    radius, startAngle: 0, sweepAngle: 2 * Math.PI,
});

describe('validator rules 8d / 8e — a curved outer loop is read as it is drawn', () => {
    it('a circle in the part of the face an arc bulges out to is inside the face', () => {
        // (2.5, 0) is well inside the disc and well outside the corner
        // triangle, which is 1.6 wide there.
        for (const cx of [2.5, -2.5]) {
            const { mesh, face } = cutDisc();
            const c = new Vector3(cx, 0, 0);
            mesh.imprintMonogon(face, c.clone().add(new Vector3(0.5, 0, 0)), ring(c, 0.5), { kind: 'planar' });
            expect(face.innerLoops.length).toBe(1);
            expect(validateMesh(mesh)).toEqual([]);
        }
    });

    it('a circle in the middle (inside the corner triangle too) is still inside', () => {
        const { mesh, face } = cutDisc();
        const c = new Vector3(0, -1, 0);
        mesh.imprintMonogon(face, c.clone().add(new Vector3(0.4, 0, 0)), ring(c, 0.4), { kind: 'planar' });
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('a wide arc\'s chord crossing a notch edge is not a crossing: the arc goes round the notch (rule 8e)', () => {
        // A disc with a rectangular notch in its top and a ring in its
        // middle: two 157° arcs and three lines. The chord of each arc
        // runs from the bottom of the disc straight to a notch corner,
        // across the notch's floor.
        const mesh = new HalfEdgeMesh();
        const y = Math.sqrt(R * R - 2.25);
        const pts = [[0, -R], [1.5, y], [1.5, 3], [-1.5, 3], [-1.5, y]].map(([px, py]) => mesh.addVertex(new Vector3(px, py, 0)));
        const angle = (p: Vector3): number => Math.atan2(p.y, p.x);
        const sweep = angle(pts[1].position) + Math.PI / 2;
        const arc = (from: Vector3): ArcCurve => ({
            type: 'arc', center: new Vector3(), normal: new Vector3(0, 0, 1), refAxis: new Vector3(1, 0, 0),
            radius: R, startAngle: angle(from), sweepAngle: sweep,
        });
        mesh.makeArcEdge(pts[0], pts[1], arc(pts[0].position));
        mesh.makeFaceEdge(pts[1], pts[2]);
        mesh.makeFaceEdge(pts[2], pts[3]);
        mesh.makeFaceEdge(pts[3], pts[4]);
        mesh.makeArcEdge(pts[4], pts[0], arc(pts[4].position));
        const face = [...mesh.faces.values()][0];
        expect(mesh.getFaceHalfEdges(face, 'outer').length).toBe(5);
        const c = new Vector3(0, 0, 0);
        mesh.imprintMonogon(face, new Vector3(2.9, 0, 0), ring(c, 2.9), { kind: 'planar' });
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('a hole that really is outside the face is still reported', () => {
        const { mesh, face } = cutDisc();
        const c = new Vector3(2.5, 0, 0);
        const res = mesh.imprintMonogon(face, c.clone().add(new Vector3(0.5, 0, 0)), ring(c, 0.5), { kind: 'planar' });
        // Move the ring out past the arc (its curve and its one vertex).
        const out = new Vector3(3, 0, 0);
        res.vertex.position.add(out);
        rewriteEdgeCurve<ArcCurve>(res.discEdge, (c) => { c.center.add(out); });
        const errors = validateMesh(mesh);
        expect(errors.some((e) => /leaves the outer loop/.test(e))).toBe(true);
    });

    it('a straight-edged face is judged exactly as before', () => {
        const mesh = new HalfEdgeMesh();
        const v = [[0, 0], [6, 0], [6, 4], [0, 4]].map(([x, y]) => mesh.addVertex(new Vector3(x, y, 0)));
        for (let i = 0; i < 4; i++) mesh.makeFaceEdge(v[i], v[(i + 1) % 4]);
        const face = [...mesh.faces.values()][0];
        const c = new Vector3(3, 2, 0);
        mesh.imprintMonogon(face, c.clone().add(new Vector3(1, 0, 0)), ring(c, 1), { kind: 'planar' });
        expect(validateMesh(mesh)).toEqual([]);
    });
});
