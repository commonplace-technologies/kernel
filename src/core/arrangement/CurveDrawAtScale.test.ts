/**
 * A curve drawn into a drawing of many curves costs what lies near it,
 * not what the drawing holds (https://github.com/commonplace-technologies/kernel/issues/348: a DXF drawing of 1,000
 * entities took more than 30 minutes, each curve slower than the last).
 * Counts, not wall-clock, as the other count gates.
 *
 * - The plane route of a curve draw adopts the part of the plane the
 *   curve's box reaches (`adoptSketchPlane`, local), as a straight draw
 *   does, not every curve in the plane.
 * - A local read near a box (`halfEdgesNearBox`) takes a curved edge only
 *   when its curve's hull box meets the box, not every curved edge of the
 *   model.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { meshVerbContext } from '../commands/MeshHistory';
import { drawPolyline } from '../verbs/lineVerb';
import { drawCircle } from '../verbs/circleVerb';
import { activeMesh, type MeshVerbContext } from '../verbs/VerbCore';
import { halfEdgesNearBox } from '../half-edge/LocalReach';
import { loadKernel } from '../kernelLoad';
import { Arrangement2D } from './Arrangement2D';

vi.setConfig({ testTimeout: 120_000 });

beforeAll(async () => { await loadKernel(); });

/** A hole on a center line, as a drawing has them: the line first, then the circle across it (three arcs). */
async function hole(ctx: MeshVerbContext, x: number, y: number): Promise<void> {
    expect((await drawPolyline(ctx, { points: [[x - 0.6, y, 0], [x + 0.6, y, 0]] })).ok).toBe(true);
    expect((await drawCircle(ctx, { center: [x, y, 0], radius: 0.4, normal: [0, 0, 1] })).ok).toBe(true);
}

const SIDE = 8;

describe('a curve drawn into a drawing of many curves reads its neighborhood, not the drawing', () => {
    afterEach(() => { vi.restoreAllMocks(); });

    it('adopts the curves near it, and reads the curved edges near its box', async () => {
        const ctx = meshVerbContext(new HalfEdgeMesh());
        const mesh = activeMesh(ctx);
        for (let i = 0; i < SIDE; i++) for (let j = 0; j < SIDE; j++) await hole(ctx, 2 * i, 2 * j);
        const curved = [...mesh.halfEdges.values()].filter((h) => h.curve.type !== 'line').length;
        expect(curved).toBeGreaterThanOrEqual(SIDE * SIDE * 4);

        // One more hole, beside the others: each of its three arcs adopts
        // the plane. Before: every arc of the drawing ingested each time
        // (some 250 curves per arc here); now the few in reach.
        const insertCurve = vi.spyOn(Arrangement2D.prototype, 'insertCurve');
        await hole(ctx, 2 * SIDE, 0);
        expect(insertCurve.mock.calls.length).toBeGreaterThan(0);
        expect(insertCurve.mock.calls.length).toBeLessThan(curved / 4);

        // The curved edges near the new hole: before, every one of the model's.
        const near = halfEdgesNearBox(mesh, new Vector3(2 * SIDE - 1, -1, -1), new Vector3(2 * SIDE + 1, 1, 1));
        expect(near).not.toBeNull();
        expect(near!.filter((h) => h.curve.type !== 'line').length).toBeLessThan(curved / 10);
    });
});
