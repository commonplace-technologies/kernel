/**
 * `halfEdgesAt` at a pinched vertex (ADR-110 ruling 5 as amended
 * 2026-11-25): two cubes touching at a corner share that vertex, and no
 * ring joins the two fans there. The read must still find every edge at
 * it, as a walk of every half-edge does.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { assembleBrep } from '../bsp/AssembleBrep';
import type { BspPolygon } from '../bsp/BspTree';
import { halfEdgesAt } from './LocalReach';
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

describe('halfEdgesAt', () => {
    it('finds the edges of both fans at a pinched corner', () => {
        const mesh = assembleBrep([...cubeTriangles([0, 0, 0], [1, 1, 1]), ...cubeTriangles([1, 1, 1], [2, 2, 2])]);
        const [corner] = pinchedVertices(mesh);
        expect(corner).toBeDefined();
        const want = [...mesh.halfEdges.values()].filter((h) => h.vertex === corner || h.twin?.vertex === corner);
        const got = halfEdgesAt(mesh, [corner]);
        expect(got).not.toBeNull();
        expect(new Set(got)).toEqual(new Set(want));
    });
});
