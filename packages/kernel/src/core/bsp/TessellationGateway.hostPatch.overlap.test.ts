/**
 * ADR-026 Phase 4c, slice 4c-4 — Booleans on a decal-bearing wall that
 * need the full BSP (split from `TessellationGateway.hostPatch.test.ts` so
 * the two files run on separate workers): the clear through-tunnel
 * (G = 1), the seam-straddling decal, and a cutter overlapping the
 * disc's `u`-columns — once characterized against the residual,
 * retired 2026-09-24 (`HoledCurvedRecombination.regression.test.ts`).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { loadHostPatchImpl } from '../half-edge/HostPatchCore';
import {
    BOOLEAN_TIMEOUT,
    TILT_AXIS,
    TILT_CENTER,
    type Wall,
    cuboidAround,
    cylinderWall,
    digonBand,
    expectClosedSolid,
    frustumWall,
    imprintAndCheck,
    runDifference,
    surfaceAt,
} from './TessellationGateway.hostPatch.testutil';

beforeAll(async () => { await loadHostPatchImpl(); });

describe('ADR-026 4c-4 — Booleans clear of the disc', () => {
    it('a through-tunnel clear of the disc\'s u-columns differences to ok, clean, C = 1, G = 1', () => {
        // Decal at θ = 108° (u = 0.3, half-width r/R = 17°); the tunnel runs
        // along x through θ = 0° and 180°, within ±11.5° of them.
        const w = cylinderWall('monogon cylinder', 5, 8);
        imprintAndCheck(w, [0.3, 0.5], 1.5, { full: false });
        const cutter = new HalfEdgeMesh();
        addCuboidShell(cutter, { min: new Vector3(-7, -1, 2), max: new Vector3(7, 1, 3) });
        const result = runDifference(w.mesh, cutter);
        expect(result.ok).toBe(true);
        if (result.ok) expectClosedSolid(result.mesh, 1);
    }, BOOLEAN_TIMEOUT);

    it('S: a decal across the monogon seam (continuous-u encoding) Booleans with a clear cuboid', () => {
        const w = cylinderWall('monogon cylinder', 5, 8);
        imprintAndCheck(w, [0, 0.45], 1.5, { full: false });
        const cutter = cuboidAround(surfaceAt(w.host, 0.5, 0.5), 0.8);
        const result = runDifference(w.mesh, cutter);
        expect(result.ok).toBe(true);
        if (result.ok) expectClosedSolid(result.mesh, 0);
    }, BOOLEAN_TIMEOUT);

});

// ─── Overlapping the disc's u-columns ───────────────────────────────

describe('ADR-026 4c-4 — a cuboid overlapping the disc\'s u-columns', () => {
    /**
     * These were written against the open `u`-overlap residual and
     * accepted a structured refusal. That residual is retired (its cause
     * was a pane stamped with a plane it was not on, see
     * `HoledCurvedRecombination.regression.test.ts`), so each must now
     * difference to a clean closed solid.
     */
    const OVERLAP: Array<{ name: string; make: () => Wall; center: [number, number]; r: number; cutAt: [number, number]; half: number }> = [
        // Same θ as the decal, below it (the decal spans v ∈ [0.31, 0.69]).
        { name: 'monogon cylinder, notch below the decal', make: () => cylinderWall('c', 5, 8), center: [0.3, 0.5], r: 1.5, cutAt: [0.3, 0.12], half: 0.6 },
        { name: 'monogon cylinder, rotated + off-origin', make: () => cylinderWall('t', 5, 8, TILT_CENTER, TILT_AXIS), center: [0.3, 0.5], r: 1.5, cutAt: [0.3, 0.12], half: 0.6 },
        { name: 'digon band, notch below the decal', make: () => digonBand(5, 8), center: [0.5, 0.5], r: 1.5, cutAt: [0.5, 0.12], half: 0.6 },
        { name: 'frustum, notch below the decal', make: () => frustumWall(5, 8, 0.6), center: [0.3, 0.5], r: 1.2, cutAt: [0.3, 0.1], half: 0.5 },
    ];
    for (const o of OVERLAP) {
        it(`${o.name}: differences to a clean closed solid`, () => {
            const w = o.make();
            imprintAndCheck(w, o.center, o.r, { full: false });
            const cutter = cuboidAround(surfaceAt(w.host, o.cutAt[0], o.cutAt[1]), o.half);
            const result = runDifference(w.mesh, cutter);
            expect(result.ok).toBe(true);
            if (result.ok) expectClosedSolid(result.mesh, 0);
        }, BOOLEAN_TIMEOUT);
    }
});
