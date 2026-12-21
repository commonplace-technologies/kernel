/**
 * ADR-309 D2: two edges are one seam within the band plus both edges'
 * tubes, the sum, as the seam finder reads an edge lying on another
 * (`onBoundaryOf`). With the larger tube only, an edge the finder made a
 * seam could find no partner.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type HalfEdge } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { seamEndsAt } from './SeamPairing';

function bottomFrontEdge(lift: number, turn: number): { m: HalfEdgeMesh; h: HalfEdge } {
    const m = new HalfEdgeMesh();
    addCuboidShell(m, { min: new Vector3(0, 0, lift), max: new Vector3(1, 1, 1 + lift) });
    const c = Math.cos(turn), s = Math.sin(turn);
    for (const v of m.vertices.values()) { const { x, y, z } = v.position; v.position.set(c * x - s * y, s * x + c * y, z); }
    const h = [...m.halfEdges.values()].find((e) => {
        const a = e.twin!.vertex.position, b = e.vertex.position;
        return Math.abs(a.z - lift) < 1e-12 && Math.abs(b.z - lift) < 1e-12 && Math.abs(c * a.y - s * a.x) < 1e-9 && Math.abs(c * b.y - s * b.x) < 1e-9;
    })!;
    return { m, h };
}

describe('seam pairing reads the sum of the two edges\' tubes', () => {
    for (const turn of [0, 0.8, 2.2]) {
        it(`at turn ${turn}`, () => {
            const band = 1e-7;
            const A = bottomFrontEdge(0, turn), B = bottomFrontEdge(2.5e-6, turn);
            // Each edge tolerant to 1.5e-6: 2.5e-6 apart is past band + the larger (1.6e-6), inside band + both (3.1e-6).
            for (const h of [A.h, A.h.twin!, B.h, B.h.twin!]) h.tol = 1.5e-6;
            expect(seamEndsAt(A.m, A.h, B.m, B.h, band)).not.toBeNull();
            // Past the sum, no seam.
            const C = bottomFrontEdge(3.5e-6, turn);
            for (const h of [C.h, C.h.twin!]) h.tol = 1.5e-6;
            expect(seamEndsAt(A.m, A.h, C.m, C.h, band)).toBeNull();
        });
    }
});
