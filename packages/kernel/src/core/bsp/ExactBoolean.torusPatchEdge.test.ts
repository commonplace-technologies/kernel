/**
 * The exact Boolean of a cylinder and a torus built as rational bicubic
 * patches (a revolved circle, `RevolvedShell.ts`, as the STEP reader
 * builds one), the cylinder's wall through the middle of the tube (OCCT
 * `bop*_simple` ZL5). The wall meets the tube on its top and bottom
 * circles, which are where the torus's quarter patches meet: each patch
 * answered with fragments along its own edge, overlapping its
 * neighbor's. Now the fragments covering a circle of the wall become
 * that circle (`BandRingJoin.coverCircles`), and those along a patch's
 * own edge are dropped (`ImprintAlongBoundary.ts`).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { buildMonogonSolid } from '../half-edge/DevelopedArcTrim.testutil';
import { buildRevolvedShell, trialRevolvedShell, type RevolvedShellSpec } from '../half-edge/RevolvedShell';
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

function torus(): HalfEdgeMesh {
    const spec: RevolvedShellSpec = { center: new Vector3(0, 0, 4), axis: new Vector3(0, 0, 1), refAxis: new Vector3(1, 0, 0), ring: 4, radius: 1 };
    const trial = trialRevolvedShell(spec);
    if (!trial) throw new Error('the torus did not build');
    const mesh = new HalfEdgeMesh();
    buildRevolvedShell(mesh, spec, trial.reverse);
    return mesh;
}

describe('exact Boolean: a cylinder whose wall runs through the middle of a patched torus\'s tube', () => {
    // Cylinder r 4, z ∈ [0, 8]; torus about (0, 0, 4), ring 4, tube 1. The
    // common part is the tube's inner half: π² r² R − 4π r³ / 3.
    const common = 4 * Math.PI ** 2 - (4 * Math.PI) / 3;
    const cyl = 128 * Math.PI, tor = 8 * Math.PI ** 2;
    const cases = [
        ['intersection', common],
        ['difference', cyl - common],
        ['union', cyl + tor - common],
    ] as const;
    for (const [op, want] of cases) {
        it(op, () => {
            const a = buildMonogonSolid({ center: new Vector3(0, 0, 0), radius: 4, height: 8 }).mesh;
            const b = torus();
            const res = withOperandWeld([a, b], () => exactBoolean(a, b, op));
            if (res.kind !== 'exact') throw new Error(`refused at ${res.stage}: ${res.reason} — ${res.message}`);
            expect(validateMesh(res.mesh, '+1', { expectClosed: true })).toEqual([]);
            const volume = computeMassProperties(res.mesh).volume;
            if (volume === null) throw new Error('the result has no volume');
            expect(Math.abs(volume - want) / want).toBeLessThan(1e-6);
        }, T);
    }
});
