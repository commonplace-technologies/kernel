import { describe, expect, it } from 'vitest';
import {
    bendAllowance,
    bendDeduction,
    bendOffset,
    dinKFactor,
    insideDepth,
    isBendTable,
    moldFlatLength,
    setback,
    tableKFactor,
} from './BendAllowance';

const DEG = Math.PI / 180;

/** Rotate (x, z) by θ, taking +x towards +z. */
function rot(theta: number, [x, z]: readonly [number, number], about: readonly [number, number] = [0, 0]): [number, number] {
    const c = Math.cos(theta);
    const s = Math.sin(theta);
    const dx = x - about[0];
    const dz = z - about[1];
    return [about[0] + c * dx - s * dz, about[1] + s * dx + c * dz];
}

describe('BendAllowance (ADR-135 D4)', () => {
    it('a 90° bend of 2 mm plate, r = 3, K = 0.33: BA 5.749, outside setback 5, BD 4.251', () => {
        const theta = 90 * DEG;
        expect(bendAllowance(theta, 3, 2, 0.33)).toBeCloseTo(5.7491, 4);
        expect(setback(theta, 3, 2)).toBeCloseTo(5, 12);
        expect(setback(theta, 3, 0)).toBeCloseTo(3, 12);
        expect(bendDeduction(theta, 3, 2, 0.33, 2)).toBeCloseTo(4.2509, 4);
    });

    // The handbook rounds π/180 to 0.017453, so agreement is to 1e-4.
    it("agrees with the handbook form BA = (0.017453·r + 0.0078·t)·degrees (K = 0.4469)", () => {
        const r = 0.125;
        const t = 0.0625;
        const K = 0.0078 / 0.017453;
        for (const deg of [30, 90, 135]) {
            expect(bendAllowance(deg * DEG, r, t, K)).toBeCloseTo((0.017453 * r + 0.0078 * t) * deg, 4);
        }
    });

    it('DIN 6935 K-factor: 0.325 at r = t, ½ at r ≥ 5t, 0 at r = 0, clamped to [0, ½]', () => {
        expect(dinKFactor(2, 2)).toBeCloseTo(0.325, 12);
        expect(dinKFactor(10, 2)).toBe(0.5);
        expect(dinKFactor(40, 2)).toBe(0.5);
        expect(dinKFactor(0, 2)).toBe(0);
        expect(dinKFactor(0.01, 2)).toBe(0);
        const k = dinKFactor(1, 2);
        expect(k).toBeGreaterThan(0);
        expect(k).toBeLessThan(0.325);
    });

    // A sharp bend is the limit of a small radius, not a jump: at t = 2,
    // r = 0 once gave K = ½ (BA 1.57) beside r = 0.001 at K = 0 (BA 0.002).
    it('DIN 6935 K-factor is continuous in the radius, at r → 0 and at r = 5t', () => {
        const t = 2;
        const theta = 90 * DEG;
        const ba = (r: number) => bendAllowance(theta, r, t, dinKFactor(r, t));
        expect(Math.abs(ba(0.001) - ba(0))).toBeLessThan(0.002);
        expect(Math.abs(dinKFactor(5 * t - 1e-9, t) - dinKFactor(5 * t, t))).toBeLessThan(1e-3);
        let last = -1;
        for (let r = 0; r <= 6 * t; r += t / 64) {
            const k = dinKFactor(r, t);
            expect(k).toBeGreaterThanOrEqual(last);
            last = k;
        }
    });

    it('an L bracket drawn as outside faces, 50 + 30, 2 mm, r = 2, DIN K: flat = 80 − BD(t)', () => {
        const theta = 90 * DEG;
        const K = dinKFactor(2, 2);
        const ba = (Math.PI / 2) * (2 + K * 2);
        const flat = moldFlatLength([50, 30], [{ theta, radius: 2, depth: 2 }], 2, K);
        expect(flat.ok).toBe(true);
        if (flat.ok) expect(flat.length).toBeCloseTo(80 - (2 * 4 - ba), 12);
    });

    it('refuses a closed hem measured from a mold line off the inside skin', () => {
        const hem = moldFlatLength([20, 20], [{ theta: Math.PI, radius: 0, depth: 1 }], 1, 0.5);
        expect(hem).toEqual({ ok: false, code: 'hem-mold-line', bend: 0 });
        // On the inside skin of a sharp bend the mold line is the bend itself.
        const inside = moldFlatLength([20, 20], [{ theta: Math.PI, radius: 0, depth: 0 }], 1, 0.5);
        expect(inside.ok).toBe(true);
        if (inside.ok) expect(inside.length).toBeCloseTo(40 + Math.PI * 0.5, 12);
    });

    it('reads d, the sheet-to-inside-skin depth, from side and fold sign (D1)', () => {
        // Positive fold angles are mountains seen from the front (ADR-123 D3).
        expect(insideDepth('front', 3, -1)).toBe(0);
        expect(insideDepth('front', 3, 1)).toBe(3);
        expect(insideDepth('back', 3, -1)).toBe(3);
        expect(insideDepth('back', 3, 1)).toBe(0);
        expect(insideDepth('middle', 3, 1)).toBe(1.5);
        expect(insideDepth('middle', 3, -1)).toBe(1.5);
    });
});

