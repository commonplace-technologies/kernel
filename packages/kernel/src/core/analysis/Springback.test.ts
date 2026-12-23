/**
 * Springback (the elastic estimate of pure bending): the angle and radius
 * a brake forms a bend to, so that it opens to the bend as drawn.
 */
import { describe, expect, it } from 'vitest';
import { springback } from './Springback';
import { presetStock } from './Material.presets.testutil';

const mildSteel = { thickness: 0.002, kFactor: 0.325, yieldStrength: 250e6, elasticModulus: 200e9 };

describe('springback', () => {
    it('forms 2 mm mild steel at r 2 mm, 90°, to 90.25° round 1.993 mm', () => {
        const s = springback(mildSteel, { degrees: 90, radius: 0.002 })!;
        expect(s.formDegrees).toBeCloseTo(90.25, 2);
        expect(s.formRadius).toBeCloseTo(0.0019925, 7);
    });

    it('solves the springback cubic, and keeps the neutral layer\'s length', () => {
        const { thickness: t, yieldStrength: Y, elasticModulus: E, kFactor: K } = mildSteel;
        for (const radius of [0.0005, 0.002, 0.02, 0.2]) {
            const s = springback(mildSteel, { degrees: 90, radius })!;
            const x = (s.formRadius * Y) / (E * t);
            expect(s.formRadius / radius).toBeCloseTo(4 * x ** 3 - 3 * x + 1, 8);
            expect(s.formDegrees * (s.formRadius + K * t)).toBeCloseTo(90 * (radius + K * t), 9);
            expect(s.formRadius).toBeLessThan(radius);
            expect(s.formDegrees).toBeGreaterThan(90);
        }
    });

    it('springs back more at a wider radius, and more in aluminum than in steel', () => {
        expect(springback(mildSteel, { degrees: 90, radius: 0.02 })!.formDegrees).toBeCloseTo(93.26, 2);
        const al = presetStock('al-5052-2');
        expect(springback({ ...al, kFactor: 0.325 }, { degrees: 90, radius: 0.002 })!.formDegrees).toBeCloseTo(90.56, 2);
    });

    it('forms a sharp bend as drawn', () => {
        expect(springback({ ...mildSteel, kFactor: 0 }, { degrees: 90, radius: 0 })).toEqual({ formDegrees: 90, formRadius: 0 });
    });

    it('has no reading without a yield strength and modulus, or for a bend out of range', () => {
        expect(springback({ thickness: 0.002 }, { degrees: 90, radius: 0.002 })).toBeNull();
        expect(springback(presetStock('ply-birch-6'), { degrees: 90, radius: 0.002 })).toBeNull();
        expect(springback(mildSteel, { degrees: 0, radius: 0.002 })).toBeNull();
        expect(springback(mildSteel, { degrees: 90, radius: -1 })).toBeNull();
        expect(springback({ ...mildSteel, elasticModulus: 0 }, { degrees: 90, radius: 0.002 })).toBeNull();
    });
});
