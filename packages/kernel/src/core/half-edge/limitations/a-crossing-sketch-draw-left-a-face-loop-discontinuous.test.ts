// Regression for docs/limitations/retired/a-crossing-sketch-draw-left-a-face-loop-discontinuous.md
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../../math/linear';
import { HalfEdgeMesh } from '../HalfEdgeMesh';
import { validateMesh } from '../MeshValidator';
import { addCuboidShell } from '../CuboidBuilder';
import { sketchDrawSegment } from '../../arrangement/ArrangementFaceSync';

// ---------------------------------------------------------------------------
// RETIRED 2026-10-02: a crossing sketch draw under
// the arrangement route left a face loop discontinuous (rule 17)
// ---------------------------------------------------------------------------
//
// The limitations list: "a crossing sketch draw
// on the arrangement route could leave a face loop discontinuous".
//
// Found by adding rule 17 (loop continuity) to `validateMesh`. On a
// cuboid top carrying a drawn rectangle and two chords, a third draw
// through the rectangle's corner (3,3) to the cuboid's corner (5,1) left
// the rectangle face threading a half-edge of one of the chords: the
// loop ran (3,3)→(5,1) then (3,2)→(1,2), closed after four hops, and
// rules 1/2/3/16 passed it.
//
// The entry blamed the arrangement face sync. The cause was `splitFace`:
// by the time the draw's second sub-segment (3,3)→(5,1) splits the top,
// both its ends carry wires (the first sub-segment hangs off (3,3), the
// earlier chord off (5,1)), so the top's threaded loop visits each of
// them twice, and the simple-loop lookup spliced the chord after the
// wrong arrival. `resolveSplitArrivalsBySector` picks the arrival by the
// sector the chord leaves through. Same fix as the T drawn stem-first
// (the regression below this one).
describe('regression: a crossing sketch draw leaves a face loop discontinuous (rule 17) — CLOSED 2026-10-02', () => {
    type P3 = [number, number, number];
    const TOL = 1e-6;

    function weld(mesh: HalfEdgeMesh, p: P3) {
        const v = new Vector3(p[0], p[1], p[2]);
        return mesh.findVertexAt(v, TOL) ?? mesh.addVertex(v);
    }

    /** Build the seed-63971458 prefix: the corruption landed on the 3rd chord. */
    function drawCrossingChords(): { mesh: HalfEdgeMesh; afterEachDraw: number[] } {
        const mesh = new HalfEdgeMesh();
        const afterEachDraw: number[] = [];
        addCuboidShell(mesh, {
            min: new Vector3(0, 1, 0),
            max: new Vector3(5, 5, 1),
        });
        const h = 1;
        const rect: P3[] = [[1, 2, h], [3, 2, h], [3, 3, h], [1, 3, h]];
        for (let k = 0; k < 4; k++) {
            sketchDrawSegment(mesh, weld(mesh, rect[k]), weld(mesh, rect[(k + 1) % 4]));
        }
        afterEachDraw.push(validateMesh(mesh).length);
        sketchDrawSegment(mesh, weld(mesh, [3, 2, h]), weld(mesh, [5, 1, h]));
        afterEachDraw.push(validateMesh(mesh).length);
        sketchDrawSegment(mesh, weld(mesh, [3, 4, h]), weld(mesh, [1, 4, h]));
        afterEachDraw.push(validateMesh(mesh).length);
        // Starts on the wire, runs through the rectangle's corner
        // (3,3) and ends at the first chord's far end.
        sketchDrawSegment(mesh, weld(mesh, [2, 4, h]), weld(mesh, [5, 1, h]));
        afterEachDraw.push(validateMesh(mesh).length);
        return { mesh, afterEachDraw };
    }

    it('every face loop is continuous after the crossing draw', () => {
        const { mesh, afterEachDraw } = drawCrossingChords();
        expect(afterEachDraw).toEqual([0, 0, 0, 0]);
        expect(validateMesh(mesh, undefined, { checkRotationClosure: true })).toEqual([]);
    });

    it('the top is the rectangle, the triangle the two chords bound, and the rest', () => {
        const { mesh } = drawCrossingChords();
        expect(mesh.faces.size).toBe(8);
        const areas: number[] = [];
        for (const face of mesh.faces.values()) {
            const vs = mesh.getFaceVertices(face, 'outer').map((v) => v.position);
            if (!vs.every((p) => Math.abs(p.z - 1) < 1e-9)) continue;
            let twice = 0;
            for (let i = 0; i < vs.length; i++) {
                const a = vs[i], b = vs[(i + 1) % vs.length];
                twice += a.x * b.y - b.x * a.y;
            }
            areas.push(twice / 2);
        }
        areas.sort((a, b) => a - b);
        // Triangle (3,2),(5,1),(3,3) = 1; rectangle = 2; the 5 × 4 top
        // less both = 17. All wound counter-clockwise about +Z.
        expect(areas).toHaveLength(3);
        [1, 2, 17].forEach((want, i) => expect(areas[i]).toBeCloseTo(want, 12));
    });
});