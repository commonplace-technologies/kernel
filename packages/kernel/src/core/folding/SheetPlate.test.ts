/**
 * ADR-135 T3: the plate a thick sheet folds into (D2 bends, D3 hinges).
 */
import { describe, expect, it } from 'vitest';
import { drawPattern, halvedSquare, singleVertex } from './FoldSheet.testutil';
import type { FoldSheet } from './FoldSheet';
import { sheetPlate, type PlateBand, type PlatePanel, type SheetMaterial } from './SheetPlate';
import type { SheetSide } from './BendAllowance';

const DEG = Math.PI / 180;
type V = [number, number, number];

/**
 * Fold the vertices beyond `pivot` on x (`dir` +1: x > pivot; −1: x < pivot)
 * about the line x = pivot in the plane z = 0, by `deg`: a valley
 * (`sign` +1) turns them up towards the front (+z), a mountain down.
 */
function fold(positions: Float64Array, pivot: number, dir: 1 | -1, deg: number, sign: 1 | -1): Float64Array {
    const out = Float64Array.from(positions);
    const c = Math.cos(deg * DEG);
    const s = Math.sin(deg * DEG);
    for (let i = 0; i < out.length; i += 3) {
        const u = (out[i] - pivot) * dir;
        if (u <= 0) continue;
        out[i] = pivot + dir * u * c;
        out[i + 2] = sign * u * s;
    }
    return out;
}

/** A 6 × 2 strip with creases at x = ±1: a channel when both fold. */
function strip() {
    return drawPattern(
        [[-3, -1], [-1, -1], [1, -1], [3, -1], [3, 1], [1, 1], [-1, 1], [-3, 1]],
        [0, 1, 2, 3, 4, 5, 6, 7],
        [[1, 6], [2, 5]],
    );
}

const corners = (f: Float64Array): V[] => Array.from({ length: f.length / 3 }, (_, i) => [f[3 * i], f[3 * i + 1], f[3 * i + 2]]);
const plus = (a: V, b: V, k = 1): V => [a[0] + k * b[0], a[1] + k * b[1], a[2] + k * b[2]];
const dist = (a: V, b: V) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** Each panel's plate corners on both skins. */
function skins(p: PlatePanel): V[] {
    return corners(p.outline).flatMap((c) => [plus(c, p.normal, p.lo), plus(c, p.normal, p.hi)]);
}

function bandPoint(b: PlateBand, s: number, rho: number, phi: number): V {
    const radial = plus(plus([0, 0, 0], b.inside, -Math.cos(phi)), b.across, Math.sin(phi));
    return plus(plus(b.axisPoint, b.axis, s), radial, rho);
}

function polygonArea(p: PlatePanel): number {
    const c = corners(p.outline);
    let n: V = [0, 0, 0];
    for (let i = 0; i < c.length; i++) {
        const a = c[i];
        const b = c[(i + 1) % c.length];
        n = plus(n, [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]);
    }
    return Math.hypot(...n) / 2;
}

const bandVolume = (b: PlateBand) => (b.angle / 2) * (b.outer ** 2 - b.inner ** 2) * b.length;

/** Every band's ends lie on the skin corners of the plates either side of it. */
function expectBandsJoin(sheet: FoldSheet, panels: PlatePanel[], bands: PlateBand[]) {
    for (const b of bands) {
        const c = sheet.creases[b.crease];
        for (const [panel, phi] of [[c.out, 0], [c.in, b.angle]] as const) {
            const near = skins(panels[panel]);
            for (const s of [0, b.length]) {
                for (const rho of [b.inner, b.outer]) {
                    const q = bandPoint(b, s, rho, phi);
                    expect(Math.min(...near.map((v) => dist(v, q)))).toBeLessThan(1e-12);
                }
            }
        }
    }
}

