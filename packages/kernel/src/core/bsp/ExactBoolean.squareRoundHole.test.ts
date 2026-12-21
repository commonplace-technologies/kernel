/**
 * The exact Boolean draws a closed loop round a hole a face already has:
 * the part inside the loop is split off, and takes the hole.
 *
 * A block with a counterbore and a through hole, minus a box whose side
 * planes cross the block's bottom face in a square round the through
 * hole's circle (found on NIST FTC 10, the same bug as NIST
 * FTC 06's cutter face in `Imprint.islandAroundHole.test.ts`). The square
 * was left a second inner loop of the bottom face beside the circle, and
 * the subtract was refused `imprint:invalid` ("innerLoops[0] (short curved
 * loop) overlaps innerLoops[1]").
 *
 * The box stops at z = 0.5, below the counterbore: the first repro
 * (box to z = 1.5) also cuts the counterbore's wall, which turns the
 * counterbore floor's outline over (rule 8c), a separate closed-band
 * split bug.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { validateMesh } from '../half-edge/MeshValidator';
import { buildMonogonSolid } from '../half-edge/DevelopedArcTrim.testutil';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { loadFaceIntersectionSolver } from '../math/FaceIntersection';
import { exactBoolean } from './ExactBoolean';
import { withOperandWeld } from './BooleanScale';

beforeAll(async () => {
    await Promise.all([loadDevelopedArcEvaluator(), loadCurveIntersectionSolver(), loadFaceIntersectionSolver()]);
}, 120_000);

const box = (min: [number, number, number], max: [number, number, number]): HalfEdgeMesh => {
    const m = new HalfEdgeMesh();
    addCuboidShell(m, { min: new Vector3(...min), max: new Vector3(...max) });
    return m;
};

function subtract(a: HalfEdgeMesh, b: HalfEdgeMesh): { mesh: HalfEdgeMesh; volume: number } {
    const r = withOperandWeld([a, b], () => exactBoolean(a, b, 'difference'));
    if (r.kind !== 'exact') throw new Error(`refused at ${r.stage}: ${r.reason} — ${r.message}`);
    return { mesh: r.mesh, volume: r.volume };
}

describe('exact Boolean: a square cut round a face\'s existing round hole', () => {
    it('splits the square off the bottom face, the circle its hole', () => {
        const block = box([-2, -2, 0], [2, 2, 2]);
        const counterbore = buildMonogonSolid({ center: new Vector3(0, 0, 1), radius: 1, height: 1.5 }).mesh;
        const part1 = subtract(block, counterbore).mesh;
        const through = buildMonogonSolid({ center: new Vector3(0, 0, -0.5), radius: 0.5, height: 2 }).mesh;
        const part = subtract(part1, through);
        const res = subtract(part.mesh, box([-1.5, -1.5, -1], [1.5, 1.5, 0.5]));
        expect(validateMesh(res.mesh, '+1', { expectClosed: true })).toEqual([]);
        // Removed: the box's part of the block (z 0..0.5), less what the
        // through hole (r 0.5) had already taken there.
        const removed = 9 * 0.5 - Math.PI * 0.25 * 0.5;
        // Both volumes are read off the same tessellation of the round walls.
        const want = part.volume - removed;
        expect(Math.abs(res.volume - want) / want).toBeLessThan(1e-4);
    }, 120_000);
});
