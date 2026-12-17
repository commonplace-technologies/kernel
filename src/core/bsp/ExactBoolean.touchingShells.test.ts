/**
 * Two of one operand's shells touching along a line where the other
 * operand has one seam (DeepCAD 0048-00482104, the push of a board's face
 * into it). The board and a plank under it touch along the board's bottom
 * edge, each with its own edge there. The push's prism lies on the
 * board's face, so its edge there lies on both: the imprint paired it
 * with one of the two and refused the other (`imprint:unpartnered`), and
 * the BSP engine answered. The edge whose faces lie on the prism (the
 * board's) is the seam; the plank meets the prism only along the line.
 *
 * The fixture is the carve's exact Boolean as the corpus run asked it:
 * A the model (four shells), B the push's prism, by `meshToJSON`.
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
    const d = JSON.parse(readFileSync(new URL('./ExactBoolean.touchingShells.fixture.json', import.meta.url), 'utf-8'));
    const a = new HalfEdgeMesh(), b = new HalfEdgeMesh();
    meshFromJSON(a, d.a);
    meshFromJSON(b, d.b);
    return [a, b];
}

describe('two shells of one operand touching along a line the other has one seam on (DeepCAD 0048-00482104)', () => {
    it('the board less the push prism is exact, the plank kept whole', () => {
        const [a, b] = operands();
        const va = computeMassProperties(a).volume!, vb = computeMassProperties(b).volume!;
        const r = withOperandWeld([a, b], () => exactBoolean(a, b, 'difference'));
        if (r.kind !== 'exact') throw new Error(`refused at ${r.stage}: ${r.reason} — ${r.message}`);
        expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
        const mp = computeMassProperties(r.mesh);
        // The prism lies wholly in the board.
        expect(Math.abs(mp.volume! - (va - vb))).toBeLessThan(1e-12);
        expect(mp.shells.length).toBe(4);
    }, 120_000);
});
