// Rule 14 (Euler–Poincaré) on closed shells that touch without sharing a
// face. Along one edge, the pair is counted on the cover (each fan a
// vertex, each use an edge): two shells of genus 0. At one shared corner
// vertex the cover count is not taken, the plain count gives a genus that
// is not a whole number, and the rule reports the pair. Neither case was
// pinned by a test of the rule.
import { describe, expect, it } from 'vitest';
import { assembleBrep } from '../bsp/AssembleBrep';
import type { BspPolygon } from '../bsp/BspTree';
import { Vector3 } from '../math/linear';
import { computeEulerPoincareCounts, validateMesh } from './MeshValidator';

type P3 = [number, number, number];

function tri(a: P3, b: P3, c: P3): BspPolygon {
    const va = new Vector3(...a), vb = new Vector3(...b), vc = new Vector3(...c);
    const normal = new Vector3().subVectors(vb, va).cross(new Vector3().subVectors(vc, va)).normalize();
    return { vertices: [va, vb, vc], normal };
}

function cube(min: P3, max: P3): BspPolygon[] {
    const c: P3[] = [
        [min[0], min[1], min[2]], [max[0], min[1], min[2]], [max[0], max[1], min[2]], [min[0], max[1], min[2]],
        [min[0], min[1], max[2]], [max[0], min[1], max[2]], [max[0], max[1], max[2]], [min[0], max[1], max[2]],
    ];
    return [
        tri(c[0], c[3], c[2]), tri(c[0], c[2], c[1]), tri(c[4], c[5], c[6]), tri(c[4], c[6], c[7]),
        tri(c[0], c[1], c[5]), tri(c[0], c[5], c[4]), tri(c[3], c[7], c[6]), tri(c[3], c[6], c[2]),
        tri(c[0], c[4], c[7]), tri(c[0], c[7], c[3]), tri(c[1], c[2], c[6]), tri(c[1], c[6], c[5]),
    ];
}

const genusProblems = (errors: string[]): string[] => errors.filter((e) => /Euler|genus/i.test(e));

describe('MeshValidator rule 14: closed shells that touch', () => {
    it('one cube: genus 0 on the plain count', () => {
        const mesh = assembleBrep(cube([0, 0, 0], [1, 1, 1]));
        expect(computeEulerPoincareCounts(mesh)).toMatchObject({ C: 1, G: 0 });
        expect(genusProblems(validateMesh(mesh))).toEqual([]);
    });

    it('two cubes apart: two shells of genus 0', () => {
        const mesh = assembleBrep([...cube([0, 0, 0], [1, 1, 1]), ...cube([2, 2, 2], [3, 3, 3])]);
        expect(computeEulerPoincareCounts(mesh)).toMatchObject({ C: 2, G: 0 });
        expect(genusProblems(validateMesh(mesh))).toEqual([]);
    });

    it('two cubes touching at a corner, sharing the vertex: reported', () => {
        const mesh = assembleBrep([...cube([0, 0, 0], [1, 1, 1]), ...cube([1, 1, 1], [2, 2, 2])]);
        const counts = computeEulerPoincareCounts(mesh);
        expect(counts).toMatchObject({ C: 1, G: -0.5 });
        // Two shells on one vertex are not a pinched shell: the cover count is not taken, and the rule says so.
        expect(genusProblems(validateMesh(mesh)).join('\n')).toMatch(/genus G=-0\.5 is not a non-negative integer \(V=15, E=36, F=24, H=0, C=1\)/);
    });

    it('two cubes touching along an edge: counted as two shells of genus 0', () => {
        const mesh = assembleBrep([...cube([0, 0, 0], [1, 1, 1]), ...cube([1, 1, 0], [2, 2, 1])]);
        const counts = computeEulerPoincareCounts(mesh);
        expect(counts).toMatchObject({ C: 2, G: 0 });
        expect(counts.V - counts.E + counts.F - counts.H).toBe(4);
        expect(genusProblems(validateMesh(mesh))).toEqual([]);
    });
});
