/**
 * A fold sequence: read from the states a sheet was
 * folded through, each step placed from its crease angles alone, and a
 * whole state reached by driving one crease at a time.
 */
import { describe, expect, it } from 'vitest';
import { kernelQuery } from '../half-edge/KernelQuery';
import { miuraSheet } from './FoldSheet.testutil';
import { threeFolds } from './FoldSequence.testutil';
import { MOUNTAIN_SIGN, readFoldSheet } from './FoldSheet';
import { driveToState, foldHistory, placeStep } from './FoldSequence';
import { RigidFoldSolver } from './RigidFoldSolver';
import { FOLD_STEP_ANGLE } from '../math/tolerances/folding';

describe('a fold sequence', () => {
    it('reads a sheet folded three times as three steps, each where the model was', () => {
        const { states } = threeFolds();
        const faceIds = states[0].faceIds();
        const h = foldHistory(states, faceIds);
        expect(h.ok).toBe(true);
        if (!h.ok) return;
        expect(h.steps).toHaveLength(3);
        // Placed from its angles alone, each step puts every vertex where
        // the model had it.
        const ground = h.sheet.panelIds.indexOf(faceIds[0]);
        [1, 2, 4].forEach((s, k) => {
            const p = placeStep(h.sheet, ground, h.steps[k])!;
            expect(p).not.toBeNull();
            h.sheet.vertexIds.forEach((id, i) => {
                const at = states[s].position(id)!;
                for (let a = 0; a < 3; a++) expect(Math.abs(p[i * 3 + a] - at[a])).toBeLessThan(1e-9);
            });
        });
    });

    it('refuses a history whose creases changed, and places no state the sheet cannot take', () => {
        const { states } = threeFolds();
        const { mesh: other } = miuraSheet(3, 3);
        const h = foldHistory([states[0], kernelQuery(other)!], states[0].faceIds());
        expect(h.ok).toBe(false);
        const read = readFoldSheet(states[0], states[0].faceIds());
        if (!read.ok) throw new Error(read.reason);
        const bad = new Float64Array(read.sheet.creases.length);
        bad[0] = 1;
        expect(placeStep(read.sheet, 0, { angles: bad })).toBeNull();
    });

    it('drives a flat sheet to a whole state, every crease to its angle', () => {
        const { states } = threeFolds();
        const h = foldHistory(states, states[0].faceIds());
        if (!h.ok) throw new Error(h.reason);
        const last = h.steps[2].angles;
        const solver = new RigidFoldSolver(h.sheet, { ground: 0 });
        const targets = new Map([...last].map((a, c) => [c, a] as [number, number]));
        expect(driveToState(solver, targets).outcome).toBe('reached');
        last.forEach((a, c) => expect(Math.abs(solver.angle(c) - a)).toBeLessThanOrEqual(FOLD_STEP_ANGLE));
        // The other branch from flat is not taken: every crease folds the way its mark asks.
        h.sheet.creases.forEach((c, i) => expect(Math.sign(solver.angle(i))).toBe(c.mark!.kind === 'mountain' ? MOUNTAIN_SIGN : -MOUNTAIN_SIGN));
    });
});
