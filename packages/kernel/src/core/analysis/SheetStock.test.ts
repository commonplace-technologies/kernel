/**
 * ADR-113 D2 sheet stock and the D3 bend-radius margin (`SheetStock.ts`).
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { closeBottomFromNullFaceLoop } from '../half-edge/CuboidBuilder';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { loadHostPatchImpl } from '../half-edge/HostPatchCore';
import {
    bendMargin, checkCourseBend, checkFaceBend, maxCourseSize,
    checkSheetBuild, requiredBendRadius, validateSheetStock, type SheetStock,
} from './SheetStock';
import { presetStock, presetStocks } from './Material.presets.testutil';

beforeAll(async () => { await loadDevelopedArcEvaluator(); await loadHostPatchImpl(); });

const ply6 = presetStock('ply-birch-6');
const al3 = presetStock('al-5052-3');

/** A closed cylinder of `radius` about +z, and its curved wall faces. */
function cylinder(radius: number): { mesh: HalfEdgeMesh; walls: Face[] } {
    const mesh = new HalfEdgeMesh();
    const { face: disk } = mesh.makeCircleEdge(new Vector3(), radius, new Vector3(0, 0, 1));
    const rim = disk.outerLoop!.twin!;
    mesh.extrudeFace(disk, 2 * radius);
    closeBottomFromNullFaceLoop(mesh, rim);
    const walls = [...mesh.faces.values()].filter((f) => f.surface.kind === 'ruled');
    expect(walls.length).toBeGreaterThan(0);
    return { mesh, walls };
}

/** The sentence a refused stock reads as, or '' when it reads. */
const why = (x: unknown): string => {
    const s = validateSheetStock(x);
    return s.ok ? '' : s.error.message;
};

describe('the starter sheet stock', () => {
    it('every shipped stock is valid, metric and imperial both ship, and ids are unique', () => {
        const stocks = presetStocks();
        for (const s of stocks) expect(validateSheetStock(s)).toEqual({ ok: true, stock: s });
        expect(new Set(stocks.map((s) => s.id)).size).toBe(stocks.length);
        expect(presetStock('ply-birch-18').thickness).toBeCloseTo(0.018, 12);
        expect(presetStock('ply-3-4in').length).toBeCloseTo(8 * 0.3048, 12);
        expect(() => presetStock('nope')).toThrow();
    });

    it('plywood bends tighter about an axis along its face grain', () => {
        for (const s of presetStocks()) {
            if (s.grain === 'length') expect(s.minBendRadius.axisAlongGrain).toBeLessThan(s.minBendRadius.axisAcrossGrain);
        }
    });

    it('a project stock from JSON is read, and a malformed one says why', () => {
        const own = JSON.parse(JSON.stringify(ply6)) as unknown;
        expect(validateSheetStock(own)).toEqual({ ok: true, stock: ply6 });
        expect(why({ ...ply6, width: 3 })).toMatch(/short side/);
        expect(why({ ...ply6, thickness: -1 })).toMatch(/thickness/);
        expect(why({ ...ply6, grain: 'diagonal' })).toMatch(/grain/);
        expect(why({ ...al3, minBendRadius: { axisAlongGrain: 1, axisAcrossGrain: 2 } })).toMatch(/equal/);
        expect(why({ ...ply6, kerf: 1 })).toMatch(/kerf/);
        expect(why(null)).toMatch(/object/);
    });
});

describe('requiredBendRadius and bendMargin', () => {
    const { axisAlongGrain: along, axisAcrossGrain: across } = ply6.minBendRadius;

    it('reads the along-grain radius at 0, the across-grain one at π/2, monotone between', () => {
        expect(requiredBendRadius(ply6, 0)).toBeCloseTo(along, 12);
        expect(requiredBendRadius(ply6, Math.PI / 2)).toBeCloseTo(across, 12);
        let last = 0;
        for (let k = 0; k <= 16; k++) {
            const r = requiredBendRadius(ply6, (k / 16) * (Math.PI / 2));
            expect(r).toBeGreaterThanOrEqual(last);
            last = r;
        }
    });

    it('reads the angle in degrees as { grainDegrees }, as the radians did', () => {
        expect(requiredBendRadius(ply6, { grainDegrees: 90 })).toBe(requiredBendRadius(ply6, Math.PI / 2));
        expect(bendMargin(ply6, 10, { grainDegrees: 30 })).toEqual(bendMargin(ply6, 10, Math.PI / 6));
    });

    it('an unknown grain, or stock without grain, reads the stricter radius', () => {
        expect(requiredBendRadius(ply6, null)).toBe(across);
        expect(requiredBendRadius(al3, 0)).toBe(al3.minBendRadius.axisAcrossGrain);
    });

    it('margin is radius / required − 1; at the limit it is 0 and passes', () => {
        expect(bendMargin(ply6, 2 * along, 0).margin).toBeCloseTo(1, 12);
        expect(bendMargin(ply6, along, 0).ok).toBe(true);
        expect(bendMargin(ply6, along * (1 - 1e-6), 0).ok).toBe(false);
        expect(bendMargin(ply6, Infinity, null)).toMatchObject({ margin: Infinity, ok: true });
    });
});

