/**
 * ADR-309 D3 (decided 2026-12-17): where the sew finds two vertices the
 * imprint made one point standing apart past their band, the Boolean
 * refuses with `coincidence-contradicts` in every frame, and the BSP
 * engine, whose answer there turns with the frame, is not asked.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { exactPolicyRefusal } from './ExactBooleanPolicy';
import { seamContradiction, seamEndBand } from './ExactBooleanSeams';

function corner(): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    addCuboidShell(m, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
    return m;
}

describe('coincidence-contradicts', () => {
    it('is a verdict on the result: the BSP engine is not asked', () => {
        const r = exactPolicyRefusal('sew:coincidence-contradicts');
        expect(r).not.toBeNull();
        expect(r!.reason).toBe('coincidence-contradicts');
        expect(r!.detail.length).toBeGreaterThan(20);
    });

    it('sums the imprint band with both ends\' own bands', () => {
        const [u, v] = [...corner().vertices.values()];
        expect(seamEndBand(1e-6, u, v)).toBe(1e-6);
        v.tol = 3e-6;
        expect(seamEndBand(1e-6, u, v)).toBeCloseTo(4e-6, 18);
        u.tol = 2e-6;
        expect(seamEndBand(1e-6, u, v)).toBeCloseTo(6e-6, 18);
    });

    it('names the seam and both vertices', () => {
        const [u, v] = [...corner().vertices.values()];
        const [r, message] = seamContradiction('h7', u, v, 2e-5);
        expect(r).toEqual({ stage: 'sew', reason: 'coincidence-contradicts' });
        expect(message).toContain('h7');
        expect(message).toContain(u.id);
        expect(message).toContain(v.id);
    });
});
