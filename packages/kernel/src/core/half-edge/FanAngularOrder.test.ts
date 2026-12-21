/**
 * The vertex fan sort is exact. Two wires
 * whose directions `atan2` rounds to one angle tied in the float sort and
 * kept their insertion order, so drawing them in the other order put them
 * in the ring the wrong way round. The ring's order is checked against
 * the exact order of the darts (BigInt oracle, `ExactOracle.testutil.ts`).
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type HalfEdge, type Vertex } from './HalfEdgeMesh';
import { collectVertexRing } from './VertexRing';
import { big, sgn } from '../math/ExactOracle.testutil';
import { validateMesh } from './MeshValidator';
import { box, FRAMES as BOX_FRAMES } from './PlaneResolve.testutil';

/** Exact `atan2` order of 2D directions: half-planes, then the cross product. */
function exactCcw(ds: ReadonlyArray<readonly [number, number]>): number[] {
    const cls = ([x, y]: readonly [number, number]) => (y < 0 ? 0 : y > 0 ? 2 : x >= 0 ? 1 : 3);
    return ds.map((_, i) => i).sort((i, j) => {
        const ci = cls(ds[i]), cj = cls(ds[j]);
        if (ci !== cj) return ci - cj;
        return sgn(big(ds[j][0]) * big(ds[i][1]) - big(ds[j][1]) * big(ds[i][0]));
    });
}

/** Is `ring` (indices) a rotation of `order`, or of its reverse? */
function sameCycle(ring: number[], order: number[]): boolean {
    const rots = (o: number[]) => o.map((_, k) => [...o.slice(k), ...o.slice(0, k)].join());
    const r = ring.join();
    return rots(order).includes(r) || rots([...order].reverse()).includes(r);
}

function fan(center: Vector3, dirs: ReadonlyArray<readonly [number, number]>, insertion: number[]): number[] {
    const mesh = new HalfEdgeMesh();
    const c: Vertex = mesh.addVertex(center.clone());
    const index = new Map<HalfEdge, number>();
    for (const i of insertion) {
        const { edge } = mesh.makeEdgeVertex(c, new Vector3(center.x + dirs[i][0], center.y + dirs[i][1], center.z));
        index.set(edge, i);
    }
    return collectVertexRing(c, 1000, 'test').map((h) => {
        const i = index.get(h) ?? index.get(h.twin!);
        if (i === undefined) throw new Error('unknown dart');
        return i;
    });
}

describe('vertex fan sort, exact angular order', () => {
    // d0 and d1 differ in direction by less than atan2's resolution.
    const dirs: Array<readonly [number, number]> = [
        [1.5141868219539103, 0.3993818547258212],
        [1.9594606781558583, 0.5168272689722448],
        [-1, 0.25],
        [0.125, -1],
    ];

    it('the two near-collinear darts are distinct to the oracle and one angle to atan2', () => {
        expect(Math.atan2(dirs[0][1], dirs[0][0])).toBe(Math.atan2(dirs[1][1], dirs[1][0]));
        expect(sgn(big(dirs[0][0]) * big(dirs[1][1]) - big(dirs[0][1]) * big(dirs[1][0]))).toBe(1);
    });

    for (const insertion of [[0, 1, 2, 3], [1, 0, 2, 3], [2, 3, 1, 0], [3, 1, 2, 0]]) {
        it(`a wire fan drawn in the order ${insertion.join(',')} has the exact cyclic order`, () => {
            const ring = fan(new Vector3(0, 0, 0), dirs, insertion);
            expect(sameCycle(ring, exactCcw(dirs)), `ring ${ring.join(',')}`).toBe(true);
        });
    }
});

describe('wires at a corner of a solid, in one face: exact order in the face', () => {
    // Two wires drawn from a box's top corner into its top face, in
    // directions atan2 rounds to one angle: the float key tied, so the
    // ring kept the order they were drawn in.
    const d1 = [-1.5141868219539103, -0.3993818547258212] as const;
    const d2 = [-1.9594606781558583, -0.5168272689722448] as const;

    function ringAtCorner(firstD1: boolean): string {
        const mesh = box(BOX_FRAMES[0]);
        const corner = [...mesh.vertices.values()].find((v) => v.position.equals(new Vector3(1, 1, 1)))!;
        const c = corner.position;
        const tip = (d: readonly [number, number]) => mesh.addVertex(new Vector3(c.x + d[0] * 0.3, c.y + d[1] * 0.3, c.z));
        const a = tip(d1), b = tip(d2);
        for (const w of firstD1 ? [a, b] : [b, a]) mesh.makeFaceEdge(corner, w);
        expect(validateMesh(mesh)).toEqual([]);
        return collectVertexRing(corner, 1000, 'test')
            .map((h) => (h.vertex === a ? '1' : h.vertex === b ? '2' : 'f')).join('');
    }

    it('the two directions are distinct to the oracle and one angle to atan2', () => {
        expect(Math.atan2(d1[1], d1[0])).toBe(Math.atan2(d2[1], d2[0]));
        expect(sgn(big(d1[0]) * big(d2[1]) - big(d1[1]) * big(d2[0]))).toBe(1);
    });

    it('the ring is the same whichever wire is drawn first', () => {
        expect(ringAtCorner(true)).toBe(ringAtCorner(false));
    });
});
