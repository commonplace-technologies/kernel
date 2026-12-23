/**
 * A preset's own K-factor (`kFactor`): read and checked by both library
 * readers, and kept when a sheet stock becomes a material and back.
 */
import { describe, expect, it } from 'vitest';
import { presetStock } from './Material.presets.testutil';
import { materialFromSheetStock, validateMaterial } from './Material';
import { validateSheetStock } from './SheetStock';

const al3 = presetStock('al-5052-3');

describe('kFactor on sheet stock and material presets', () => {
    it('reads a K-factor from 0 to ½ and refuses any other as invalid-field', () => {
        for (const k of [0, 0.33, 0.5]) {
            const s = validateSheetStock({ ...al3, kFactor: k });
            expect(s.ok && s.stock.kFactor).toBe(k);
            const m = validateMaterial({ ...materialFromSheetStock(al3), kFactor: k });
            expect(m.ok && m.material.kFactor).toBe(k);
        }
        for (const k of [-0.1, 0.6, Number.NaN, '0.4']) {
            const s = validateSheetStock({ ...al3, kFactor: k });
            expect(!s.ok && s.error.code).toBe('invalid-field');
            const m = validateMaterial({ ...materialFromSheetStock(al3), kFactor: k });
            expect(!m.ok && m.error.code).toBe('invalid-field');
        }
    });

    it('leaves kFactor out when the preset gives none, and carries it from stock to material', () => {
        const plain = validateSheetStock(al3);
        expect(plain.ok && 'kFactor' in plain.stock).toBe(false);
        expect(materialFromSheetStock({ ...al3, kFactor: 0.42 }).kFactor).toBe(0.42);
        expect('kFactor' in materialFromSheetStock(al3)).toBe(false);
    });
});
