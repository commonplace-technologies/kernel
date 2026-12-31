/**
 * An oblique cone (base radius 1 about (1, 1, 0)) and a loft from the unit
 * square at its foot to a smaller square turned 45° above it (fuzz hunt
 * bucket fb9ff3ce53, run 110). The cone's rim is tangent to two sides of
 * the square at the square's corners (0, 1, 0) and (1, 0, 0), and the loft
 * stands almost wholly inside the cone. Three ways the touch was misread:
 *
 * - the curve where the cone's wall meets a twisted side, near-singular at
 *   the corner, was stopped up to 6.9e-3 short of it: off the side's
 *   surface (no chart, `surface-kind-unsupported`) or above the faces'
 *   feet (a cut ending inside the wall, `seams-do-not-divide`), by the
 *   order of the operands. Such an end now goes to the corner
 *   (`FaceCurveCornerEnds.ts`);
 * - in a turned frame the curve, leaving the rim tangent to it at the
 *   corner, was read as crossing the rim twice, 3.4e-6 apart, which left a
 *   sliver no edge of the loft partnered (`sew:unbalanced-seam`). Two
 *   crossings of one edge the curve runs along between are one.
 *
 * The fixture holds the pair as the replay built it, and in a frame the
 * hunt moved it to. In that frame with the cone as the first operand the
 * intersection is still refused (`imprint:unpartnered`, a seam split
 * 1.5e-3 from the other corner): https://github.com/commonplace-technologies/kernel/issues/170.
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

/** The cone and the loft, in `frame`. */
function operands(frame: Frame): [HalfEdgeMesh, HalfEdgeMesh] {
    const d = JSON.parse(readFileSync(new URL('./ExactBoolean.rimTouchesCorner.fixture.json', import.meta.url), 'utf-8'))[frame];
    const cone = new HalfEdgeMesh(), loft = new HalfEdgeMesh();
    meshFromJSON(cone, d.a);
    meshFromJSON(loft, d.b);
    return [cone, loft];
}

function volumeOf(op: 'union' | 'intersection' | 'difference', frame: Frame, swap: boolean): number {
    const [cone, loft] = operands(frame);
    const [x, y] = swap ? [loft, cone] : [cone, loft];
    const r = withOperandWeld([x, y], () => exactBoolean(x, y, op));
    if (r.kind !== 'exact') throw new Error(`refused at ${r.stage}: ${r.reason} — ${r.message}`);
    expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
    return computeMassProperties(r.mesh).volume!;
}

describe('a cone whose rim touches a loft\'s foot at two of its corners', () => {
    const common = 0.2872020;
    for (const frame of ['here', 'moved'] as const) {
        for (const swap of frame === 'here' ? [false, true] : [true]) {
            it(`the intersection is exact${frame === 'moved' ? ', moved' : ''}${swap ? ', operands swapped' : ''}`, () => {
                expect(Math.abs(volumeOf('intersection', frame, swap) - common) / common).toBeLessThan(1e-6);
            }, 300_000);
        }
    }

    it('the union and the difference agree with it', () => {
        const [cone, loft] = operands('here');
        const vc = computeMassProperties(cone).volume!, vl = computeMassProperties(loft).volume!;
        expect(Math.abs(volumeOf('union', 'here', false) - (vc + vl - common)) / vc).toBeLessThan(1e-6);
        expect(Math.abs(volumeOf('difference', 'here', true) - (vl - common)) / vl).toBeLessThan(1e-5);
    }, 300_000);
});
