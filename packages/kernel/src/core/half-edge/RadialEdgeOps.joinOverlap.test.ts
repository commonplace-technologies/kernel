/**
 * Joining the stretch two edges share moves neither edge's own corners
 * (`joinOverlap`), and a split undone leaves an arc whole
 * (`keepEdgeCurves`). Fuzz hunt 9469d959f3: a sheet inside a solid came
 * back from a push with a corner out of place, or with an arc that no
 * longer ended at its vertex, and the push was refused as invalid.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { pointOnArc } from '../math/ArcMath';
import type { ArcCurve } from './EdgeCurve';
import { addCurvedPolygonPrismShell, addOrientedCuboidShell } from './CuboidBuilder';
import { keepEdgeCurves } from './EdgeCurvesKept';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { joinOverlap } from './RadialEdgeOps';
import { addQuadSheet, halfFromTo, vertexAt } from './RadialFixtures.testutil';

const p = (x: number, y: number, z: number) => new Vector3(x, y, z);

describe('joinOverlap', () => {
    it.each([[0.5, 1.5], [0.25, 0.75], [1, 1.9]])('joins a sheet standing on the middle of a longer edge, from %d to %d, where it stands', (lo, hi) => {
        const mesh = new HalfEdgeMesh();
        addOrientedCuboidShell(mesh, [p(0, 0, 0), p(2, 0, 0), p(2, 2, 0), p(0, 2, 0)], 2);
        const upright = halfFromTo(mesh, vertexAt(mesh, p(2, 2, 0)), vertexAt(mesh, p(2, 2, 2)));
        const { vs } = addQuadSheet(mesh, [p(2, 2, lo), p(2, 2, hi), p(3, 3, hi), p(3, 3, lo)]);
        expect(joinOverlap(mesh, upright, halfFromTo(mesh, vs[0], vs[1]), 1e-6)).not.toBeNull();
        const heights = [...mesh.vertices.values()].filter((v) => v.position.x === 2 && v.position.y === 2).map((v) => v.position.z);
        for (const z of [lo, hi]) expect(heights.some((h) => Math.abs(h - z) < 1e-12)).toBe(true);
        expect(new Set(heights).size).toBe(4);
        expect(validateMesh(mesh, '+1')).toEqual([]);
    });
});

describe('keepEdgeCurves', () => {
    it('makes an arc whole again after its split is undone', () => {
        const mesh = new HalfEdgeMesh();
        const arc = { type: 'arc', center: [0, 0, 0], normal: [0, 0, 1], radius: 1, startAngle: 0, sweepAngle: Math.PI / 2, refAxis: [1, 0, 0] } as const;
        addCurvedPolygonPrismShell(mesh, [p(0, 0, 0), p(1, 0, 0), p(0, 1, 0)], [{ type: 'line' }, arc as never, { type: 'line' }], 1);
        const edge = [...mesh.halfEdges.values()].find((h) => h.curve.type === 'arc')!;
        const was = edge.curve;
        const back = keepEdgeCurves(mesh, [edge]);
        const v = mesh.splitEdge(edge, pointOnArc(edge.curve as ArcCurve, 1 / 3));
        expect(mesh.killVertex(v)).toBe(true);
        expect(validateMesh(mesh, '+1').join()).toContain('arc does not end at its vertices');
        back();
        // The record itself: the uses of an edge where three faces meet all hold one.
        expect(edge.curve).toBe(was);
        expect(edge.twin!.curve).toBe(was);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
    });
});
