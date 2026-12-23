/**
 * A preset's fold limit (`MaterialSpec.fold`, `SheetStock.minFoldRadius`)
 * and its springback properties (`yieldStrength`, `elasticModulus`): read
 * and checked by both library readers, and kept when a sheet stock
 * becomes a material and back.
 */
import { describe, expect, it } from 'vitest';
import { presetMaterial, presetStock } from './Material.presets.testutil';
import { materialFromSheetStock, sheetStockFromMaterial, validateMaterial } from './Material';
import { validateSheetStock } from './SheetStock';

const al2 = presetStock('al-5052-2');
const ply = presetStock('ply-birch-6');

describe('the fold limit on sheet stock and material presets', () => {
    it('reads a fold radius of 0 or more, both ways, and refuses any other as invalid-field', () => {
        for (const r of [0, 0.002]) {
            const s = validateSheetStock({ ...al2, minFoldRadius: { axisAlongGrain: r, axisAcrossGrain: r } });
            expect(s.ok && s.stock.minFoldRadius).toEqual({ axisAlongGrain: r, axisAcrossGrain: r });
            const m = validateMaterial({ ...materialFromSheetStock(al2), fold: { axisAlong: r, axisAcross: r } });
            expect(m.ok && m.material.fold).toEqual({ axisAlong: r, axisAcross: r });
        }
        for (const bad of [-1, Number.NaN, '1']) {
            const s = validateSheetStock({ ...al2, minFoldRadius: { axisAlongGrain: bad, axisAcrossGrain: 0 } });
            expect(!s.ok && s.error.code).toBe('invalid-field');
            const m = validateMaterial({ ...materialFromSheetStock(al2), fold: { axisAlong: bad, axisAcross: 0 } });
            expect(!m.ok && m.error.code).toBe('invalid-field');
        }
        // A stock with no grain folds alike every way.
        const uneven = validateSheetStock({ ...al2, minFoldRadius: { axisAlongGrain: 0.002, axisAcrossGrain: 0.003 } });
        expect(!uneven.ok && uneven.error.code).toBe('inconsistent-fields');
    });

    it('carries the fold limit and the springback properties from stock to material and back', () => {
        const stock = { ...al2, minFoldRadius: { axisAlongGrain: 0.002, axisAcrossGrain: 0.002 }, yieldStrength: 193e6, elasticModulus: 70e9 };
        const m = materialFromSheetStock(stock);
        expect(m).toMatchObject({ fold: { axisAlong: 0.002, axisAcross: 0.002 }, yieldStrength: 193e6, elasticModulus: 70e9 });
        const back = sheetStockFromMaterial(m);
        expect(back.ok && back.stock).toMatchObject({ minFoldRadius: stock.minFoldRadius, yieldStrength: 193e6, elasticModulus: 70e9 });
    });

    it('leaves the fold limit out of a stock that does not fold (plywood)', () => {
        expect('minFoldRadius' in ply).toBe(false);
        expect('fold' in materialFromSheetStock(ply)).toBe(false);
    });

    it('refuses a yield strength or modulus that is not a stress more than 0', () => {
        for (const k of ['yieldStrength', 'elasticModulus']) {
            const s = validateSheetStock({ ...al2, [k]: 0 });
            expect(!s.ok && s.error.code).toBe('invalid-field');
            const m = validateMaterial({ ...materialFromSheetStock(al2), [k]: -5 });
            expect(!m.ok && m.error.code).toBe('invalid-field');
        }
    });
});

describe('the starter libraries\' fold limits', () => {
    it('fold metal and hot-bent acrylic to a radius, paper, board and polycarbonate to a crease, and plywood and cold acrylic not at all', () => {
        expect(presetMaterial('al-5052-2').fold).toEqual({ axisAlong: 0.003, axisAcross: 0.003 });
        expect(presetMaterial('al-5052-3').fold).toEqual({ axisAlong: 0.0045, axisAcross: 0.0045 });
        expect(presetMaterial('bond-20lb-letter').fold).toEqual({ axisAlong: 0, axisAcross: 0 });
        expect(presetMaterial('acrylic-3-line-bent').fold).toEqual({ axisAlong: 0.006, axisAcross: 0.006 });
        expect(presetMaterial('board-300gsm-a3').fold).toEqual({ axisAlong: 0, axisAcross: 0 });
        expect(presetMaterial('polycarbonate-3')).toMatchObject({ bend: { axisAlong: 0.3 }, fold: { axisAlong: 0 } });
        for (const id of ['ply-birch-6', 'acrylic-3']) expect(presetMaterial(id).fold).toBeUndefined();
    });

    it('fold metal well inside the radius it bends to and springs back from', () => {
        for (const id of ['al-5052-2', 'al-5052-3']) {
            const m = presetMaterial(id);
            expect(m.fold!.axisAlong).toBeLessThan(m.bend!.axisAlong / 10);
        }
    });
});
