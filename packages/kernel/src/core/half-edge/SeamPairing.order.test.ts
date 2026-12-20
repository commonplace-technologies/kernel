/**
 * ADR-309 D1, stage 2: which seam edge of B each seam edge of A is, is
 * decided once, nearest ends first, in no order (`pairSeams`). Two of A's
 * edges and two of B's lie along one line, each within the band of both
 * on the other side; the first-found pairing gave each edge of A the
 * first of B's in list order, so the partners changed with the order the
 * edges were listed in.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type HalfEdge } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { pairSeams } from './SeamPairing';

/** Unit boxes lifted by `lifts`, in one mesh turned by `turn`; each box's bottom front edge. */
function bottomFrontEdges(lifts: readonly number[], turn: number): { m: HalfEdgeMesh; hs: HalfEdge[] } {
    const m = new HalfEdgeMesh();
    for (const lift of lifts) addCuboidShell(m, { min: new Vector3(0, 0, lift), max: new Vector3(1, 1, 1 + lift) });
    const c = Math.cos(turn), s = Math.sin(turn);
    for (const v of m.vertices.values()) { const { x, y, z } = v.position; v.position.set(c * x - s * y, s * x + c * y, z); }
    const hs = lifts.map((lift) => [...m.halfEdges.values()].find((e) => {
        const a = e.twin!.vertex.position, b = e.vertex.position;
        return Math.abs(a.z - lift) < 1e-12 && Math.abs(b.z - lift) < 1e-12 && Math.abs(c * a.y - s * a.x) < 1e-9 && Math.abs(c * b.y - s * b.x) < 1e-9 && a.x <= b.x;
    })!);
    return { m, hs };
}

describe('seam pairing decides in no order', () => {
    for (const turn of [0, 0.8, 2.2]) {
        it(`nearest ends first, whatever the lists' order (turn ${turn})`, () => {
            const band = 1e-7;
            const A = bottomFrontEdges([0, 9e-8], turn), B = bottomFrontEdges([3e-8, 6e-8], turn);
            const [a0, a9] = A.hs, [b3, b6] = B.hs;
            const want = new Map([[a0, b3], [a9, b6]]);
            for (const as of [[a0, a9], [a9, a0]]) {
                for (const bs of [[b3, b6], [b6, b3]]) {
                    const { pairs, lonelyA, lonelyB } = pairSeams(A.m, as, B.m, bs, band);
                    expect(lonelyA).toEqual([]);
                    expect(lonelyB).toEqual([]);
                    expect(new Map(pairs.map((p) => [p.a, p.b]))).toEqual(want);
                    // Listed in A's order, as the imprint reads them.
                    expect(pairs.map((p) => p.a)).toEqual(as);
                }
            }
        });
    }

    it('finds a pair across the grid\'s cells, far from the origin', () => {
        const band = 1e-7;
        const A = bottomFrontEdges([0], 0), B = bottomFrontEdges([5e-8], 0);
        for (const m of [A.m, B.m]) for (const v of m.vertices.values()) v.position.add(new Vector3(1e4 - 3e-8, -7e3, 2e3));
        const { pairs } = pairSeams(A.m, A.hs, B.m, B.hs, band);
        expect(pairs).toHaveLength(1);
        expect(pairs[0].ends).toBe('straight');
    });
});
