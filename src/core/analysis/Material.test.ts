import { describe, it, expect } from 'vitest';
import {
    bendRadiusAt, bendRadiusAtRadians, materialFromSheetStock, materialRoutes, readMaterialLibrary, strainLimitAt, strainLimitAtRadians, validateMaterialLibrary, validateMaterial,
    type MaterialSpec,
} from './Material';
import { presetStock } from './Material.presets.testutil';

const MM = 0.001;

/** A plywood-like rigid sheet. */
const sheet = {
    id: 'sheet', name: 'Sheet', direction: 'grain',
    stretch: { along: { tension: 0.001, compression: 0.001 }, across: { tension: 0.001, compression: 0.001 } },
    bend: { axisAlong: 0.6, axisAcross: 1.5 },
    seams: [{ type: 'butt', allowance: 0 }],
    stock: { form: 'sheet', length: 2.44, width: 1.22 },
    thickness: 6 * MM, kerf: 6 * MM,
};

/** A woven cloth: inextensible yarns, shears to a locking angle, limp. */
const cloth = {
    id: 'cloth', name: 'Cloth', direction: 'warp',
    stretch: { along: { tension: 0.002, compression: 0 }, across: { tension: 0.004, compression: 0 } },
    bias: { maxShearDegrees: 30 }, fiberStrain: 0,
    seams: [{ type: 'sewn', allowance: 15 * MM }],
    stock: { form: 'roll', width: 1.5 },
    thickness: 0.5 * MM, kerf: 0,
};

/** A coated membrane: tension only, compensated. */
const membrane = {
    id: 'membrane', name: 'Membrane', direction: 'warp',
    stretch: { along: { tension: 0.02, compression: 0 }, across: { tension: 0.04, compression: 0 } },
    compensation: { along: 0.01, across: 0.02, decompensateFixedEdges: true },
    seams: [{ type: 'welded', allowance: 50 * MM }],
    stock: { form: 'roll', width: 2.5, length: 100 },
    thickness: 1 * MM, kerf: 0,
};

const ok = (x: unknown): MaterialSpec => {
    const m = validateMaterial(x);
    if (!m.ok) throw new Error(m.error.message);
    return m.material;
};

/** The sentence a refused material reads as, or '' when it reads. */
const why = (x: unknown): string => {
    const m = validateMaterial(x);
    return m.ok ? '' : m.error.message;
};

describe('validateMaterial', () => {
    it('reads a sheet, a cloth and a membrane', () => {
        expect(ok(sheet).bend).toEqual({ axisAlong: 0.6, axisAcross: 1.5 });
        expect(ok(cloth).bias!.maxShearDegrees).toBeCloseTo(30, 10);
        expect(ok({ ...cloth, bias: { maxShearDegrees: 30 } }).bias).toEqual({ maxShearDegrees: 30 });
        expect(why({ ...cloth, bias: { maxShear: Math.PI / 6 } })).toMatch(/bias\.maxShearDegrees/);
        expect(ok(membrane).compensation).toEqual({ along: 0.01, across: 0.02, decompensateFixedEdges: true });
        expect(ok(membrane).stock).toEqual({ form: 'roll', width: 2.5, length: 100 });
    });

    it('keeps only the fields it knows', () => {
        expect(ok({ ...sheet, color: 'red' })).not.toHaveProperty('color');
        expect(ok(sheet)).not.toHaveProperty('bias');
    });

    it('names what is wrong', () => {
        expect(why(null)).toBe('A material must be an object.');
        expect(validateMaterial(null)).toMatchObject({ ok: false, error: { code: 'not-an-object' } });
        expect(why({ ...sheet, direction: 'diagonal' })).toMatch(/direction/);
        expect(why({ ...sheet, stretch: { ...sheet.stretch, along: { tension: 1, compression: 0 } } })).toMatch(/stretch\.along\.tension/);
        expect(why({ ...cloth, bias: { maxShearDegrees: 120 } })).toMatch(/bias\.maxShear/);
        expect(why({ ...sheet, seams: [] })).toMatch(/has no seams/);
        expect(why({ ...sheet, seams: [{ type: 'staple', allowance: 0 }] })).toMatch(/seams\.type must be/);
        expect(why({ ...sheet, stock: { form: 'sheet', length: 1, width: 2 } })).toMatch(/short side/);
        expect(why({ ...sheet, kerf: 0.7 })).toMatch(/nothing is left to cut/);
        expect(why({ ...sheet, thickness: 0 })).toMatch(/thickness/);
    });

    it('holds an isotropic material to equal limits both ways', () => {
        expect(why({ ...sheet, direction: 'none' })).toMatch(/bend radii must be equal/);
        const iso = { ...sheet, direction: 'none', bend: { axisAlong: 1, axisAcross: 1 } };
        expect(validateMaterial(iso).ok).toBe(true);
        const skew = { ...iso, stretch: { along: { tension: 0.001, compression: 0.001 }, across: { tension: 0.002, compression: 0.001 } } };
        expect(why(skew)).toMatch(/along and across stretch limits must be equal/);
    });
});

