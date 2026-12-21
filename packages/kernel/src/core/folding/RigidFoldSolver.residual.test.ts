/**
 * A vertex whose loop of panels misses closing by
 * half a turn is not closed. The residual read `vee((M − Mᵀ)/2)`, which is
 * `sin θ` times the axis: zero at `θ = π`.
 */
import { describe, expect, it } from 'vitest';
import { RigidFoldSolver } from './RigidFoldSolver';
import { singleVertex } from './FoldSheet.testutil';

describe('RigidFoldSolver residual', () => {
    it('is the missing angle, half a turn included', () => {
        const f = singleVertex([0, 90, 180, 270]);
        const solver = new RigidFoldSolver(f.sheet);
        expect(solver.residualNorm()).toBeLessThan(1e-12);
        for (const angle of [0.1, Math.PI / 2, 3, Math.PI]) {
            solver.delta.fill(0);
            solver.delta[0] = angle;
            expect(solver.residualNorm()).toBeCloseTo(angle, 9);
        }
    });
});
