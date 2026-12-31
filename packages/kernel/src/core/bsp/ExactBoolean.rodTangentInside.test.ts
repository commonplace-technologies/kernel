/**
 * A cylinder (radius 0.75, along x from 1.5 to 4.5, with a notch along it)
 * minus a rod (radius 0.25, upright, three quarters of a circle round) that
 * stands inside it and touches its wall from inside at one point,
 * (3, −0.25, 1) (fuzz hunt bucket fb9ff3ce53, run 112). The rod's flat
 * side at x = 3 passes through that point, so the two curves where the
 * walls cross both start there.
 *
 * The crossing is tangent, found only within the lens a tangency hides. In
 * one frame both curves started at one point on the cylinder and one of
 * them 6.5e-5 along the circle the flat side cuts on the other: each
 * operand had one seam with no partner, and the difference was refused
 * (`imprint:unpartnered`).
 * Those two ends and the short seams between them are now one corner
 * (`contractTangentCorners`).
 *
 * The difference is the cylinder less the part of the rod inside it,
 * 4.8586374139 by integrating the rod's sections across the cylinder.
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

/** The cylinder and the rod, in `frame`. */
function operands(frame: Frame): [HalfEdgeMesh, HalfEdgeMesh] {
    const d = JSON.parse(readFileSync(new URL('./ExactBoolean.rodTangentInside.fixture.json', import.meta.url), 'utf-8'))[frame];
    const cylinder = new HalfEdgeMesh(), rod = new HalfEdgeMesh();
    meshFromJSON(cylinder, d.cylinder);
    meshFromJSON(rod, d.rod);
    return [cylinder, rod];
}

function difference(frame: Frame): number {
    const [cylinder, rod] = operands(frame);
    const r = withOperandWeld([cylinder, rod], () => exactBoolean(cylinder, rod, 'difference'));
    if (r.kind !== 'exact') throw new Error(`refused at ${r.stage}: ${r.reason} — ${r.message}`);
    expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
    return computeMassProperties(r.mesh).volume!;
}

describe('a rod touching a cylinder from inside at a point on its flat side', () => {
    const volume = 4.8586374139;
    for (const frame of ['here', 'moved'] as const) {
        it(`the difference is exact (${frame})`, () => {
            expect(Math.abs(difference(frame) - volume) / volume).toBeLessThan(1e-9);
        }, 240_000);
    }
});
