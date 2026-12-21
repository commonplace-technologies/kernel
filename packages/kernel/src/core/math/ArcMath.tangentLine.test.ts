/**
 * `intersectLineArc` at a tangent contact: one root, at the point of
 * contact.
 *
 * The discriminant of a touch is zero only up to rounding, so its two
 * roots fall about √ε apart either side of the contact. Until 2026-10-24
 * the tangent test took them as one only when √disc was under the slack
 * times r², well inside that spread: a circle through a triangle's
 * corner, tangent there to one of its edges (its center on the other
 * edge), met the edge 3.5e-8 off the corner. The arrangement, welding at
 * 1e-9 of the drawing, split the edge there: a second vertex beside the
 * corner, a zero-length edge and a sliver arc, which the planar face
 * detection of the legacy cutter then had to work round.
 */
import { describe, expect, it } from 'vitest';
import { Matrix4, Quaternion, Vector3 } from './linear';
import type { ArcCurve } from '../half-edge/EdgeCurve';
import { intersectLineArc } from './ArcMath';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';
import { commitCircle } from '../controller/DrawCommit';
import { validateMesh } from '../half-edge/MeshValidator';

const FRAMES = [
    { name: 'axis-aligned', m: new Matrix4() },
    {
        name: 'rotated, tilted, off-origin',
        m: new Matrix4().compose(new Vector3(140, -75, 30), new Quaternion().setFromAxisAngle(new Vector3(1, 2, 3).normalize(), 0.7), new Vector3(1, 1, 1)),
    },
    {
        name: 'building scale, tilted, off-origin',
        m: new Matrix4().compose(new Vector3(-3000, 1200, 45), new Quaternion().setFromAxisAngle(new Vector3(2, -1, 1).normalize(), 0.4), new Vector3(40, 40, 40)),
    },
];

// The fuzz sequence's numbers (soak seed 2 sequence 398): the triangle's
// corners, and the circle's center on the edge B→C, its radius to B.
const A = [0, -5.3836206896551726];
const B = [1.4773123366114778, -5.3836206896551726];
const C = [1.4773123366114778, -2.0919446104860571];
const CENTER = [1.4773123366114778, -4.4010143905312997];
const RADIUS = 0.98260629912387287;

describe('a line tangent to a circle meets it once, at the contact', () => {
    for (const frame of FRAMES) {
        const at = (p: readonly number[]) => new Vector3(p[0], p[1], 0).applyMatrix4(frame.m);
        const scale = new Vector3().setFromMatrixScale(frame.m).x;
        const normal = new Vector3(0, 0, 1).transformDirection(frame.m);

        it(`${frame.name}: the edge through the corner`, () => {
            const arc: ArcCurve = {
                type: 'arc', center: at(CENTER), normal, radius: RADIUS * scale,
                refAxis: new Vector3(1, 0, 0).transformDirection(frame.m), startAngle: 0, sweepAngle: 2 * Math.PI,
            };
            const hits = intersectLineArc(at(A), at(B), arc);
            expect(hits).toHaveLength(1);
            expect(hits[0].point.distanceTo(at(B)) / scale).toBeLessThan(1e-12);
        });

        it(`${frame.name}: the circle drawn on the triangle leaves no vertex beside the corner`, () => {
            const mesh = new HalfEdgeMesh();
            const [a, b, c] = [A, B, C].map((p) => mesh.addVertex(at(p)));
            sketchDrawSegment(mesh, a, b);
            sketchDrawSegment(mesh, b, c);
            sketchDrawSegment(mesh, c, a);
            const host = [...mesh.faces.values()][0];
            commitCircle(mesh, host, at(CENTER), RADIUS * scale, normal);

            // The corner, the circle's two crossings of each other edge and
            // its two rim vertices: no second vertex at the corner, no edge
            // of zero length.
            const tol = 1e-9 * scale;
            const vs = [...mesh.vertices.values()];
            for (let i = 0; i < vs.length; i++) {
                for (let j = i + 1; j < vs.length; j++) expect(vs[i].position.distanceTo(vs[j].position)).toBeGreaterThan(tol);
            }
            for (const h of mesh.halfEdges.values()) expect(h.vertex).not.toBe(h.twin!.vertex);
            expect(validateMesh(mesh)).toEqual([]);
        });
    }
});
