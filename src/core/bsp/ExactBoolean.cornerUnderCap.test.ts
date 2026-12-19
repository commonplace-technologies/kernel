/**
 * A box turned 30 degrees and jittered, intersected with a cylinder whose
 * cap one of the box's faces lies under by 1e-6, within the weld (fuzz
 * hunt bucket 2af00a2824, a moved frame of its fourth case). The box's
 * top edge is imprinted on the cap as an overlap's loop, its ends free:
 * their vertices were made at the box's corners, 1e-6 off the cap's
 * plane, so the 2e-6 runs joining them to the side planes' lines tilted
 * 30 degrees out of the face, read as lying in no face, and the cap was
 * not divided (`imprint:invalid`, genus 0.5). A free end made on a flat
 * face is now made on its plane.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { meshFromJSON } from '../half-edge/HalfEdgeMeshIO';
import { loadKernel } from '../kernelLoad';
import { exactBoolean } from './ExactBoolean';
import { withOperandWeld } from './BooleanScale';

beforeAll(async () => {
    await loadKernel();
}, 120_000);

function operands(): [HalfEdgeMesh, HalfEdgeMesh] {
    const d = JSON.parse(readFileSync(new URL('./ExactBoolean.cornerUnderCap.fixture.json', import.meta.url), 'utf-8'));
    const a = new HalfEdgeMesh(), b = new HalfEdgeMesh();
    meshFromJSON(a, d.a);
    meshFromJSON(b, d.b);
    return [a, b];
}

describe('a box corner 1e-6 under a cylinder cap', () => {
    for (const swap of [false, true]) {
        it(`the intersection is exact${swap ? ', operands swapped' : ''}`, () => {
            const [a, b] = operands();
            const [x, y] = swap ? [b, a] : [a, b];
            const r = withOperandWeld([x, y], () => exactBoolean(x, y, 'intersection'));
            expect(r.kind === 'refused' ? `${r.stage}:${r.reason}` : r.kind).toBe('exact');
        }, 60_000);
    }
});
