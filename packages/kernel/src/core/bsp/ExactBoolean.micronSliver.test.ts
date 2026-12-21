/**
 * Two differences from the verb fuzz soak where one solid is pushed into
 * the other by a few times the imprint tolerance (1.5e-6 at 3.75e-7 to
 * 1e-6): the cut is real, and leaves a sliver face that wide.
 *
 * `chord`: the two operands resolved the sliver's ends differently, one
 * as a chord across the end of a flat face, the other as its own boundary
 * within a band of the face's corners, so the first operand's chord found
 * no partner (`imprint:unpartnered`). The face is now split along such a
 * chord between two of its corners a few bands apart
 * (`SeamPairing.splitAtLonelyChords`).
 *
 * `strip`: a flat strip some 3e-6 across and half a unit long, which the
 * interior search's grid never lands in well clear of its sides
 * (`classify:no-interior`). Points half-way between points of its loop
 * are now tried too (`ThinStripCandidates.ts`).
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

const fixture = JSON.parse(readFileSync(new URL('./ExactBoolean.micronSliver.fixture.json', import.meta.url), 'utf-8'));

describe('a solid pushed 1.5e-6 into another', () => {
    for (const name of ['chord', 'strip'] as const) {
        it(`the difference is exact (${name})`, () => {
            const d = fixture[name];
            const a = new HalfEdgeMesh(), b = new HalfEdgeMesh();
            meshFromJSON(a, d.a);
            meshFromJSON(b, d.b);
            const r = withOperandWeld([a, b], () => exactBoolean(a, b, d.op));
            expect(r.kind === 'refused' ? `${r.stage}:${r.reason}` : r.kind).toBe('exact');
        }, 60_000);
    }
});
