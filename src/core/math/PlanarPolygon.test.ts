import { describe, expect, it } from 'vitest';
import { Vector3 } from './linear';
import { insideRingUv, newellUnitIndexed, newellVector, shoelaceArea, shoelaceAreaUv } from './PlanarPolygon';

describe('PlanarPolygon', () => {
    const square = [new Vector3(0, 0, 0), new Vector3(2, 0, 0), new Vector3(2, 2, 0), new Vector3(0, 2, 0)];

    it("gives Newell's vector: twice the vector area, along the right-hand normal", () => {
        const n = newellVector(square);
        expect([n.x, n.y, n.z]).toEqual([0, 0, 8]);
        const back = newellVector([...square].reverse());
        expect([back.x, back.y, back.z]).toEqual([0, 0, -8]);
        const tilted = newellVector(square.map((p) => new Vector3(p.z, p.x, p.y)));
        expect([tilted.x, tilted.y, tilted.z]).toEqual([8, 0, 0]);
    });

    it('gives the zero vector for too few points', () => {
        for (const pts of [[], square.slice(0, 1), square.slice(0, 2)]) {
            const n = newellVector(pts);
            expect(n.length()).toBe(0);
        }
    });

    it('gives the unit Newell normal of an indexed loop', () => {
        const flat = new Float64Array(square.flatMap((p) => [p.x, p.y, p.z]));
        expect(newellUnitIndexed(flat, [0, 1, 2, 3])).toEqual([0, 0, 1]);
        expect(newellUnitIndexed(flat, [3, 2, 1, 0])).toEqual([0, 0, -1]);
        expect(newellUnitIndexed(flat, [0, 1])).toEqual([0, 0, 0]);
    });

    it('gives the shoelace signed area, positive counter-clockwise', () => {
        const xy = square.map((p) => ({ x: p.x, y: p.y }));
        expect(shoelaceArea(xy)).toBe(4);
        expect(shoelaceArea([...xy].reverse())).toBe(-4);
        const uv = square.map((p) => [p.x, p.y] as const);
        expect(shoelaceAreaUv(uv)).toBe(4);
        expect(shoelaceAreaUv([...uv].reverse())).toBe(-4);
        expect(shoelaceAreaUv([])).toBe(0);
    });

    it('tells inside from outside by the crossing-number test', () => {
        const ring = [[0, 0], [2, 0], [2, 2], [0, 2]] as const;
        expect(insideRingUv(1, 1, ring)).toBe(true);
        expect(insideRingUv(3, 1, ring)).toBe(false);
        expect(insideRingUv(1, -1, ring)).toBe(false);
        expect(insideRingUv(1, 1, [...ring].reverse())).toBe(true);
        expect(insideRingUv(1, 1, [])).toBe(false);
    });
});
