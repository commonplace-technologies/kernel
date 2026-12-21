/**
 * A hole in a cylinder's wall is measured where it is. The STEP reader
 * gives an OpenCASCADE cylinder a wall whose bottom rail walks against
 * its circle's own sense; the ruled-surface inversion reads `u` in the
 * circle's sense and the moment integral in the walk's, so a hole cut
 * in that wall was measured at its mirror image across the seam. The
 * area came out right and the vector area did not, so the exact
 * engine's check that a closed result's faces sum to zero refused the
 * result (`validate:turned-over`) and the BSP engine answered instead
 * (OCCT `bop*_simple` ZC5 and ZC7; DeepCAD 0020-00209335,
 * 0057-00576154, 0097-00979264).
 *
 * - ZC7: a cylinder (r 1 about z, z ∈ [0, 4]) and a box (x ∈ [−1, 1],
 *   y ∈ [0, 2], z ∈ [1, 3]) whose sides x = ±1 touch the wall along a
 *   line each: the box cuts a window in the wall.
 * - ZC5: a cylinder (r 1 about z, z ∈ [0, 2]) and a turned box whose
 *   corners poke out through the wall: one large hole and two small
 *   ones near the box's edges.
 *
 * The files are OpenCASCADE's primitives for the cases (written AP214
 * by cadquery-ocp); the volumes are OpenCASCADE's.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import type { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { readStepBodies } from '../io/generated-import/stepBodies';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { loadHostPatchImpl } from '../half-edge/HostPatchCore';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { loadFaceIntersectionSolver } from '../math/FaceIntersection';
import { exactBoolean } from './ExactBoolean';
import { withOperandWeld } from './BooleanScale';
import { computeMassProperties } from '../half-edge/MassProperties';
import { loadFaceArea } from '../half-edge/FaceAreaCore';
import { meshOf } from '../half-edge/ModelTable';

beforeAll(async () => {
    await Promise.all([loadDevelopedArcEvaluator(), loadCurveIntersectionSolver(), loadFaceIntersectionSolver(), loadHostPatchImpl(), loadFaceArea()]);
}, 120_000);

const T = 120_000;

async function operands(name: string): Promise<[HalfEdgeMesh, HalfEdgeMesh]> {
    const read = await readStepBodies(new Uint8Array(readFileSync(join(__dirname, `ExactBoolean.wallHole.${name}.step`))));
    if (!read.ok) throw new Error(`the file did not read: ${read.error.code}`);
    const solids = read.bodies.filter((b) => !b.open).map((b) => meshOf(b.model));
    if (solids.length !== 2) throw new Error(`${solids.length} solids`);
    return [solids[0], solids[1]];
}

type Op = 'union' | 'difference' | 'intersection';

/** The result's volume, each closed shell's faces summing to zero area vector. */
async function volumeOf(name: string, op: Op, swap: boolean): Promise<number> {
    const [a, b] = await operands(name);
    const [x, y] = swap ? [b, a] : [a, b];
    const res = withOperandWeld([x, y], () => exactBoolean(x, y, op));
    if (res.kind !== 'exact') throw new Error(`refused at ${res.stage}: ${res.reason} — ${res.message}`);
    expect(validateMesh(res.mesh, '+1', { expectClosed: true })).toEqual([]);
    const { volume } = computeMassProperties(res.mesh);
    if (volume === null) throw new Error('the result has no volume');
    return volume;
}

// OpenCASCADE's volumes (test-models/corpus/occt-boolean/manifest.json).
const CASES: [string, string, Op, boolean, number][] = [
    ['zc7', 'fuse', 'union', false, 17.424777960769354],
    ['zc7', 'common', 'intersection', false, 3.1415926535897856],
    ['zc7', 'cut', 'difference', false, 4.8584073464102095],
    ['zc7', 'tuc', 'difference', true, 9.424777960769356],
    ['zc5', 'fuse', 'union', false, 6.415172934610251],
    ['zc5', 'common', 'intersection', false, 2.6120124470859283],
    ['zc5', 'cut', 'difference', false, 3.671172936164337],
    ['zc5', 'tuc', 'difference', true, 0.13198755190828043],
];

describe('a hole in a cylinder wall read from STEP is measured where it is (OCCT bop*_simple ZC5, ZC7)', () => {
    for (const [name, kind, op, swap, want] of CASES) {
        it(`${name.toUpperCase()} ${kind}: exact, at OpenCASCADE's volume`, async () => {
            const v = await volumeOf(name, op, swap);
            expect(Math.abs(v - want) / want).toBeLessThan(1e-6);
        }, T);
    }
});
