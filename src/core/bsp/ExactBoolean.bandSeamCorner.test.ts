/**
 * The exact Boolean of a closed band cut by two planes that cross near
 * its seam (NIST FTC 08 AP242-e2: the end-face carve's cutter, its top and
 * one side both crossing a 3.175 mm hole wall beside the wall's seam).
 *
 * The side plane meets the band's rim a few degrees from the seam, so the
 * cut's arc runs across the seam: one stretch from the seam to the
 * side-plane ruling, one from the seam the other way round. Two things
 * went wrong there:
 *
 * - The chord ending on the seam vertex was put into the ring on the
 *   wrong side of the seam (`CurvedFanSort` declined a face meeting the
 *   vertex in two sectors, and the fallback sort cannot see the seam's two
 *   sides), so the piece came out with the seam stretch in the wrong loop:
 *   `surface-unresolved` ("The face boundary cannot be read").
 * - The sliver between the seam and the ruling lies all within 0.02 of
 *   the seam in `u`, and `loopUV` started it at a point on the seam, read
 *   at `u = 0` where the sliver is at `u ≈ 1`: the loop read a whole turn
 *   wide and clockwise (validator rule 21).
 *
 * A cylinder (one ruled closed band, seam at +x) minus a box whose side
 * plane `y = ∓d·r` crosses the band beside the seam and whose top crosses
 * the band part way up, at three sizes, on either side of the seam.
 * Removed volume: the circle's part beyond the side plane, `r²(π/2 +
 * asin d + d√(1 − d²))`, times the box's height in the cylinder.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { buildMonogonSolid } from '../half-edge/DevelopedArcTrim.testutil';
import { meshFromJSON, meshToJSON } from '../half-edge/HalfEdgeMeshIO';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { loadFaceIntersectionSolver } from '../math/FaceIntersection';
import { exactBoolean } from './ExactBoolean';
import { withOperandWeld } from './BooleanScale';

beforeAll(async () => {
    await Promise.all([loadDevelopedArcEvaluator(), loadCurveIntersectionSolver(), loadFaceIntersectionSolver()]);
}, 120_000);

const T = 120_000;

/** Height of the box in the cylinder, as a fraction of the radius (the cylinder is 2r tall). */
const CUT_HEIGHT = 0.5;

describe('exact Boolean: a closed band cut by two planes beside its seam', () => {
    for (const r of [1, 3.175e-3, 25]) {
        for (const d of [0.074, 0.01]) {
            for (const side of ['seam inside the cut', 'seam outside the cut'] as const) {
                it(`r = ${r}, side plane ${d}·r off the seam's diameter, ${side}`, () => {
                    const { mesh } = buildMonogonSolid({ radius: r, height: 2 * r });
                    const seam = [...mesh.halfEdges.values()].find((h) => h.face && h.face === h.twin?.face);
                    // The seam ruling is at +x: the side plane crosses the
                    // rim a few degrees from it.
                    expect(seam?.vertex.position.x).toBeCloseTo(r, 9);
                    const uncut = computeSignedVolume(mesh);
                    // `y > −d·r` holds the seam; `y < −d·r` does not (its
                    // removed part is the same area).
                    const cutter = new HalfEdgeMesh();
                    const [y0, y1] = side === 'seam inside the cut' ? [-d * r, 3 * r] : [-3 * r, -d * r];
                    addCuboidShell(cutter, { min: new Vector3(-3 * r, y0, -r), max: new Vector3(3 * r, y1, CUT_HEIGHT * r) });

                    const res = withOperandWeld([mesh, cutter], () => exactBoolean(mesh, cutter, 'difference'));
                    if (res.kind !== 'exact') throw new Error(`refused at ${res.stage}: ${res.reason} — ${res.message}`);
                    expect(validateMesh(res.mesh, '+1', { expectClosed: true })).toEqual([]);

                    const segment = side === 'seam inside the cut'
                        ? Math.PI / 2 + Math.asin(d) + d * Math.sqrt(1 - d * d)
                        : Math.PI / 2 - Math.asin(d) - d * Math.sqrt(1 - d * d);
                    // Both volumes are measured on the same tessellation of
                    // the wall: compared as a fraction of the whole.
                    const want = 1 - (segment * CUT_HEIGHT) / (2 * Math.PI);
                    expect(Math.abs(res.volume / uncut - want)).toBeLessThan(1e-4);

                    // The wall stays curved: no flat face off the operands' planes.
                    for (const f of res.mesh.faces.values()) {
                        if (f.surface.kind !== 'planar') expect(['ruled', 'trimmed-rail']).toContain(f.surface.kind);
                    }
                    const back = new HalfEdgeMesh();
                    meshFromJSON(back, meshToJSON(res.mesh));
                    expect(validateMesh(back, '+1', { expectClosed: true })).toEqual([]);
                }, T);
            }
        }
    }
});
