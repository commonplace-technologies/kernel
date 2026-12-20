/**
 * Sanity tests for the canonical {@link TOLERANCES} table.
 *
 * Three categories:
 *
 *  1. **Type / shape invariants.** Every value is a positive finite
 *     number; the {@link ToleranceKey} type derives correctly from the
 *     table's keys; `TOLERANCES` is frozen (no caller mutation).
 *
 *  2. **Bucket-monotonicity sanity.** Numerical thresholds in adjacent
 *     buckets stand in the expected relative order — e.g. the zero-vector
 *     length cap is tighter than the developability residual; ray-parity
 *     is looser than signed-volume; min-weight is the loosest "divide-by-
 *     zero" floor below everything else.
 *
 *  3. **Ratchet.** No file in the ratchet's scope may hold more tolerance
 *     literals than `eslint-rules/tolerance-literals.json` gives it, and
 *     the list shrinks as they go (plan 041 P0).
 *     ADR-041 commits to the kernel migrating *toward* the table over
 *     time, not away from it.
 *
 * @see packages/kernel/src/core/math/KernelTolerances.ts
 * @see ADR-041
 */

import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { toleranceLiteralsOf } from '../../../../../eslint-rules/tolerance-literals.mjs';
import { TOLERANCES, TOLERANCE_DIMENSIONS } from './KernelTolerances';
import type { ToleranceKey, ToleranceDimension } from './KernelTolerances';

describe('TOLERANCE_DIMENSIONS — ADR-083 D1 dimension classification', () => {
    const VALID: readonly ToleranceDimension[] = ['none', 'length', 'area', 'volume', 'mixed'];

    it('classifies every tolerance bucket (completeness)', () => {
        for (const key of Object.keys(TOLERANCES) as ToleranceKey[]) {
            expect(
                TOLERANCE_DIMENSIONS[key],
                `TOLERANCE_DIMENSIONS is missing "${key}"`,
            ).toBeDefined();
        }
    });

    it('carries no dimension entry without a matching tolerance bucket', () => {
        for (const key of Object.keys(TOLERANCE_DIMENSIONS)) {
            expect(TOLERANCES, `stale dimension key "${key}"`).toHaveProperty(key);
        }
    });

    it('assigns only valid dimension values', () => {
        for (const [key, dim] of Object.entries(TOLERANCE_DIMENSIONS)) {
            expect(VALID, `TOLERANCE_DIMENSIONS.${key} = ${dim}`).toContain(dim);
        }
    });

    it('is frozen', () => {
        expect(Object.isFrozen(TOLERANCE_DIMENSIONS)).toBe(true);
    });
});

