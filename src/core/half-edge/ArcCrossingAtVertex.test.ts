/**
 * `makeArcEdgeWithCrossings` — an arc through an existing vertex ends its
 * sub-arcs AT the vertex (found by the tool fuzzer, `circle-on-wall-arc-gap`).
 *
 * A circle drawn on a box wall with its radius clicked to a corner passes
 * exactly through the corner, and the wall's vertical edge crosses it
 * there. The crossing solver's parameter for that point was 2e-8 rad off
 * the corner's own angle, and the sub-arcs were cut at the solver's
 * parameter, so their ends missed the corner by 2.6e-8 against rule 31's
 * 9.7e-9. The sub-arcs are now cut at the vertex's own angle.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import type { ArcCurve } from './EdgeCurve';
import { checkCurveEnds, validateMesh } from './MeshValidator';
import { pointOnArc, pointToArcAngle } from '../math/ArcMath';

// The pin's numbers: a wall in the plane with normal (4, 1, 0)/√17, the
// circle's center and the corner at the wall's top (z = 0), the corner on
// the circle.
const CORNER = new Vector3(3.178498985801216, 1.7860040567951274, 0);
const CENTER = new Vector3(2.839249492900608, 3.1430020283975626, 0);
const NORMAL = new Vector3(0.9701425001453319, 0.24253562503633275, 0).normalize();
const REF = new Vector3(0.12126781251816618, -0.48507125007266566, 0.8660254037844389).normalize();

describe('an arc through an existing vertex (found by the tool fuzzer)', () => {
    for (const dz of [-0.75, 0.75]) {
        it(`the sub-arcs end at a corner the circle passes through (edge ${dz < 0 ? 'down' : 'up'} the wall)`, () => {
            const mesh = new HalfEdgeMesh();
            const corner = mesh.addVertex(CORNER.clone());
            const below = mesh.addVertex(CORNER.clone().add(new Vector3(0, 0, dz)));
            mesh.makeFaceEdge(corner, below);
            const base: ArcCurve = {
                type: 'arc', center: CENTER.clone(), normal: NORMAL.clone(),
                radius: CORNER.distanceTo(CENTER), refAxis: REF.clone(), startAngle: 0, sweepAngle: 1,
            };
            const at = pointToArcAngle(base, CORNER);
            const arc: ArcCurve = { ...base, startAngle: at - 0.3, sweepAngle: 0.9 };
            const v1 = mesh.addVertex(pointOnArc(arc, 0));
            const v2 = mesh.addVertex(pointOnArc(arc, 1));
            const pieces = mesh.makeArcEdgeWithCrossings(v1, v2, arc);
            expect(pieces).toHaveLength(2);
            expect(pieces[0].vertex).toBe(corner);
            expect(checkCurveEnds(mesh)).toEqual([]);
            expect(validateMesh(mesh)).toEqual([]);
        });
    }
});
