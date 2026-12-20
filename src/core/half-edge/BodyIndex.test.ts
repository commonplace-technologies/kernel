/**
 * The body index (`BodyIndex.ts`) at a vertex with more than one fan.
 * Two cubes touching at a corner, assembled from one triangle soup, are
 * one body pinched there (ADR-034 property 4): no ring leads from one
 * cube's fan at the corner to the other's. A third cube stands apart.
 * An edit that touches a vertex of the first cube and one of the third
 * must not split the first two. (Under the kernel's self-checks each
 * update is also compared with a fresh build.)
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { assembleBrep } from '../bsp/AssembleBrep';
import type { BspPolygon } from '../bsp/BspTree';
import type { HalfEdgeMesh } from './HalfEdgeMesh';
import { buildBodies, updateBodies } from './BodyIndex';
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

function touch(mesh: HalfEdgeMesh, p: P3): void {
    const v = [...mesh.vertices.values()].find((x) => x.position.distanceTo(new Vector3(...p)) < 1e-9)!;
    v.position = v.position.clone();
}

describe('BodyIndex at a pinched vertex', () => {
    for (const corner of [[0, 0, 0], [2, 2, 2]] as P3[]) {
        it(`keeps two cubes touching at a corner one body (edit at ${corner.join(',')})`, () => {
            const mesh = assembleBrep([
                ...cubeTriangles([0, 0, 0], [1, 1, 1]),
                ...cubeTriangles([1, 1, 1], [2, 2, 2]),
                ...cubeTriangles([5, 5, 5], [6, 6, 6]),
            ]);
            expect(pinchedVertices(mesh)).toHaveLength(1);
            updateBodies(mesh);
            touch(mesh, corner);
            touch(mesh, [6, 6, 6]);
            const changes = updateBodies(mesh);
            expect(changes).not.toBeNull();
            const fresh = new Set(buildBodies(mesh).vertexCell.values());
            expect([...fresh].map((c) => c.vertices.size).sort((a, b) => a - b)).toEqual([8, 15]);
            for (const after of changes!.after) expect(after.from.size).toBe(1);
        });
    }
});
