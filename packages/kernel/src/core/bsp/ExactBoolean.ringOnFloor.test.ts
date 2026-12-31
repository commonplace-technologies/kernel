/**
 * A quarter of a ring (a torus, radius 1.75 to the middle of a tube of
 * radius 0.25, from 0° to 90° about z, standing on z = 0) minus a block
 * whose side passes through the ring's axis at 30° and whose floor is
 * z = 0 (fuzz hunt bucket fb9ff3ce53, run 112). The ring's bottom edge
 * lies along the block's floor from 30° to 90°.
 *
 * The imprint left that edge on the floor as two wires end to end, from
 * 30° to 60° and from 60° to 90°. The difference takes out a wire along a
 * line where the solids only touch when it has a loose end
 * (`takeTouchingStubs`), and it asked once: the wire from 60° to 90° went,
 * and the one before it was left with a loose end, so the block could not be
 * turned inside out (`sew:reverse-unsupported`). The wires are now taken
 * until none is left.
 *
 * The difference is the ring from 0° to 30°: a third of its volume,
 * π/16 · 1.75 · π/6.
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

/** The ring and the block, in `frame`. */
function operands(frame: Frame): [HalfEdgeMesh, HalfEdgeMesh] {
    const d = JSON.parse(readFileSync(new URL('./ExactBoolean.ringOnFloor.fixture.json', import.meta.url), 'utf-8'))[frame];
    const ring = new HalfEdgeMesh(), block = new HalfEdgeMesh();
    meshFromJSON(ring, d.ring);
    meshFromJSON(block, d.block);
    return [ring, block];
}

function difference(frame: Frame): number {
    const [ring, block] = operands(frame);
    const r = withOperandWeld([ring, block], () => exactBoolean(ring, block, 'difference'));
    if (r.kind !== 'exact') throw new Error(`refused at ${r.stage}: ${r.reason} — ${r.message}`);
    expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
    return computeMassProperties(r.mesh).volume!;
}

describe('a ring standing on the floor of a block cut from it', () => {
    const volume = (Math.PI / 16) * 1.75 * (Math.PI / 6);
    for (const frame of ['here', 'moved'] as const) {
        it(`the difference is exact (${frame})`, () => {
            expect(Math.abs(difference(frame) - volume) / volume).toBeLessThan(1e-9);
        }, 240_000);
    }
});
