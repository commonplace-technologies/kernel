/**
 * The exact Boolean gives one answer whatever the frame: the same pair of
 * solids, turned and moved off the origin together, gives the same outcome
 * and volume (the metamorphic check on the OCCT suite, 2026-12-07, found
 * 25 of 1,269 cases that did not). Each motion here is the one the check
 * found, as the metamorphic check (`scripts/corpus/metamorphic.ts`, pull
 * request 108) draws it for the case, seed 1.
 *
 * - A cylinder inside another touching it along a line (`bfuse_complex`
 *   J1): the difference touches itself along the line (ADR-034), and is
 *   refused. The join after the sew finds the touching edges' ends by
 *   exact position; at the origin the two imprints of one end were 1e-15
 *   apart (a wall read at a half turn), so the difference was answered as
 *   two coincident edges and refused only once moved.
 * - A cylinder inside another, their axes square, touching its wall at
 *   one point (`bopcommon_simple` ZE7, turned only): they meet in a figure
 *   of eight, split at its double point. The two passes' nearest points
 *   are refined from the nearest samples; where the passes cross at a
 *   shallow angle that can stop 5e-5 short of the crossing, as the
 *   samples fall, and the split was refused, so the cut went faceted.
 *   The passes are now asked only to reach the crossing the chords give.
 * - A cylinder and a torus whose tube's center circle is on the wall
 *   (`bopcommon_simple` ZL3): the parallels are cut from the torus in
 *   closed form only when the plane is square to its axis. The sine was
 *   √(1 − c²), and one ulp of the cosine reads as 1.5e-8, so a turned
 *   frame fell to the march, which left the circle short of a piece.
 * - A cylinder whose top is a sphere's equatorial plane (`bopcommon_simple`
 *   ZI5): the equator runs along the sphere's octants' edges, so where the
 *   clip ends a stretch past an octant's corner is rounding; moved, the
 *   corners were 2e-5 apart and the octants measured 1e-4 short. The ends
 *   are put on the corners.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { Matrix4 } from 'three';
import type { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { readStepBodies } from '../io/generated-import/stepBodies';
import { bakeRigidTransform } from '../scene/bakeRigidTransform';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { loadHostPatchImpl } from '../half-edge/HostPatchCore';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { loadFaceIntersectionSolver } from '../math/FaceIntersection';
import { exactBoolean } from './ExactBoolean';
import { withOperandWeld } from './BooleanScale';
import { computeMassProperties } from '../half-edge/MassProperties';
import { loadFaceArea } from '../half-edge/FaceAreaCore';

beforeAll(async () => {
    await Promise.all([loadDevelopedArcEvaluator(), loadCurveIntersectionSolver(), loadFaceIntersectionSolver(), loadHostPatchImpl(), loadFaceArea()]);
}, 120_000);

const T = 120_000;

const frame = (elements: number[]): Matrix4 => new Matrix4().fromArray(elements);

/** The motions the metamorphic check drew for each case (seed 1). */
const MOTION = {
    J1: frame([0.4471055223099123, -0.7052700187186496, 0.550173475020903, 0, 0.40672730771848675, -0.3875140028976749, -0.8272882174395404, 0, 0.7966615021927769, 0.5936557068325181, 0.11359292526003328, 0, 193.5810587170968, 219.99014179128466, 35.81560350679121, 1]),
    ZI5: frame([-0.30219449654545505, -0.7619195447262141, -0.5728499747943065, 0, 0.45996235703866756, 0.40981050020282916, -0.7877118661229754, 0, 0.8349330011234868, -0.5015316154418439, 0.22661183187826295, 0, 61.93623331117457, -78.70151256353608, -60.98629177361388, 1]),
    ZE7: frame([0.5013560444454661, -0.6642926659833721, 0.5543982058220426, 0, -0.15178115003833476, 0.5632859320894102, 0.8122016013301161, 0, -0.8518242771787127, -0.49134937939399953, 0.18157970199913653, 0, 2.2022925099119592, 1.6469914247713713, 1.0824423901796845, 1]),
    ZL3: frame([0.7282007729552091, -0.6852706474511534, 0.011303716615037415, 0, -0.6471752945107598, -0.6821032172585488, 0.34043992007467133, 0, -0.22558318297769298, -0.2552240990725883, -0.9401983231266895, 0, 88.2126980934455, -93.1931239676508, -91.74105828472872, 1]),
};

