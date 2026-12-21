/**
 * Fold on random triangulated sheets (a seeded Delaunay triangulation of
 * 60 points on a unit square, about half the creases marked mountain or
 * valley at random angles), from the crumpled-paper study, 2026-12-05.
 *
 * - Folding to the marks from flat left about a third of such sheets
 *   `locked` with nothing moved: the normal equations were solved too
 *   loosely for Newton to close a step off the flat state (`seed7`).
 * - A drive that met a lock crept in place, every step closing only at
 *   the least step, through its whole budget of 100,000 steps (about
 *   three minutes) before it said `locked` (`seed3`, from its lock).
 * - A crease folded shut (±180°) stopped every later drive of the sheet
 *   at `angle-limit` before it moved: the least-norm step nudged the shut
 *   crease past shut (a host's fold fuzz case: a Miura sheet
 *   with one crease bent shut answered `locked` to a fold that reaches
 *   contact).
 * - A crease shut by an earlier fold reads ±180° give or take rounding
 *   (π + 4e-16 seen), and a strict test past ±180° read that as paper
 *   folded through itself: a square folded in half stopped at
 *   `angle-limit` when folded again in quarters, before it moved.
 */
import { describe, expect, it } from 'vitest';
import { RigidFoldSolver } from './RigidFoldSolver';
import { readFoldSheet, type FoldSheet } from './FoldSheet';
import { drawPattern, halvedSquare, singleVertex } from './FoldSheet.testutil';
import { kernelQuery } from '../half-edge/KernelQuery';
import type { CreaseKind } from './CreaseMark';
import sheets from './RigidFoldSolver.flatSheets.json';

interface SheetRecord {
    points: [number, number][];
    outline: number[];
    creases: [number, number][];
    /** Crease ends, mark kind, mark angle (degrees). */
    marks: [number, number, CreaseKind, number][];
    /** Crease ends and fold angle (radians) where the drive to the marks locks. */
    lockedAngles?: [number, number, number][];
}

function markedSheet(record: SheetRecord): { sheet: FoldSheet; vertexIds: string[] } {
    const f = drawPattern(record.points, record.outline, record.creases);
    const ids = f.vertices.map((v) => v.id);
    for (const [a, b, kind, angle] of record.marks) {
        const h = [...f.mesh.halfEdges.values()].find((e) => e.vertex.id === ids[b] && e.twin?.vertex.id === ids[a])!;
        h.crease = { kind, angle };
        h.twin!.crease = { kind, angle };
    }
    const read = readFoldSheet(f.q, f.q.faceIds());
    if (!read.ok) throw new Error(read.reason);
    return { sheet: read.sheet, vertexIds: ids };
}

const largestTurn = (s: RigidFoldSolver) => Math.max(...Array.from(s.delta, Math.abs));

describe('RigidFoldSolver on random triangulated sheets', () => {
    it('folds a sheet off flat towards its marks (seed 7 stayed flat, locked)', () => {
        const { sheet } = markedSheet(sheets.seed7 as SheetRecord);
        const solver = new RigidFoldSolver(sheet);
        const r = solver.foldMarks(1);
        expect(r.outcome).not.toBe('locked');
        expect(largestTurn(solver)).toBeGreaterThan(Math.PI / 2);
        expect(solver.markProgress()!).toBeGreaterThan(0.3);
        expect(r.residual).toBeLessThan(1e-10);
    });

    it('says locked within a few hundred steps when it can only creep (seed 3 crept 100,000)', () => {
        const record = sheets.seed3 as SheetRecord;
        const { sheet, vertexIds } = markedSheet(record);
        const solver = new RigidFoldSolver(sheet);
        const angles = new Float64Array(sheet.creases.length);
        const at = new Map(record.lockedAngles!.map(([a, b, angle]) => [`${vertexIds[a]} ${vertexIds[b]}`, angle]));
        sheet.creases.forEach((c, i) => { angles[i] = at.get(`${sheet.vertexIds[c.start]} ${sheet.vertexIds[c.end]}`)!; });
        expect(solver.pose(angles)).toBeLessThan(1e-10);
        const before = solver.markProgress()!;
        const r = solver.foldMarks(1);
        expect(r.outcome).toBe('locked');
        expect(r.steps).toBeLessThanOrEqual(512);
        expect(Math.abs(solver.markProgress()! - before)).toBeLessThan(1e-4);
    });

    it('does not read a drive at a small maxStep as creeping: it advances every step and reaches', () => {
        // 1000 steps of 1e-7: each window of 256 turns the crease 2.56e-5,
        // under FOLD_LOCKED_DRIFT, but every step goes the whole way asked.
        const { sheet } = halvedSquare();
        const solver = new RigidFoldSolver(sheet, { maxStep: 1e-7 });
        const r = solver.drive(new Map([[0, 1e-4]]));
        expect(r.outcome).toBe('reached');
        expect(solver.angle(0)).toBeCloseTo(1e-4, 10);
    });
});

