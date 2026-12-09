/**
 * The exact Boolean of a pocket cut across a drilled hole: the pocket's
 * ceiling is a cap of the cutter turned inside out (a difference), and the
 * hole's wall crosses it, so the hole's circle is an inner loop of that
 * cap. `turnInsideOut` reverses loops but not a self-loop's curve, and a
 * self-loop's walking sense is read off the faces beside it, so the circle
 * on the ceiling could wind like the ceiling's outer loop (NIST CTC 01, an
 * inward push of a slot's floor past a drilled hole; kept right since an
 * earlier fix, which keeps each whole circle's walk through the sew).
 *
 * A slot from the side across the hole (its floor and ceiling both holed),
 * hole drilled along +z and −z, at three sizes.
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

describe('exact Boolean: a slot cut across a drilled hole', () => {
    for (const k of [1, 5e-3, 25]) {
        for (const dir of [1, -1]) {
            it(`size ${k}, hole drilled along ${dir > 0 ? '+' : '−'}z`, () => {
                const P = (x: number, y: number, z: number) => new Vector3(x * k, y * k, z * k);
                const block = new HalfEdgeMesh();
                addCuboidShell(block, { min: P(-2, -2, 0), max: P(2, 2, 3) });
                const { mesh: rod } = buildMonogonSolid({
                    center: P(0, 0, dir > 0 ? -1 : 4), axis: new Vector3(0, 0, dir), radius: 0.5 * k, height: 5 * k,
                });
                const drilled = withOperandWeld([block, rod], () => exactBoolean(block, rod, 'difference'));
                if (drilled.kind !== 'exact') throw new Error(`drill refused at ${drilled.stage}: ${drilled.reason} — ${drilled.message}`);

                // A slot in from the side, z 0.5 to 1.5, across the hole.
                const pocket = new HalfEdgeMesh();
                addCuboidShell(pocket, { min: P(-1, -1, 0.5), max: P(3, 1, 1.5) });
                const res = withOperandWeld([drilled.mesh, pocket], () => exactBoolean(drilled.mesh, pocket, 'difference'));
                if (res.kind !== 'exact') throw new Error(`pocket refused at ${res.stage}: ${res.reason} — ${res.message}`);
                expect(validateMesh(res.mesh, '+1', { expectClosed: true })).toEqual([]);
                // The block, less the slot, less the hole above and below it.
                // (The hole measured on the rod's own tessellation, as the result is.)
                const hole = (computeSignedVolume(rod) * 2) / 5;
                const want = 42 * k ** 3 - hole;
                expect(Math.abs(res.volume - want) / hole).toBeLessThan(1e-5);
                // The hole's circle is a hole of both the slot's floor and its ceiling.
                // (A flat quad is tagged `ruled`: the faces are found by where they lie.)
                const holed = [...res.mesh.faces.values()].filter((f) => f.innerLoops.length > 0
                    && res.mesh.getFaceVertices(f).every((v) => Math.abs(v.position.z - 0.5 * k) < 1e-9 * k || Math.abs(v.position.z - 1.5 * k) < 1e-9 * k));
                expect(holed.length).toBe(2);
            }, T);
        }
    }
});
