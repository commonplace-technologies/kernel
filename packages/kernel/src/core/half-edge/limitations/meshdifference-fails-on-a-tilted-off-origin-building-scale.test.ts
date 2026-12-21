// Regression for docs/limitations/retired/meshdifference-fails-on-a-tilted-off-origin-building-scale.md
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../../math/linear';
import { validateMesh } from '../MeshValidator';
import { meshDifference } from '../../bsp/MeshBoolean';
import { cylinderWall, surfaceAt, cuboidAround } from '../../bsp/TessellationGateway.hostPatch.testutil';

// ─────────────────────────────────────────────────────────────────────
// `meshDifference` returned `open-result` on a plain monogon
// cylinder that was TILTED, OFF-ORIGIN and at BUILDING SCALE together; each
// factor alone was fine. CLOSED 2026-09-24: `assembleBrep` rounded the
// welded soup positions to float32 (≈1.7e-5 at |p| ≈ 280, 17× the weld
// grid); on a tilted plane that tilted thin BSP fragments enough for the
// coplanar merge's sag gate to refuse them, leaving a digon inner loop. It
// now passes doubles. Sweep: `MeshBoolean.buildingScale.test.ts`.
describe('regression: meshDifference fails on a tilted, off-origin building-scale cylinder — CLOSED 2026-09-24', () => {
    const TILT = new Vector3(0.31, -0.52, 0.79).normalize();
    function cut(R: number, H: number, c: Vector3, axis: Vector3) {
        const w = cylinderWall('cyl', R, H, c, axis);
        return meshDifference(w.mesh, cuboidAround(surfaceAt(w.host, 0.8, 0.5), 0.15 * R));
    }

    it('differences cleanly', () => {
        const r = cut(20, 40, new Vector3(250, -130, 12), TILT);
        expect(r.ok ? 'ok' : r.detail).toBe('ok');
        if (r.ok) expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
    });

    it('controls: the same cylinder axis-parallel, and the tilted one at small scale, both succeed', () => {
        expect(cut(20, 40, new Vector3(250, -130, 12), new Vector3(0, 0, 1)).ok).toBe(true);
        expect(cut(5, 8, new Vector3(13.7, -4.2, 6.9), TILT).ok).toBe(true);
    });
});