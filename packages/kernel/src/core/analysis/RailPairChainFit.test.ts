import { describe, expect, it } from 'vitest';
import { pointOnBezier } from '../math/BezierMath';
import { decomposeRailPair } from '../math/DevelopableChain';
import { chainFixtures } from '../math/DevelopableChain.testutil';
import { ladderRatios } from '../math/DevelopabilityResidual';
import { LANG_ROSCHEL_TOLERANCE } from '../math/BezierMath';
import { fitRailPairChain } from './RailPairChainFit';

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

    it('the twisted arch has no torsal path: nothing to fit', () => {
        const { railA, railB } = chainFixtures.twisted();
        const fit = fitRailPairChain(railA, railB, 1e-2);
        expect(fit.ok).toBe(false);
    });
});
