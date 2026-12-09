/**
 * ADR-083 Phase 2, Wave 2 (Note S) — the extrude builders test
 * `computePathNormal`'s result for a UNIT vector, not `lengthSq() < 1e-12`.
 * Below its scale-relative floor it returns the raw Newell vector of the
 * corners, which on a large face is far above 1e-12.
 *
 * Before: a 100 m half-disc whose three corners are nearly collinear (the
 * middle one 1e-5 off the diameter) took its corners' raw normal, which
 * winds against the loop, and extruded downwards; at 2 mm and unit size
 * it takes the arc's normal and extrudes up.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';

describe.each([
    ['2 mm', 0.002],
    ['unit', 1],
    ['100 m', 100],
])('extrude of a degenerate-cornered face at %s scale behaves as at unit scale', (_label, s) => {
    it('a half-disc with nearly collinear corners extrudes up', () => {
        const mesh = new HalfEdgeMesh();
        const a = mesh.addVertex(new Vector3(-s, 0, 0));
        const { vertex: m } = mesh.makeEdgeVertex(a, new Vector3(0, 1e-7 * s, 0));
        const { vertex: b } = mesh.makeEdgeVertex(m, new Vector3(s, 0, 0));
        mesh.makeArcEdge(b, a, {
            type: 'arc', center: new Vector3(0, 0, 0), normal: new Vector3(0, 0, 1), radius: s,
            startAngle: 0, sweepAngle: Math.PI, refAxis: new Vector3(1, 0, 0),
        }, false, true);
        const [face] = [...mesh.faces.values()];
        mesh.extrudeFace(face, s);
        const top = Math.max(...[...mesh.vertices.values()].map((v) => v.position.z));
        expect(top).toBeCloseTo(s, 9);
    });
});