describe('TOLERANCES — type / shape invariants', () => {
    it('exposes every value as a positive finite number', () => {
        for (const [key, value] of Object.entries(TOLERANCES)) {
            expect(Number.isFinite(value)).toBe(true);
            expect(value).toBeGreaterThan(0);
            // No NaN slip-through (defense-in-depth on Number.isFinite).
            expect(Number.isNaN(value)).toBe(false);
            // Document the key in the failure message for clarity.
            expect(value, `TOLERANCES.${key}`).toBeGreaterThan(0);
        }
    });

    it('is frozen — caller mutation cannot change the table', () => {
        // `Object.isFrozen` reports the literal frozen-ness flag.
        expect(Object.isFrozen(TOLERANCES)).toBe(true);
        // Defensive: a mutation attempt should throw in strict mode (the
        // module is compiled under ES strict-mode TypeScript) — but even
        // in non-strict the value remains unchanged.
        const before = TOLERANCES.zeroVectorLength;
        expect(() => {
            // Cast to a mutable shape only for the mutation attempt;
            // the read-back below verifies the freeze held regardless
            // of whether the throw fired (strict) or silently failed
            // (non-strict).
            (TOLERANCES as { zeroVectorLength: number }).zeroVectorLength = 42;
        }).toThrow();
        expect(TOLERANCES.zeroVectorLength).toBe(before);
    });

    it('ToleranceKey covers every key in the table at compile time', () => {
        // A `Record<ToleranceKey, true>` literal forces TypeScript to
        // include every key — if `ToleranceKey` drifted out of sync
        // with the table, this object would have a "missing key" error
        // at compile time. The runtime check is incidental.
        const checklist: Record<ToleranceKey, true> = {
            zeroVectorLength: true,
            arcOrthonormality: true,
            minWeight: true,
            developability: true,
            minRulingMagnitude: true,
            minExtrudeDistance: true,
            signedVolume: true,
            rayParity: true,
            facePlanarity: true,
            booleanTessellationChord: true,
            sinThetaDegeneracy: true,
            normalParallelism: true,
            tangentParallelism: true,
            inPlaneProjectionLengthSq: true,
            coincidentPathVertexLengthSq: true,
            shellWallSampleInset: true,
            coplanarNormalDot: true,
            retagRelativeLinear: true,
            retagLinearFloor: true,
            retagMinAngularGap: true,
            retagFullCircleSweep: true,
            developedFullSweep: true,
            retagAxisAlignment: true,
            flatPatternProbeRel: true,
            planeResolveAgreement: true,
            planeResolveMinSinSq: true,
            planeResolveMinDet: true,
            planeResolveRankDet: true,
            planeResolveCollapse: true,
            bendResolveFitGap: true,
            railSurfaceIncidenceRel: true,
            railSurfaceParam: true,
            refitNeighborPlaneRel: true,
            refitSnapResidualRel: true,
            refitSameRuling: true,
            refitSeamClearance: true,
            railDerivativeStep: true,
            sweepNearSkinRel: true,
            ruledIntersectionParallelSinSq: true,
            ruledIntersectionNearTangentSin: true,
            cutterCapMarginRel: true,
            cutterCapFlushRel: true,
            paneThroughDepthRel: true,
            coaxialRailRel: true,
            paneProbeNudgeRel: true,
            paramTrimEndRel: true,
            paramTrimJoinRel: true,
            flatStripFoldRel: true,
            revolvedHollowRel: true,
            revolvedHollowDegenerate: true,
            cutterCapParallel: true,
            cutterRayGraze: true,
            carrySimilarityRel: true,
            curveSurfaceTouchWidth: true,
            curveSurfaceRootWidth: true,
            curveSurfaceDegenerateRel: true,
            curveSurfacePointMergeRel: true,
            curveSurfaceTangentMergeRel: true,
            gridBooleanDeviationRel: true,
            gridAreaDeviationRel: true,
            curveSurfaceAgreementRel: true,
            curveSurfaceDamping: true,
            planeSectionParabolaRel: true,
            curveSplitParamInset: true,
            imprintEndSnapRel: true,
            ellipseRoundRel: true,
            ellipseCollapseRel: true,
            ellipseFullSweep: true,
            ellipseRoomRingRel: true,
            coincidentVertexRel: true,
            solidFilletSquareSin: true,
            geodesicRingRel: true,
            geodesicRingSampledRel: true,
            geodesicMetricSinSq: true,
            geodesicLogParam: true,
            geodesicRingCheckRel: true,
            geodesicThreePointDet: true,
            sheetParallel: true,
            sheetInsideProbeRel: true,
            radialAngleTie: true,
            radialJoinRel: true,
            developedPolishStep: true,
            derivedFollowRel: true,
            solidClassifyRel: true,
            derivedLookupFloor: true,
            polarIterationConvergence: true,
            grainCutResidual: true,
            grainFlipPenalty: true,
            foldCreaseRel: true,
            ruledChainBreakpoint: true,
            wallDepthBackoffRel: true,
        };
        // Verify the runtime keys match too (catches the runtime-only
        // case where ToleranceKey is a string union maintained by hand).
        const tableKeys = new Set(Object.keys(TOLERANCES));
        const checklistKeys = new Set(Object.keys(checklist));
        expect(tableKeys).toEqual(checklistKeys);
    });
});

