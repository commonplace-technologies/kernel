/**
 * A sharp edge of one solid's hollow that ends on a wall of the cutter and
 * does not pass through it: the pocket is cut and the two hollows only touch
 * there (the tip of a thin hollow up against a pushed face's pocket,
 * ABC-0007 00077020, whose cut was refused as an outline left open).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { loadKernel } from '../../kernel/index';
import { exactBoolean } from '../bsp/ExactBoolean';
import { Vector3 } from '../math/linear';
import { addCuboidShell, addPolygonPrismShell } from './CuboidBuilder';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { computeMassProperties } from './MassProperties';
import { validateMesh } from './MeshValidator';

beforeAll(async () => { await loadKernel(); }, 60_000);

function box(min: [number, number, number], max: [number, number, number]): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: new Vector3(...min), max: new Vector3(...max) });
    return mesh;
}
function cut(a: HalfEdgeMesh, b: HalfEdgeMesh): HalfEdgeMesh {
    const r = exactBoolean(a, b, 'difference');
    if (r.kind !== 'exact') throw new Error(r.message);
    return r.mesh;
}

describe('a pocket up to the sharp edge of a hollow beside it', () => {
    // A block 10 by 10 by 6; a three-sided hole down from its top to z = 3, its edge at x = 5; a pocket from below up to z = 5.
    it.each<[string, number]>([['on its wall: they touch', 5], ['short of it', 4.5]])('%s', (_, wall) => {
        const hole = new HalfEdgeMesh();
        addPolygonPrismShell(hole, [new Vector3(5, 5, 3), new Vector3(8, 4, 3), new Vector3(8, 6, 3)], 4);
        const block = cut(box([0, 0, 0], [10, 10, 6]), hole);
        const left = cut(block, box([1, 2, -1], [wall, 8, 5]));
        expect(validateMesh(left, '+1', { expectClosed: true })).toEqual([]);
        expect(computeMassProperties(left).volume).toBeCloseTo(600 - 3 * 3 - (wall - 1) * 6 * 5, 9);
    });
});