describe('sheetPlate: bends (ADR-135 D2)', () => {
    const t = 0.1;
    for (const side of ['front', 'middle', 'back'] as SheetSide[]) {
        for (const sign of [1, -1] as const) {
            for (const deg of [30, 90, 150, 180]) {
                it(`one crease, ${side}, ${sign > 0 ? 'valley' : 'mountain'} ${deg}°: the band joins both plates`, () => {
                    const { sheet } = halvedSquare();
                    const material: SheetMaterial = { thickness: t, side, radius: 0.2, kFactor: 0.4 };
                    const plate = sheetPlate(sheet, fold(sheet.positions, 0, 1, deg, sign), material);
                    expect(plate.ok).toBe(true);
                    if (!plate.ok) return;
                    expect(plate.bands).toHaveLength(1);
                    expect(plate.bands[0].angle).toBeCloseTo(deg * DEG, 12);
                    expectBandsJoin(sheet, plate.panels, plate.bands);
                });
            }
        }
    }

    it('with K = ½ the plate keeps the sheet\'s volume: a channel of 0.1 board, r = 0.3', () => {
        const { sheet } = strip();
        let p = fold(sheet.positions, 1, 1, 90, 1);
        p = fold(p, -1, -1, 90, 1);
        const plate = sheetPlate(sheet, p, { thickness: t, side: 'middle', radius: 0.3, kFactor: 0.5 });
        expect(plate.ok).toBe(true);
        if (!plate.ok) return;
        expect(plate.bands).toHaveLength(2);
        expectBandsJoin(sheet, plate.panels, plate.bands);
        const volume = plate.panels.reduce((s, q) => s + polygonArea(q) * (q.hi - q.lo), 0)
            + plate.bands.reduce((s, b) => s + bandVolume(b), 0);
        expect(volume).toBeCloseTo(12 * t, 12);
    });

    it('takes a bend\'s allowance from the shop\'s bend table: the row of K = ½ plates as K = ½ does', () => {
        const { sheet } = strip();
        let p = fold(sheet.positions, 1, 1, 90, 1);
        p = fold(p, -1, -1, 90, 1);
        const bendTable = [{ degrees: 90, radius: 0.3, allowance: 90 * DEG * (0.3 + 0.5 * t) }];
        const byTable = sheetPlate(sheet, p, { thickness: t, side: 'middle', radius: 0.3, kFactor: 0.2, bendTable });
        const byK = sheetPlate(sheet, p, { thickness: t, side: 'middle', radius: 0.3, kFactor: 0.5 });
        expect(byTable.ok && byK.ok).toBe(true);
        if (!byTable.ok || !byK.ok) return;
        byTable.panels.forEach((q, i) => skins(q).forEach((v, j) => expect(dist(v, skins(byK.panels[i])[j])).toBeLessThan(1e-12)));
        expectBandsJoin(sheet, byTable.panels, byTable.bands);
        // A row that is not a bend table's refuses the material.
        const bad = sheetPlate(sheet, p, { thickness: t, side: 'middle', radius: 0.3, bendTable: [{ degrees: 90, radius: 0.3, allowance: -1 }] });
        expect(bad.ok).toBe(false);
        if (!bad.ok) expect(bad.code).toBe('bad-material');
    });

    for (const [side, sign] of [['front', 1], ['middle', 1], ['back', -1], ['middle', -1]] as const) {
        it(`a closed hem stacks the plates skin to skin (${side}, ${sign > 0 ? 'valley' : 'mountain'})`, () => {
            const { sheet } = halvedSquare();
            const plate = sheetPlate(sheet, fold(sheet.positions, 0, 1, 180, sign), { thickness: t, side, radius: 0 });
            expect(plate.ok).toBe(true);
            if (!plate.ok) return;
            const range = (q: PlatePanel) => {
                const zs = skins(q).map((v) => v[2]);
                return [Math.min(...zs), Math.max(...zs)];
            };
            const [a, b] = plate.panels.map(range);
            expect(a[1] - a[0]).toBeCloseTo(t, 12);
            expect(b[1] - b[0]).toBeCloseTo(t, 12);
            // Touching, not overlapping: one range ends where the other starts.
            expect(Math.min(Math.abs(a[1] - b[0]), Math.abs(b[1] - a[0]))).toBeLessThan(1e-12);
        });
    }

    it('takes nothing off a flat sheet', () => {
        const { sheet } = strip();
        const plate = sheetPlate(sheet, sheet.positions, { thickness: t, side: 'middle' });
        expect(plate.ok).toBe(true);
        if (!plate.ok) return;
        expect(plate.bands).toHaveLength(0);
        expect(plate.panels.reduce((s, q) => s + polygonArea(q), 0)).toBeCloseTo(12, 12);
    });

    it('refuses a bend at an interior vertex, and plates it as hinges', () => {
        const { sheet } = singleVertex();
        const bent = sheetPlate(sheet, sheet.positions, { thickness: t, side: 'middle' });
        expect(bent.ok).toBe(false);
        if (!bent.ok) {
            expect(bent.code).toBe('bend-at-vertex');
            expect(sheet.creases.map((c) => c.edgeId)).toContain(bent.id);
        }
        const hinged = sheetPlate(sheet, sheet.positions, { thickness: t, side: 'middle', joint: 'hinge' });
        expect(hinged.ok).toBe(true);
    });

    it('a crease set to hinge overrides the sheet\'s bend', () => {
        const { sheet } = strip();
        const p = fold(sheet.positions, 1, 1, 90, 1);
        const hinge = new Map([[sheet.creases[0].edgeId, { joint: 'hinge' as const }], [sheet.creases[1].edgeId, { joint: 'hinge' as const }]]);
        const plate = sheetPlate(sheet, p, { thickness: t, side: 'front', creases: hinge });
        expect(plate.ok).toBe(true);
        if (plate.ok) expect(plate.bands).toHaveLength(0);
    });

    it('refuses a material with no thickness', () => {
        const { sheet } = halvedSquare();
        const plate = sheetPlate(sheet, sheet.positions, { thickness: 0, side: 'middle' });
        expect(plate.ok).toBe(false);
        if (!plate.ok) expect(plate.code).toBe('bad-material');
    });

    it('refuses a crease\'s own bad radius or K-factor, and a largest fold out of 0°–180°', () => {
        const { sheet } = halvedSquare();
        const id = sheet.creases[0].edgeId;
        for (const material of [
            { thickness: t, side: 'middle', creases: new Map([[id, { radius: -5 }]]) },
            { thickness: t, side: 'middle', creases: new Map([[id, { kFactor: 7 }]]) },
            { thickness: t, side: 'middle', creases: new Map([[id, { radius: Number.NaN }]]) },
            { thickness: t, side: 'middle', radius: Number.POSITIVE_INFINITY },
            { thickness: Number.POSITIVE_INFINITY, side: 'middle' },
            { thickness: t, side: 'middle', maxFold: Number.NaN },
            { thickness: t, side: 'middle', maxFold: 270 },
        ] as SheetMaterial[]) {
            const plate = sheetPlate(sheet, fold(sheet.positions, 0, 1, 90, 1), material);
            expect(plate.ok, JSON.stringify({ ...material, creases: [...(material.creases ?? [])] })).toBe(false);
            if (!plate.ok) expect(plate.code).toBe('bad-material');
        }
    });

    it('a flange off a longer panel: the plate steps in at the crease\'s ends, finite, and K = ½ keeps the volume', () => {
        // A 3 × 1 base with a 1 × 1 tab on its middle third; the base's
        // side runs straight on past both ends of the crease.
        const { sheet } = drawPattern(
            [[0, 0], [3, 0], [3, 1], [2, 1], [2, 2], [1, 2], [1, 1], [0, 1]],
            [0, 1, 2, 3, 4, 5, 6, 7],
            [[6, 3]],
        );
        const p = Float64Array.from(sheet.positions);
        for (let i = 0; i < p.length; i += 3) {
            const u = p[i + 1] - 1;
            if (u > 0) { p[i + 1] = 1; p[i + 2] = u; }
        }
        const plate = sheetPlate(sheet, p, { thickness: t, side: 'middle', radius: 0.2, kFactor: 0.5 });
        expect(plate.ok).toBe(true);
        if (!plate.ok) return;
        for (const q of plate.panels) expect(Array.from(q.outline).every(Number.isFinite)).toBe(true);
        expectBandsJoin(sheet, plate.panels, plate.bands);
        const volume = plate.panels.reduce((s, q) => s + polygonArea(q) * (q.hi - q.lo), 0)
            + plate.bands.reduce((s, b) => s + bandVolume(b), 0);
        expect(volume).toBeCloseTo(4 * t, 12);
    });
});

