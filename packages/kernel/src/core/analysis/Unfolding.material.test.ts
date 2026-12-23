/**
 * ADR-135 T2b: `unfoldFaces(…, { material })` reads the faces as a plate's
 * mold lines and takes each fold's bend deduction off the flat pattern.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addPolygonPrismShell } from '../half-edge/CuboidBuilder';
import { loadUnfolding, type Point2 } from '../half-edge/KernelQuery';
import { bendDeduction } from '../folding/BendAllowance';
import { unfoldFaces } from './Unfolding';
import { paperModel } from './PaperCraft';

beforeAll(async () => { await loadUnfolding(); });

function box(size: number): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    addPolygonPrismShell(
        mesh,
        [new Vector3(0, 0, 0), new Vector3(size, 0, 0), new Vector3(size, size, 0), new Vector3(0, size, 0)],
        size,
    );
    return mesh;
}

const area = (ring: readonly Point2[]) =>
    Math.abs(ring.reduce((s, p, i) => {
        const q = ring[(i + 1) % ring.length];
        return s + p[0] * q[1] - q[0] * p[1];
    }, 0)) / 2;

describe('unfoldFaces with a material (ADR-135 D4, reading 2)', () => {
    it('a 10 box of 1 mm board unfolds smaller by each fold\'s deduction, and says what it took', () => {
        const mesh = box(10);
        const thin = unfoldFaces(mesh);
        const thick = unfoldFaces(mesh, undefined, { material: { thickness: 1, side: 'front', radius: 0, kFactor: 0.5 } });
        expect(thin.thickness).toBeUndefined();
        const bd = bendDeduction(Math.PI / 2, 0, 1, 0.5, 1);
        expect(thick.thickness).toEqual({ ok: true, deductions: expect.any(Array) });
        if (!thick.thickness || !('deductions' in thick.thickness)) return;
        expect(thick.thickness.deductions).toHaveLength(5);
        for (const d of thick.thickness.deductions) expect(d.deduction).toBeCloseTo(bd, 12);
        const sum = (p: typeof thin) => p.islands.flatMap((i) => i.pieces).reduce((s, q) => s + area(q.loops[0]), 0);
        expect(sum(thick)).toBeLessThan(sum(thin) - 5 * bd * 9);
    });

    it('a zero thickness takes nothing off (the refusals are pinned in ThickPattern.test.ts)', () => {
        const mesh = box(10);
        const none = unfoldFaces(mesh, undefined, { material: { thickness: 0, side: 'front', radius: 0 } });
        expect(none.thickness).toBeUndefined();
        expect(none.islands).toEqual(unfoldFaces(mesh).islands);
    });

    it('a paper model of 1 mm board carries the deductions through to its pattern and pages', () => {
        // Model units are meters at full scale: a 100 mm box of 1 mm board.
        const mesh = box(0.1);
        const model = paperModel(mesh, undefined, { material: { thickness: 0.001, side: 'front', radius: 0 }, scale: 1 });
        expect(model.pattern.thickness && 'deductions' in model.pattern.thickness).toBe(true);
        expect(model.pages.length).toBeGreaterThan(0);
        const thin = paperModel(mesh, undefined, { scale: 1 });
        const sum = (m: typeof model) => m.pattern.islands.flatMap((i) => i.pieces).reduce((s, q) => s + area(q.loops[0]), 0);
        expect(sum(model)).toBeLessThan(sum(thin));
    });
});
