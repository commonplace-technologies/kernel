/**
 * ADR-097 D6 — the hidden-line pass scales linearly at bounded depth
 * complexity. Clock-free, per the repo's perf discipline
 * (`src/core/tests/perfBudget.test.ts`): the gate counts occluder
 * triangle tests, which a quadratic regression (every edge against every
 * triangle) multiplies by 16 for a 4× model where a linear pass
 * multiplies by 4. Wall-clock for the 50k-edge budget model is printed
 * locally only.
 */
import { describe, expect, it } from 'vitest';
import { Matrix4, Vector3 } from '../../math/linear';

import { HalfEdgeMesh } from '../../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../../half-edge/CuboidBuilder';
import { projectionPlaneFrame } from './ProjectionPlaneFrame';
import { projectMeshesToPlane, type ProjectableMeshItem } from './ProjectedEntities';
import type { CutConvention } from './CutConventions';
import { buildVisibilityTester } from './HiddenLine';
import { takeHiddenLineWork } from './HiddenLine';
import { IS_CI } from '../../half-edge/PerfBaseline.testutil';

const HALFSPACE: CutConvention = { kind: 'halfspace' };

/**
 * A façade of `cols × rows` unit boxes two deep (the back row offset half
 * a box so it is partly hidden), seen from the south: each box has a
 * bounded number of boxes in front of it, however big the façade.
 */
function facade(cols: number, rows: number): ProjectableMeshItem[] {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
    const items: ProjectableMeshItem[] = [];
    for (let i = 0; i < cols; i++) {
        for (let j = 0; j < rows; j++) {
            items.push({ mesh, worldMatrix: new Matrix4().makeTranslation(2 * i, 0, 2 * j) });
            items.push({ mesh, worldMatrix: new Matrix4().makeTranslation(2 * i + 0.5, 3, 2 * j + 0.5) });
        }
    }
    return items;
}

function run(items: ProjectableMeshItem[]) {
    const frame = projectionPlaneFrame({ position: [0, -50, 0], lookAt: [0, -10, 0], up: [0, 0, 1] });
    let t0 = performance.now();
    projectMeshesToPlane(items, frame, HALFSPACE);
    const plainMs = performance.now() - t0;
    takeHiddenLineWork();
    t0 = performance.now();
    const es = projectMeshesToPlane(items, frame, HALFSPACE, buildVisibilityTester(items, frame, HALFSPACE, [], []));
    const ms = performance.now() - t0;
    return { es, work: takeHiddenLineWork(), ms, hlrMs: ms - plainMs };
}

describe('hidden-line removal — scaling (ADR-097 D6)', () => {
    it('does linear work at bounded depth complexity', () => {
        const small = run(facade(16, 16));
        const large = run(facade(32, 32));
        const edges = (r: typeof small) => r.es.filter((e) => e.kind === 'edge').length;
        expect(edges(large) / edges(small)).toBeCloseTo(4, 0);
        expect(small.es.some((e) => e.cutClass === 'occluded')).toBe(true);
        // Linear is 4×; quadratic would be 16×.
        expect(large.work / small.work).toBeLessThan(6);
    });

    it('the 50k-edge budget model (timing printed locally, not asserted)', () => {
        // 2 × 64 × 33 boxes × 12 edges ≈ 50.7k edges.
        const r = run(facade(64, 33));
        const edgeCount = 2 * 64 * 33 * 12;
        expect(edgeCount).toBeGreaterThanOrEqual(50_000);
        if (!IS_CI) {
            console.info(`${edgeCount} edges: hidden-line pass ≈ ${r.hlrMs.toFixed(0)} ms (projection with it ${r.ms.toFixed(0)} ms), ${r.work} triangle tests`);
        }
    });
});
