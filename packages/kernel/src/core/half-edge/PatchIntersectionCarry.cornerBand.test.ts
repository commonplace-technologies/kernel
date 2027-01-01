/**
 * The copy of a corner keeps the corner's tolerance where a curve ends at it:
 * an arc a Boolean cut ends within that tolerance of its corner, and so does
 * the arc's copy (fuzz hunt bucket 9469d959f3: a push out was undone, its
 * copied arc a millionth off a corner that had lost its tolerance).
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { keepCornerBand } from './PatchIntersectionCarry';

const BAND = 0.25;

/** A quarter arc from `a` to `b` and a line on from `b` to `c`, each corner with a tolerance. */
function wire() {
    const mesh = new HalfEdgeMesh();
    const a = mesh.addVertex(new Vector3(1, 0, 0)), b = mesh.addVertex(new Vector3(0, 1, 0)), c = mesh.addVertex(new Vector3(0, 2, 0));
    const arc = mesh.makeArcEdge(a, b, { type: 'arc', center: new Vector3(), normal: new Vector3(0, 0, 1), radius: 1, startAngle: 0, sweepAngle: Math.PI / 2, refAxis: new Vector3(1, 0, 0) }, true);
    const line = mesh.makeFaceEdge(b, c, true);
    for (const v of [a, b, c]) v.tol = BAND;
    return { mesh, a, b, c, edges: [arc, line] };
}

describe('keepCornerBand', () => {
    it('carries the tolerance of a corner an arc ends at', () => {
        const { mesh, a, b, edges } = wire();
        for (const v of [a, b]) {
            const copy = mesh.addVertex(v.position.clone());
            keepCornerBand(v, copy, edges);
            expect(copy.tol).toBe(BAND);
        }
    });

    it('leaves the copy of a corner only straight edges meet at exact', () => {
        const { mesh, c, edges } = wire();
        const copy = mesh.addVertex(c.position.clone());
        keepCornerBand(c, copy, edges);
        expect(copy.tol).toBeUndefined();
    });
});
