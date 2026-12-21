/**
 * A BSP Boolean on a curved wall carrying a developed-circle decal, swept
 * across placements.
 *
 * Every earlier test of this family asserts success at ONE placement
 * (`TessellationGateway.hostPatch.overlap.test.ts`,
 * `HoledCurvedBooleanSweep.test.ts`). Moving the decal and the cutter
 * round the wall by a fraction of a grid column at a time changes which
 * thin fragments the BSP produces along the seam between the two
 * operands, and about one placement in five came back `open-result`.
 * Measured over 1280 placements (a cylinder, a tilted cylinder, a frustum
 * and a digon band): 239 on main of 2026-10-01, 5 after an earlier fix, none now.
 * The operands and the classification were sound at the failing
 * placements examined; the recombined soup was assembled wrongly
 * (`ResolveTJunctions.ts`, `AssembleBrep.ts`, `VertexWeld.ts`):
 *
 *   - a way-point inserted on an edge that already had its partner (near
 *     the sharp corner of a thin fragment one vertex is within tolerance
 *     of two edges);
 *   - a vertex-0 fan over a fragment with way-points, whose flat
 *     triangles put a diagonal along the fragment's own boundary, where
 *     the neighbor's fan put the same one;
 *   - a way-point a hair over the tolerance off the edge that needed it,
 *     and two readings of one point in neighboring weld cells.
 *
 *   - a fragment whose loop ran out to a corner and straight back (one
 *     way-point on both sides meeting there), and two neighbors each
 *     emitting the same triangle, back to back;
 *
 * and in the merge after it (`MergeController`): a thin fragment kept out
 * of the face of its own plane by a normal recomputed from its corners,
 * and a thin triangle reduced to two edges by the collinear-vertex pass.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { loadHostPatchImpl } from '../half-edge/HostPatchCore';
import { imprintDevelopedCircle } from '../half-edge/DevelopedCircleImprint';
import { computeEulerPoincareCounts, validateMesh } from '../half-edge/MeshValidator';
import { meshDifference } from './MeshBoolean';
import {
    TILT_AXIS,
    TILT_CENTER,
    type Wall,
    cuboidAround,
    cylinderWall,
    digonBand,
    expectClosedSolid,
    frustumWall,
    runDifference,
    surfaceAt,
} from './TessellationGateway.hostPatch.testutil';

beforeAll(async () => { await loadHostPatchImpl(); });

const SWEEP_TIMEOUT = 600_000;

/** `u` of placement `i`: a little under a tenth of a grid column apart. */
const uAt = (i: number): number => 0.3 + i * 0.00137;

/** A cuboid of half-size `half`, centered `off` outside the wall at the decal's center. */
interface Cutter { name: string; off: number; half: number }

const SWALLOWS: Cutter = { name: 'swallows the decal and cuts the wall round it', off: 0.2, half: 1.1 };
const THROUGH_RIM: Cutter = { name: 'cuts through the decal\'s rim', off: 0.3, half: 0.6 };
const INSIDE: Cutter = { name: 'inside the decal', off: 0, half: 0.4 };
const SUNK: Cutter = { name: 'sunk into the wall across the rim', off: -0.3, half: 0.7 };

/** The wall with a decal of radius `r` at `(u, ½)`, and the cutter against it. */
function placement(make: () => Wall, u: number, r: number, cut: Cutter, radialInXY = false) {
    const w = make();
    imprintDevelopedCircle(w.mesh, w.host, [u, 0.5], r);
    const on = surfaceAt(w.host, u, 0.5);
    // Outward at the decal's center: away from the point across the wall
    // (a digon band has no point across it; it stands on the z axis).
    const out = radialInXY
        ? new Vector3(on.x, on.y, 0).normalize()
        : on.clone().sub(surfaceAt(w.host, u + 0.5, 0.5)).normalize();
    return { wall: w, cutter: cuboidAround(on.clone().addScaledVector(out, cut.off), cut.half) };
}

const plainCylinder = (): Wall => cylinderWall('c', 5, 8);
const tiltedCylinder = (): Wall => cylinderWall('t', 5, 8, TILT_CENTER, TILT_AXIS);

// ─── The reported sweep ──────────────────────────────────────────────

