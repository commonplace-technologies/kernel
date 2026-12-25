/**
 * Two Booleans the motion check found refused in one frame and answered
 * in another (fuzz hunt bucket fb9ff3ce53, seed-92 rerun).
 *
 * A box 1 × 2 × 1 inside a cylinder of radius 1.5, standing on its base,
 * one side tangent to the wall along a line. The wall piece inside the
 * box was sampled on that line, read as lying on the box's side, and
 * dropped with it (`unbalanced-seam`): the piece only touches the side,
 * and is read beside it now (`touchSide`, on curved pieces too).
 *
 * Two lofts on one base circle (radius 0.75), one an oblique cylinder,
 * the other an oblique cone narrowing to 0.25, both 3 high. Their walls
 * meet in a second conic through the base circle, and they are tangent
 * where it crosses the circle: the march stopped 1.6e-5 short of the
 * rim, the cut ended inside the wall, and the wall was never divided. A
 * walk tangent just short of a bound it heads for now ends on it.
 *
 * Each volume is checked against one worked out apart from the kernel:
 * the box's in closed form, the lofts' overlap by integrating the area
 * where their circular sections overlap over the height.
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

function operands(name: string): [HalfEdgeMesh, HalfEdgeMesh] {
    const d = JSON.parse(readFileSync(new URL(`./ExactBoolean.${name}.fixture.json`, import.meta.url), 'utf-8'));
    const a = new HalfEdgeMesh(), b = new HalfEdgeMesh();
    meshFromJSON(a, d.a);
    meshFromJSON(b, d.b);
    return [a, b];
}

/** Within 1e-6 of `of`, the smaller operand's volume (a sliver's volume is not read to 1e-6 of itself). */
function expectVolume(name: string, op: 'union' | 'intersection' | 'difference', want: number, of: number): void {
    const [a, b] = operands(name);
    const r = withOperandWeld([a, b], () => exactBoolean(a, b, op));
    if (r.kind !== 'exact') throw new Error(`refused at ${r.stage}: ${r.reason} — ${r.message}`);
    expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
    expect(Math.abs(computeMassProperties(r.mesh).volume! - want) / of).toBeLessThan(1e-6);
}

describe('a box inside a cylinder, one side tangent to the wall', () => {
    // The box sticks out past the wall by the circular segment under its tangent side.
    const outside = 1.5 - (0.5 * Math.sqrt(2) + 2.25 * Math.asin(1 / 3)), box = 2, cylinder = Math.PI * 1.5 * 1.5 * 2.5;
    const cases = [['intersection', box - outside], ['difference', outside], ['union', cylinder + outside]] as const;
    for (const [op, want] of cases) it(`${op} is exact`, () => expectVolume('wallTangentToBoxSide', op, want, box), 60_000);
});

describe('two lofts on one base circle', () => {
    const cylinder = Math.PI * 0.75 * 0.75 * 3, cone = Math.PI * (0.5625 + 0.1875 + 0.0625);
    // ∫ lens(d(z), 0.75, 0.75 − z/6) dz over [0, 3], d(z) = |(2, 2.5)| z / 3, by the trapezoid rule at 30,000 steps.
    const overlap = 0.8861210784883777;
    const cases = [['intersection', overlap], ['difference', cylinder - overlap], ['union', cylinder + cone - overlap]] as const;
    for (const [op, want] of cases) it(`${op} is exact`, () => expectVolume('loftsOnOneBase', op, want, cone), 60_000);
});