describe('TOLERANCES — bucket-monotonicity sanity', () => {
    it('min-weight is the loosest divide-by-zero floor', () => {
        // 1e-20 sits well below every other tolerance.
        expect(TOLERANCES.minWeight).toBeLessThan(TOLERANCES.zeroVectorLength);
        expect(TOLERANCES.minWeight).toBeLessThan(TOLERANCES.arcOrthonormality);
        expect(TOLERANCES.minWeight).toBeLessThan(TOLERANCES.developability);
    });

    it('zero-vector-length and arc-orthonormality sit at the same FP-precision floor', () => {
        // Both 1e-12 — independent buckets, same numerical regime.
        expect(TOLERANCES.zeroVectorLength).toBe(TOLERANCES.arcOrthonormality);
    });

    it('coincident-path-vertex floor is the squared analog of the zero-vector length', () => {
        // The zero-length-segment guard compares a SQUARED distance, so its
        // floor is the square of the linear zero-vector length: (1e-12)² = 1e-24.
        expect(TOLERANCES.coincidentPathVertexLengthSq).toBe(
            TOLERANCES.zeroVectorLength * TOLERANCES.zeroVectorLength,
        );
        // It is the tightest squared floor in the table — below the
        // in-plane-projection squared floor (1e-16) and the divide-by-zero
        // weight floor (1e-20), as expected for a squared 1e-12 magnitude.
        expect(TOLERANCES.coincidentPathVertexLengthSq).toBeLessThan(
            TOLERANCES.inPlaneProjectionLengthSq,
        );
        expect(TOLERANCES.coincidentPathVertexLengthSq).toBeLessThan(
            TOLERANCES.minWeight,
        );
    });

    it('the 1e-9 bucket family (developability / ruling / extrude / volume) is consistent', () => {
        // These four share the "geometric degeneracy" magnitude. They
        // are distinct conceptually but the kernel deliberately uses
        // the same numeric value for each to keep the conditioning
        // story uniform across face-authoring and validation paths.
        expect(TOLERANCES.developability).toBe(1e-9);
        expect(TOLERANCES.minRulingMagnitude).toBe(1e-9);
        expect(TOLERANCES.minExtrudeDistance).toBe(1e-9);
        expect(TOLERANCES.signedVolume).toBe(1e-9);
    });

    it('ray-parity is looser than the 1e-9 bucket family', () => {
        // 1e-7 deliberately above the geometric-degeneracy floor — ray-
        // plane intersections amplify FP error.
        expect(TOLERANCES.rayParity).toBeGreaterThan(TOLERANCES.signedVolume);
    });

    it('booleanTessellationChord and facePlanarity share the coarsest 1e-6 floor', () => {
        // Both 1e-6 — deliberately the coarsest "still-acceptable" band.
        // BooleanTessellationChord controls chord-error of a discrete
        // tessellation; facePlanarity is the planarity drift admitted on
        // a `kind: 'planar'` face under direct manipulation (ADR-043).
        //
        // The max is taken over the NUMERIC-REGIME (epsilon-like) tolerances
        // only. `coplanarNormalDot` is excluded because it is a cos θ
        // ORIENTATION threshold (~0.999), not a small-magnitude FP-regime
        // epsilon — a different conceptual family, asserted separately
        // below. The
        // ADR-026 Phase 6.1 retag CLASSIFIERS join that family:
        // `retagRelativeLinear` is a relative fraction of model extent,
        // `retagMinAngularGap` a radian separation guard, and
        // `retagAxisAlignment` a cos θ residual — none is an FP-regime
        // epsilon (see the table entries for their empirical rationale).
        // So is `flatPatternProbeRel`, a probe offset relative to an edge,
        // and `cutterCapMarginRel`, a clearance relative to the coordinate
        // scale (a distance to keep, not a band to merge within).
        const CLASSIFIER_KEYS = new Set([
            'coplanarNormalDot',
            // … and `sweepNearSkinRel`, a fraction of a radius (ADR-026 §G slice 4).
            'sweepNearSkinRel',
            'retagRelativeLinear',
            'retagMinAngularGap',
            'retagAxisAlignment',
            'flatPatternProbeRel',
            'cutterCapMarginRel',
            // … and `ruledIntersectionNearTangentSin`, the sine of the smallest
            // angle two surfaces may meet at (ADR-106): an angle to refuse
            // under, not a band to merge within.
            'ruledIntersectionNearTangentSin',
            // … and ADR-108 K2's tangent-merge radius, a fraction of the
            // extent within which two tangent contacts are one place (the
            // place along a tangency is known only to √tol): a distance to
            // merge points within, not a floating-point band.
            'curveSurfaceTangentMergeRel',
            'gridBooleanDeviationRel',
            // … and the trimmed-patch area's cell budget, a sag as a
            // fraction of the surface's scale: how finely to integrate,
            // not a floating-point band.
            'gridAreaDeviationRel',
            // … and ADR-108 D7's ring check density, a chord sag as a
            // fraction of the radius: how finely the ring is sampled, not
            // a floating-point band.
            'geodesicRingCheckRel',
            // … and the sheet probe (decision 2026-10-14): a distance
            // into a face, relative to the loop's size, not a band.
            'sheetInsideProbeRel',
            // … and ADR-108 K4's difference step for a rail's derivative: a
            // step in a curve's parameter, not a band to merge within.
            'railDerivativeStep',
            // … and ADR-107 slice 7's room-test ring, a chord sag as a
            // fraction of the major semi-axis: how finely the ring is
            // sampled, not a floating-point band.
            'ellipseRoomRingRel',
        ]);
        const epsilonRegime = Object.entries(TOLERANCES)
            .filter(([k]) => !CLASSIFIER_KEYS.has(k))
            .map(([, v]) => v);
        const max = Math.max(...epsilonRegime);
        expect(TOLERANCES.booleanTessellationChord).toBe(max);
        expect(TOLERANCES.facePlanarity).toBe(max);
    });

    it('coplanarNormalDot is a cos-theta orientation threshold, not an FP-regime epsilon', () => {
        // The coplanar-merge normal-agreement dot (review) is a raw cosine near 1: a COARSE same-side
        // orientation discriminator (the load-bearing coplanarity
        // verdict is always a distance test). Pin it inside (0.9, 1)
        // so a future edit can't silently demote it into the epsilon
        // band or promote it into a hair-trigger 1 - 1e-12 form that
        // would disagree with the merge predicates' historical 0.999.
        expect(TOLERANCES.coplanarNormalDot).toBeGreaterThan(0.9);
        expect(TOLERANCES.coplanarNormalDot).toBeLessThan(1);
    });
});

