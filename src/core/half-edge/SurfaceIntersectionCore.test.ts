/**
 * ADR-106 Phase 2 — what a `surface-intersection` edge does BEFORE its
 * evaluator's lazy chunk has loaded. This file never imports the
 * evaluator's registration (`DevelopedArcTrim`), and reads the registry
 * synchronously, before the load a first lookup starts can finish.
 */
import { describe, it, expect } from 'vitest';
import { validateMesh } from './MeshValidator';
import { sampleHalfEdgeAtParameters, tessellateHalfEdge } from './EdgeTessellation';
import { projectToRailPair, railPairScale } from '../math/RailPairSurface';
import {
    meshHasSurfaceIntersection,
    surfaceIntersectionCoarseAt,
    surfaceIntersectionImplOrNull,
    surfaceIntersectionNodePoints,
} from './SurfaceIntersectionCore';
import { intersectionSheet } from './SurfaceIntersectionEdge.testutil';
import { HalfEdgeMesh } from './HalfEdgeMesh';

describe('surface-intersection edge — before the evaluator loads', () => {
    it('draws through its own chart nodes, which are on both surfaces; rule 37 reports instead of passing', () => {
        const { mesh, s1, s2, edge, curve } = intersectionSheet();
        // Not loaded yet (this call is what starts the load).
        expect(surfaceIntersectionImplOrNull()).toBeNull();

        const scale = Math.max(railPairScale(s1), railPairScale(s2));
        const nodes = surfaceIntersectionNodePoints(curve);
        expect(nodes).toHaveLength(curve.nodes.length);
        for (const p of nodes) {
            expect(projectToRailPair(s1, p).dist).toBeLessThan(1e-10 * scale);
            expect(projectToRailPair(s2, p).dist).toBeLessThan(1e-10 * scale);
        }

        // The render sampler returns exactly that polyline, origin to destination.
        const pts = tessellateHalfEdge(edge, 1e-9);
        expect(pts).toHaveLength(nodes.length);
        expect(pts[0].distanceTo(edge.twin!.vertex.position)).toBe(0);
        expect(pts[pts.length - 1].distanceTo(edge.vertex.position)).toBe(0);
        const forward = nodes[0].distanceTo(pts[0]) < nodes[0].distanceTo(pts[pts.length - 1]);
        (forward ? nodes : nodes.slice().reverse()).slice(1, -1)
            .forEach((p, k) => expect(p.distanceTo(pts[k + 1])).toBe(0));

        // The explicit-parameter sampler is linear between nodes.
        const spans = nodes.length - 1;
        const [mid] = surfaceIntersectionCoarseAt(curve, [2.5 / spans]);
        expect(mid.distanceTo(nodes[2].clone().lerp(nodes[3], 0.5))).toBeLessThan(1e-12 * scale);
        expect(sampleHalfEdgeAtParameters(edge, [0, 1]).map((p) => p.toArray()))
            .toEqual([edge.twin!.vertex.position.toArray(), edge.vertex.position.toArray()]);

        const errors = validateMesh(mesh);
        expect(errors.some((e) => /surface-intersection evaluator not loaded/.test(e))).toBe(true);
    });

    it('a mesh with no such edge pays nothing and reports nothing', () => {
        const plain = new HalfEdgeMesh();
        expect(meshHasSurfaceIntersection(plain)).toBe(false);
        expect(meshHasSurfaceIntersection(intersectionSheet().mesh)).toBe(true);
        expect(validateMesh(plain)).toEqual([]);
    });
});
