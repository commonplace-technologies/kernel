// Drawing, sweeping and unfolding at survey coordinates give the answers
// they give at the origin (#1763) (#1764) (#1768). Each read its
// tolerance or its differences against the distance from the world origin
// instead of the part's own size or a point of the part.
import { describe, expect, it } from 'vitest';
import { Model, draw, loadKernel, query, sweep, validate } from '../kernel/core';
import { foldCurvedCrease, unfold } from '../kernel/experimental';

type P3 = [number, number, number];

/** The area of a closed polygon on the page. */
function area(loop: readonly (readonly [number, number])[]): number {
    let a = 0;
    for (let i = 0; i < loop.length; i++) {
        const [px, py] = loop[i], [qx, qy] = loop[(i + 1) % loop.length];
        a += px * qy - qx * py;
    }
    return Math.abs(a) / 2;
}

describe('far from the origin', () => {
    it('a line across a sheet drawn in millimeters at a survey site splits it, with no stray corners (1763)', async () => {
        await loadKernel();
        for (const o of [[0, 0, 0], [487_647_000, 4_398_512_000, 1_609_000]]) {
            const P = (x: number, y: number): P3 => [o[0] + x, o[1] + y, o[2]];
            const m = new Model();
            const sheet = await draw.rectangle(m, { corners: [P(0, 0), P(1000, 0), P(1000, 500), P(0, 500)] });
            expect(sheet.ok).toBe(true);
            expect((await draw.line(m, { points: [P(500, 0), P(500, 500)] })).ok).toBe(true);
            const q = query(m);
            expect(q.faceIds()).toHaveLength(2);
            expect(q.vertexIds()).toHaveLength(6);
            expect((await validate(m)).problems).toEqual([]);
        }
    });

    it('a circle and a square swept along short level paths near a northing of 1e7 make their solids (1764)', async () => {
        await loadKernel();
        const o = [612_011, 9_874_559, 4_300];
        const P = (x: number, y: number, z: number): P3 => [o[0] + x, o[1] + y, o[2] + z];
        const cases: { shape: 'circle' | 'square'; path: P3[]; faces: number; volume: number }[] = [
            { shape: 'circle', path: [P(0, 0, 1), P(0.5, 0, 1)], faces: 6, volume: Math.PI * 0.0625 * 0.5 },
            { shape: 'circle', path: [P(0, 0, 1), P(0.4, 0.3, 1)], faces: 6, volume: Math.PI * 0.0625 * 0.5 },
            { shape: 'circle', path: [P(0, 0, 1), P(0.5, 0, 1), P(0.5, 0.5, 1)], faces: 10, volume: Math.PI * 0.0625 },
            { shape: 'square', path: [P(0, 0, 1), P(0.5, 0, 1), P(0.5, 0.5, 1)], faces: 10, volume: 0.25 },
        ];
        for (const c of cases) {
            const m = new Model();
            const profile = c.shape === 'circle'
                ? await draw.circle(m, { center: P(0, 0, 0), radius: 0.25, normal: [0, 0, 1] })
                : await draw.rectangle(m, { corners: [P(-0.25, -0.25, 0), P(0.25, -0.25, 0), P(0.25, 0.25, 0), P(-0.25, 0.25, 0)] });
            const path = await draw.line(m, { points: c.path });
            if (!profile.ok || !path.ok) throw new Error('the drawing did not build');
            const r = await sweep(m, { profileFaceId: profile.created.faces[0], pathEdgeIds: path.created.halfEdges });
            expect(r.ok).toBe(true);
            const q = query(m);
            expect(q.faceIds()).toHaveLength(c.faces);
            const shells = q.massProperties()!.shells!;
            expect(shells).toHaveLength(1);
            expect(shells[0].volume!).toBeCloseTo(c.volume, 6);
            expect((await validate(m)).problems).toEqual([]);
        }
    });

    it('a curved fold unfolds to the sheet it was folded from at any site (1768)', async () => {
        await loadKernel();
        for (const o of [[0, 0, 0], [100_000, 100_000, 0], [612_499, 9_874_222, 4_300]]) {
            const P = (x: number, y: number): P3 => [o[0] + x, o[1] + y, o[2]];
            const m = new Model();
            await draw.rectangle(m, { corners: [P(0, 0), P(3, 0), P(3, 1.5), P(0, 1.5)] });
            await draw.curve(m, { controls: [P(1.5, 0), P(1.875, 0.5), P(1.875, 1), P(1.5, 1.5)] });
            const q0 = query(m);
            const crease = q0.edgeIds().find((e) => { const r = q0.edge(e)!; return r.curve !== 'line' && r.faceIds.length === 2; })!;
            expect((await foldCurvedCrease(m, { creaseEdgeId: crease, degrees: -90 })).ok).toBe(true);
            const pattern = unfold(m);
            expect(pattern.refused).toEqual([]);
            // Every strip develops exactly, as it does at the origin.
            const pieces = pattern.islands.flatMap((i) => i.pieces);
            let flat = 0;
            for (const piece of pieces) piece.loops.forEach((loop, i) => { flat += (i === 0 ? 1 : -1) * area(loop); });
            // 4.5 within the curved faces' chord sag, at the origin and far from it alike.
            expect(Math.abs(flat - 4.5)).toBeLessThan(2e-6);
            expect(Math.abs(query(m).massProperties()!.area! - 4.5)).toBeLessThan(2e-6);
        }
    });
});
