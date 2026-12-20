/**
 * ADR-122 D3 — the face model cache under its byte budget.
 *
 * With the cap so low that every new model evicts the one before it, every
 * fixture surface still answers bit for bit what a fresh read answers, the
 * budget holds no more than the newest entry, and an evicted face is
 * rebuilt on its next read.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from './linear';
import { loadHostPatchImpl } from '../half-edge/HostPatchCore';
import { intersectCurveFace, type CurveFaceIntersection } from './CurveSurfaceIntersection';
import { FACE_MODEL_CACHE_STATS, setFaceModelCacheEnabled } from './FaceModelCache';
import { FRAMES, SURFACES, type Fixture } from './CurveSurfaceIntersection.testutil';
import { cacheBudget, DEFAULT_CACHE_BUDGET_BYTES } from '../memory/CacheBudget';

beforeAll(async () => { await loadHostPatchImpl(); });
afterEach(() => { cacheBudget.setCap(DEFAULT_CACHE_BUDGET_BYTES); setFaceModelCacheEnabled(true); });

function pick(fx: Fixture): CurveFaceIntersection {
    const { p, n } = fx.target;
    const dir = n.clone().negate().add(new Vector3(0.13, -0.07, 0.05)).normalize();
    const origin = p.clone().addScaledVector(dir, -3 * fx.scale);
    return intersectCurveFace({ type: 'ray', origin, direction: dir }, fx.face, { faces: fx.mesh.faces });
}

function fresh(fx: Fixture): CurveFaceIntersection {
    setFaceModelCacheEnabled(false);
    try { return pick(fx); } finally { setFaceModelCacheEnabled(true); }
}

describe('the face model cache under a byte budget', () => {
    it('answers the fresh read on every surface while each build evicts the last', () => {
        const fixtures = SURFACES.map((s) => s.make(FRAMES[0]));
        const want = fixtures.map(fresh);
        cacheBudget.setCap(1);
        const e0 = cacheBudget.stats.evictions;
        const b0 = FACE_MODEL_CACHE_STATS.builds;
        for (let round = 0; round < 2; round++) {
            fixtures.forEach((fx, i) => {
                expect(pick(fx)).toEqual(want[i]);
                expect(cacheBudget.stats.entries).toBeLessThanOrEqual(1);
            });
        }
        // Each pick of the second round was a rebuild: its model was evicted.
        expect(FACE_MODEL_CACHE_STATS.builds - b0).toBeGreaterThanOrEqual(2 * fixtures.length - 1);
        expect(cacheBudget.stats.evictions - e0).toBeGreaterThan(fixtures.length);
    });

    it('under the default cap the same reads hit', () => {
        const fixtures = SURFACES.map((s) => s.make(FRAMES[0]));
        fixtures.forEach(pick);
        const h0 = FACE_MODEL_CACHE_STATS.hits;
        const bytes = cacheBudget.stats.bytes;
        fixtures.forEach(pick);
        expect(FACE_MODEL_CACHE_STATS.hits - h0).toBe(fixtures.length);
        expect(bytes).toBeGreaterThan(0);
        expect(cacheBudget.stats.bytes).toBeLessThanOrEqual(DEFAULT_CACHE_BUDGET_BYTES);
    });
});
