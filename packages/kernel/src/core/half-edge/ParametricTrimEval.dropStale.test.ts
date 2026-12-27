/**
 * `dropStaleTrims`: a cut or a join moves a corner of an imported patch
 * onto the other solid's by more than the trim's own tolerance (ABC 0007
 * 00079447 push#0.1-: the sewn part was refused for a trim that no longer
 * ended at its corner). The trim goes; the edge is read by its curve.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type HalfEdge } from './HalfEdgeMesh';
import { dropStaleTrims, usableTrim } from './ParametricTrimEval';
import type { TrimUV } from './ParametricTrim';

/** A flat bicubic patch over the unit square as a `trimmed-patch` face, each edge with its straight trim. */
function patch(): { mesh: HalfEdgeMesh; edges: HalfEdge[]; usable: () => boolean[] } {
    const mesh = new HalfEdgeMesh();
    const controls: Vector3[] = [], weights: number[] = [];
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) { controls.push(new Vector3(i / 3, j / 3, 0)); weights.push(1); }
    const face = mesh.makeRationalBezierBicubicPatchFace(controls, weights)!;
    const g = { kind: 'rational-bezier-bicubic-patch' as const, controls, weights };
    face.surface = { kind: 'trimmed-patch', patch: g };
    const edges = mesh.getFaceHalfEdges(face, 'outer');
    for (const h of edges) {
        const a = h.twin!.vertex.position, b = h.vertex.position;
        const at = (k: number): TrimUV => [a.x + k * (b.x - a.x), a.y + k * (b.y - a.y)];
        h.paramTrim = { type: 'parametric-rational-bezier-cubic', pieces: [{ controls: [at(0), at(1 / 3), at(2 / 3), at(1)], weights: [1, 1, 1, 1] }], tolerance: 1e-9 };
    }
    return { mesh, edges, usable: () => edges.map((h) => usableTrim(h, g) !== null) };
}

describe('dropStaleTrims', () => {
    it('keeps the trims that end at their corners', () => {
        const { mesh, edges, usable } = patch();
        expect(usable()).toEqual([true, true, true, true]);
        expect(dropStaleTrims(mesh)).toBe(0);
        expect(edges.every((h) => h.paramTrim)).toBe(true);
    });

    it('drops the two at a corner moved off them, and no other', () => {
        const { mesh, edges, usable } = patch();
        const v = edges[0].vertex;
        v.position.x += 1e-5;
        expect(usable()).toEqual([false, false, true, true]);
        expect(dropStaleTrims(mesh, new Set([edges[2].vertex.id]))).toBe(0);
        expect(dropStaleTrims(mesh, new Set([v.id]))).toBe(2);
        expect(edges.map((h) => h.paramTrim !== undefined)).toEqual([false, false, true, true]);
    });
});
