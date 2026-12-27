import { describe, expect, it } from 'vitest';
import { pointOnBezier } from '../math/BezierMath';
import { decomposeRailPair } from '../math/DevelopableChain';
import { chainFixtures } from '../math/DevelopableChain.testutil';
import { ladderRatios } from '../math/DevelopabilityResidual';
import { LANG_ROSCHEL_TOLERANCE } from '../math/BezierMath';
import { fitRailPairChain } from './RailPairChainFit';
import { Vector3 } from '../math/linear';
import type { BezierCurve } from '../half-edge/EdgeCurve';

const curvedCone = chainFixtures.curvedCone;

describe('fitting a developable chain to a rail pair with a curved torsal path (ADR-031 §6)', () => {
    it('the curved-correspondence cone has no exact chain and is not developable as a whole', () => {
        const { railA, railB } = curvedCone();
        const exact = decomposeRailPair(railA, railB);
        expect(exact.ok).toBe(false);
        expect(Math.max(...(ladderRatios(railA, railB) ?? [0]))).toBeGreaterThan(LANG_ROSCHEL_TOLERANCE);
    });

    it('fits cone pieces within a millimeter-scale bound, rail A kept exactly', () => {
        const { railA, railB } = curvedCone();
        const fit = fitRailPairChain(railA, railB, 1e-3);
        expect(fit.ok).toBe(true);
        if (!fit.ok) return;
        expect(fit.deviation).toBeLessThanOrEqual(1e-3);
        const strips = fit.chain.pieces.filter((p) => p.type === 'strip');
        expect(strips.length).toBe(fit.pieces);
        for (const s of strips) expect(['cone', 'cylinder', 'plane']).toContain(s.pieceClass);
        // Rail A is the chain's near rail, piece for piece.
        for (const t of [0, 0.25, 0.5, 0.75, 1]) {
            const k = Math.min(strips.length - 1, Math.floor(t * strips.length));
            const local = t * strips.length - k;
            expect(pointOnBezier(strips[k].railA, local).distanceTo(pointOnBezier(railA, t))).toBeLessThan(1e-9);
        }
        // Each strip is exactly developable (the Lang–Röschel ladder).
        for (const s of strips) expect(Math.max(...(ladderRatios(s.railA, s.railB) ?? [Infinity]))).toBeLessThanOrEqual(LANG_ROSCHEL_TOLERANCE);
    });

    it('a tighter bound takes more pieces', () => {
        const { railA, railB } = curvedCone();
        const loose = fitRailPairChain(railA, railB, 1e-2);
        const tight = fitRailPairChain(railA, railB, 1e-4);
        expect(loose.ok && tight.ok).toBe(true);
        if (loose.ok && tight.ok) expect(tight.pieces).toBeGreaterThan(loose.pieces);
    });

    it('the twisted arch has no torsal path: the nearest chain misses rail B by the twist, and says by how much', () => {
        const { railA, railB } = chainFixtures.twisted();
        const fit = fitRailPairChain(railA, railB, 1e-2);
        expect(fit.ok).toBe(false);
        if (fit.ok) return;
        expect(fit.reason).toBe('bound');
        expect(fit.deviation).toBeGreaterThan(5e-2);
        expect(fit.deviation).toBeLessThan(0.15);
    });
});

describe('fitting a developable chain to a twisted rail pair (no torsal path)', () => {
    /** The arch with rail B's inner controls lifted by `+z` and `−z`. */
    const arch = (z: number) => {
        const { railA, railB } = chainFixtures.twisted();
        const [b0, b1, b2, b3] = railB.controls;
        return { railA, railB: { ...railB, controls: [b0, b1.clone().setZ(z), b2.clone().setZ(-z), b3] as typeof railB.controls } };
    };

    it('the miss scales with the twist, and a small twist lands within a millimeter-scale bound', () => {
        const misses: number[] = [];
        for (const z of [0.1, 0.01, 0.001]) {
            const { railA, railB } = arch(z);
            expect(decomposeRailPair(railA, railB).ok).toBe(false);
            const fit = fitRailPairChain(railA, railB, 0);
            expect(fit.ok).toBe(false);
            if (!fit.ok) misses.push(fit.deviation ?? Infinity);
        }
        // Linear in the twist: each tenth of the twist is about a tenth of the miss.
        expect(misses[1] / misses[0]).toBeGreaterThan(0.05);
        expect(misses[1] / misses[0]).toBeLessThan(0.2);
        expect(misses[2] / misses[1]).toBeGreaterThan(0.05);
        expect(misses[2] / misses[1]).toBeLessThan(0.2);

        const { railA, railB } = arch(0.001);
        const fit = fitRailPairChain(railA, railB, 1e-3);
        expect(fit.ok).toBe(true);
        if (!fit.ok) return;
        expect(fit.twisted).toBe(true);
        expect(fit.deviation).toBeLessThanOrEqual(1e-3);
        const strips = fit.chain.pieces.filter((p) => p.type === 'strip');
        // Rail A kept exactly, every strip exactly developable.
        expect(strips[0].railA.controls[0].distanceTo(railA.controls[0])).toBeLessThan(1e-12);
        expect(strips[strips.length - 1].railA.controls[3].distanceTo(railA.controls[3])).toBeLessThan(1e-9);
        for (const s of strips) expect(Math.max(...(ladderRatios(s.railA, s.railB) ?? [Infinity]))).toBeLessThanOrEqual(LANG_ROSCHEL_TOLERANCE);
    });

    it('on a space-curve rail the fit turns the chain off its start: cones within 10 mm of a 3 m pair twisted by 0.1', () => {
        const v = (x: number, y: number, z: number) => new Vector3(x, y, z);
        const cubic = (p: Vector3[]): BezierCurve => ({ type: 'bezier-cubic', controls: [p[0], p[1], p[2], p[3]] });
        const railA = cubic([v(0, 0, 0), v(1, 1, 0), v(2, 1, 0.5), v(3, 0, 1)]);
        const railB = cubic([v(0, 0, 1), v(1, 1.1, 1), v(2, 0.9, 1.5), v(3, 0, 2)]);
        expect(decomposeRailPair(railA, railB).ok).toBe(false);
        const fit = fitRailPairChain(railA, railB, 0.01);
        expect(fit.ok).toBe(true);
        if (!fit.ok) return;
        expect(fit.twisted).toBe(true);
        // The straight correspondence alone misses by 34 mm; the fitted one by under 8.
        expect(fit.deviation).toBeLessThan(0.008);
        for (const p of fit.chain.pieces) if (p.type === 'strip') expect(p.pieceClass).toBe('cone');
    });

    it('a twist bound loose enough for the arch takes it as paper', () => {
        const { railA, railB } = chainFixtures.twisted();
        const fit = fitRailPairChain(railA, railB, 0.15);
        expect(fit.ok).toBe(true);
        if (fit.ok) expect(fit.twisted).toBe(true);
    });
});
