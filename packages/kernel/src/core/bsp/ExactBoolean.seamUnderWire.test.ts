/**
 * A closed band's seam moved under a wire an earlier cut left on it (ABC
 * 00062695: a thin tube less a block across its wall). The block's faces
 * cut the tube's outer wall one at a time. The first cuts end inside the
 * wall and stay wires; a later cut moved the seam off itself, to the
 * ruling farthest from what is drawn on the wall, but the wires were not
 * counted as drawn, so the seam landed under them. The piece they bound
 * then straddled the seam (`imprint:invalid`, its outline crossing itself
 * in `(u, v)`) and the Boolean was refused. The seam now keeps clear of
 * wires lying on the wall when a ruling allows it.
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
    const d = JSON.parse(readFileSync(new URL('./ExactBoolean.seamUnderWire.fixture.json', import.meta.url), 'utf-8'));
    const a = new HalfEdgeMesh(), b = new HalfEdgeMesh();
    meshFromJSON(a, d.a);
    meshFromJSON(b, d.b);
    return [a, b];
}

const volume = (m: HalfEdgeMesh): number => computeMassProperties(m).volume!;

describe('a closed band seam kept clear of wires on the wall (ABC 00062695)', () => {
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
