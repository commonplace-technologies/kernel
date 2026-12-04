/**
 * `face(id)` never throws, even where a curved side cannot be evaluated
 * yet (a Bézier read from the `./core` entry before `loadKernel()` has
 * registered the edit lane): the side reads as its chord.
 */
import { describe, expect, it, vi } from 'vitest';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { kernelQuery } from './KernelQuery';
import { EditLaneNotLoaded } from './EditLane';
import { draw, meshVerbContext } from '../kernelApi';
// (Loads the arrangement: a loop an edge closes is filled from it, ADR-080 W23.)
import '../arrangement/ArrangementFaceSync';

const lane = vi.hoisted(() => ({ unloaded: false }));
vi.mock('./EdgeTessellation', async (original) => {
    const m = await original<typeof import('./EdgeTessellation')>();
    return {
        ...m,
        tessellateHalfEdge: (...args: Parameters<typeof m.tessellateHalfEdge>) => {
            if (lane.unloaded) throw new EditLaneNotLoaded();
            return m.tessellateHalfEdge(...args);
        },
    };
});

describe('face(id) with a curve that cannot be evaluated yet', () => {
    it('reads the face, its curved side as a chord, and does not throw', async () => {
        const mesh = new HalfEdgeMesh();
        const ctx = meshVerbContext(mesh);
        expect((await draw.line(ctx, { points: [[0, 0, 0], [2, 0, 0], [2, 1, 0]] })).ok).toBe(true);
        expect((await draw.arc(ctx, { start: [2, 1, 0], through: [1, 1.4, 0], end: [0, 0, 0] })).ok).toBe(true);
        const q = kernelQuery(mesh);
        const [id] = q.faceIds();
        expect(id).toBeDefined();
        const loaded = q.face(id)!;
        lane.unloaded = true;
        try {
            const f = q.face(id)!;
            expect(f.normal).toEqual(loaded.normal);
            // At least the triangle of its corners.
            expect(f.area!).toBeGreaterThanOrEqual(1 - 1e-12);
        } finally {
            lane.unloaded = false;
        }
    });
});
