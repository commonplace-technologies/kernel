/**
 * `pinchedVertices`: the vertices where fans of faces meet at the point
 * only (ADR-034 property 4). Two cubes touching at a corner, assembled
 * from one triangle soup, share that corner and nothing else.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { assembleBrep } from '../bsp/AssembleBrep';
import type { BspPolygon } from '../bsp/BspTree';
import { pinchedVertices } from './PinchedVertices';

type P3 = [number, number, number];

function tri(a: P3, b: P3, c: P3): BspPolygon {
    const va = new Vector3(...a), vb = new Vector3(...b), vc = new Vector3(...c);
    const normal = new Vector3().subVectors(vb, va).cross(new Vector3().subVectors(vc, va)).normalize();
    return { vertices: [va, vb, vc], normal };
}

function cubeTriangles(min: P3, max: P3): BspPolygon[] {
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

describe('pinchedVertices', () => {
    it('a closed cube has none', () => {
        expect(pinchedVertices(assembleBrep(cubeTriangles([0, 0, 0], [1, 1, 1])))).toEqual([]);
    });

    it('two cubes apart have none', () => {
        expect(pinchedVertices(assembleBrep([...cubeTriangles([0, 0, 0], [1, 1, 1]), ...cubeTriangles([2, 2, 2], [3, 3, 3])]))).toEqual([]);
    });

    it('two cubes touching at a corner: that corner', () => {
        const mesh = assembleBrep([...cubeTriangles([0, 0, 0], [1, 1, 1]), ...cubeTriangles([1, 1, 1], [2, 2, 2])]);
        const pinched = pinchedVertices(mesh);
        expect(pinched).toHaveLength(1);
        expect(pinched[0].position.distanceTo(new Vector3(1, 1, 1))).toBeLessThan(1e-9);
    });
});
