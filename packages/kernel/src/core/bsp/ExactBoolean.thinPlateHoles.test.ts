/**
 * Holes through a plate thinner than the planarity band (ABC-0007 00076501:
 * a plate 0.75 across and 1e-4 thick, with round holes, less a slab as
 * thick as the plate). Validator rule 20 read the wall of each hole as a
 * flat face: its points lie within the band of a plane across the plate,
 * and the vector area of a closed band, whose rims run opposite ways, is
 * the small difference of the rims' discs, along the axis. Against the
 * plate's face beside it, the wall read as folded flat (`imprint:invalid`),
 * and the BSP engine answered. A loop that runs along its own seam both
 * ways (a closed band) is not read as flat.
 *
 * The fixture is the exact Boolean as the corpus run asked it, by
 * `meshToJSON`: `op`, A and B.
 */
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { meshFromJSON } from '../half-edge/HalfEdgeMeshIO';
import { validateMesh } from '../half-edge/MeshValidator';
import { computeMassProperties } from '../half-edge/MassProperties';
import { loadKernel } from '../kernelLoad';
import { exactBoolean } from './ExactBoolean';
import { withOperandWeld } from './BooleanScale';

beforeAll(async () => {
    await loadKernel();
}, 120_000);

function operands(): [HalfEdgeMesh, HalfEdgeMesh] {
    const d = JSON.parse(readFileSync(new URL('./ExactBoolean.thinPlateHoles.fixture.json', import.meta.url), 'utf-8'));
    const a = new HalfEdgeMesh(), b = new HalfEdgeMesh();
    meshFromJSON(a, d.a);
    meshFromJSON(b, d.b);
    return [a, b];
}

const volume = (m: HalfEdgeMesh): number => computeMassProperties(m).volume!;

describe('holes through a plate thinner than the planarity band (ABC-0007 00076501)', () => {
    it('the difference is exact, valid, and A less what the two share', () => {
        const [a, b] = operands();
        const va = volume(a);
        const r = withOperandWeld([a, b], () => exactBoolean(a, b, 'difference'));
        if (r.kind !== 'exact') throw new Error(`refused at ${r.stage}: ${r.reason} — ${r.message}`);
        expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
        const [a2, b2] = operands();
        const shared = withOperandWeld([a2, b2], () => exactBoolean(a2, b2, 'intersection'));
        if (shared.kind !== 'exact') throw new Error(`the intersection refused at ${shared.stage}: ${shared.reason}`);
        expect(Math.abs(volume(r.mesh) - (va - volume(shared.mesh)))).toBeLessThan(1e-9 * va);
    }, 120_000);
});
