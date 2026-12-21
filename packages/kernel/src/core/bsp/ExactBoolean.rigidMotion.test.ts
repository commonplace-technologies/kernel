/**
 * The exact Boolean gives one answer whatever the frame: the same pair of
 * solids, turned and moved off the origin together, gives the same outcome
 * and volume (the metamorphic check on the OCCT suite, 2026-12-07, found
 * 25 of 1,269 cases that did not). Each motion here is the one the check
 * found, as the metamorphic check (pull request 108) draws it for the
 * case, seed 1.
 *
 * - A cylinder inside another touching it along a line (`bfuse_complex`
 *   J1): the difference touches itself along the line, and is built so,
 *   nothing shared there (decided 2026-12-20). The join after the sew
 *   finds the touching edges' ends by exact position; at the origin the
 *   two imprints of one end were 1e-15 apart (a wall read at a half turn),
 *   so the difference was answered one way here and another once moved.
 * - A cylinder inside another, their axes square, touching its wall at
 *   one point (`bopcommon_simple` ZE7, turned only): they meet in a figure
 *   of eight, split at its double point. The two passes' nearest points
 *   are refined from the nearest samples; where the passes cross at a
 *   shallow angle that can stop 5e-5 short of the crossing, as the
 *   samples fall, and the split was refused, so the cut went faceted.
 *   The passes are now asked only to reach the crossing the chords give.
 * - The small cylinder of ZE7 less the large one, turned and moved (ZE7,
 *   ZE8; seed 1 broke 10 of the 16 cases): the figure of eight's double
 *   point was refined by alternating golden-section searches, which drift
 *   along passes that cross at a shallow angle (0.012 apart refined to
 *   0.027), so the curve was not split; the double point is now found by
 *   Gauss–Newton iteration on both parameters. The chords' crossing there
 *   was 3e-8 off the surfaces; it is put on the point where they touch by
 *   Newton–Raphson iteration on the gap's gradient. And a node where the
 *   curve crosses a seam at the touching point was 5e-8 off both
 *   surfaces; the seam ruling's point on the other surface replaces it.
 *   And (ZF1) a cut ending on the cylinder's seam line split it 6.2e-9
 *   from the touching point; that miss becomes the vertex's tolerance
 *   only past the end check's own band, which was read off the vertex's
 *   distance from the origin, so moved away from it the miss went unheld.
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
import { Matrix4 } from '../math/linear';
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
import { meshOf } from '../half-edge/ModelTable';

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
    ZE7_TUC: frame([-0.641757729135553, -0.2340289338805188, -0.7303269645860858, 0, -0.7001971992814594, -0.20966752597345817, 0.6824686151542569, 0, -0.3128432502279349, 0.9493524038305885, -0.029310648711768916, 0, 56.71665025879993, 10.471075283465781, -6.592283354265311, 1]),
    ZE7_COMMON: frame([0.5013560444454661, -0.6642926659833721, 0.5543982058220426, 0, -0.15178115003833476, 0.5632859320894102, 0.8122016013301161, 0, -0.8518242771787127, -0.49134937939399953, 0.18157970199913653, 0, 36.92334902384636, 6.145123021079996, -43.34969740410056, 1]),
    ZE8_COMMON: frame([0.42200069521942907, -0.9023987868311556, -0.08713118133009057, 0, 0.5010361027504404, 0.31223927974942645, -0.8071365782333307, 0, 0.755564846307032, 0.2969563296298262, 0.5838995644096793, 0, -38.80571104830905, 13.704051210229132, 41.09774560763622, 1]),
    ZF1_COMMON: frame([-0.1103636090275546, -0.006713390938902497, -0.9938686050904891, 0, -0.29665438057344756, 0.9546173417506932, 0.026493571209338762, 0, 0.9485863441400563, 0.29775940154920655, -0.1073465719064246, 0, 24.94439664057251, -19.301602385093723, 49.84758267350113, 1]),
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
    if (!read.ok) throw new Error(`the file did not read: ${read.error.code}`);
    const solids = read.bodies.filter((b) => !b.open).map((b) => meshOf(b.model));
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
        // One solid touching itself along the line, nothing shared there (decided 2026-12-20): the large one less the small.
        it(`${label}: the difference is one solid touching itself along the line`, async () => {
            const [a, b] = await operands('j1', moved ? MOTION.J1 : null);
            // Large: r 10 about z, z ∈ [0, 20]. Small: r 5 about x = 5, z ∈ [10, 30].
            const want = Math.PI * (100 * 20 - 25 * 10);
            expect(Math.abs(volumeOf(a, b, 'difference') - want) / want).toBeLessThan(1e-9);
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

describe('exact Boolean in any frame: the small cylinder less the large one, touching it at a point (OCCT bop*_simple ZE7, ZE8)', () => {
    // The small one less the large: its two ends, each touching the other
    // at the point. The motions are the metamorphic check's for three of
    // the cases (seed 1), each of which a different step refused.
    const want = 1.8709281697064797;
    const cases = [
        ['ze7', 'boptuc_simple ZE7: the passes meet at a shallow angle', MOTION.ZE7_TUC],
        ['ze7', 'bopcommon_simple ZE7: the chords cross off the surfaces', MOTION.ZE7_COMMON],
        ['ze8', 'bopcommon_simple ZE8: a seam node at the touching point', MOTION.ZE8_COMMON],
        ['zf1', 'bopcommon_simple ZF1: a cut ending a hair off the vertex on a seam line', MOTION.ZF1_COMMON],
    ] as const;
    for (const [file, label, m] of cases) {
        it(`${label}: the difference is exact`, async () => {
            const [a, b] = await operands(file, m);
            expect(Math.abs(volumeOf(b, a, 'difference') - want) / want).toBeLessThan(1e-9);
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
