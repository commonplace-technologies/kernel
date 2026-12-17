/**
 * ADR-309 D2: the imprint asks "is this point at the edge's end?" with the
 * same band the sew joins ends with: the imprint's band plus the end's own
 * (`vertexBand`). A point inside it is the corner, never a cut a hair's
 * width from it.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type HalfEdge } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { onImprintEdgeInterior } from './Imprint';

function boxEdge(turn: number, shift: Vector3): { mesh: HalfEdgeMesh; h: HalfEdge; at: (s: number) => Vector3 } {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
    const c = Math.cos(turn), s = Math.sin(turn);
    for (const v of mesh.vertices.values()) {
        const { x, y, z } = v.position;
        v.position.set(c * x - s * y + shift.x, s * x + c * y + shift.y, z + shift.z);
    }
    const h = [...mesh.halfEdges.values()].find((e) => e.twin && e.curve.type === 'line')!;
    const a = h.twin!.vertex.position.clone(), b = h.vertex.position.clone();
    return { mesh, h, at: (t: number) => a.clone().add(b.clone().sub(a).normalize().multiplyScalar(t)) };
}

describe('the imprint reads an edge end with the sew\'s band', () => {
    for (const [turn, shift] of [[0, new Vector3()], [0.7, new Vector3(1e3, -40, 3)], [2.9, new Vector3(-5, 5e2, 1e2)]] as const) {
        it(`at turn ${turn}`, () => {
            const { mesh, h, at } = boxEdge(turn, shift);
            const band = 1e-7;
            // Without a tolerance at the end, 5e-7 from it is on the edge.
            expect(onImprintEdgeInterior(mesh, h, at(5e-7), band)).toBe(true);
            // With the end tolerant to 1e-6, the sew would join a point there to the end: so does the imprint.
            h.twin!.vertex.tol = 1e-6;
            expect(onImprintEdgeInterior(mesh, h, at(5e-7), band)).toBe(false);
            expect(onImprintEdgeInterior(mesh, h, at(1.05e-6), band)).toBe(false);
            expect(onImprintEdgeInterior(mesh, h, at(1.2e-6), band)).toBe(true);
        });
    }
});
