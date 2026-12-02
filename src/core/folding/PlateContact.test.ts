/**
 * ADR-135 T4 (D6): contact tests a thick sheet's plates, not its faces.
 * Layers that a zero-thickness sheet lays one on another can collide as
 * plates, and hinged plates trimmed for `maxFold` meet past it.
 */
import { describe, expect, it } from 'vitest';
import { drawPattern, halvedSquare } from './FoldSheet.testutil';
import { PanelContact } from './PanelContact';
import { plateBodies, BAND_SEGMENTS, type PlateBodies } from './PlateContact';
import type { SheetMaterial } from './SheetPlate';
import type { FoldSheet } from './FoldSheet';

const DEG = Math.PI / 180;

/** Fold the vertices beyond x = `pivot` (`dir` +1: x > pivot) about that line by `deg`; valley (+1) turns them up. */
function fold(positions: Float64Array, pivot: number, dir: 1 | -1, deg: number, sign: 1 | -1 = 1): Float64Array {
    const out = Float64Array.from(positions);
    const c = Math.cos(deg * DEG), s = Math.sin(deg * DEG);
    for (let i = 0; i < out.length; i += 3) {
        const u = (out[i] - pivot) * dir;
        if (u <= 0) continue;
        out[i] = pivot + dir * u * c;
        out[i + 2] = sign * u * s;
    }
    return out;
}

/** A strip from x = −`half` to `half`, 2 wide, with creases at x = ±1. */
function strip(half: number) {
    return drawPattern(
        [[-half, -1], [-1, -1], [1, -1], [half, -1], [half, 1], [1, 1], [-1, 1], [-half, 1]],
        [0, 1, 2, 3, 4, 5, 6, 7],
        [[1, 6], [2, 5]],
    );
}

/** Both ends of a strip folded over the middle by `deg`. */
const ends = (sheet: FoldSheet, deg: number) => fold(fold(sheet.positions, 1, 1, deg), -1, -1, deg);

function bodies(sheet: FoldSheet, material: SheetMaterial): PlateBodies {
    const b = plateBodies(sheet, material);
    if (!('count' in b)) throw new Error(b.message);
    return b;
}

