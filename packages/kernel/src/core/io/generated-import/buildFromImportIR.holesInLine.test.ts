/**
 * A flat face whose holes have sides on one line (two slots side by side,
 * square to one edge): earcut bridges one hole to the next along that line
 * and lays a triangle's side over the corners between them, so the slot
 * walls meet the face along an edge it does not have. The face's triangles
 * are fanned at those corners (`splitAtPointsOnSides`) and the solid closes.
 */
import { describe, expect, it } from 'vitest';
import { earcut } from '../../math/earcut';
import { buildDefinitions } from './buildFromImportIR';
import { splitAtPointsOnSides } from './ringTriangulation';
import type { ImportFace, ImportIR, Vec3 } from './ImportIR';
import { validateMesh } from '../../half-edge/MeshValidator';

/** Sides of `tris` with a point of `flat` strictly inside them. */
function pointsOnSides(tris: number[], flat: number[]): number {
    const n = flat.length / 2;
    let hits = 0;
    for (let k = 0; k < tris.length; k += 3) for (let e = 0; e < 3; e++) {
        const a = tris[k + e], b = tris[k + ((e + 1) % 3)];
        const dx = flat[b * 2] - flat[a * 2], dy = flat[b * 2 + 1] - flat[a * 2 + 1];
        for (let i = 0; i < n; i++) {
            if (i === a || i === b) continue;
            const px = flat[i * 2] - flat[a * 2], py = flat[i * 2 + 1] - flat[a * 2 + 1];
            const t = (px * dx + py * dy) / (dx * dx + dy * dy);
            if (t > 1e-9 && t < 1 - 1e-9 && Math.abs(px * dy - py * dx) < 1e-12) hits++;
        }
    }
    return hits;
}

/** A 10 × 4 outline with two 2 × 1 slots whose near sides lie on `y = 1`. */
const SLOTS = [[1, 3], [5, 7]];
const flatFace = (): number[] => [0, 0, 10, 0, 10, 4, 0, 4, ...SLOTS.flatMap(([a, b]) => [a, 1, a, 2, b, 2, b, 1])];

describe('a flat face whose holes have sides on one line', () => {
    it('earcut lays a side over the corners between them; fanned, none is left', () => {
        const flat = flatFace();
        const tris = earcut(flat, [4, 8], 2);
        expect(pointsOnSides(tris, flat)).toBeGreaterThan(0);
        const split = splitAtPointsOnSides(tris, flat);
        expect(pointsOnSides(split, flat)).toBe(0);
        // The same area, every triangle counter-clockwise as earcut's are.
        const area = (t: number[]) => {
            let s = 0;
            for (let k = 0; k < t.length; k += 3) {
                const [a, b, c] = [t[k], t[k + 1], t[k + 2]];
                s += ((flat[b * 2] - flat[a * 2]) * (flat[c * 2 + 1] - flat[a * 2 + 1]) - (flat[b * 2 + 1] - flat[a * 2 + 1]) * (flat[c * 2] - flat[a * 2])) / 2;
            }
            return s;
        };
        expect(Math.abs(area(split))).toBeCloseTo(Math.abs(area(tris)), 12);
        expect(Math.abs(area(split))).toBeCloseTo(40 - 4, 12);
    });

    it('a slab with two such slots through it builds closed', () => {
        const at = (z: number) => (p: number[]): Vec3 => [p[0], p[1], z];
        const outline = [[0, 0], [10, 0], [10, 4], [0, 4]];
        const slot = ([a, b]: number[]) => [[a, 1], [a, 2], [b, 2], [b, 1]];
        const faces: ImportFace[] = [
            { outer: outline.map(at(1)), holes: SLOTS.map((s) => slot(s).map(at(1))) },
            { outer: [...outline].reverse().map(at(0)), holes: SLOTS.map((s) => [...slot(s)].reverse().map(at(0))) },
        ];
        const wall = (p: number[], q: number[]): ImportFace => ({ outer: [at(0)(p), at(0)(q), at(1)(q), at(1)(p)] });
        for (let i = 0; i < 4; i++) faces.push(wall(outline[i], outline[(i + 1) % 4]));
        for (const s of SLOTS) { const r = slot(s); for (let i = 0; i < 4; i++) faces.push(wall(r[i], r[(i + 1) % 4])); }
        const ir: ImportIR = {
            irVersion: 1, units: { unit: 'm', basis: 'test' }, format: 'test', instances: [], notLoaded: [],
            definitions: [{ id: 'd', name: 'Slab', faces }],
        };
        const [b] = buildDefinitions(ir);
        expect(b.status, `${b.reason}: ${b.detail}`).toBe('built');
        expect(validateMesh(b.mesh!, '+1', { expectClosed: true })).toEqual([]);
    });
});
