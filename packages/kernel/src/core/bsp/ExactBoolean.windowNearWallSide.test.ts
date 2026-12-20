/**
 * A window cut near the side of a narrow curved wall (ABC 00068452: a ring
 * 1.6 thick less a slab inside its thickness, whose corners poke through
 * the ring's sector walls). Each corner leaves a window in an 84° sector,
 * 1.4° in from its side. The validator read the sector's outline through
 * its four corners, which lie in one plane while the wall bulges off it;
 * projected there, the window read as outside the wall (`imprint:invalid`)
 * and the BSP engine answered. A curved ruled face's outline is now read in
 * its own `(u, v)`.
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
    const d = JSON.parse(readFileSync(new URL('./ExactBoolean.windowNearWallSide.fixture.json', import.meta.url), 'utf-8'));
    const a = new HalfEdgeMesh(), b = new HalfEdgeMesh();
    meshFromJSON(a, d.a);
    meshFromJSON(b, d.b);
    return [a, b];
}

const volume = (m: HalfEdgeMesh): number => computeMassProperties(m).volume!;

describe('a window near the side of a curved wall (ABC 00068452)', () => {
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
