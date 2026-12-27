// Regression for docs/limitations/live/a-rail-pair-with-no-developable-chain-makes-one-ruled-face.md
import { describe, it, expect } from 'vitest';
import { decomposeRailPair } from '../../math/DevelopableChain';
import { chainFixtures } from '../../math/DevelopableChain.testutil';
import { ladderRatios } from '../../math/DevelopabilityResidual';
import { fitRailPairChain } from '../../analysis/RailPairChainFit';

describe('regression: a rail pair with no developable chain makes one ruled face (ADR-031 §6)', () => {
    it('today: the twisted arch has no chain, and the refusal names why', () => {
        const { railA, railB } = chainFixtures.twisted();
        const r = decomposeRailPair(railA, railB);
        expect(r.ok).toBe(false);
        if (r.ok) return;
        expect(r.reason).toBe('no-chain');
        // Not developable as a whole either: the Lang–Röschel ladder fails.
        expect(Math.max(...(ladderRatios(railA, railB) ?? [0]))).toBeGreaterThan(1e-3);
    });

    it('a chain is found where one exists (the mitigation holds on its neighbors)', () => {
        const { railA, railB } = chainFixtures.cylinderThenCone();
        const r = decomposeRailPair(railA, railB);
        expect(r.ok).toBe(true);
        if (r.ok) expect(r.pieces.map((p) => p.pieceClass)).toEqual(['cylinder', 'cone']);
    });

    it('since 2026-11-28: a curved torsal path is fitted with cone pieces within a tolerance; the twisted arch is not', () => {
        const { railA, railB } = chainFixtures.curvedCone();
        expect(decomposeRailPair(railA, railB).ok).toBe(false);
        const fit = fitRailPairChain(railA, railB, 1e-3);
        expect(fit.ok).toBe(true);
        const twisted = chainFixtures.twisted();
        expect(fitRailPairChain(twisted.railA, twisted.railB, 1e-2).ok).toBe(false);
    });

    it('since 2026-12-27: a slightly twisted pair (no torsal path) is fitted within a tolerance, rail B moved; the arch twists past it', () => {
        const { railA, railB } = chainFixtures.twisted();
        const [b0, b1, b2, b3] = railB.controls;
        const slight = { ...railB, controls: [b0, b1.clone().setZ(0.001), b2.clone().setZ(-0.001), b3] as typeof railB.controls };
        expect(decomposeRailPair(railA, slight).ok).toBe(false);
        const fit = fitRailPairChain(railA, slight, 1e-3);
        expect(fit.ok && fit.twisted).toBe(true);
        const arch = fitRailPairChain(railA, railB, 1e-2);
        expect(arch.ok).toBe(false);
        if (!arch.ok) expect(arch.reason).toBe('bound');
    });
});
