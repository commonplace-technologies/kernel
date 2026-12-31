/**
 * An oblique cylinder (radius 1, its foot about (1, 1, 0)) and a loft from
 * a 1.5 × 3 rectangle at its foot to a smaller square turned above it
 * (fuzz hunt bucket fb9ff3ce53, run 110). The cylinder's rim is tangent to
 * two sides of the rectangle, at (0, 1, 0) and (1, 0, 0), and the loft's
 * twisted sides cut the cylinder's wall along curves that leave the rim
 * tangent to it there.
 *
 * At such a point the vertex sort read whether each cut bends into the wall
 * by secants at a sixteenth of each edge's own length: the short cut was
 * read nearer the point than the long rim, whose own turn then outweighed
 * the cut's bend. Both cuts fell on the flat end's side, the wall was left
 * undivided, and in a turned frame the difference was refused
 * (`sew:unbalanced-seam`). The secants are now read at one distance.
 *
 * The volume is checked against the solids' sections integrated in height:
 * each is a unit disk and a quadrilateral whose corners move linearly, so
 * A − B = 2.5π − 1.3338093562 = 6.5201722778.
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

/** The cylinder and the loft, in `frame`. */
function operands(frame: Frame): [HalfEdgeMesh, HalfEdgeMesh] {
    const d = JSON.parse(readFileSync(new URL('./ExactBoolean.rimTouchesFoot.fixture.json', import.meta.url), 'utf-8'))[frame];
    const cylinder = new HalfEdgeMesh(), loft = new HalfEdgeMesh();
    meshFromJSON(cylinder, d.a);
    meshFromJSON(loft, d.b);
    return [cylinder, loft];
}

function volumeOf(op: 'union' | 'intersection' | 'difference', frame: Frame): number {
    const [cylinder, loft] = operands(frame);
    const r = withOperandWeld([cylinder, loft], () => exactBoolean(cylinder, loft, op));
    if (r.kind !== 'exact') throw new Error(`refused at ${r.stage}: ${r.reason} — ${r.message}`);
    expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
    return computeMassProperties(r.mesh).volume!;
}

describe('a cylinder whose rim touches a loft\'s foot, its wall cut by the loft\'s twisted sides', () => {
    const difference = 2.5 * Math.PI - 1.3338093562;
    for (const frame of ['here', 'moved'] as const) {
        it(`the difference is exact (${frame})`, () => {
            expect(Math.abs(volumeOf('difference', frame) - difference) / difference).toBeLessThan(2e-6);
        }, 240_000);
    }
});
