/**
 * `flatFinFragments`: fragments in one plane whose two sides cancel.
 *
 * The shape is Thingi10K 40921's (2026-11-18): a trapezoid at z = 0.75
 * left by a box cut through two shells placed face to face, hanging on
 * the cut's wall along y = -55.34. The side facing down is two fragments,
 * the side facing up three, split at a corner (14.99, -55.34) on the
 * hinge the down side does not have, and the two sides read the corner
 * at (19.986, -22.028) 5.5e-6 apart.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import type { BspPolygon } from './BspTree';
import { flatFinFragments } from './FlatFins';

const Z = 0.75;
const P = {
    a: [16.49, -22.028], b: [19.98, -55.34], c: [10, -55.34], d: [10, -22.028],
    e: [19.98603311536085, -22.028024297155604], f: [19.98603860703396, -22.028024297155604],
    g: [14.99, -55.34], h: [16.5027, -22.028], k: [13.0193, -22.028],
} as const;
const poly = (up: boolean, ...keys: (keyof typeof P)[]): BspPolygon => ({
    vertices: keys.map((k) => new Vector3(P[k][0], P[k][1], Z)),
    normal: new Vector3(0, 0, up ? 1 : -1),
});

const DOWN = [poly(false, 'a', 'b', 'c', 'd'), poly(false, 'e', 'b', 'a')];
const UP = [poly(true, 'g', 'b', 'f', 'h'), poly(true, 'c', 'g', 'h', 'k'), poly(true, 'd', 'c', 'k')];
/** A wall the fin hangs on, facing -y: never part of a fin. */
const WALL: BspPolygon = {
    vertices: [new Vector3(10, -55.34, 0), new Vector3(20, -55.34, 0), new Vector3(20, -55.34, 2), new Vector3(10, -55.34, 2)],
    normal: new Vector3(0, -1, 0),
};

const WELD = 1e-6;
const TOL = 10 * WELD;

describe('flatFinFragments', () => {
    it("finds Thingi10K 40921's fin, split differently on each side", () => {
        expect(flatFinFragments([WALL, ...DOWN, ...UP], WELD, TOL)).toEqual([1, 2, 3, 4, 5]);
    });

    it('leaves a flat face that faces one way', () => {
        expect(flatFinFragments([WALL, ...UP], WELD, TOL)).toEqual([]);
    });

    it('leaves two sides that do not cover the same region', () => {
        // The up side without its last fragment: the triangle d c k is
        // covered from below only.
        expect(flatFinFragments([WALL, ...DOWN, ...UP.slice(0, 2)], WELD, TOL)).toEqual([]);
    });

    it('does not join corners farther apart than the tolerance', () => {
        expect(flatFinFragments([WALL, ...DOWN, ...UP], WELD, WELD)).toEqual([]);
    });

    it('leaves a thin fold between two planes (ABC 0007-00079111)', () => {
        // Two triangles of the box cut, facing each way, 0.85 degrees
        // apart: every corner is within the tolerance of both planes
        // (the base is 5.8e-3, the height 7.8e-5), but they are no fin.
        const tri = (n: number[], ...v: number[][]): BspPolygon => ({
            vertices: v.map(([x, y, z]) => new Vector3(x, y, z)),
            normal: new Vector3(n[0], n[1], n[2]),
        });
        const A = [-0.04057419355396221, 0.024937430550191236, 0.01114773372893415];
        const down = tri([0.15650502387651777, 0.2775433823581767, -0.9478796592450931],
            A, [-0.03907590676010668, 0.02722524813248633, 0.012065000000000005], [-0.04193725713794246, 0.022570048487898602, 0.010229497415738024]);
        const up = tri([-0.16789935810943607, -0.2702654112211954, 0.9480329177005815],
            A, [-0.041937257137942455, 0.02257004848789861, 0.01023143749999858], [-0.039076411841513635, 0.027224523183931284, 0.012065]);
        const weld = 1.949595159884997e-7;
        expect(flatFinFragments([down, up], weld, 10 * weld)).toEqual([]);
    });
});
