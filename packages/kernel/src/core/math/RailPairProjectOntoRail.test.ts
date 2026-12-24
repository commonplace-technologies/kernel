/**
 * `projectToRailPair` finds a point lying on a rail even where the ruling
 * closest to it lies in a plane the surface touches, so the search's best
 * basin is a local minimum a hair off the surface (fuzz hunt 13ba2c012f).
 */
import { expect, it } from 'vitest';
import { Vector3 } from './linear';
import { projectToRailPair, railPairPoint, type RailPairValue } from './RailPairEval';

it('a point on a rail reads on the surface where a ruling nearby lies in the plane the surface touches', () => {
    // A Skin from a vertical edge to a box's top edge: the ruling where the
    // vertical rail reaches the top's height lies in the top's plane.
    const s: RailPairValue = {
        railA: { type: 'segment', a: new Vector3(2, 0, 0.5), b: new Vector3(2, 0, 3) },
        railB: { type: 'segment', a: new Vector3(2.001, 0.0007, 1.0003), b: new Vector3(4.5990762113533155, 1.5006999999999997, 1.0003) },
    };
    const onRailB = railPairPoint(s, 0.19206518955041574, 1);
    const r = projectToRailPair(s, onRailB);
    expect(r.dist).toBeLessThan(1e-12);
    expect(r.v).toBe(1);
    expect(r.u).toBeCloseTo(0.19206518955041574, 9);
});
