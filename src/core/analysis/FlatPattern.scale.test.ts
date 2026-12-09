/**
 * The flat pattern's chord budget scales with the
 * model. It was an absolute 1 mm: a 10 mm part's arcs were drawn with a
 * handful of chords, a 100 m one's with thousands.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import type { ArcCurve } from '../half-edge/EdgeCurve';
import { flattenPlanarFace, patternDeviation } from './FlatPattern';

function halfDisc(r: number): { mesh: HalfEdgeMesh; face: Face } {
    const mesh = new HalfEdgeMesh();
    const v1 = mesh.addVertex(new Vector3(-r, 0, 0));
    const v2 = mesh.addVertex(new Vector3(r, 0, 0));
    mesh.makeFaceEdge(v1, v2);
    const arc: ArcCurve = {
        type: 'arc', center: new Vector3(0, 0, 0), normal: new Vector3(0, 0, 1), radius: r,
        startAngle: Math.PI, sweepAngle: -Math.PI, refAxis: new Vector3(1, 0, 0),
    };
    mesh.makeArcEdge(v1, v2, arc, false, true);
    const face = [...mesh.faces.values()].find((f) => mesh.getFaceHalfEdges(f).length === 2)!;
    return { mesh, face };
}

describe('pattern chord budget', () => {
    it('is relative to the model: the same arc at 1 m and at 5 mm gets the same chords', () => {
        const big = halfDisc(1), small = halfDisc(0.005);
        expect(patternDeviation(small.mesh) / patternDeviation(big.mesh)).toBeCloseTo(0.005, 12);
        const nBig = flattenPlanarFace(big.mesh, big.face)!.loops[0].length;
        const nSmall = flattenPlanarFace(small.mesh, small.face)!.loops[0].length;
        expect(nSmall).toBe(nBig);
        expect(nBig).toBeGreaterThan(16);
    });
});
