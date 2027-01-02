/**
 * A flexible fold of a sheet given its material (`allowedStrain` with
 * `material`): contact tests the plates, not the zero-thickness faces, as
 * a rigid fold's does, and slipping keeps the plates apart.
 */
import { describe, expect, it } from 'vitest';
import { drawPattern, singleVertex } from './FoldSheet.testutil';
import { kernelQuery } from '../half-edge/KernelQuery';
import { planFlexFold, planFold, type FoldPlan } from './planFold';
import { plateBodies } from './PlateContact';
import { PanelContact } from './PanelContact';
import type { SheetMaterial } from './SheetPlate';
import type { FlexFoldSolver } from './FlexFoldSolver';
import { RigidFoldSolver } from './RigidFoldSolver';
import { SlipContact } from './SlipContact';
import { plateExtent } from './SheetPlate';

/** Ends 1.5 and 2 long either side of a 2-wide middle: the long end folds down over the short one. */
function unequalStrip() {
    return drawPattern(
        [[-2.5, -1], [-1, -1], [1, -1], [3, -1], [3, 1], [1, 1], [-1, 1], [-2.5, 1]],
        [0, 1, 2, 3, 4, 5, 6, 7],
        [[1, 6], [2, 5]],
    );
}

/** Move the pattern's vertices to where `plan` folded them. */
function commit(fixture: ReturnType<typeof unequalStrip>, plan: FoldPlan | FoldPlan<FlexFoldSolver>) {
    if (!plan.ok) throw new Error(plan.message);
    const p = plan.solver.positions();
    plan.sheet.vertexIds.forEach((id, i) => fixture.mesh.vertices.get(id)!.position.set(p[3 * i], p[3 * i + 1], p[3 * i + 2]));
    return kernelQuery(fixture.mesh)!;
}

describe('a flexible fold with a material', () => {
    // A plate behind its faces (front) stacks folding forward, one in front (back) folding backward.
    for (const [side, sign] of [['front', -1], ['back', 1]] as const) {
        it(`stops the long end's plate on the short one's, with stop and with slip (${side})`, () => {
            const material: SheetMaterial = { thickness: 0.05, side, joint: 'hinge', maxFold: 179 };
            const fixture = unequalStrip();
            const { q, sheet } = fixture;
            const [short, long] = [...sheet.creases].sort((a, b) => sheet.positions[3 * a.start] - sheet.positions[3 * b.start]);
            const first = planFold(q, { faceIds: q.faceIds(), angles: [{ edgeId: short.edgeId, degrees: sign * 180 }], material });
            expect(first.ok && first.outcome).toBe('reached');
            const folded = commit(fixture, first);
            const request = { faceIds: folded.faceIds(), angles: [{ edgeId: long.edgeId, degrees: sign * 180 }], allowedStrain: 0.03 };
            const thin = planFlexFold(folded, request);
            expect(thin.ok && thin.outcome).toBe('reached');
            const depth = (plan: FoldPlan<FlexFoldSolver>) => (plan.ok ? (sign * plan.solver.angle(plan.sheet.creaseByEdge.get(folded.edgeIdOf(long.edgeId)!)!) * 180) / Math.PI : NaN);
            const plates = plateBodies(sheet, material);
            if (!('count' in plates)) throw new Error(plates.message);
            const reached: number[] = [];
            for (const contact of ['stop', 'slip'] as const) {
                const thick = planFlexFold(folded, { ...request, material, contact });
                expect(thick.ok && thick.outcome).toBe('contact');
                if (!thick.ok) continue;
                reached.push(depth(thick));
                // Short of flat, and no plate through another where it stopped.
                const check = new PanelContact(thick.sheet, undefined, plates);
                check.begin(thick.sheet.positions);
                expect(check.throughAt(thick.solver.positions())).toBe(false);
            }
            // The short end lies folded flat on the middle, its plate on the
            // outside (face on face, plates can lie nowhere else), so the long
            // end comes down on the short end's free tip, whole, half a unit
            // from the long end's crease: it stops a thickness over it, at
            // 180° − atan(t / 0.5), with stop and slip alike (slip keeps its
            // clearance, a hair more).
            const meets = 180 - (Math.atan2(material.thickness, 0.5) * 180) / Math.PI;
            expect(Math.abs(reached[0] - meets)).toBeLessThan(0.01);
            expect(Math.abs(reached[1] - meets)).toBeLessThan(0.01);
            expect(reached[1]).toBeLessThanOrEqual(reached[0]);
        });
    }

    it("refuses with the plate's reason when the material cannot be plated", () => {
        const { q, sheet } = singleVertex();
        const plan = planFlexFold(q, { faceIds: q.faceIds(), angles: [{ edgeId: sheet.creases[0].edgeId, degrees: -30 }], allowedStrain: 0.03, material: { thickness: 0.05, side: 'middle' } });
        expect(plan.ok).toBe(false);
        if (!plan.ok) expect(plan.code).toBe('plate');
    });
});

describe('slipping plates', () => {
    const t = 0.05;
    /** The strip with its short end folded flat onto the middle (`sign` −1 in front, +1 behind) and its long end at `long` degrees the same way, posed rigidly. */
    function posed(long: number, sign: number) {
        const { sheet } = unequalStrip();
        const at = (x: number) => sheet.creases.findIndex((c) => Math.abs(sheet.positions[3 * c.start] - x) < 1e-9);
        const angles = new Float64Array(sheet.creases.length);
        angles[at(-1)] = sign * Math.PI;
        angles[at(1)] = (sign * long * Math.PI) / 180;
        const solver = new RigidFoldSolver(sheet, { ground: sheet.panelVertices.findIndex((loop) => loop.every((v) => Math.abs(sheet.positions[v * 3]) <= 1))! });
        solver.pose(angles);
        return { sheet, x: solver.positions() };
    }

    // Each folded so its plates stack without overlap: a plate behind its faces (front) folds forward, one in front (back) backward.
    for (const [side, sign] of [['front', -1], ['middle', -1], ['back', 1]] as const) {
        it(`keeps the long end a plate's thickness off the short one (${side})`, () => {
            const { sheet, x: x0 } = posed(170, sign);
            const { x: x1 } = posed(180, sign);
            const thin = new SlipContact(sheet);
            const thick = new SlipContact(sheet, plateExtent(side, t));
            expect(thin.find(x0, x1)).toBeGreaterThan(0);
            expect(thick.find(x0, x1)).toBe(thin.count);
            // Laid flat on the short end, the long end's corners miss by the gap: the thin sheet's, and a thickness more
            // (a corner in a wedge, where plates join, by the thin sheet's alone).
            const g = new Float64Array(12);
            const misses = (c: SlipContact) => {
                c.release();
                const out: number[] = [];
                for (let i = 0; i < c.count; i++) { const r = c.row(i, x1, g); if (r) out.push(r.miss * sheet.scale); }
                return out;
            };
            const thinMiss = misses(thin), thickMiss = misses(thick);
            expect(thickMiss.length).toBe(thinMiss.length);
            const more = thickMiss.map((m, i) => m - thinMiss[i]);
            expect(more.filter((d) => Math.abs(d + t) < 1e-9).length).toBeGreaterThan(more.length / 2);
            expect(more.every((d) => Math.abs(d + t) < 1e-9 || Math.abs(d) < 1e-12)).toBe(true);
        });
    }
});
