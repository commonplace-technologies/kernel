/**
 * A placed copy moves each surface its `patch-intersection` edges carry
 * once, also where several edges hold one set of arrays: a load lends a
 * surface's arrays to every edge on it (`GridSurfaceTwins.ts`), and the
 * placement's copies of those edges share them again. Each edge used to
 * move them, so the surface of two edges went twice as far as the part
 * (buildingSMART's `qty001` stair rails, once two edges of a baluster lay on
 * one bend).
 */
import { describe, expect, it } from 'vitest';
import { Matrix4, Vector3 } from '../math/linear';
import type { PatchIntersectionCurve } from '../half-edge/EdgeCurve';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { cloneHalfEdgeWithMatrix } from './PlaceMesh';

/** A flat bicubic NURBS square at height `z`. */
function square(z: number) {
    const controls: Vector3[] = [];
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) controls.push(new Vector3(i, j, z));
    const knots = [0, 0, 0, 0, 1, 1, 1, 1];
    return { kind: 'nurbs-surface-bicubic' as const, surface: { degreeU: 3, degreeV: 3, uCount: 4, vCount: 4, controls, weights: controls.map(() => 1), knotsU: knots, knotsV: [...knots] } };
}

describe('cloneHalfEdgeWithMatrix', () => {
    it('moves a surface that several edges carry once', () => {
        const mesh = new HalfEdgeMesh();
        let v = mesh.addVertex(new Vector3(0, 0, 0));
        for (let k = 0; k < 3; k++) {
            const { edge, vertex } = mesh.makeEdgeVertex(v, new Vector3(k + 1, 0, 0));
            const curve: PatchIntersectionCurve = {
                type: 'patch-intersection', surfaces: [{ grid: square(0) }, { grid: square(1) }],
                nodes: [[0, 0, 0, 0], [1, 1, 1, 1]], points: [v.position.clone(), vertex.position.clone()],
            };
            edge.curve = curve;
            edge.twin!.curve = curve;
            v = vertex;
        }
        const placed = cloneHalfEdgeWithMatrix(mesh, new Matrix4().makeTranslation(0, 0, 10));
        const heights = [...placed.halfEdges.values()].map(({ curve }) => (curve.type !== 'patch-intersection' ? [] : curve.surfaces.map((s) => ('grid' in s && 'surface' in s.grid ? s.grid.surface.controls[0].z : null))));
        expect(heights).toHaveLength(6);
        for (const h of heights) expect(h).toEqual([10, 11]);
    });
});