/**
 * The two solids of a case, as the STEP reader reads them, moved by `m`.
 * The files are OpenCASCADE's primitives for the case
 * (`BRepPrimAPI_MakeCylinder` and the like, written AP214 by
 * cadquery-ocp), so the faces, seams and patches are the reader's own.
 */
async function operands(name: string, m: Matrix4 | null): Promise<[HalfEdgeMesh, HalfEdgeMesh]> {
    const read = await readStepBodies(new Uint8Array(readFileSync(join(__dirname, `ExactBoolean.rigidMotion.${name}.step`))));
    if (!read.ok) throw new Error(`the file did not read: ${read.code}`);
    const solids = read.bodies.filter((b) => !b.open).map((b) => b.mesh);
    if (solids.length !== 2) throw new Error(`${solids.length} solids`);
    if (m) for (const s of solids) bakeRigidTransform(s, m);
    return [solids[0], solids[1]];
}

function volumeOf(a: HalfEdgeMesh, b: HalfEdgeMesh, op: 'union' | 'difference' | 'intersection'): number {
    const res = withOperandWeld([a, b], () => exactBoolean(a, b, op));
    if (res.kind !== 'exact') throw new Error(`refused at ${res.stage}: ${res.reason} — ${res.message}`);
    expect(validateMesh(res.mesh, '+1', { expectClosed: true })).toEqual([]);
    const { volume } = computeMassProperties(res.mesh);
    if (volume === null) throw new Error('the result has no volume');
    return volume;
}


const frames = [['at the origin', false], ['turned and moved off it', true]] as const;

describe('exact Boolean in any frame: a cylinder inside another, touching it along a line (OCCT bfuse_complex J1)', () => {
    for (const [label, moved] of frames) {
        it(`${label}: the difference touches itself along the line and is refused`, async () => {
            const [a, b] = await operands('j1', moved ? MOTION.J1 : null);
            const res = withOperandWeld([a, b], () => exactBoolean(a, b, 'difference'));
            expect(res.kind === 'refused' ? `${res.stage}:${res.reason}` : res.kind).toBe('sew:touches-itself');
        }, T);
    }
});

describe('exact Boolean in any frame: a cylinder inside another, their axes square, touching at a point (OCCT bopcommon_simple ZE7)', () => {
    // Large: r 1 about z, z ∈ [0, 4]. Small: r 0.5 about the line x = 0.5,
    // z = 2, y ∈ [−2, 2]. The difference keeps the large one less the
    // small one's stretch through it.
    const want = 11.29570613070689;
    for (const [label, moved] of frames) {
        it(`${label}: the difference is exact`, async () => {
            const [a, b] = await operands('ze7', moved ? MOTION.ZE7 : null);
            expect(Math.abs(volumeOf(a, b, 'difference') - want) / want).toBeLessThan(1e-9);
        }, T);
    }
});

describe('exact Boolean in any frame: a cylinder and a torus whose tube centers on its wall (OCCT bopcommon_simple ZL3)', () => {
    // Cylinder r 4, z ∈ [0, 8]; torus about z at (0, 0, 4), ring 4, tube 1.
    // The union is the cylinder and the torus's outer half (Pappus: the
    // half disc π/2 about 4 + 4/(3π)): 128π + 4π² + 4π/3.
    const want = 128 * Math.PI + 4 * Math.PI * Math.PI + (4 * Math.PI) / 3;
    for (const [label, moved] of frames) {
        it(`${label}: the union is exact`, async () => {
            const [a, b] = await operands('zl3', moved ? MOTION.ZL3 : null);
            expect(Math.abs(volumeOf(a, b, 'union') - want) / want).toBeLessThan(1e-9);
        }, T);
    }
});

describe('exact Boolean in any frame: a cylinder whose top is a sphere\'s equatorial plane (OCCT bopcommon_simple ZI5)', () => {
    // Cylinder r 4, z ∈ [0, 8]; sphere r 2 about (0, 0, 8), its axis along
    // y as the file has it. The common part is the lower half ball.
    const half = (16 * Math.PI) / 3;
    for (const [label, moved] of frames) {
        it(`${label}: the intersection is the half ball`, async () => {
            const [a, b] = await operands('zi5', moved ? MOTION.ZI5 : null);
            expect(Math.abs(volumeOf(a, b, 'intersection') - half) / half).toBeLessThan(1e-9);
        }, T);
    }
});
