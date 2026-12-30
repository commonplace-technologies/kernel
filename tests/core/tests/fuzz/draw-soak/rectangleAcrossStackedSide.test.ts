/**
 * A drawing of sheets stacked in one plane, drawn through the public calls
 * with the postcondition gate on (release trial drawing 14978, the 0.2.1
 * trial run's `arbDrawing` seed 2026). The small rectangle crosses a
 * triangle's side where lines of other sheets in the plane run along that
 * side; `makeFaceEdge` once refused the split there (the run of the
 * rectangle's lines meets the side at a point the side has no corner),
 * and the last triangle then left an inner loop outside its face. Every
 * step is drawn, and the drawing has 23 faces, as in 0.2.0.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { loadKernel } from '../../../../../packages/kernel/src/core/kernelLoad';
import { loadCurveIntersectionSolver } from '../../../../../packages/kernel/src/core/math/CurveIntersection';
import { HalfEdgeMesh } from '../../../../../packages/kernel/src/core/half-edge/HalfEdgeMesh';
import { meshVerbContext } from '../../../../../packages/kernel/src/core/commands/MeshHistory';
import { setMeshPostconditionGate } from '../../../../../packages/kernel/src/core/commands/MeshPostconditionGate';
import { drawPolyline } from '../../../../../packages/kernel/src/core/verbs/lineVerb';
import { drawArc } from '../../../../../packages/kernel/src/core/verbs/arcVerb';
import { activeMesh } from '../../../../../packages/kernel/src/core/verbs/VerbCore';
import type { Drawing } from './arbDrawing';

const STEPS: Drawing['steps'] = [
    { op: 'lines', points: [[2, 0, 2], [7, 0, 2], [7, 4, 2], [2, 4, 2], [2, 0, 2]] },
    { op: 'lines', points: [[2, 0, 2], [6, 0, 2], [2, 1, 2], [2, 0, 2]] },
    { op: 'lines', points: [[2, 0, 2], [2, 3, 2]] },
    { op: 'arc', start: [2, 3, 2], through: [1.25, 1.5, 1.625], end: [2, 0, 2] },
    { op: 'lines', points: [[1, 0, 2], [5, 0, 2], [5, 0, 3], [1, 0, 3], [1, 0, 2]] },
    { op: 'lines', points: [[2, 1, 0], [4, 1, 0], [2, 4, 3], [2, 1, 0]] },
    { op: 'arc', start: [2, 0, 2], through: [4, 2, 4], end: [6, 4, 2] },
    { op: 'arc', start: [6, 4, 2], through: [4, 2, 0], end: [2, 0, 2] },
    { op: 'lines', points: [[1, 0, 2], [3, 0, 2], [3, 1, 2], [1, 1, 2], [1, 0, 2]] },
    { op: 'lines', points: [[1.5, 0.25, 2], [2.5, 0.25, 2], [2.5, 0.75, 2], [1.5, 0.75, 2], [1.5, 0.25, 2]] },
    { op: 'lines', points: [[1, 0, 2], [1.5, 0.25, 2]] },
    { op: 'lines', points: [[2, 0, 2], [5, 0, 2], [3, 2, 2], [2, 0, 2]] },
];

describe('a rectangle across a side that stacked sheets run along', () => {
    beforeAll(async () => {
        setMeshPostconditionGate(true);
        await loadKernel();
        await loadCurveIntersectionSolver();
    }, 60_000);

    it('draws every step', async () => {
        const ctx = meshVerbContext(new HalfEdgeMesh());
        const results: string[] = [];
        for (const [i, s] of STEPS.entries()) {
            let r;
            if (s.op === 'lines') {
                const p = s.points;
                const closed = p.length > 3 && p[0].join() === p[p.length - 1].join();
                r = await drawPolyline(ctx, { points: closed ? p.slice(0, -1) : p, closed });
            } else {
                r = await drawArc(ctx, { start: s.start, through: s.through, end: s.end });
            }
            results.push(r.ok ? `${i} ok` : `${i} ${r.error.code}`);
        }
        expect(results).toEqual(STEPS.map((_, i) => `${i} ok`));
        expect(activeMesh(ctx).faces.size).toBe(23);
    });
});
