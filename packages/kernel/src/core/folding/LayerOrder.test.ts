/**
 * The layer order of a flat-folded sheet: found when the
 * creases allow one, refused with the creases that conflict when they do
 * not, `undecided` (never a wrong order) when the budget runs out.
 */
import { describe, expect, it } from 'vitest';
import { MOUNTAIN_SIGN, type FoldSheet } from './FoldSheet';
import { drawPattern, halvedSquare, miuraSheet, singleVertex } from './FoldSheet.testutil';
import { RigidFoldSolver } from './RigidFoldSolver';
import { layerOrder } from './LayerOrder';

const M = MOUNTAIN_SIGN * Math.PI, V = -MOUNTAIN_SIGN * Math.PI;

/** The sheet folded flat to `angles`, from panel 0, and its layer order. */
function folded(sheet: FoldSheet, angles: Float64Array, budget?: number) {
    const solver = new RigidFoldSolver(sheet, { ground: 0 });
    expect(solver.pose(angles)).toBeLessThan(1e-9);
    return layerOrder(sheet, solver.positions(), angles, 0, budget === undefined ? {} : { budget });
}

/** Each crease's direction from `origin`, degrees in [0, 360). */
const directionOf = (sheet: FoldSheet, c: number) => {
    const p = sheet.positions, k = sheet.creases[c];
    const [o, e] = p[k.start * 3] === 0 && p[k.start * 3 + 1] === 0 ? [k.start, k.end] : [k.end, k.start];
    const d = (Math.atan2(p[e * 3 + 1] - p[o * 3 + 1], p[e * 3] - p[o * 3]) * 180) / Math.PI;
    return Math.round(d < 0 ? d + 360 : d);
};

describe('layerOrder', () => {
    it('puts a valley-folded panel on the ground panel\'s front, a mountain-folded one behind', () => {
        const { sheet } = halvedSquare();
        for (const angle of [M, V]) {
            // Nearly shut, the moved panel shows which side it lands on.
            const near = new RigidFoldSolver(sheet, { ground: 0 });
            near.pose(Float64Array.of(angle * 0.9));
            const p = near.positions();
            const moved = sheet.panelVertices[1].find((v) => !sheet.panelVertices[0].includes(v))!;
            const front = sheet.panelNormals[2];
            const expected = p[moved * 3 + 2] * front > 0 ? 1 : 0;
            const r = folded(sheet, Float64Array.of(angle));
            expect(r.verdict).toBe('order');
            if (r.verdict !== 'order') return;
            expect([...r.above.entries()]).toEqual([['0,1', expected]]);
        }
    });

    it('orders a degree-8 vertex of equal sectors exactly when Maekawa holds (every such assignment folds flat)', () => {
        // Square [-1, 1]², creases from the center to the corners and the mid-sides.
        const f = drawPattern(
            [[0, 0], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]],
            [1, 2, 3, 4, 5, 6, 7, 8],
            [[0, 1], [0, 2], [0, 3], [0, 4], [0, 5], [0, 6], [0, 7], [0, 8]],
        );
        let ordered = 0;
        for (let mask = 0; mask < 256; mask++) {
            const angles = Float64Array.from({ length: 8 }, (_, c) => (mask >> c) & 1 ? M : V);
            let mountains = 0;
            for (let c = 0; c < 8; c++) if ((mask >> c) & 1) mountains++;
            const r = folded(f.sheet, angles);
            const maekawa = Math.abs(mountains - (8 - mountains)) === 2;
            expect(r.verdict, `mask ${mask}`).toBe(maekawa ? 'order' : 'not-flat-foldable');
            if (r.verdict === 'order') ordered++;
        }
        // 2 · C(8, 3): every Maekawa assignment of equal sectors folds flat.
        expect(ordered).toBe(112);
    });

    it('refuses a degree-4 vertex whose smallest sector has creases of one kind (big-little-big), naming them', () => {
        // Sectors 50°, 80°, 130°, 100°: Kawasaki holds.
        const { sheet } = singleVertex([0, 50, 130, 260]);
        const at = new Map(sheet.creases.map((_, c) => [directionOf(sheet, c), c]));
        const assign = (kinds: Record<number, number>) => Float64Array.from(sheet.creases, (_, c) => kinds[directionOf(sheet, c)]);
        // Three to one (Maekawa), but the 50° sector between two mountains.
        const bad = folded(sheet, assign({ 0: M, 50: M, 130: M, 260: V }));
        expect(bad.verdict).toBe('not-flat-foldable');
        if (bad.verdict === 'not-flat-foldable') expect(bad.creases.some((c) => c === at.get(0) || c === at.get(50))).toBe(true);
        // Its creases of two kinds: it folds.
        expect(folded(sheet, assign({ 0: M, 50: V, 130: M, 260: M })).verdict).toBe('order');
    });

    it('orders a Miura sheet folded flat, and says undecided rather than guess when the budget is too small', () => {
        const f = miuraSheet(3, 3);
        const index = new Map(f.vertices.map((v, k) => [v.id, k]));
        const angles = Float64Array.from(f.sheet.creases, (c) => {
            const a = index.get(f.sheet.vertexIds[c.start])!, b = index.get(f.sheet.vertexIds[c.end])!;
            const [ia, ja, ib] = [Math.floor(a / 4), a % 4, Math.floor(b / 4)];
            const mountain = ia === ib ? ia % 2 === 0 : (Math.min(ia, ib) + ja) % 2 === 1;
            return mountain ? M : V;
        });
        const r = folded(f.sheet, angles);
        expect(r.verdict).toBe('order');
        if (r.verdict === 'order') expect(r.above.size).toBeGreaterThan(9);
        expect(folded(f.sheet, angles, 1).verdict).toBe('undecided');
    });

    it('says a sheet that is not folded flat is not flat', () => {
        const { sheet } = halvedSquare();
        expect(folded(sheet, Float64Array.of(M / 2)).verdict).toBe('not-flat');
    });

    it('does not depend on which way a crease is drawn (two collinear creases may run opposite ways)', () => {
        // The same crease read from its twin: start and end swapped, and
        // so `out` and `in`; its fold angle is the same. Until the RC
        // review of 2026-11-30 the side of a panel was read against each
        // crease's own direction, so of two collinear creases drawn
        // opposite ways a taco on one side read as on the other.
        const { sheet } = miuraSheet(3, 3);
        const reversed = (which: readonly boolean[]): FoldSheet => ({
            ...sheet,
            creases: sheet.creases.map((c, k) => (which[k] ? { ...c, start: c.end, end: c.start, out: c.in, in: c.out } : c)),
        });
        const read = (r: ReturnType<typeof layerOrder>) =>
            r.verdict === 'order' ? `order ${[...r.above.entries()].sort().join(';')}` : r.verdict;
        let seed = 7;
        const coin = () => { seed = (seed * 1103515245 + 12345) >>> 0; return seed / 4294967296 < 0.5; };
        let orders = 0;
        for (let trial = 0; trial < 40; trial++) {
            const angles = Float64Array.from(sheet.creases, () => (coin() ? M : V));
            const solver = new RigidFoldSolver(sheet, { ground: 0 });
            if (!(solver.pose(angles) < 1e-9)) continue;
            const p = solver.positions();
            const base = read(layerOrder(sheet, p, angles, 0));
            if (base.startsWith('order')) orders++;
            for (let k = 0; k < 4; k++) {
                const which = sheet.creases.map(() => coin());
                expect(read(layerOrder(reversed(which), p, angles, 0)), `trial ${trial}`).toBe(base);
            }
        }
        expect(orders).toBeGreaterThan(0);
    });
});