describe('RigidFoldSolver with a crease folded shut', () => {
    it('drives another crease of the vertex, the shut crease held shut or opened, never past', () => {
        // Five creases round one vertex: two degrees of freedom, so crease
        // 2 can turn with crease 0 shut.
        const { sheet } = singleVertex([0, 60, 130, 200, 280]);
        const solver = new RigidFoldSolver(sheet);
        expect(solver.drive(new Map([[0, -Math.PI], [2, 0]])).outcome).toBe('reached');
        const r = solver.drive(new Map([[2, 0.3]]));
        expect(r.outcome).toBe('reached');
        expect(r.steps).toBeGreaterThan(0);
        expect(solver.angle(2)).toBeCloseTo(0.3, 9);
        expect(Math.abs(solver.angle(0))).toBeLessThanOrEqual(Math.PI);
        expect(r.residual).toBeLessThan(1e-10);
    });
});

/**
 * A square of side 2 cut into 8 triangles by its two midlines and two
 * diagonals, folded in half along the midline y = 0 to a hair past 180°
 * (π + 4e-16, as a crease shut by an earlier fold reads back). Returns the
 * solver there and the crease indices: `across` the shut midline's halves,
 * `down` the halves of x = 0. With `marks`, the halves of x = 0 are marked
 * to fold to 90°, one mountain and one valley (the layers fold together).
 */
function halfFoldedSquare(marks = false): { solver: RigidFoldSolver; across: number[]; down: [number, number] } {
    const f = drawPattern(
        [[-1, -1], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [0, 0]],
        [0, 1, 2, 3, 4, 5, 6, 7],
        [[7, 8], [8, 3], [1, 8], [8, 5], [0, 8], [8, 2], [8, 4], [8, 6]],
    );
    const ids = f.vertices.map((v) => v.id);
    if (marks) {
        for (const [a, b, kind] of [[1, 8, 'mountain'], [8, 5, 'valley']] as const) {
            const h = [...f.mesh.halfEdges.values()].find((e) => e.vertex.id === ids[b] && e.twin?.vertex.id === ids[a])!;
            h.crease = { kind, angle: 90 };
            h.twin!.crease = { kind, angle: 90 };
        }
    }
    const q = kernelQuery(f.mesh)!;
    const read = readFoldSheet(q, q.faceIds());
    if (!read.ok) throw new Error(read.reason);
    const { sheet } = read;
    const crease = (a: number, b: number) => sheet.creases.findIndex((c) =>
        [sheet.vertexIds[c.start], sheet.vertexIds[c.end]].sort().join() === [ids[a], ids[b]].sort().join());
    const across = [crease(7, 8), crease(8, 3)];
    const solver = new RigidFoldSolver(sheet);
    const angles = new Float64Array(sheet.creases.length);
    for (const c of across) angles[c] = Math.PI + 4e-16;
    expect(Math.abs(angles[across[0]])).toBeGreaterThan(Math.PI);
    expect(solver.pose(angles)).toBeLessThan(1e-12);
    return { solver, across, down: [crease(1, 8), crease(8, 5)] };
}

describe('RigidFoldSolver on a sheet folded in half, folded again in quarters', () => {
    it('drives the second fold with the first held shut (stopped at angle-limit, 0 steps)', () => {
        const { solver, across, down } = halfFoldedSquare();
        const r = solver.drive(new Map([[down[0], Math.PI / 2], [down[1], -Math.PI / 2]]));
        expect(r.outcome).toBe('reached');
        expect(r.steps).toBeGreaterThan(0);
        expect(solver.angle(down[0])).toBeCloseTo(Math.PI / 2, 9);
        for (const c of across) expect(Math.abs(solver.angle(c))).toBeCloseTo(Math.PI, 9);
        expect(r.residual).toBeLessThan(1e-10);
    });

    it('drives the second fold as a whole state naming the shut crease at 180°', () => {
        const { solver, across, down } = halfFoldedSquare();
        const targets = new Map(Array.from(solver.delta, (_, c) => [c, 0] as [number, number]));
        for (const c of across) targets.set(c, Math.PI);
        targets.set(down[0], Math.PI / 2);
        targets.set(down[1], -Math.PI / 2);
        const r = solver.drive(targets);
        expect(r.outcome).toBe('reached');
        expect(solver.angle(down[1])).toBeCloseTo(-Math.PI / 2, 9);
    });

    it('folds the second fold to its marks', () => {
        const { solver, across } = halfFoldedSquare(true);
        const r = solver.foldMarks(1);
        expect(r.outcome).toBe('reached');
        expect(solver.markProgress()!).toBeCloseTo(1, 6);
        for (const c of across) expect(Math.abs(solver.angle(c))).toBeCloseTo(Math.PI, 9);
    });
});
