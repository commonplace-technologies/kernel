/**
 * An edge swept along the ground over two solids that touch, each with an
 * edge of its own on the line where they do: the part of the swept face
 * outside them was left open, and the sweep refused.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { loadKernel } from '../kernelLoad';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { sweptQuadFilled } from '../half-edge/SweptQuad';
import { Vector3 } from '../math/linear';
import { ladderFin } from './OffsetLadder';

type Corner = [number, number, number];
const at = (c: Corner) => new Vector3(...c);

beforeAll(async () => { await loadKernel(); }, 60_000);

/** Sweep the edge from `a` to `b` of the block standing on the ground at 0..2, `other` touching it. */
function sweep(other: [Corner, Corner], a: Corner, b: Corner, delta: Corner): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: at([0, 0, 0]), max: at([2, 2, 1]) });
    addCuboidShell(mesh, { min: at(other[0]), max: at(other[1]) });
    const edge = [...mesh.halfEdges.values()].find((h) => h.twin!.vertex.position.distanceTo(at(a)) < 1e-9 && h.vertex.position.distanceTo(at(b)) < 1e-9)!;
    ladderFin(mesh, edge, at(delta));
    return mesh;
}

describe('an edge swept beside solids that touch', () => {
    const cases: [string, [Corner, Corner], Corner, Corner, Corner][] = [
        ['along one whole edge of both', [[2, 0, -1], [4, 2, 0]], [2, 0, 0], [2, 2, 0], [1, 2, 0]],
        ['a corner of the lower one on an edge of the block', [[2, 0, -1], [4, 1, 0]], [2, 0, 0], [2, 2, 0], [2, 0, 0]],
        ['a corner of the block on an edge of the lower one', [[2, -1, -1], [4, 3, 0]], [0, 2, 0], [2, 2, 0], [2, 1, 0]],
    ];
    it.each(cases)('%s: the whole swept face is there', (_name, other, a, b, delta) => {
        const mesh = sweep(other, a, b, delta);
        expect(sweptQuadFilled(mesh, at(a), at(b), at(delta))).toBe('all');
        expect(validateMesh(mesh, '+1')).toEqual([]);
    });
});