describe('TOLERANCES — stated against the basis (plan 041 §3)', () => {
    const source = readFileSync(new URL('./KernelTolerances.ts', import.meta.url), 'utf-8');
    const lines = new Map<string, { expression: string; literal: string }>();
    for (const m of source.matchAll(/^ {4}([a-zA-Z]+): (.+), \/\/ (\S+)$/gm)) {
        lines.set(m[1], { expression: m[2], literal: m[3] });
    }

    it('writes every entry as an expression of basis names, its old literal beside it', () => {
        expect([...lines.keys()].sort()).toEqual(Object.keys(TOLERANCES).sort());
        for (const [key, { expression }] of lines) {
            expect(toleranceLiteralsOf(expression), key).toEqual([]);
            expect(expression, key).toMatch(/[A-Z][A-Z_]+/);
        }
    });

    it('keeps every value, to the bit, the literal beside it', () => {
        // Stating a value against the basis changes no result (plan 041
        // P2); moving it is P3. The trailing literal is the value it had.
        for (const [key, { literal }] of lines) {
            expect(Object.is(TOLERANCES[key as ToleranceKey], Number(literal)), `${key}: ${TOLERANCES[key as ToleranceKey]} vs ${literal}`).toBe(true);
        }
    });

    it('scales each entry with REFERENCE_SIZE as TOLERANCE_DIMENSIONS says (enforced, not metadata)', async () => {
        // Load the table with the reference size doubled: a length doubles,
        // an area quadruples, a volume goes up eightfold, and a
        // dimensionless value (or the one 'mixed' entry, a unit-vector zero)
        // stays put. A dimension that disagrees with its expression fails.
        const POWER: Record<ToleranceDimension, number> = { none: 0, mixed: 0, length: 1, area: 2, volume: 3 };
        vi.resetModules();
        vi.doMock('./tolerances/basis', async (importOriginal) => ({
            ...(await importOriginal<typeof import('./tolerances/basis')>()),
            REFERENCE_SIZE: 2,
        }));
        try {
            const scaled = (await import('./KernelTolerances')).TOLERANCES;
            const wrong: string[] = [];
            for (const key of Object.keys(TOLERANCES) as ToleranceKey[]) {
                const ratio = scaled[key] / TOLERANCES[key];
                const want = 2 ** POWER[TOLERANCE_DIMENSIONS[key]];
                if (ratio !== want) wrong.push(`${key}: ${TOLERANCE_DIMENSIONS[key]} but scales by ${ratio}`);
            }
            expect(wrong).toEqual([]);
        } finally {
            vi.doUnmock('./tolerances/basis');
            vi.resetModules();
        }
    });
});
