import { describe, expect, it } from 'vitest';
import {
    edgeParameterIfOn, samePoint, signedArea, splitCoarseAtRingVertices, UV_SLIVER_AREA, type UvPoint, type UvTriangle,
} from './RuledStripTrim';

/** The repair as it read every ring point for every edge, before the index. */
function byScan(coarse: readonly UvTriangle[], ringPoints: readonly UvPoint[]): UvTriangle[] {
    if (ringPoints.length === 0) return coarse as UvTriangle[];
    const out: UvTriangle[] = [];
    for (const tri of coarse) {
        const corners = [tri.a, tri.b, tri.c];
        const boundary: UvPoint[] = [];
        let inserted = false;
        for (let i = 0; i < 3; i++) {
            const p = corners[i], q = corners[(i + 1) % 3];
            boundary.push(p);
            const onEdge = ringPoints.map((w) => ({ w, t: edgeParameterIfOn(p, q, w) }))
                .filter((h): h is { w: UvPoint; t: number } => h.t !== null).sort((x, y) => x.t - y.t);
            for (const hit of onEdge) {
                if (samePoint(boundary[boundary.length - 1], hit.w)) continue;
                boundary.push(hit.w);
                inserted = true;
            }
        }
        if (!inserted) { out.push(tri); continue; }
        let cu = 0, cv = 0;
        for (const [u, v] of boundary) { cu += u; cv += v; }
        const centroid: UvPoint = [cu / boundary.length, cv / boundary.length];
        for (let i = 0; i < boundary.length; i++) {
            const t: UvTriangle = { a: centroid, b: boundary[i], c: boundary[(i + 1) % boundary.length] };
            if (Math.abs(signedArea([t.a, t.b, t.c])) < UV_SLIVER_AREA) continue;
            out.push(t);
        }
    }
    return out;
}

describe('splitCoarseAtRingVertices', () => {
    it('splits as the full scan does, ring points on edges (collinear runs, shared lines) or not', () => {
        let seed = 11;
        const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
        for (let trial = 0; trial < 300; trial++) {
            // Points on a coarse lattice, so many fall exactly on triangle edges.
            const lattice = () => Math.floor(rand() * 9) / 8;
            const pts: UvPoint[] = Array.from({ length: 40 }, () => [lattice(), rand() < 0.5 ? lattice() : rand()]);
            const coarse: UvTriangle[] = Array.from({ length: 30 }, () => ({ a: pts[Math.floor(rand() * 40)], b: pts[Math.floor(rand() * 40)], c: pts[Math.floor(rand() * 40)] }));
            expect(JSON.stringify(splitCoarseAtRingVertices(coarse, pts))).toBe(JSON.stringify(byScan(coarse, pts)));
        }
    });
});
