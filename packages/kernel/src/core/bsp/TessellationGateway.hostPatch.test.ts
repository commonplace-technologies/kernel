/**
 * ADR-026 Phase 4c, slice 4c-4 — Booleans through the BSP gateway on a
 * wall carrying a developed-circle decal (`imprintDevelopedCircle`, 4c-3b).
 *
 * The decal is a `developed-arc` self-loop trim bounding a `host-patch`
 * disc. 4c-3a made the gateway refuse any mesh with a host-patch
 * (`host-patch-unsupported`); 4c-4 emits the disc on its host's own
 * `(u, v)` frame and reads the ring's `(u, v)` straight off the
 * descriptor. Plan 026 §4c-4's tests, on a monogon cylinder, a digon band
 * and a frustum built on axis by hand (not by the taper extrude — that
 * bug is fixed separately), in axis-aligned, rotated + off-origin
 * and building-scale frames:
 *
 *  - W: the imprinted operand's own soup is watertight and
 *    T-junction-free, and the host strip and the disc share every rim
 *    point BITWISE (every vertex on the disc's boundary is exactly a
 *    vertex the host emitted — no weld-grid slack).
 *  - A cuboid clear of the disc's `u`-columns differences to `ok`,
 *    validator-clean, C = 1, with the expected genus (notch G = 0,
 *    through-tunnel G = 1).
 *  - A cuboid overlapping the disc's `u`-columns is CHARACTERIZED against
 *    the open `u`-overlap residual: `ok` (clean, C = 1) or a
 *    structured `numerical-failure` with both operands untouched; never a
 *    throw, never a corrupt mesh.
 *  - S: a decal across the monogon wall's seam (4c-3b's continuous-`u`
 *    encoding).
 *  - A nested decal (annulus + inner disc) closes too.
 *
 * The through-tunnel, the seam-straddle Boolean and the `u`-overlap
 * characterization are in `TessellationGateway.hostPatch.overlap.test.ts`.
 *
 * The "`inner-loop-uv-inverse-failed` cannot fire for a developed ring"
 * control lives in `TessellationGateway.hostPatch.inverse.test.ts` (it
 * stubs the rail-pair inverse, which needs a module mock).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { validateMesh } from '../half-edge/MeshValidator';
import { loadHostPatchImpl } from '../half-edge/HostPatchCore';
import { imprintDevelopedCircle } from '../half-edge/DevelopedCircleImprint';
import { tessellateMeshForBsp } from './TessellationGateway';
import { assembleBrep } from './AssembleBrep';
import {
    BOOLEAN_TIMEOUT,
    CASES,
    TILT_AXIS,
    TILT_CENTER,
    area,
    cuboidAround,
    cylinderWall,
    expectClosedSolid,
    imprintAndCheck,
    openEdges,
    quantKey,
    rimSharedBitwise,
    runDifference,
    surfaceAt,
} from './TessellationGateway.hostPatch.testutil';

beforeAll(async () => { await loadHostPatchImpl(); });

describe('ADR-026 4c-4 — a decal on a curved wall goes through the BSP gateway', () => {
    for (const c of CASES) {
        describe(c.make().name, () => {
            it('W: the imprinted operand\'s own soup is watertight; the disc is on the wall with area πr²', () => {
                imprintAndCheck(c.make(), c.center, c.r);
            }, BOOLEAN_TIMEOUT);

            it('a cuboid clear of the disc\'s u-columns differences to ok, clean, C = 1, G = 0', () => {
                const w = c.make();
                imprintAndCheck(w, c.center, c.r, { full: false });
                // Half a turn round from the decal on a closed band; the
                // far end of the digon band from it.
                const u = w.name === 'digon band' ? 0.1 : c.center[0] + 0.5;
                const cutter = cuboidAround(surfaceAt(w.host, u, 0.5), 0.1 * w.scale);
                const result = runDifference(w.mesh, cutter);
                expect(result.ok).toBe(true);
                if (result.ok) expectClosedSolid(result.mesh, 0);
            }, BOOLEAN_TIMEOUT);
        });
    }

    it('S: a decal across the monogon seam (continuous-u encoding) is watertight', () => {
        const { disc } = imprintAndCheck(cylinderWall('monogon cylinder', 5, 8), [0, 0.45], 1.5);
        expect(disc.surface.kind).toBe('host-patch');
    }, BOOLEAN_TIMEOUT);

    it('S, rotated + off-origin: a seam-straddling decal is watertight', () => {
        imprintAndCheck(cylinderWall('tilted', 5, 8, TILT_CENTER, TILT_AXIS), [0, 0.45], 1.5);
    }, BOOLEAN_TIMEOUT);

    it('a nested decal (annulus + inner disc) closes and shares both rims', () => {
        const w = cylinderWall('monogon cylinder', 5, 8);
        const outer = imprintDevelopedCircle(w.mesh, w.host, [0.3, 0.5], 2);
        const inner = imprintDevelopedCircle(w.mesh, outer.disc, [0.3, 0.5], 0.9);
        expect(validateMesh(w.mesh)).toEqual([]);
        const polys = tessellateMeshForBsp(w.mesh, 'A');
        const annulus = area(polys.filter((p) => p.sourceFace?.faceId === outer.disc.id));
        const core = area(polys.filter((p) => p.sourceFace?.faceId === inner.disc.id));
        expect(Math.abs(annulus - Math.PI * (4 - 0.81)) / (Math.PI * (4 - 0.81))).toBeLessThan(2e-3);
        expect(Math.abs(core - Math.PI * 0.81) / (Math.PI * 0.81)).toBeLessThan(2e-3);
        expect(openEdges(polys, quantKey(w.scale))).toBe(0);
        const hostPolys = polys.filter((p) => p.sourceFace?.faceId === w.host.id);
        const annulusPolys = polys.filter((p) => p.sourceFace?.faceId === outer.disc.id);
        const corePolys = polys.filter((p) => p.sourceFace?.faceId === inner.disc.id);
        expect(rimSharedBitwise(hostPolys.concat(corePolys), annulusPolys, w.scale).missing).toBe(0);
        expect(rimSharedBitwise(annulusPolys, corePolys, w.scale).missing).toBe(0);
        expectClosedSolid(assembleBrep(polys), 0);
    }, BOOLEAN_TIMEOUT);
});