describe('materialRoutes', () => {
    it('picks the route from the properties, not a kind', () => {
        expect(materialRoutes(ok(sheet))).toEqual(['strips']);
        expect(materialRoutes(ok(cloth))).toEqual(['net', 'membrane']);
        expect(materialRoutes(ok(membrane))).toEqual(['membrane']);
    });

    it('a bias limit on extensible fibers is not a net', () => {
        expect(materialRoutes(ok({ ...cloth, fiberStrain: 0.05 }))).toEqual(['membrane']);
    });

    it('reads a library that still spells the key fibreStrain', () => {
        const { fiberStrain, ...rest } = cloth;
        expect(fiberStrain).toBe(0);
        expect(materialRoutes(ok({ ...rest, fibreStrain: 0.05 }))).toEqual(['membrane']);
        expect(materialRoutes(ok({ ...rest, fibreStrain: 0 }))).toEqual(['net', 'membrane']);
    });

    it('a material that bends and shears is tried both ways', () => {
        const lath = { ...cloth, stretch: sheet.stretch, bend: { axisAlong: 2, axisAcross: 3 } };
        expect(materialRoutes(ok(lath))).toEqual(['net', 'strips']);
    });
});

describe('limits by direction', () => {
    it('blends along and across by the angle, stricter when unknown', () => {
        const m = ok(membrane);
        expect(strainLimitAtRadians(m, 0).tension).toBeCloseTo(0.02, 12);
        expect(strainLimitAtRadians(m, Math.PI / 2).tension).toBeCloseTo(0.04, 12);
        expect(strainLimitAtRadians(m, Math.PI / 4).tension).toBeCloseTo(0.03, 12);
        expect(strainLimitAt(m, null).tension).toBe(0.02);
    });

    it('reads bend radii the same way; a limp material has none', () => {
        const s = ok(sheet);
        expect(bendRadiusAtRadians(s, 0)).toBeCloseTo(0.6, 12);
        expect(bendRadiusAtRadians(s, Math.PI / 2)).toBeCloseTo(1.5, 12);
        expect(bendRadiusAt(s, null)).toBe(1.5);
        expect(bendRadiusAtRadians(ok(cloth), 0)).toBe(0);
    });

    it('reads the angle in degrees as { grainDegrees }, as the radians did', () => {
        const m = ok(membrane), s = ok(sheet);
        expect(strainLimitAt(m, { grainDegrees: 90 })).toEqual(strainLimitAtRadians(m, Math.PI / 2));
        expect(strainLimitAt(m, { grainDegrees: 45 }).tension).toBeCloseTo(0.03, 12);
        expect(bendRadiusAt(s, { grainDegrees: 90 })).toBe(bendRadiusAtRadians(s, Math.PI / 2));
    });
});

describe('materialFromSheetStock', () => {
    it('describes a stock as a material that validates', () => {
        const stock = presetStock('ply-birch-6');
        const m = materialFromSheetStock(stock);
        expect(validateMaterial(JSON.parse(JSON.stringify(m)))).toEqual({ ok: true, material: m });
        expect(materialRoutes(m)).toEqual(['strips']);
        expect(bendRadiusAt(m, null)).toBe(Math.max(stock.minBendRadius.axisAlongGrain, stock.minBendRadius.axisAcrossGrain));
    });
});

describe('validateMaterialLibrary', () => {
    it('keeps good entries, reports bad and repeated ones', () => {
        const r = validateMaterialLibrary({ materials: [sheet, { ...cloth, kerf: -1 }, membrane, sheet] });
        expect(r.materials.map((m) => m.id)).toEqual(['sheet', 'membrane']);
        expect(r.errors.map((e) => e.index)).toEqual([1, 3]);
        expect(r.errors[1].reason).toMatch(/listed more than once/);
    });

    it('takes a bare array, and refuses anything else', () => {
        expect(validateMaterialLibrary([cloth]).materials).toHaveLength(1);
        expect(validateMaterialLibrary({ items: [] }).errors[0].index).toBe(-1);
    });

    it('is still read under its earlier name', () => {
        expect(readMaterialLibrary([cloth])).toEqual(validateMaterialLibrary([cloth]));
    });
});