describe('bendOffset c(θ) (ADR-135 D2)', () => {
    it('is zero flat and (0, 2(r + d)) at 180°', () => {
        expect(bendOffset(0, 3, 2, 0.33, 1)).toEqual([0, 0]);
        const [x, z] = bendOffset(Math.PI, 3, 2, 0.33, 1);
        expect(x).toBeCloseTo(0, 12);
        expect(z).toBeCloseTo(8, 12);
    });

    it('matches the plate built directly: B rotated about the bend axis, after the neutral arc', () => {
        // Crease frame: x across the crease towards B, z the inside normal,
        // inside skin at z = 0, sheet at z = −d. Flat, the band is
        // [−BA/2, BA/2] about the crease at x = 0.
        for (const [r, t, K, d] of [
            [3, 2, 0.33, 0],
            [3, 2, 0.33, 2],
            [0, 1, 0.5, 0.5],
            [5, 1.5, 0.4, 0.75],
        ] as const) {
            for (const deg of [15, 60, 90, 150, 179]) {
                const theta = deg * DEG;
                const ba = bendAllowance(theta, r, t, K);
                const c = bendOffset(theta, r, t, K, d);
                for (const p of [
                    [ba / 2 + 7, -d],
                    [ba / 2 + 1, -d + 0.3],
                    [ba / 2 + 4, -t],
                ] as const) {
                    // The plate: rotate B's flat point, moved back by the band,
                    // about the axis at (−BA/2, r).
                    const plate = rot(theta, [p[0] - ba, p[1]], [-ba / 2, r]);
                    // The sheet: rotate B's flat point about the crease line on the sheet.
                    const sheet = rot(theta, [p[0], p[1]], [0, -d]);
                    expect(plate[0]).toBeCloseTo(sheet[0] + c[0], 10);
                    expect(plate[1]).toBeCloseTo(sheet[1] + c[1], 10);
                }
            }
        }
    });

    it('the 90° worked value: r = 3, t = 2, K = 0.33, d = 0 gives (0.1255, 0.1255)', () => {
        const [x, z] = bendOffset(90 * DEG, 3, 2, 0.33, 0);
        expect(x).toBeCloseTo(0.12544, 4);
        expect(z).toBeCloseTo(0.12544, 4);
    });

    it('keeps the neutral layer length: the arc at r + K·t through θ is BA', () => {
        const theta = 70 * DEG;
        expect(theta * (3 + 0.33 * 2)).toBeCloseTo(bendAllowance(theta, 3, 2, 0.33), 12);
    });
});

describe('tableKFactor (a shop bend table)', () => {
    const table = [
        { degrees: 45, radius: 2, allowance: 2.09 },
        { degrees: 90, radius: 2, allowance: 4.31 },
        { degrees: 90, radius: 4, allowance: 7.4 },
    ];
    const allowanceAt = (deg: number, r: number) => bendAllowance(deg * DEG, r, 2, tableKFactor(table, deg * DEG, r, 2)!);

    it('gives a bend at a row\'s angle exactly that row\'s allowance', () => {
        expect(allowanceAt(45, 2)).toBeCloseTo(2.09, 12);
        expect(allowanceAt(90, 2)).toBeCloseTo(4.31, 12);
        expect(allowanceAt(90, 4)).toBeCloseTo(7.4, 12);
    });

    it('interpolates K in angle between rows, and takes the end row past either end', () => {
        const k45 = tableKFactor(table, 45 * DEG, 2, 2)!;
        const k90 = tableKFactor(table, 90 * DEG, 2, 2)!;
        expect(tableKFactor(table, 67.5 * DEG, 2, 2)).toBeCloseTo((k45 + k90) / 2, 12);
        expect(tableKFactor(table, 30 * DEG, 2, 2)).toBe(k45);
        expect(tableKFactor(table, 120 * DEG, 2, 2)).toBe(k90);
    });

    it('reads a radius within the sheet spread as the row\'s, and has nothing for any other', () => {
        expect(tableKFactor(table, 90 * DEG, 2.01, 2)).toBe(tableKFactor(table, 90 * DEG, 2, 2));
        expect(tableKFactor(table, 90 * DEG, 3, 2)).toBeUndefined();
        expect(tableKFactor(undefined, 90 * DEG, 2, 2)).toBeUndefined();
        expect(tableKFactor(table, 0, 2, 2)).toBeUndefined();
    });

    it('knows a bend table', () => {
        expect(isBendTable(table)).toBe(true);
        expect(isBendTable([{ degrees: 0, radius: 2, allowance: 1 }])).toBe(false);
        expect(isBendTable([{ degrees: 90, radius: -1, allowance: 1 }])).toBe(false);
        expect(isBendTable([{ degrees: 90, radius: 2, allowance: Number.NaN }])).toBe(false);
    });
});
