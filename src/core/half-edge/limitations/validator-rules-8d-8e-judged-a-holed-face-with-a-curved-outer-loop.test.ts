// Regression for docs/limitations/retired/validator-rules-8d-8e-judged-a-holed-face-with-a-curved-outer-loop.md
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../../math/linear';
import { HalfEdgeMesh } from '../HalfEdgeMesh';
import { validateMesh } from '../MeshValidator';
import type { ArcCurve } from '../EdgeCurve';

// ---------------------------------------------------------------------------
// Rules 8d / 8e read a curved outer loop by its corners — CLOSED 2026-10-01
// ---------------------------------------------------------------------------
// The limitations list: "Validator rules 8d / 8e judged a holed face with a
// curved outer loop by its corner polygon".
describe('regression: validator rules 8d / 8e judged a holed face by its corner polygon (found by ADR-026 §G slice 4) — CLOSED 2026-10-01', () => {
    it('a circle drawn in a disc with a flat cut across it, out where an arc bulges, validates', () => {
        const R = 3.773;
        const mesh = new HalfEdgeMesh();
        const y = Math.sqrt(R * R - 2.25);
        const A = mesh.addVertex(new Vector3(-1.5, y, 0));
        const B = mesh.addVertex(new Vector3(1.5, y, 0));
        const C = mesh.addVertex(new Vector3(0, -R, 0));
        const angle = (p: Vector3) => Math.atan2(p.y, p.x);
        const sweep = angle(B.position) + Math.PI / 2;
        const arc = (from: Vector3): ArcCurve => ({
            type: 'arc', center: new Vector3(), normal: new Vector3(0, 0, 1), refAxis: new Vector3(1, 0, 0),
            radius: R, startAngle: angle(from), sweepAngle: sweep,
        });
        mesh.makeArcEdge(C, B, arc(C.position));
        mesh.makeFaceEdge(B, A);
        mesh.makeArcEdge(A, C, arc(A.position));
        const face = [...mesh.faces.values()][0];
        // The face's three corners span a thin triangle; (2.5, 0) is in the
        // face and outside that triangle.
        mesh.imprintMonogon(face, new Vector3(3, 0, 0), {
            type: 'arc', center: new Vector3(2.5, 0, 0), normal: new Vector3(0, 0, 1), refAxis: new Vector3(1, 0, 0),
            radius: 0.5, startAngle: 0, sweepAngle: 2 * Math.PI,
        }, { kind: 'planar' });
        // Before the fix: "innerLoops[0] (short curved loop) leaves the outer loop".
        expect(validateMesh(mesh)).toEqual([]);
    });
});