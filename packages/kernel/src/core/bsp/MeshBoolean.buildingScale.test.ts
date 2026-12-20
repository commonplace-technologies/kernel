/**
 * The BSP Boolean at building scale, off origin, on a tilted
 * solid.
 *
 * `assembleBrep` used to hand `meshGLToHalfEdge` its welded positions as a
 * `Float32Array`, rounding every coordinate by up to `|p|·2⁻²⁴`. On a plane
 * that is not axis-aligned the three coordinates round independently, so a
 * thin BSP fragment's normal tilts; far from the origin that tilt was big
 * enough for the coplanar merge's sag gate to refuse to fold the fragment
 * into its neighbor, and the result carried a two-edge inner loop
 * (`open-result`). Each factor alone is harmless: an axis-aligned plane has
 * a constant coordinate, which rounds to one constant, and near the origin
 * the rounding is small.
 *
 * The sweep crosses the three factors — tilt × offset × scale — and asserts
 * every cell differences to a validator-clean single shell. Count-based: it
 * asserts outcomes, never timings.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { computeEulerPoincareCounts, validateMesh } from '../half-edge/MeshValidator';
import { meshDifference } from './MeshBoolean';
import { cylinderWall, surfaceAt, cuboidAround } from './TessellationGateway.hostPatch.testutil';

/** The cylinder axis, tilted `deg` away from +Z about an oblique hinge. */
function tiltedAxis(deg: number): Vector3 {
    const hinge = new Vector3(0.6, 0.8, 0).normalize();
    const t = (deg * Math.PI) / 180;
    // Rodrigues about `hinge` (⊥ Z) applied to +Z.
    return new Vector3(0, 0, 1).multiplyScalar(Math.cos(t))
        .add(hinge.clone().cross(new Vector3(0, 0, 1)).multiplyScalar(Math.sin(t)))
        .normalize();
}

const TILTS = [0, 17, 52];
const OFFSETS = [0, 120, 300];
const RADII = [5, 20, 60];
const OFFSET_DIR = new Vector3(0.83, -0.43, 0.04).normalize();

describe('meshDifference across tilt × offset × scale', () => {
    const cells = TILTS.flatMap((tilt) =>
        OFFSETS.flatMap((offset) => RADII.map((R) => ({ tilt, offset, R }))));

    it.each(cells)('tilt $tilt°, offset $offset, R $R: a clean single shell', ({ tilt, offset, R }) => {
        const wall = cylinderWall('cyl', R, 2 * R, OFFSET_DIR.clone().multiplyScalar(offset), tiltedAxis(tilt));
        const r = meshDifference(wall.mesh, cuboidAround(surfaceAt(wall.host, 0.8, 0.5), 0.15 * R));
        expect(r.ok ? 'ok' : r.detail).toBe('ok');
        if (!r.ok) return;
        expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
        const { V, E, F, H, C, G } = computeEulerPoincareCounts(r.mesh);
        expect({ C, G, chi: V - E + F - H }).toEqual({ C: 1, G: 0, chi: 2 });
    });
});