describe('maxCourseSize', () => {
    it('keeps a kerf clear of each sheet edge, and turns with the grain', () => {
        const along = maxCourseSize(ply6, 'along-course');
        expect(along.width).toBeCloseTo(ply6.width - 2 * ply6.kerf, 12);
        expect(along.length).toBeCloseTo(ply6.length - 2 * ply6.kerf, 12);
        const across = maxCourseSize(ply6, 'across-course');
        expect(across).toEqual({ width: along.length, length: along.width });
    });

    it('stock with no grain always runs the course along the sheet', () => {
        expect(maxCourseSize(al3, 'across-course')).toEqual(maxCourseSize(al3, 'along-course'));
    });
});

describe('checkFaceBend', () => {
    it('a cylinder reads its radius and its axis as the bend axis', () => {
        const { mesh, walls } = cylinder(1);
        for (const w of walls) {
            const c = checkFaceBend(mesh, w, ply6, { grain: { x: 0, y: 0, z: 1 } })!;
            expect(c).not.toBeNull();
            expect(c.tightestRadius).toBeCloseTo(1, 2);
            expect(Math.abs(c.bendAxis![2])).toBeCloseTo(1, 6);
            expect(c.axisAngleToGrain).toBeCloseTo(0, 6);
            expect(c.required).toBeCloseTo(ply6.minBendRadius.axisAlongGrain, 6);
            expect(c.ok).toBe(true);
        }
    });

    it('the same cylinder with the grain around it, or grain not known, is too tight for 6 mm ply', () => {
        const { mesh, walls } = cylinder(1);
        for (const w of walls) {
            const around = checkFaceBend(mesh, w, ply6, { grain: { x: 1, y: 0, z: 0 } })!;
            expect(around.ok).toBe(false);
            expect(around.required).toBeCloseTo(ply6.minBendRadius.axisAcrossGrain, 6);
            expect(around.margin).toBeCloseTo(1 / ply6.minBendRadius.axisAcrossGrain - 1, 2);
            expect(checkFaceBend(mesh, w, ply6)!.ok).toBe(false);
        }
    });

    it('scales: a cylinder 1000× larger reads 1000× the radius', () => {
        const { mesh, walls } = cylinder(1000);
        for (const w of walls) expect(checkFaceBend(mesh, w, al3)!.tightestRadius / 1000).toBeCloseTo(1, 2);
    });

    it('a flat face reads no bend and passes', () => {
        const { mesh } = cylinder(1);
        const cap = [...mesh.faces.values()].find((f) => f.surface.kind === 'planar')!;
        expect(checkFaceBend(mesh, cap, ply6)).toMatchObject({ ok: true, tightestRadius: Infinity, at: null });
    });
});

describe('checkCourseBend', () => {
    it('reports every piece and the worst; one piece too tight fails the course', () => {
        const big = cylinder(4), small = cylinder(1);
        const z = { x: 0, y: 0, z: 1 };
        const stock: SheetStock = ply6;
        const one = checkCourseBend(big.mesh, big.walls, stock, () => z);
        expect(one.ok).toBe(true);
        expect(one.pieces).toHaveLength(big.walls.length);
        // Grain around the drum: 4 m passes 6 mm ply's 1.52 m across-grain radius, 1 m does not.
        const around = () => ({ x: 1, y: 0, z: 0 });
        expect(checkCourseBend(big.mesh, big.walls, stock, around).ok).toBe(true);
        const bad = checkCourseBend(small.mesh, small.walls, stock, around);
        expect(bad.ok).toBe(false);
        expect(bad.worst!.margin).toBeLessThan(0);
        expect(checkCourseBend(big.mesh, [], stock, () => z)).toMatchObject({ ok: false, worst: null });
    });
});

describe('checkSheetBuild', () => {
    it('a bent sheet gets a bend check; a flat one passes; the class comes with it', () => {
        const { mesh, walls } = cylinder(1);
        const wall = checkSheetBuild(mesh, walls[0], ply6, { grain: { x: 0, y: 0, z: 1 } })!;
        expect(wall.buildClass).toBe('developable');
        expect(wall.bend!.ok).toBe(true);
        const cap = [...mesh.faces.values()].find((f) => f.surface.kind === 'planar')!;
        expect(checkSheetBuild(mesh, cap, ply6)).toMatchObject({ buildClass: 'planar', bend: { ok: true } });
    });
});
