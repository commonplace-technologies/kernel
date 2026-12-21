/**
 * ADR-083 Phase 2, Wave 2 — a tessellated face loop drops its closing
 * point within `(1e-6 · L)²` (`L` the loop's extent), the absolute `1e-12`
 * it was at unit extent. The loops below close exactly, so this pins that
 * the relative band drops the closing point, and only it, at each scale.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { tessellateFaceBoundaryAllLoops } from './EdgeTessellation';

describe.each([
    ['2 mm', 0.002],
    ['unit', 1],
    ['100 m', 100],
])('face loop tessellation at %s scale behaves as at unit scale', (_label, s) => {
    it('a square with a square hole: four inner points, no closing duplicate', () => {
        const mesh = new HalfEdgeMesh();
        const o = new Vector3(7, -3, 2).multiplyScalar(s);
        const p = (x: number, y: number) => new Vector3(x * s, y * s, 0).add(o);
        const loop = (pts: Vector3[]) => {
            const v0 = mesh.addVertex(pts[0]);
            let v = v0;
            for (const q of pts.slice(1)) v = mesh.makeEdgeVertex(v, q).vertex;
            mesh.makeFaceEdge(v, v0);
        };
        loop([p(0, 0), p(1, 0), p(1, 1), p(0, 1)]);
        const outer = [...mesh.faces.values()][0];
        loop([p(0.3, 0.3), p(0.7, 0.3), p(0.7, 0.7), p(0.3, 0.7)]);
        const r = tessellateFaceBoundaryAllLoops(mesh, outer);
        expect(r.innerLoops).toHaveLength(1);
        expect(r.innerLoops[0].points).toHaveLength(4);
        const pts = r.outer.points;
        expect(pts[0].distanceTo(pts[pts.length - 1])).toBeGreaterThan(0);
    });
});