describe('decal placement sweep — monogon cylinder R 5, H 8, twelve placements', () => {
    /**
     * Measured on main, 2026-10-01: these seven of the 72 came
     * back `numerical-failure` (open-result). Decal radius 0.8 throughout;
     * no placement failed at radius 1.2 or with the cutter inside the
     * decal. The first four were also closed from the merge side by an earlier fix;
     * the last three fail without the assembly fixes.
     */
    const FAILED_ON_MAIN: Array<{ cut: Cutter; i: number }> = [
        // The merged assembly failed validation (a two-edge inner loop, or
        // an inner loop outside its face); the unmerged one was closed.
        { cut: SWALLOWS, i: 2 }, // u = 0.30274
        { cut: SWALLOWS, i: 3 }, // u = 0.30411
        { cut: SWALLOWS, i: 4 }, // u = 0.30548
        { cut: SWALLOWS, i: 5 }, // u = 0.30685
        // The unmerged assembly had half-edges without a twin.
        { cut: THROUGH_RIM, i: 3 }, // u = 0.30411
        { cut: THROUGH_RIM, i: 8 }, // u = 0.31096
        { cut: THROUGH_RIM, i: 9 }, // u = 0.31233
    ];

    for (const { cut, i } of FAILED_ON_MAIN) {
        it(`failed on main: cutter ${cut.name}, u = ${uAt(i).toFixed(5)}`, () => {
            const { wall, cutter } = placement(plainCylinder, uAt(i), 0.8, cut);
            const result = runDifference(wall.mesh, cutter);
            expect(result.ok ? 'ok' : result.detail).toBe('ok');
            if (result.ok) expectClosedSolid(result.mesh, 0);
        }, SWEEP_TIMEOUT);
    }

    for (const r of [0.8, 1.2]) {
        for (const cut of [SWALLOWS, THROUGH_RIM, INSIDE]) {
            it(`decal radius ${r}, cutter ${cut.name}: all twelve difference to a clean closed solid`, () => {
                const failed: string[] = [];
                for (let i = 0; i < 12; i++) {
                    const { wall, cutter } = placement(plainCylinder, uAt(i), r, cut);
                    // Never throws, never touches its operands.
                    const result = runDifference(wall.mesh, cutter);
                    if (!result.ok) { failed.push(`u = ${uAt(i).toFixed(5)}: ${result.reason}`); continue; }
                    expectClosedSolid(result.mesh, 0);
                }
                expect(failed).toEqual([]);
            }, SWEEP_TIMEOUT);
        }
    }
});

// ─── A wider sweep ───────────────────────────────────────────────────

describe('decal placement sweep — forty placements, four cutters, two radii', () => {
    /**
     * 320 Booleans per wall. Before an earlier fix they failed at 36 (cylinder),
     * 64 (tilted), 82 (frustum) and 57 (digon band).
     */
    const WALLS: Array<{ name: string; make: () => Wall; u0: number; radialInXY?: boolean }> = [
        { name: 'monogon cylinder', make: plainCylinder, u0: 0 },
        { name: 'monogon cylinder, rotated + off-origin', make: tiltedCylinder, u0: 0 },
        { name: 'frustum', make: () => frustumWall(5, 8, 0.6), u0: 0 },
        // A digon band's `u` runs over the half circle: start mid-band.
        { name: 'digon band', make: () => digonBand(5, 8), u0: 0.2, radialInXY: true },
    ];
    for (const { name, make, u0, radialInXY } of WALLS) {
        it(`${name}: every placement differences to a clean closed solid`, () => {
            const failed: string[] = [];
            for (const r of [0.8, 1.2]) {
                for (const cut of [SWALLOWS, THROUGH_RIM, INSIDE, SUNK]) {
                    for (let i = 0; i < 40; i++) {
                        const u = u0 + uAt(i);
                        const where = `r = ${r}, cutter ${cut.name}, u = ${u.toFixed(5)}`;
                        const { wall, cutter } = placement(make, u, r, cut, radialInXY);
                        const result = meshDifference(wall.mesh, cutter);
                        if (!result.ok) { failed.push(`${where}: ${result.reason}`); continue; }
                        const { C, G } = computeEulerPoincareCounts(result.mesh);
                        if (C !== 1 || G !== 0) failed.push(`${where}: C = ${C}, G = ${G}`);
                        else if (validateMesh(result.mesh, '+1', { expectClosed: true }).length > 0) failed.push(`${where}: invalid`);
                    }
                }
            }
            expect(failed).toEqual([]);
        }, SWEEP_TIMEOUT);
    }

    it('the cutter is placed radially (the original repro\'s own construction)', () => {
        // The report places the cutter along `(x, y, 0)` of the decal's
        // center; on the axis-aligned cylinder that is the direction used here.
        const w = plainCylinder();
        const on = surfaceAt(w.host, uAt(3), 0.5);
        const radial = new Vector3(on.x, on.y, 0).normalize();
        const out = on.clone().sub(surfaceAt(w.host, uAt(3) + 0.5, 0.5)).normalize();
        expect(out.distanceTo(radial)).toBeLessThan(1e-12);
    });
});
