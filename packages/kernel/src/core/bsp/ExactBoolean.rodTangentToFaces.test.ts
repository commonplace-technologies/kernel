/**
 * A box 2.5 × 4 × 1 turned 30° about its height, intersected with another
 * box joined to a rod (radius 0.5, along y, from y = 1 to 4) that pokes out
 * through one of its sides (fuzz hunt bucket fb9ff3ce53, run 110). The rod's
 * diameter is the boxes' height: it touches their top and bottom along a
 * line, and where it crosses the first box's side plane its ellipse is
 * tangent to that side's top and bottom edges.
 *
 * At the bottom tangent point two cuts of the side leave the bottom edge
 * tangent to it, one each way. The vertex sort keyed a cut tied with the
 * last side of the straight wedge by whether its angle fell a rounding past
 * that side; read 3e-15 past it, it was keyed as if tied with the first, and
 * sorted before the cut that is. Its face was left undivided, and in a
 * turned frame the intersection was refused (`imprint:invalid`). A tied cut
 * is now keyed by the side it is tied with.
 *
 * The volume is checked against the solids' sections integrated in height:
 * each is the turned rectangle against the second box's quadrilateral and
 * the rod's rectangle, 7.7062098182.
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

/** The turned box and the box with the rod, in `frame`. */
function operands(frame: Frame): [HalfEdgeMesh, HalfEdgeMesh] {
    const d = JSON.parse(readFileSync(new URL('./ExactBoolean.rodTangentToFaces.fixture.json', import.meta.url), 'utf-8'))[frame];
    const box = new HalfEdgeMesh(), rod = new HalfEdgeMesh();
    meshFromJSON(box, d.box);
    meshFromJSON(rod, d.rod);
    return [box, rod];
}

function intersection(frame: Frame, swap: boolean): number {
    const [box, rod] = operands(frame);
    const [x, y] = swap ? [rod, box] : [box, rod];
    const r = withOperandWeld([x, y], () => exactBoolean(x, y, 'intersection'));
    if (r.kind !== 'exact') throw new Error(`refused at ${r.stage}: ${r.reason} — ${r.message}`);
    expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
    return computeMassProperties(r.mesh).volume!;
}

describe('a rod tangent to the top and bottom of two boxes, poking out through a side', () => {
    const common = 7.7062098182;
    for (const frame of ['here', 'moved'] as const) {
        for (const swap of [false, true]) {
            it(`the intersection is exact (${frame}${swap ? ', operands swapped' : ''})`, () => {
                expect(Math.abs(intersection(frame, swap) - common) / common).toBeLessThan(1e-9);
            }, 240_000);
        }
    }
});
