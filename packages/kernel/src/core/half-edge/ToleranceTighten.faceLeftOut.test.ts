/**
 * An import builds each shell twice, a trial and the kept one, and reuses
 * an edge's solved chart in the second build. When the kept build leaves
 * a face out, the chart lands on an edge with no face on one side: the
 * other side's trim is still fitted, the missing side is passed over.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import '../kernel';
import { loadKernel } from '../kernelLoad';
import { Model } from '../Model';
import { draw } from '../kernelApi';
import { Vector3 } from '../math/linear';
import { applyChart } from './ToleranceTighten';
import { meshOf } from './ModelTable';
import type { PatchIntersectionCurve } from './EdgeCurve';

beforeAll(async () => { await loadKernel(); });

describe('a solved chart reused on an edge that lost a face', () => {
    it('is applied to the edge, and the side with no face is passed over', async () => {
        const m = new Model();
        await draw.rectangle(m, { origin: [0, 0, 0], xAxis: [1, 0, 0], normal: [0, 0, 1], width: 1, depth: 1 });
        const mesh = meshOf(m);
        const h = [...mesh.halfEdges.values()].find((e) => e.face && e.twin && !e.twin.face);
        if (!h) throw new Error('no outline edge');
        const [p, q] = [h.vertex.position, h.twin!.vertex.position];
        const chart = { type: 'patch-intersection', surfaces: [], nodes: [], points: [p.clone(), new Vector3().lerpVectors(p, q, 0.5), q.clone()] } as unknown as PatchIntersectionCurve;
        expect(() => applyChart(mesh, h.twin!, chart, 1e-9)).not.toThrow();
        expect(h.curve).toBe(chart);
        expect(h.twin!.curve).toBe(chart);
    });
});
