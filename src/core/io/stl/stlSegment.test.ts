import { describe, expect, it } from 'vitest';
import { indexStl } from './stlMesh';
import { segmentStl } from './stlSegment';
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
