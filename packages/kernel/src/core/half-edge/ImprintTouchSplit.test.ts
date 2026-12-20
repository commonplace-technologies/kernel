/**
 * ADR-309 D2: a cut curve is split at a corner of a face it runs along
 * when the corner stands within the sum of both tolerances, the band the
 * seam cut reads (`TouchBand.clearOfEnds`), not only the imprint's own.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { LINE_CURVE } from './EdgeCurve';
import { splitAtTouchedCorners } from './ImprintTouchSplit';

function topFace(turn: number, shift: Vector3, tolerant: boolean): { mesh: HalfEdgeMesh; face: Face; move: (p: Vector3) => Vector3 } {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
    const face = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f).every((v) => v.position.z === 1))!;
    if (tolerant) {
        for (const h of mesh.getFaceHalfEdges(face)) {
            if (h.vertex.position.y !== 0 || h.twin!.vertex.position.y !== 0) continue;
            h.tol = h.twin!.tol = 1e-6;
            h.vertex.tol = h.twin!.vertex.tol = 1e-6;
        }
    }
    const c = Math.cos(turn), s = Math.sin(turn);
    const move = (p: Vector3) => new Vector3(c * p.x - s * p.y + shift.x, s * p.x + c * p.y + shift.y, p.z + shift.z);
    for (const v of mesh.vertices.values()) v.position.copy(move(v.position));
    return { mesh, face, move };
}

describe('a cut curve splits at a tolerant corner it runs along', () => {
    for (const [turn, shift] of [[0, new Vector3()], [0.7, new Vector3(1e3, -40, 3)], [2.9, new Vector3(-5, 5e2, 1e2)]] as const) {
        it(`at turn ${turn}`, () => {
            const run = (tolerant: boolean) => {
                const { mesh, face, move } = topFace(turn, shift, tolerant);
                // A line 5e-7 beside the face's y = 0 edge, running past both its corners.
                const ic = { curve: LINE_CURVE, start: move(new Vector3(-1, 5e-7, 1)), end: move(new Vector3(2, 5e-7, 1)) };
                return splitAtTouchedCorners(mesh, ic, [{ mesh, face }], 1e-8).length;
            };
            // Exact corners: 5e-7 is clear of them, the line is one stretch.
            expect(run(false)).toBe(1);
            // Corners and edge tolerant to 1e-6: the seam cut takes them as on the line, so does the split.
            expect(run(true)).toBe(3);
        });
    }
});
