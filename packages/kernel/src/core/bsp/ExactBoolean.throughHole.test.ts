/**
 * The exact Boolean of a rod through a block: a through hole.
 *
 * The rod (a monogon cylinder) crosses both of the block's caps, so the
 * hole has a circle on each. Each circle is a seam joining an inner loop
 * of a cap to a rail of the rod's wall, and the seam keeps the rail's
 * curve. Both rails' arcs face the same way along the rod, and a
 * self-loop's walking sense is read off its arc's normal (a hole walks
 * its arc backward, clockwise about its host only when the normal is the
 * host's outward one), so the circle on the cap facing against the rails
 * wound like that cap's outer loop and validation refused the result
 * ("innerLoops[0] winding is same-direction as outer"). The seam now
 * keeps the rail's curve turned about to face like the hole's.
 *
 * Rod along +z and −z, at three sizes; difference and intersection.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { buildMonogonSolid } from '../half-edge/DevelopedArcTrim.testutil';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { loadFaceIntersectionSolver } from '../math/FaceIntersection';
import { exactBoolean } from './ExactBoolean';
import { withOperandWeld } from './BooleanScale';

beforeAll(async () => {
    await Promise.all([loadDevelopedArcEvaluator(), loadCurveIntersectionSolver(), loadFaceIntersectionSolver()]);
}, 120_000);

const T = 120_000;
const BLOCK_HEIGHT = 3;
const ROD_HEIGHT = 5;

describe('exact Boolean: a rod through a block', () => {
    for (const r of [1, 5e-3, 25]) {
        for (const dir of [1, -1]) {
            for (const op of ['difference', 'intersection'] as const) {
                it(`r = ${r}, rod along ${dir > 0 ? '+' : '−'}z, ${op}`, () => {
                    const s = Math.max(2, 2 * r);
                    const block = new HalfEdgeMesh();
                    addCuboidShell(block, { min: new Vector3(-s, -s, 0), max: new Vector3(s, s, BLOCK_HEIGHT) });
                    const { mesh: rod } = buildMonogonSolid({
                        center: new Vector3(0, 0, dir > 0 ? -1 : BLOCK_HEIGHT + 1),
                        axis: new Vector3(0, 0, dir),
                        radius: r,
                        height: ROD_HEIGHT,
                    });
                    const blockVolume = computeSignedVolume(block);
                    // The rod's part inside the block, on the same tessellation.
                    const inside = (computeSignedVolume(rod) * BLOCK_HEIGHT) / ROD_HEIGHT;

                    const res = withOperandWeld([block, rod], () => exactBoolean(block, rod, op));
                    if (res.kind !== 'exact') throw new Error(`refused at ${res.stage}: ${res.reason} — ${res.message}`);
                    expect(validateMesh(res.mesh, '+1', { expectClosed: true })).toEqual([]);
                    const want = op === 'difference' ? blockVolume - inside : inside;
                    expect(Math.abs(res.volume - want) / inside).toBeLessThan(1e-6);
                }, T);
            }
        }
    }
});
