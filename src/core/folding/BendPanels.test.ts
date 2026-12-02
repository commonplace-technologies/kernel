import { describe, expect, it } from 'vitest';
import { bendSheet, canBend } from './BendPanels';
import { checkFoldSheet, closedVertices, sectorAngles } from './FoldChecks';
import type { FoldSheet } from './FoldSheet';
import { RigidFoldSolver } from './RigidFoldSolver';
import { drawPattern, halvedSquare, miuraSheet } from './FoldSheet.testutil';

const deg = (d: number) => (d * Math.PI) / 180;

/**
 * One interior vertex O = (0, 0) met by three creases: a closed vertex.
 * The panel between the creases at 270° and 135° spans 225°, so any
 * triangulation of it has a diagonal at O.
 */
function closedCorner() {
    const t = 2 * Math.tan(deg(20));
    return drawPattern(
        [[-2, -2], [0, -2], [2, -2], [2, 2], [-2, 2], [-2, -t], [0, 0]],
        [0, 1, 2, 3, 4, 5],
        [[1, 6], [6, 4], [6, 5]],
    );
}

/** Each ring's consecutive creases share the panel between them, and its sectors make a full turn. */
function expectRingsHold(sheet: FoldSheet): void {
    sheet.rings.forEach((ring, k) => {
        for (let j = 0; j < ring.length; j++) {
            const c = sheet.creases[ring[j].crease];
            const next = sheet.creases[ring[(j + 1) % ring.length].crease];
            expect([c.out, c.in]).toContain(ring[j].after);
            expect([next.out, next.in]).toContain(ring[j].after);
            const v = sheet.interior[k];
            expect(sheet.panelVertices[ring[j].after]).toContain(v);
        }
        expect(sectorAngles(sheet, k).reduce((s, a) => s + a, 0)).toBeCloseTo(360, 9);
    });
}

describe('bendSheet', () => {
    it('leaves a sheet of triangles as it is', () => {
        const f = drawPattern([[0, 0], [2, 0], [0, 2]], [0, 1, 2], []);
        expect(canBend(f.sheet)).toBe(false);
        expect(bendSheet(f.sheet)).toBe(f.sheet);
    });

    it('splits each panel of k corners into k − 2 triangles along k − 3 virtual creases', () => {
        const { sheet } = miuraSheet(3, 3);
        const bent = bendSheet(sheet);
        expect(bent.panelIds).toHaveLength(18);
        expect(bent.panelVertices.every((t) => t.length === 3)).toBe(true);
        expect(bent.creases.filter((c) => c.virtual)).toHaveLength(9);
        expect(bent.creases.filter((c) => !c.virtual)).toHaveLength(sheet.creases.length);
        // Every face id is kept, each twice.
        expect(new Set(bent.panelIds)).toEqual(new Set(sheet.panelIds));
        // The vertices are the sheet's own; the interior ones gain the diagonals at them.
        expect(bent.vertexIds).toBe(sheet.vertexIds);
        expect(bent.interior).toEqual(sheet.interior);
        expectRingsHold(bent);
        expect(checkFoldSheet(bent).filter((p) => p.check === 'developable')).toEqual([]);
    });

    it('keeps each real crease between the triangles that hold its edge', () => {
        const { sheet } = halvedSquare();
        const bent = bendSheet(sheet);
        const c = bent.creases.find((x) => !x.virtual)!;
        const has = (panel: number, a: number, b: number) => {
            const t = bent.panelVertices[panel];
            return t.some((x, i) => x === a && t[(i + 1) % 3] === b);
        };
        expect(has(c.out, c.start, c.end)).toBe(true);
        expect(has(c.in, c.end, c.start)).toBe(true);
        for (const v of bent.creases.filter((x) => x.virtual)) {
            expect(has(v.out, v.start, v.end)).toBe(true);
            expect(has(v.in, v.end, v.start)).toBe(true);
        }
    });

    it('closes at rest, and folds more freely than the rigid sheet', () => {
        const { sheet } = miuraSheet(3, 3);
        const rigid = new RigidFoldSolver(sheet);
        const bent = new RigidFoldSolver(bendSheet(sheet));
        expect(bent.residualNorm()).toBeLessThan(1e-12);
        expect(bent.degreesOfFreedom()!).toBeGreaterThan(rigid.degreesOfFreedom()!);
    });
});

describe('closed vertices', () => {
    it('reports a vertex of three creases, which holds a rigid sheet flat', () => {
        const f = closedCorner();
        const o = f.vertices[6].id;
        expect(closedVertices(f.sheet)).toEqual([o]);
        const rigid = new RigidFoldSolver(f.sheet);
        // Flat is singular (the Jacobian counts one freedom there), but no
        // finite fold closes three panels round a point.
        const driven = f.sheet.creases.findIndex((c) => f.sheet.vertexIds[c.start] === o || f.sheet.vertexIds[c.end] === o);
        expect(rigid.drive(new Map([[driven, deg(30)]])).outcome).toBe('locked');
        expect(Math.abs(rigid.angle(driven))).toBeLessThan(deg(0.01));
    });

    it('frees it when its panels bend: the vertex gains a diagonal and folds', () => {
        const f = closedCorner();
        const o = f.sheet.vertexIds.indexOf(f.vertices[6].id);
        const bent = bendSheet(f.sheet);
        expect(closedVertices(bent)).toEqual([]);
        expectRingsHold(bent);
        const solver = new RigidFoldSolver(bent);
        expect(solver.degreesOfFreedom()!).toBeGreaterThan(0);
        const driven = bent.creases.findIndex((c) => !c.virtual && (c.start === o || c.end === o));
        const result = solver.drive(new Map([[driven, deg(30)]]));
        expect(result.outcome).toBe('reached');
        expect(solver.angle(driven)).toBeCloseTo(deg(30), 9);
        expect(bent.creases.some((c, i) => c.virtual && Math.abs(solver.angle(i)) > 1e-6)).toBe(true);
    });
});
