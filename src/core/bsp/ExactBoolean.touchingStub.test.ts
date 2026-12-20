/**
 * A box standing against a cylinder's wall, half the cylinder's height,
 * touches the wall along a line from the wall's foot to halfway up
 * (OCCT `bop*_simple` Z2: the cylinder r 1 about z, z ∈ [0, 2]; the box
 * x ∈ [−1, 1], y ∈ [1, 3], z ∈ [0, 1]). The imprint leaves that line on
 * the wall as a wire from the rim to nowhere. The box less the cylinder
 * turns the cylinder inside out, which refuses a wire with a loose end,
 * so the BSP engine answered. The wall is not kept and is tangent to the
 * box along the wire, so the solids only touch there: the wire is taken
 * out and the difference is exact. A loose end where the faces cross is
 * still refused (`ExactBoolean.test.ts`, ABC 62345).
 *
 * The file is OpenCASCADE's primitives for the case (written AP214 by
 * cadquery-ocp); the volumes are OpenCASCADE's.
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

/** The cylinder and the box, as the STEP reader reads them. */
async function operands(): Promise<{ cylinder: HalfEdgeMesh; box: HalfEdgeMesh }> {
    const read = await readStepBodies(new Uint8Array(readFileSync(join(__dirname, 'ExactBoolean.touchingStub.z2.step'))));
    if (!read.ok) throw new Error(`the file did not read: ${read.error.code}`);
    const solids = read.bodies.filter((b) => !b.open).map((b) => meshOf(b.model));
    if (solids.length !== 2) throw new Error(`${solids.length} solids`);
    return { cylinder: solids[0], box: solids[1] };
}

function volumeOf(a: HalfEdgeMesh, b: HalfEdgeMesh, op: 'union' | 'difference'): number {
    const res = withOperandWeld([a, b], () => exactBoolean(a, b, op));
    if (res.kind !== 'exact') throw new Error(`refused at ${res.stage}: ${res.reason} — ${res.message}`);
    expect(validateMesh(res.mesh, '+1', { expectClosed: true })).toEqual([]);
    const { volume } = computeMassProperties(res.mesh);
    if (volume === null) throw new Error('the result has no volume');
    return volume;
}

describe('a box touching a cylinder wall along a line that ends halfway up (OCCT bop*_simple Z2)', () => {
    it('the box less the cylinder is exact: the box', async () => {
        const { cylinder, box } = await operands();
        expect(volumeOf(box, cylinder, 'difference')).toBeCloseTo(4, 9);
    }, T);

    it('the cylinder less the box is exact: the cylinder', async () => {
        const { cylinder, box } = await operands();
        expect(Math.abs(volumeOf(cylinder, box, 'difference') - 2 * Math.PI)).toBeLessThan(1e-9);
    }, T);

    it('the union stays exact', async () => {
        const { cylinder, box } = await operands();
        expect(Math.abs(volumeOf(cylinder, box, 'union') - (4 + 2 * Math.PI))).toBeLessThan(1e-9);
    }, T);
});