describe('sheetPlate: hinges (ADR-135 D3)', () => {
    const t = 0.1;
    const hinge = (side: SheetSide, maxFold?: number): SheetMaterial => ({ thickness: t, side, joint: 'hinge', maxFold });

    it('the plates follow the panels, unmoved', () => {
        const { sheet } = halvedSquare();
        const p = fold(sheet.positions, 0, 1, 90, 1);
        const plate = sheetPlate(sheet, p, hinge('middle'));
        expect(plate.ok).toBe(true);
        if (!plate.ok) return;
        expect(plate.bands).toHaveLength(0);
        for (const q of plate.panels) {
            const want = sheet.panelVertices[q.panel].map((i) => [p[3 * i], p[3 * i + 1], p[3 * i + 2]] as V);
            corners(q.outline).forEach((c, i) => expect(dist(c, want[i])).toBeLessThan(1e-15));
        }
    });

    it('axis on the inside skin (front, valley): no trim', () => {
        const { sheet } = halvedSquare();
        const plate = sheetPlate(sheet, fold(sheet.positions, 0, 1, 90, 1), hinge('front'));
        expect(plate.ok && plate.panels.every((q) => q.trims.length === 0)).toBe(true);
    });

    it('axis off the inside skin (front, mountain): both plates cut by one plane at maxFold', () => {
        const { sheet } = halvedSquare();
        const plate = sheetPlate(sheet, fold(sheet.positions, 0, 1, 150, -1), hinge('front', 150));
        expect(plate.ok).toBe(true);
        if (!plate.ok) return;
        const [a, b] = plate.panels.map((q) => q.trims);
        expect(a).toHaveLength(1);
        expect(b).toHaveLength(1);
        // At maxFold the two cuts are the same plane, facing apart.
        const na = a[0].normal;
        const nb = b[0].normal;
        expect(dist(plus(na, nb), [0, 0, 0])).toBeLessThan(1e-12);
        // Each keeps its own panel: a point deep in it is behind its cut.
        for (const q of plate.panels) {
            const far = corners(q.outline).reduce((m, c) => (dist(c, q.trims[0].point) > dist(m, q.trims[0].point) ? c : m));
            const tr = q.trims[0];
            const off = plus(far, tr.point, -1);
            expect(off[0] * tr.normal[0] + off[1] * tr.normal[1] + off[2] * tr.normal[2]).toBeLessThan(0);
            // The inside skin by the crease (behind the faces: a mountain off the front) is cut away.
            const cut = plus(plus(tr.point, q.normal, q.lo), tr.point, -1);
            expect(cut[0] * tr.normal[0] + cut[1] * tr.normal[1] + cut[2] * tr.normal[2]).toBeGreaterThan(0);
        }
    });

    it('folded flat, unmarked: the inside is the side the plates leave free, whatever the rounding', () => {
        // Face on face, which way the crease turned is rounding noise. Two
        // plates face on face lie outside: a front or back plate is whole; a
        // middle one, with plate either side, is cut both ways.
        const { sheet } = halvedSquare();
        for (const [side, trims] of [['front', 0], ['back', 0], ['middle', 2]] as const) {
            for (const noise of [1e-14, -1e-14, 0]) {
                const p = fold(sheet.positions, 0, 1, 180, 1);
                // The turned half's height: a hair above or below, or none.
                for (let i = 0; i < p.length; i += 3) if (sheet.positions[i] > 1e-9) p[i + 2] = noise;
                const plate = sheetPlate(sheet, p, hinge(side, 179));
                expect(plate.ok).toBe(true);
                if (plate.ok) for (const q of plate.panels) expect(q.trims).toHaveLength(trims);
            }
        }
    });

    it('a flat unmarked hinge with the axis mid-plate is cut for folding either way', () => {
        const { sheet } = halvedSquare();
        const plate = sheetPlate(sheet, sheet.positions, hinge('middle'));
        expect(plate.ok).toBe(true);
        if (plate.ok) for (const q of plate.panels) expect(q.trims).toHaveLength(2);
    });
});