describe('PlateContact (ADR-135 D6)', () => {
    const t = 0.05;

    it('two ends folded flat onto one middle: touching as faces, through each other as plates', () => {
        const { sheet } = strip(3);
        const flat = ends(sheet, 180);
        expect(new PanelContact(sheet).penetrates(flat)).toBe(false);
        for (const joint of ['bend', 'hinge'] as const) {
            const plates = new PanelContact(sheet, undefined, bodies(sheet, { thickness: t, side: 'front', joint }));
            expect(plates.penetrates(flat), joint).toBe(true);
        }
    });

    it('ends that fold side by side, and a channel, do not collide', () => {
        const short = strip(2).sheet;
        const material: SheetMaterial = { thickness: t, side: 'front', joint: 'bend', radius: 0.05 };
        expect(new PanelContact(short, undefined, bodies(short, material)).penetrates(ends(short, 180))).toBe(false);
        const { sheet } = strip(3);
        expect(new PanelContact(sheet, undefined, bodies(sheet, material)).penetrates(ends(sheet, 90))).toBe(false);
    });

    it('a bent channel folds up from flat away from the origin: a band not yet bent is at its crease, not swept in from the origin', () => {
        // A channel 2 wide with walls 1 high, drawn 5 along x: flat, its
        // bands have no sector yet. One once collapsed to the origin, and the
        // first step swept it in through the far wall.
        const { sheet } = drawPattern(
            [[3, -1], [4, -1], [6, -1], [7, -1], [7, 1], [6, 1], [4, 1], [3, 1]],
            [0, 1, 2, 3, 4, 5, 6, 7],
            [[1, 6], [2, 5]],
        );
        const contact = new PanelContact(sheet, undefined, bodies(sheet, { thickness: t, side: 'front', joint: 'bend' }));
        const at = (deg: number) => fold(fold(sheet.positions, 6, 1, deg), 4, -1, deg);
        contact.begin(sheet.positions);
        for (const deg of [2, 10, 45, 90]) expect(contact.step(at(deg)), `${deg}°`).toBe(false);
    });

    it('a step that lays the second end onto the first is stopped', () => {
        // Ends 1.5 and 2 long: the long one folds down over the short one.
        const { sheet } = drawPattern(
            [[-2.5, -1], [-1, -1], [1, -1], [3, -1], [3, 1], [1, 1], [-1, 1], [-2.5, 1]],
            [0, 1, 2, 3, 4, 5, 6, 7],
            [[1, 6], [2, 5]],
        );
        const contact = new PanelContact(sheet, undefined, bodies(sheet, { thickness: t, side: 'front', joint: 'hinge' }));
        const at = (deg: number) => fold(fold(sheet.positions, -1, -1, 180), 1, 1, deg);
        contact.begin(at(90));
        for (const deg of [120, 150, 170]) expect(contact.step(at(deg)), `${deg}°`).toBe(false);
        expect(contact.step(at(180))).toBe(true);
        // As faces it lies down on the short end, touching.
        const thin = new PanelContact(sheet);
        thin.begin(at(170));
        expect(thin.step(at(180))).toBe(false);
    });

    it('the long end of a symmetric strip stops short of lying flat: the far plate is in its way', () => {
        const { sheet } = strip(3);
        const contact = new PanelContact(sheet, undefined, bodies(sheet, { thickness: t, side: 'front', joint: 'hinge' }));
        const at = (deg: number) => fold(fold(sheet.positions, -1, -1, 180), 1, 1, deg);
        contact.begin(at(60));
        expect(contact.step(at(90))).toBe(false);
        expect(contact.step(at(120))).toBe(true);
    });

    it('hinged plates with the axis mid-plate meet past maxFold, not short of it', () => {
        const { sheet } = halvedSquare();
        const contact = new PanelContact(sheet, undefined, bodies(sheet, { thickness: 0.2, side: 'middle', joint: 'hinge', maxFold: 120 }));
        expect(contact.penetrates(fold(sheet.positions, 0, 1, 110))).toBe(false);
        expect(contact.penetrates(fold(sheet.positions, 0, 1, 150))).toBe(true);
        // The axis on the inside skin (front, valley): they close flat, skin to skin.
        const onSkin = new PanelContact(sheet, undefined, bodies(sheet, { thickness: 0.2, side: 'front', joint: 'hinge' }));
        expect(onSkin.penetrates(fold(sheet.positions, 0, 1, 180))).toBe(false);
    });

    it('a bend\'s band is a body, and its own plates are not tested against it', () => {
        const { sheet } = strip(3);
        const b = bodies(sheet, { thickness: t, side: 'front' });
        expect(b.count).toBe(5);
        expect(b.sizes.slice(3)).toEqual([9 * 8 * BAND_SEGMENTS, 9 * 8 * BAND_SEGMENTS]);
        const tested = new Set<string>();
        for (let k = 0; k < b.pairs.length; k += 2) tested.add(`${b.pairs[k]},${b.pairs[k + 1]}`);
        for (const [k, c] of sheet.creases.entries()) {
            const band = 3 + k;
            const pairs = [[c.out, c.in], [c.out, band], [c.in, band]].map(([x, y]) => `${Math.min(x, y)},${Math.max(x, y)}`);
            for (const p of pairs) expect(tested.has(p)).toBe(false);
        }
        // The two bands, and each band and the far end's plate, are tested.
        expect(tested.has('3,4')).toBe(true);
    });

    it('passes a plate refusal through', () => {
        const { sheet } = halvedSquare();
        const r = plateBodies(sheet, { thickness: 0, side: 'middle' });
        expect('count' in r).toBe(false);
    });

    it('a flange off a longer panel bent 90°: every body is finite', () => {
        // The base's side runs straight on past both ends of the crease.
        const { sheet } = drawPattern(
            [[0, 0], [3, 0], [3, 1], [2, 1], [2, 2], [1, 2], [1, 1], [0, 1]],
            [0, 1, 2, 3, 4, 5, 6, 7],
            [[6, 3]],
        );
        const b = bodies(sheet, { thickness: t, side: 'middle', radius: 0.2 });
        const p = Float64Array.from(sheet.positions);
        for (let i = 0; i < p.length; i += 3) {
            const u = p[i + 1] - 1;
            if (u > 0) { p[i + 1] = 1; p[i + 2] = u; }
        }
        const out = b.sizes.map((n) => new Float64Array(n));
        b.place(p, out);
        for (const o of out) expect(o.every(Number.isFinite)).toBe(true);
        expect(b.stacked(0, 1, 0)).toBe(false);
    });
});
