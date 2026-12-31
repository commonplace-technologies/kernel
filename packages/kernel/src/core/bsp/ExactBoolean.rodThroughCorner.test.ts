/**
 * A rod (radius 0.5, along x from 0.5 to 1.5) and a half-cylinder (radius 1,
 * along x from 1, its flat side down through the rod's axis), united (fuzz
 * hunt bucket fb9ff3ce53, run 112). Where the half-cylinder's end cuts the
 * rod, the rod's circle passes through the corner at the middle of the
 * end's straight edge and touches the end's arc at the edge's other end.
 *
 * In one frame the circle's crossing at that corner was solved twice, 7e-7
 * apart, within the corner's band: a seam stub one corner solved twice. The
 * seam parity step (`SeamParity.ts`) dropped it as dividing nothing before
 * the stub contraction could join its two ends, and the union was left with
 * an edge of no length (`validate:invalid`, rule 40). Such a stub is now
 * left to the contraction.
 *
 * The union is 3π/2 + π/4 − π/16 = 27π/16: the half of the rod above the
 * flat side, as far as the half-cylinder reaches, lies inside it.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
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

type Frame = 'here' | 'moved';

/** The rod and the half-cylinder, in `frame`. */
function operands(frame: Frame): [HalfEdgeMesh, HalfEdgeMesh] {
    const d = JSON.parse(readFileSync(new URL('./ExactBoolean.rodThroughCorner.fixture.json', import.meta.url), 'utf-8'))[frame];
    const rod = new HalfEdgeMesh(), half = new HalfEdgeMesh();
    meshFromJSON(rod, d.rod);
    meshFromJSON(half, d.half);
    return [rod, half];
}

function union(frame: Frame, swap: boolean): number {
    const [rod, half] = operands(frame);
    const [x, y] = swap ? [half, rod] : [rod, half];
    const r = withOperandWeld([x, y], () => exactBoolean(x, y, 'union'));
    if (r.kind !== 'exact') throw new Error(`refused at ${r.stage}: ${r.reason} — ${r.message}`);
    expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
    return computeMassProperties(r.mesh).volume!;
}

describe('a rod whose circle passes through the corner of a half-cylinder\'s end', () => {
    const volume = (27 * Math.PI) / 16;
    for (const frame of ['here', 'moved'] as const) {
        for (const swap of [false, true]) {
            it(`the union is exact (${frame}${swap ? ', operands swapped' : ''})`, () => {
                expect(Math.abs(union(frame, swap) - volume) / volume).toBeLessThan(1e-7);
            }, 240_000);
        }
    }
});
