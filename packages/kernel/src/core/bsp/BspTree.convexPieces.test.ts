/**
 * The BSP build keeps each side of a split polygon as one convex polygon,
 * not its fan of triangles. A triangle cut in two was three triangles, and
 * each was cut again further down, so the pieces of one input triangle
 * grew by about half at every plane that crossed it: Thingi10K 110905
 * (364 triangles, the corpus's box subtract) reached two million
 * fragments at one node and ran out of memory.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { buildBspTree, partitionNode, toRunList, type BspNode, type BspPolygon } from './BspTree';

const tri = (a: Vector3, b: Vector3, c: Vector3): BspPolygon => ({
    vertices: [a, b, c],
    normal: b.clone().sub(a).cross(c.clone().sub(a)).normalize(),
});

/** Polygons held in the whole tree's on-plane bins. */
function fragments(root: BspNode | null): number {
    let n = 0;
    const stack = root ? [root] : [];
    while (stack.length > 0) {
        const node = stack.pop()!;
        n += node.polygons.length;
        if (node.front) stack.push(node.front);
        if (node.back) stack.push(node.back);
    }
    return n;
}

describe('BSP split pieces', () => {
    it('keeps the side of a cut triangle that has four corners as one quad', () => {
        // The splitter is the plane x = 0; the triangle below crosses it with one corner in front.
        const splitter = tri(new Vector3(0, 0, 0), new Vector3(0, 1, 0), new Vector3(0, 0, 1));
        const cut = tri(new Vector3(1, 5, 5), new Vector3(-1, 4, 5), new Vector3(-1, 6, 6));
        const { front, back } = partitionNode(toRunList([splitter, cut]));
        expect(front.polys.map((p) => p.vertices.length)).toEqual([3]);
        expect(back.polys.map((p) => p.vertices.length)).toEqual([4]);
        expect(back.polys[0].normal).toBe(cut.normal);
    });

    it('keeps a soup of long thin triangles to a few thousand fragments', () => {
        // 200 slivers across a cube, each crossed by many of the others' planes.
        // Fanned, the same soup was 22,127 fragments; as convex pieces it is 3,134.
        let seed = 7;
        const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
        const polys: BspPolygon[] = [];
        for (let i = 0; i < 200; i++) {
            const a = new Vector3(rnd(), rnd(), rnd()).multiplyScalar(10);
            const b = new Vector3(rnd(), rnd(), rnd()).multiplyScalar(10);
            const c = a.clone().lerp(b, 0.5).add(new Vector3(rnd() - 0.5, rnd() - 0.5, rnd() - 0.5).multiplyScalar(2));
            polys.push(tri(a, b, c));
        }
        expect(fragments(buildBspTree(polys))).toBeLessThan(5000);
    });
});
