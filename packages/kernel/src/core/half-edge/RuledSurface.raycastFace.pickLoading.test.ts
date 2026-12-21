/**
 * ADR-026 4c-5 — the pick's safe fallback while the lazy chunk
 * (`CurvedFacePick`, riding in the developed-arc evaluator's chunk) has
 * not loaded: `raycastFace` behaves as it did before the slice and never
 * throws. Simulated by making the eager registry report "not loaded" to
 * `RuledSurface` only (the evaluator itself stays registered, so the
 * fixture can still be built).
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { Ray, Vector3 } from '../math/linear';

vi.mock('./DevelopedArcCore', async (importOriginal) => {
    const mod = await importOriginal<typeof import('./DevelopedArcCore')>();
    return { ...mod, developedArcImplOrNull: () => null };
});

import { loadHostPatchImpl } from './HostPatchCore';
import { raycastFace } from './RuledSurface';
import { imprintDevelopedCircle } from './DevelopedCircleImprint';
import { cylinderWall, surfaceAt } from '../bsp/TessellationGateway.hostPatch.testutil';
import { EXACT_PICK_STATS } from './ExactFacePick';
import {
    FRAMES, bicubicPatch, cylinder, nurbs, planarDisc, tangentDevelopable, twistedQuad,
} from '../math/CurveSurfaceIntersection.testutil';

beforeAll(async () => { await loadHostPatchImpl(); });

describe('4c-5 — before the pick chunk loads', () => {
    it('a holed wall picks untrimmed (the pre-4c-5 answer) and a disc is not pickable; nothing throws', () => {
        const w = cylinderWall('monogon cylinder', 5, 8);
        const { disc } = imprintDevelopedCircle(w.mesh, w.host, [0.3, 0.5], 1.5);
        const c = surfaceAt(w.host, 0.3, 0.5);
        const d = c.clone().setZ(0).normalize();
        const ray = new Ray(c.clone().addScaledVector(d, 20), d.clone().negate());
        const out = new Vector3();
        let hostHit = false;
        expect(() => { hostHit = raycastFace(w.host, w.mesh.getFaceVertices(w.host), ray, out); }).not.toThrow();
        expect(hostHit).toBe(true);
        expect(out.distanceTo(c)).toBeLessThan(0.02); // the near side, in the disc region
        let discHit = true;
        expect(() => { discHit = raycastFace(disc, w.mesh.getFaceVertices(disc), ray, out); }).not.toThrow();
        expect(discHit).toBe(false);
    });
});

describe('ADR-108 K2.2 — before the chunk loads, the tessellated pick answers; no exact solve runs', () => {
    for (const make of [cylinder, twistedQuad, tangentDevelopable, bicubicPatch, nurbs, planarDisc]) {
        it(`${make(FRAMES[0]).name}: a hit near the target (within the tessellation's error), nothing thrown`, () => {
            const fx = make(FRAMES[0]);
            const { p, n } = fx.target;
            const side = fx.name === 'tangent developable' ? 1 : -1;
            const dir = n.clone().multiplyScalar(side).add(new Vector3(0.13, -0.07, 0.05)).normalize();
            const ray = new Ray(p.clone().addScaledVector(dir, -3 * fx.scale), dir);
            const solves = EXACT_PICK_STATS.calls;
            const out = new Vector3();
            let hit = false;
            expect(() => { hit = raycastFace(fx.face, fx.mesh.getFaceVertices(fx.face), ray, out); }).not.toThrow();
            expect(hit).toBe(true);
            expect(out.distanceTo(p)).toBeLessThan(0.02 * fx.scale);
            expect(EXACT_PICK_STATS.calls).toBe(solves);
        });
    }
});
