/**
 * ADR-135 T5: a fold of a sheet given its material tests the plates for
 * contact, not the zero-thickness faces.
 */
import { describe, expect, it } from 'vitest';
import { drawPattern, halvedSquare, singleVertex } from './FoldSheet.testutil';
import { kernelQuery } from '../half-edge/KernelQuery';
import { planFold, type FoldPlan } from './planFold';
import type { SheetMaterial } from './SheetPlate';

/** Ends 1.5 and 2 long either side of a 2-wide middle: the long end folds down over the short one. */
function unequalStrip() {
    return drawPattern(
        [[-2.5, -1], [-1, -1], [1, -1], [3, -1], [3, 1], [1, 1], [-1, 1], [-2.5, 1]],
        [0, 1, 2, 3, 4, 5, 6, 7],
        [[1, 6], [2, 5]],
    );
}

/** Move the pattern's vertices to where `plan` folded them. */
function commit(fixture: ReturnType<typeof unequalStrip>, plan: FoldPlan) {
    if (!plan.ok) throw new Error(plan.message);
    const p = plan.solver.positions();
    plan.sheet.vertexIds.forEach((id, i) => fixture.mesh.vertices.get(id)!.position.set(p[3 * i], p[3 * i + 1], p[3 * i + 2]));
    return kernelQuery(fixture.mesh)!;
}

describe('planFold with a material (ADR-135 T5)', () => {
    const material: SheetMaterial = { thickness: 0.05, side: 'front', joint: 'hinge' };

    it('lays the long end flat over the short one as faces, but its plate is stopped short', () => {
        const fixture = unequalStrip();
        const { q, sheet } = fixture;
        const [short, long] = [...sheet.creases].sort((a, b) => sheet.positions[3 * a.start] - sheet.positions[3 * b.start]);
        // Valleys: the short end first, flat onto the middle.
        const first = planFold(q, { faceIds: q.faceIds(), angles: [{ edgeId: short.edgeId, degrees: -180 }] });
        expect(first.ok && first.outcome).toBe('reached');
        const folded = commit(fixture, first);
        const request = { faceIds: folded.faceIds(), angles: [{ edgeId: long.edgeId, degrees: -180 }] };
        const thin = planFold(folded, request);
        expect(thin.ok && thin.outcome).toBe('reached');
        const thick = planFold(folded, { ...request, material });
        expect(thick.ok && thick.outcome).toBe('contact');
        // Passing through is still the person's to ask for.
        const through = planFold(folded, { ...request, material, contact: 'pass' });
        expect(through.ok && through.outcome).toBe('reached');
    });

    it('folds a single crease the same with or without a material', () => {
        const { q, sheet } = halvedSquare();
        const angles = [{ edgeId: sheet.creases[0].edgeId, degrees: -90 }];
        const plan = planFold(q, { faceIds: q.faceIds(), angles, material: { thickness: 0.05, side: 'middle', radius: 0.1 } });
        expect(plan.ok && plan.outcome).toBe('reached');
    });

    it('refuses with the plate\'s reason when the material cannot be plated', () => {
        const { q, sheet } = singleVertex();
        const plan = planFold(q, { faceIds: q.faceIds(), angles: [{ edgeId: sheet.creases[0].edgeId, degrees: -30 }], material: { thickness: 0.05, side: 'middle' } });
        expect(plan.ok).toBe(false);
        if (!plan.ok) {
            expect(plan.code).toBe('plate');
            expect(plan.message).toMatch(/relief/);
        }
    });
});
