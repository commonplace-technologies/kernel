import { describe, it, expect } from 'vitest';
import { Vector3 } from './linear';
import type { BezierCurve } from '../half-edge/EdgeCurve';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { isLangRoschelDevelopable, makeConicPartner, makeCylindricalPartner } from './BezierMath';
import { brushResidual, ladderRatios, residualRampPosition, rulingResidual } from './DevelopabilityResidual';

const cubic = (...p: [number, number, number][]): BezierCurve => ({
    type: 'bezier-cubic',
    controls: p.map(([x, y, z]) => new Vector3(x, y, z)) as unknown as BezierCurve['controls'],
});

const railA = cubic([-2, 0, 0], [-1, 1, 0.5], [1, 1, -0.5], [2, 0, 0]);

describe('DevelopabilityResidual (ADR-032 §7.2)', () => {
    it('is zero along every ruling of a cylindrical pair, and the ladder agrees', () => {
        const railB = makeCylindricalPartner(railA, new Vector3(0, 0.3, 1.5));
        const r = brushResidual(railA, railB, 16);
        expect(r.rulings).toHaveLength(17);
        for (const g of r.rulings) expect(g.residual).toBeLessThan(1e-9);
        expect(r.developable).toBe(true);
    });

    it('is zero along every ruling of a conic pair', () => {
        const railB = makeConicPartner(railA, new Vector3(0, -4, 3), 0.5);
        for (let i = 0; i <= 16; i++) expect(rulingResidual(railA, railB, i / 16)).toBeLessThan(1e-9);
        expect(brushResidual(railA, railB, 16).developable).toBe(true);
    });

    it('rises off zero on a twisted pair, and the pair is not developable', () => {
        const railB = cubic([-2, 0.5, 0], [-1, 1.5, 0.3], [1, 1.5, -0.3], [2, 0.5, 0]);
        const flat = cubic([-2, 0, 0], [-1, 1, 0], [1, 1, 0], [2, 0, 0]);
        const r = brushResidual(flat, railB, 16);
        expect(Math.max(...r.rulings.map((g) => g.residual))).toBeGreaterThan(1e-3);
        expect(r.developable).toBe(false);
    });

    it('gives the verdict the commit reaches, on seeded random pairs', () => {
        let seed = 7;
        const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 - 0.5; };
        for (let k = 0; k < 40; k++) {
            const a = cubic([-2, 0, 0], [-1, 1, rnd()], [1, 1, rnd()], [2, 0, 0]);
            // Half the pairs developable by construction, half perturbed.
            const b = k % 2 === 0
                ? makeCylindricalPartner(a, new Vector3(rnd(), 1 + rnd(), rnd()))
                : cubic([-2, 1, rnd()], [-1, 2, rnd()], [1, 2, rnd()], [2, 1, rnd()]);
            const mesh = new HalfEdgeMesh();
            const ea = mesh.makeBezierEdge(mesh.addVertex(a.controls[0].clone()), mesh.addVertex(a.controls[3].clone()), a);
            const eb = mesh.makeBezierEdge(mesh.addVertex(b.controls[0].clone()), mesh.addVertex(b.controls[3].clone()), b);
            const commit = isLangRoschelDevelopable(ea, eb.twin!);
            expect(brushResidual(a, b, 8).developable).toBe(commit.ok);
        }
    });

    it('returns null ladder ratios on a degenerate control ruling', () => {
        const b = cubic([-2, 0, 0], [-1, 2, 0], [1, 2, 0], [2, 1, 0]);
        expect(ladderRatios(railA, b)).toBeNull();
        expect(brushResidual(railA, b, 4).developable).toBe(false);
    });

    it('maps the residual onto the ramp: 0 within tolerance, 1 at the top, monotone between', () => {
        expect(residualRampPosition(0)).toBe(0);
        expect(residualRampPosition(1e-7)).toBe(0);
        expect(residualRampPosition(0.1)).toBe(1);
        expect(residualRampPosition(0.5)).toBe(1);
        expect(residualRampPosition(1e-4)).toBeGreaterThan(0);
        expect(residualRampPosition(1e-2)).toBeGreaterThan(residualRampPosition(1e-4));
    });
});
