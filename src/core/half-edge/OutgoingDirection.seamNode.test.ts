/**
 * The direction an intersection edge leaves a vertex in, where its chart
 * ends with the same point twice: a curve cut where it crosses a closed
 * band's seam carries the crossing as two nodes (`u = 1` and `u = 0`), and
 * the step between them is rounding noise. The fan sort reads this
 * direction to place the edge beside the seam; read off the noise, it put
 * the cut on the wrong side of a hole's rim fillet and the exact Boolean
 * refused (NIST CTC 04 AP203, the corpus box subtract, 2026-11-13).
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import type { HalfEdge, Vertex } from './HalfEdgeMesh';
import type { PatchIntersectionCurve } from './EdgeCurve';
import { outgoingEdgeDirection } from './FanGeometry';

/** A wire from `o` along `points` (an intersection chart), leaving `o` first. */
function wire(points: Vector3[]): { mesh: HalfEdgeMesh; o: Vertex; out: HalfEdge } {
    const mesh = new HalfEdgeMesh();
    const o = mesh.addVertex(points[0].clone());
    const { edge } = mesh.makeEdgeVertex(o, points[points.length - 1].clone());
    const out = edge.twin!.vertex === o ? edge : edge.twin!;
    const curve = { type: 'patch-intersection', surfaces: [] as unknown, nodes: points.map(() => [0, 0, 0, 0]), points } as PatchIntersectionCurve;
    out.curve = curve;
    out.twin!.curve = curve;
    return { mesh, o, out };
}

describe('outgoingEdgeDirection on a chart that ends with one point twice', () => {
    // The CTC 04 crossing: (0.197993, 0.435, 0.029007), the cut rising in +y.
    const o = new Vector3(0.197993, 0.435, 0.029007);
    const noise = new Vector3(0, -2e-17, 1e-17);
    const rest = [new Vector3(0.197993, 0.435343, 0.029014), new Vector3(0.197993, 0.435687, 0.029033), new Vector3(0.197993, 0.439344, 0.03)];

    it('leaves toward the next distinct node, not along the noise between the two', () => {
        const { mesh, o: v, out } = wire([o, o.clone().add(noise), ...rest]);
        const d = outgoingEdgeDirection(mesh, v, out).normalize();
        expect(d.y).toBeGreaterThan(0.99);
    });

    it('reads the same from the far end, the duplicate there', () => {
        const pts = [...[o, o.clone().add(noise), ...rest]].reverse();
        const { mesh, out } = wire(pts);
        // `out` leaves the chart's first point; its twin leaves `o`.
        const back = out.twin!;
        const d = outgoingEdgeDirection(mesh, back.twin!.vertex, back).normalize();
        expect(d.y).toBeGreaterThan(0.99);
    });
});
