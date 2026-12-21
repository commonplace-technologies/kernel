/**
 * A Boolean welds no coarser than an operand's own weld where that operand
 * holds an edge the joint weld would not resolve (`finestOperandWeld`,
 * `BooleanScale.ts`). Verb soak seed 3, 2026-11-28: Offset Wall
 * 2e-6 thick on a box face, built at that box's weld (1.4e-6), then Bake
 * Union with a turned box whose joint box welds at 4.3e-6. The wall's two
 * faces cross the turned box's wall 2.3e-6 apart; at the joint weld that
 * wall took one seam for the two (`imprint:unpartnered`), and the BSP
 * fallback came out open (`numerical-failure`).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addPolygonPrismShell } from '../half-edge/CuboidBuilder';
import { computeMassProperties } from '../half-edge/MassProperties';
import { validateMesh } from '../half-edge/MeshValidator';
import { loadKernel } from '../kernelLoad';
import { toleranceContext } from '../ToleranceContext';
import { meshUnion } from './MeshBoolean';
import { withOperandWeld } from './BooleanScale';

beforeAll(async () => {
    await loadKernel();
}, 120_000);

/** The soak's turned box: 2.5 × 0.5 in plan, turned 30° about z, 3 tall. */
function turnedBox(): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    const c = Math.cos(Math.PI / 6), s = Math.sin(Math.PI / 6);
    const o = new Vector3(1e-6, 1.5000007, 2.0000003);
    const u = new Vector3(c, s, 0), w = new Vector3(-s, c, 0);
    const corners = [
        o.clone(),
        o.clone().addScaledVector(u, 2.5),
        o.clone().addScaledVector(u, 2.5).addScaledVector(w, 0.5),
        o.clone().addScaledVector(w, 0.5),
    ];
    addPolygonPrismShell(m, corners, 3);
    return m;
}

/** A 1 × 1 wall `thickness` thick, standing across the turned box's long side. */
function wall(thickness: number): HalfEdgeMesh {
    // Raised from its 1 × 1 face, as Offset Wall raises it: a face 2e-6 across is under the unset weld.
    const m = new HalfEdgeMesh();
    const corners = [[2.5007, 2.0003], [3.5007, 2.0003], [3.5007, 3.0003], [2.5007, 3.0003]].map(([y, z]) => new Vector3(1.501, y, z));
    addPolygonPrismShell(m, corners, thickness);
    return m;
}

describe('a wall thinner than the joint weld keeps its own thickness', () => {
    it('the weld is a quarter of the wall\'s thickness, and the joint weld without the wall', () => {
        const a = turnedBox();
        const joint = withOperandWeld([a, wall(0.5)], () => toleranceContext.linear);
        const thin = withOperandWeld([a, wall(2e-6)], () => toleranceContext.linear);
        expect(joint).toBeGreaterThan(4e-6);
        expect(thin).toBeCloseTo(2e-6 / 4, 12);
        expect(toleranceContext.linearSet).toBe(false);
    });

    // The part of the wall outside the box: from the box's side (y = 2.94395 at x = 1.501) to the wall's end.
    const side = 1.5000007 + Math.tan(Math.PI / 6) * (1.501 - 1e-6) + 0.5 / Math.cos(Math.PI / 6);
    const outside = (3.5007 - side) * 1 * 2e-6;

    function unitesExactly(): void {
        const a = turnedBox(), b = wall(2e-6);
        const va = computeMassProperties(a).volume ?? NaN;
        for (const [x, y] of [[a, b], [b, a]]) {
            const r = meshUnion(x, y, { exactFirst: true });
            if (!r.ok) throw new Error(`${r.reason}: ${r.detail}`);
            expect(r.engine?.used).toBe('exact');
            expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
            const v = computeMassProperties(r.mesh).volume ?? NaN;
            expect(Math.abs(v - va - outside)).toBeLessThan(1e-3 * outside);
        }
    }

    it('a 2e-6 wall through a turned box\'s side unites exactly, in either order', () => {
        unitesExactly();
    });

    // A weld set by hand is kept. From 1e-6 up to half the 2.3e-6 cuts across the wall's ends, each end face
    // (2e-6 across) is narrower than two bands: a cut across it was read as lying along its long sides, and dropped
    // on the wall but not on the box (`ImprintAlongBoundary`, `Imprint.alongLoops`). Over half the cut, the cut is
    // a point on both, and the weld `withOperandWeld` sets stays under that.
    for (const weld of [1e-6, 1.05e-6, 1.1e-6, 1.15e-6]) {
        it(`unites exactly at a set weld of ${weld}, a face under two bands across`, () => {
            toleranceContext.update({ linearTolerance: weld });
            try {
                unitesExactly();
            } finally {
                toleranceContext.resetLinear();
            }
        });
    }
});
