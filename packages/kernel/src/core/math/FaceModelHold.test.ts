import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from './linear';
import { loadHostPatchImpl } from '../half-edge/HostPatchCore';
import { intersectCurveFace, type CurveFaceIntersection } from './CurveSurfaceIntersection';
import { FACE_MODEL_CACHE_STATS, setFaceModelCacheEnabled } from './FaceModelCache';
import { holdingFaceModels } from './FaceModelHold';
import { FRAMES, cylinder, nurbs, type Fixture } from './CurveSurfaceIntersection.testutil';

beforeAll(async () => { await loadHostPatchImpl(); });

/** A ray into the face's material through its target point, from outside. */
function cast(fx: Fixture, lateral = 0): CurveFaceIntersection {
    const { p, n } = fx.target;
    const dir = n.clone().negate().add(new Vector3(0.13, -0.07, 0.05)).normalize();
    const origin = p.clone().add(new Vector3(lateral, 0, 0)).addScaledVector(dir, -3 * fx.scale);
    return intersectCurveFace({ type: 'ray', origin, direction: dir }, fx.face);
}

function fresh(fx: Fixture, lateral = 0): CurveFaceIntersection {
    setFaceModelCacheEnabled(false);
    try { return cast(fx, lateral); } finally { setFaceModelCacheEnabled(true); }
}

describe('holdingFaceModels', () => {
    for (const make of [cylinder, nurbs]) {
        it(`reads a ${make.name} face's model once in a scope, with the answers a fresh read gives`, () => {
            const fx = make(FRAMES[0]);
            const answers = holdingFaceModels(() => {
                const first = cast(fx);
                const keyed = FACE_MODEL_CACHE_STATS.keyValues;
                const builds = FACE_MODEL_CACHE_STATS.builds;
                const again = [cast(fx), cast(fx, 0.01 * fx.scale), cast(fx, -0.02 * fx.scale)];
                // Held: no key written, nothing built.
                expect(FACE_MODEL_CACHE_STATS.keyValues).toBe(keyed);
                expect(FACE_MODEL_CACHE_STATS.builds).toBe(builds);
                return [first, ...again];
            });
            expect(answers).toEqual([fresh(fx), fresh(fx), fresh(fx, 0.01 * fx.scale), fresh(fx, -0.02 * fx.scale)]);
        });
    }

    it('lets go when the scope closes: the next read checks the key again', () => {
        const fx = cylinder(FRAMES[0]);
        holdingFaceModels(() => cast(fx));
        const keyed = FACE_MODEL_CACHE_STATS.keyValues;
        cast(fx);
        expect(FACE_MODEL_CACHE_STATS.keyValues).toBeGreaterThan(keyed);
    });
});
