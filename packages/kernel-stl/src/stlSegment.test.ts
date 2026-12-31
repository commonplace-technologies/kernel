import { describe, expect, it } from 'vitest';
import { indexStl } from './stlMesh';
import { segmentStl } from './stlSegment';
import { signedDistance } from './stlSurface';
import { box, corners, cylinder, frustum, sphere, torus } from './stlShapes.testutil';

const kinds = (shape: Parameters<typeof corners>[0]) => {
    const m = indexStl(corners(shape));
    const seg = segmentStl(m, 1e-4, 10);
    return seg.regions.map((r) => r.surface.type + (r.facet ? '(facet)' : '')).sort();
};

describe('segmentStl', () => {
    it('a box is six planes', () => expect(kinds(box([0, 0, 0], [2, 3, 4]))).toEqual(Array(6).fill('plane')));
    it('a cylinder is a wall and two caps', () => expect(kinds(cylinder(2, 5))).toEqual(['cylinder', 'plane', 'plane']));
    it('a frustum is a cone and two caps', () => expect(kinds(frustum(2, 1, 3))).toEqual(['cone', 'plane', 'plane']));
    it('a sphere is one sphere', () => expect(kinds(sphere(3))).toEqual(['sphere']));
    it('a torus is one torus', () => expect(kinds(torus(4, 1))).toEqual(['torus']));
    // Eight rings round the tube: each band of quads between two parallels lies on a cone exactly.
    it('a torus drawn in few rings is one torus, not its bands as cones', () => expect(kinds(torus(4, 1, 64, 8))).toEqual(['torus']));
    /** Right prism of height `h` over the convex outline `p`. */
    const prism = (p: [number, number][], h: number): [number, number, number][][] => p.flatMap(([x, y], i) => {
        const [u, v] = p[(i + 1) % p.length];
        const side: [number, number, number][][] = [[[x, y, 0], [u, v, 0], [u, v, h]], [[x, y, 0], [u, v, h], [x, y, h]]];
        return i > 0 && i < p.length - 1 ? [...side, [[p[0][0], p[0][1], 0], [u, v, 0], [x, y, 0]], [[p[0][0], p[0][1], h], [x, y, h], [u, v, h]]] : side;
    });
    const onArc = (deg: number[], r: number): [number, number][] => deg.map((d) => [r * Math.cos(d * Math.PI / 180), r * Math.sin(d * Math.PI / 180)]);
    // Every corner stands on the circle, and the wall bends 20° from the strips beside it, as gently as a coarse curve.
    it('a flat wall between fine steps of an arc stays flat', () => {
        const m = indexStl(corners(prism([[0, 0], ...onArc([0, 4, 8, 12, 48, 52, 56, 60], 5)], 2)));
        const walls = segmentStl(m, 1e-4, 10).regions.filter((r) => r.surface.type === 'cylinder');
        expect(walls.map((r) => r.tris.length)).toEqual([6, 6]);
    });
    it('an arc drawn in even steps of 30° is one cylinder', () => {
        const m = indexStl(corners(prism([[0, 0], ...onArc([0, 29, 58, 87], 5)], 2)));
        expect(segmentStl(m, 1e-4, 10).regions.filter((r) => r.surface.type === 'cylinder').map((r) => r.tris.length)).toEqual([6]);
    });
    // Its four edges are an isosceles trapezoid's corners: on one circle whatever the strips' widths.
    it('three flat strips, the middle one wider, are not a cylinder', () => {
        const m = indexStl(corners(prism([[0, 0], ...onArc([0, 22, 49, 71], 5)], 2)));
        expect(segmentStl(m, 1e-4, 10).regions.filter((r) => r.surface.type !== 'plane')).toEqual([]);
    });
    // Two fillets in steps of 15° with a straight wall between them, every corner on one tube, turned about the z axis.
    it('a flat rim between two rounded edges is not read as one bulging torus', () => {
        const at = [82.5, 67.5, 52.5, 37.5, 22.5, -22.5, -37.5, -52.5, -67.5, -82.5].map((d): [number, number] => [4 + Math.cos(d * Math.PI / 180), Math.sin(d * Math.PI / 180)]);
        const n = 48, tris: [number, number, number][][] = [];
        const p = (i: number, j: number): [number, number, number] => { const a = 2 * Math.PI * (j % n) / n; return i === 0 ? [0, 0, at[0][1]] : i > at.length ? [0, 0, -at[0][1]] : [at[i - 1][0] * Math.cos(a), at[i - 1][0] * Math.sin(a), at[i - 1][1]]; };
        for (let j = 0; j < n; j++) for (let i = 0; i <= at.length; i++) {
            if (i > 0) tris.push([p(i, j), p(i + 1, j), p(i, j + 1)]);
            if (i < at.length) tris.push([p(i, j + 1), p(i + 1, j), p(i + 1, j + 1)]);
        }
        // The wall's middle stands off the tube by the sag of its 45° chord.
        const wall = Math.cos(Math.PI / 8) + 4;
        const on = segmentStl(indexStl(corners(tris)), 1e-4, 10).regions.filter((r) => Math.abs(signedDistance(r.surface, [wall, 0, 0])) < 1e-3);
        expect(on.map((r) => r.surface.type)).toEqual(['cylinder']);
    });
    it('a needle turned over does not split a flat face', () => {
        // A flat sheet in two halves joined by a needle along x = 1: its third corner a hair to the right of the line
        // its other two stand on, so its normal points down while the halves' point up.
        const A: [number, number, number] = [0, 0, 0], B: [number, number, number] = [1, 0, 0], C: [number, number, number] = [1, 1, 0];
        const D: [number, number, number] = [0, 1, 0], E: [number, number, number] = [2, 0, 0], F: [number, number, number] = [2, 1, 0];
        const M: [number, number, number] = [1 + 1e-7, 0.5, 0];
        const m = indexStl(corners([[A, B, M], [A, M, C], [A, C, D], [B, E, F], [B, F, C], [M, B, C]]));
        expect(segmentStl(m, 1e-4, 10).regions.map((r) => r.surface.type)).toEqual(['plane']);
    });
});
