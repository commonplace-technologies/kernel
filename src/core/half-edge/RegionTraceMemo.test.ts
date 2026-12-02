/**
 * A region trace reads its face's plane once, however many wires it
 * passes (`RegionTraceMemo.ts`). Each wire asks the plane at both its
 * ends; read afresh each time that is the whole outline per wire, which
 * made the commit imprint of ABC 00067941 (a box cut from a finely faceted
 * part, a wire per facet on its faces) quadratic in its wires.
 */
import { describe, expect, it, vi } from 'vitest';
import type { Vertex } from './HalfEdgeMesh';
import { outerRegionCycle } from './FaceRegion.testutil';
import { FRAMES, P, box, toLocal } from './PlaneResolve.testutil';
import { isDetachedWire } from './VertexRing';

describe('a region trace reads its face plane once', () => {
    for (const f of FRAMES) {
        it(`${f.name}: 40 slits from the corners of a box top`, () => {
            const m = box(f);
            const top = [...m.faces.values()].find((x) =>
                m.getFaceVertices(x).every((v) => Math.abs(toLocal(f, v.position).z - 1) < 1e-9))!;
            const corners: [number, number][] = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
            let slits = 0;
            for (const [cx, cy] of corners) {
                const corner: Vertex = m.findVertexAt(P(f, cx, cy, 1), 1e-6 * f.s)!;
                for (let i = 1; i <= 10; i++) {
                    // Tips spread across the corner's wedge, towards the middle.
                    const a = (i / 11) * (Math.PI / 2);
                    const dx = (cx < 0 ? 1 : -1) * Math.cos(a) * 0.3, dy = (cy < 0 ? 1 : -1) * Math.sin(a) * 0.3;
                    const stem = m.makeFaceEdge(corner, m.addVertex(P(f, cx + dx, cy + dy, 1)));
                    if (isDetachedWire(stem)) slits++;
                }
            }
            expect(slits).toBe(40);
            const reads = vi.spyOn(m, 'isFaceOuterLoopPlanar');
            const cycle = outerRegionCycle(m, top);
            // The outline's 4 edges and each slit out and back.
            expect(cycle.length).toBe(4 + 2 * 40);
            expect(reads.mock.calls.filter(([face]) => face === top).length).toBeLessThanOrEqual(1);
        });
    }
});
