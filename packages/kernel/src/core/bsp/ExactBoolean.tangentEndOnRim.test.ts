/**
 * A push's grown segment fused into the solid it grew from (a host's
 * revolve-push soak, seed 25): the segment, 0.01 thick, lies under a flat
 * face whose outline is an arc of radius 3, and its end's top edge is a
 * line tangent to that arc at one corner, 1.7e-5 outside it at the other.
 * The imprint of the arc on the segment's top was read as running along
 * that line, since its middle is within the band of it (4.2e-6 off), and
 * was skipped: the arc on the solid was a seam with no partner. A stretch
 * runs along the boundary only if its eighths do as well. The two only
 * touch, so the union's volume is the sum of theirs, at every weld.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { meshFromJSON } from '../half-edge/HalfEdgeMeshIO';
import { validateMesh } from '../half-edge/MeshValidator';
import { computeMassProperties } from '../half-edge/MassProperties';
import { toleranceContext } from '../ToleranceContext';
import { loadKernel } from '../kernelLoad';
import { exactBoolean } from './ExactBoolean';
import { withOperandWeld } from './BooleanScale';

beforeAll(async () => {
    await loadKernel();
}, 120_000);

function operands(): [HalfEdgeMesh, HalfEdgeMesh] {
    const d = JSON.parse(readFileSync(new URL('./ExactBoolean.tangentEndOnRim.fixture.json', import.meta.url), 'utf-8'));
    const a = new HalfEdgeMesh(), b = new HalfEdgeMesh();
    meshFromJSON(a, d.a);
    meshFromJSON(b, d.b);
    return [a, b];
}

describe('a grown segment whose end is tangent to the arc above it', () => {
    for (const weld of [null, 1e-5, 3e-6]) {
        it(`the union is exact at ${weld === null ? "the operands' weld" : `weld ${weld}`}`, () => {
            const [a, b] = operands();
            const want = computeMassProperties(a).volume! + computeMassProperties(b).volume!;
            const run = () => exactBoolean(a, b, 'union');
            const r = weld === null ? withOperandWeld([a, b], run) : toleranceContext.withLinear(weld, run);
            if (r.kind !== 'exact') throw new Error(`refused at ${r.stage}: ${r.reason} — ${r.message}`);
            expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
            expect(Math.abs(computeMassProperties(r.mesh).volume! - want) / want).toBeLessThan(1e-9);
        }, 60_000);
    }
});
