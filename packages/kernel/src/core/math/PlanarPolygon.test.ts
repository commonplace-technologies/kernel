import { describe, expect, it } from 'vitest';
import { Vector3 } from './linear';
import { insideLongRingUv, insideRingUv, newellUnitIndexed, newellVector, shoelaceArea, shoelaceAreaUv } from './PlanarPolygon';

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

    it('gives the same answer with the ring binned, at points on its corners and edges too', () => {
        // A long star-shaped ring wound many times round, as a thread's trim is, with corners on a coarse grid
        // so points share their v with corners and lie on edges.
        let seed = 7;
        const rand = (): number => ((seed = (seed * 16807) % 2147483647) / 2147483647);
        const ring: [number, number][] = [];
        for (let i = 0; i < 3000; i++) {
            const t = (i / 3000) * 2 * Math.PI, r = 0.3 + 0.2 * Math.round(rand() * 8) / 8;
            ring.push([Math.round((0.5 + r * Math.cos(t)) * 64) / 64, Math.round((0.5 + r * Math.sin(37 * t) * 0.9) * 64) / 64]);
        }
        const flat: [number, number][] = Array.from({ length: 100 }, (_, i) => [i, 1]);
        const odd: [number, number][] = [...ring.slice(0, 99), [Number.NaN, 0.5]];
        let agree = 0;
        for (let i = 0; i < 20000; i++) {
            const u = i % 3 === 0 ? ring[i % ring.length][0] : Math.round(rand() * 80) / 64 - 0.1;
            const v = i % 2 === 0 ? ring[(i * 7) % ring.length][1] : rand() * 1.2 - 0.1;
            for (const r of [ring, flat, odd]) if (insideLongRingUv(u, v, r) === insideRingUv(u, v, r)) agree++;
        }
        expect(agree).toBe(60000);
        expect(insideLongRingUv(0.5, Number.NaN, ring)).toBe(insideRingUv(0.5, Number.NaN, ring));
    }, 30_000); // 60,000 reads of a 3,000-corner ring by the unbinned reference: about 5.7 s on a small machine, past the 5 s default
});
