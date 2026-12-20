/**
 * Reshaping a folded sheet by dragging a vertex: the
 * pattern changes, every panel stays flat and every interior vertex
 * developable (and flat-foldable when asked); the ground panel holds still.
 */
import { describe, expect, it } from 'vitest';
import type { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { kernelQuery } from '../half-edge/KernelQuery';
import { readFoldSheet, type FoldSheet } from './FoldSheet';
import { drawPattern, halvedSquare, singleVertex, type PatternFixture } from './FoldSheet.testutil';
import { RigidFoldSolver } from './RigidFoldSolver';
import { checkFoldSheet } from './FoldChecks';
import { reshapeFolded } from './FreeformSolver';

/** Write `positions` (the sheet's vertex order) into the mesh and read the sheet again. */
function place(mesh: HalfEdgeMesh, sheet: FoldSheet, positions: Float64Array): FoldSheet {
    sheet.vertexIds.forEach((id, i) => mesh.vertices.get(id)!.position.set(positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]));
    const q = kernelQuery(mesh)!;
    const read = readFoldSheet(q, sheet.panelIds);
    if (!read.ok) throw new Error(`not a sheet after: ${read.reason} ${read.detail ?? ''}`);
    return read.sheet;
}

/** The fixture folded by its rigid mechanism to `angles`, from panel 0. */
function foldedBy(f: PatternFixture, angles: number[]): FoldSheet {
    const solver = new RigidFoldSolver(f.sheet, { ground: 0 });
    expect(solver.pose(Float64Array.from(angles))).toBeLessThan(1e-9);
    return place(f.mesh, f.sheet, solver.positions());
}

/** A vertex of the sheet on no panel `ground` holds, farthest from it. */
function freeCorner(sheet: FoldSheet, ground: number): number {
    const held = new Set(sheet.panelVertices[ground]);
    return sheet.vertexIds.map((_, i) => i).filter((i) => !held.has(i)).at(-1)!;
}

const at = (x: Float64Array, v: number): [number, number, number] => [x[v * 3], x[v * 3 + 1], x[v * 3 + 2]];

describe('reshapeFolded', () => {
    it('drags a corner of a folded panel to where it is put, the ground panel still and every panel flat', () => {
        const f = halvedSquare();
        const sheet = foldedBy(f, [Math.PI / 2]);
        const v = freeCorner(sheet, 0);
        const p = at(sheet.positions, v);
        const target: [number, number, number] = [p[0] + 0.3, p[1] + 0.2, p[2] - 0.1];
        const r = reshapeFolded(sheet, 0, v, target);
        if (!r.ok) throw new Error(r.reason);
        expect(r.outcome).toBe('reached');
        for (let a = 0; a < 3; a++) expect(r.positions[v * 3 + a]).toBeCloseTo(target[a], 6);
        for (const g of sheet.panelVertices[0]) expect(at(r.positions, g)).toEqual(at(sheet.positions, g));
        place(f.mesh, sheet, r.positions);
    });

    it.each([false, true])('keeps a folded vertex of four creases developable (flat-foldable asked: %s)', (flatFoldable) => {
        const f = singleVertex();
        // A partial fold of the default flat-foldable vertex.
        const solver = new RigidFoldSolver(f.sheet, { ground: 0 });
        expect(solver.drive(new Map([[0, 0.6]])).outcome).toBe('reached');
        const sheet = place(f.mesh, f.sheet, solver.positions());
        expect(checkFoldSheet(sheet)).toEqual([]);
        const v = freeCorner(sheet, 0);
        const p = at(sheet.positions, v);
        const r = reshapeFolded(sheet, 0, v, [p[0] + 0.2, p[1] - 0.15, p[2] + 0.25], { flatFoldable });
        if (!r.ok) throw new Error(r.reason);
        expect(r.distance).toBeLessThan(Math.hypot(0.2, 0.15, 0.25));
        const after = place(f.mesh, sheet, r.positions);
        const problems = checkFoldSheet(after).filter((x) => x.check !== 'maekawa');
        expect(problems.filter((x) => x.check === 'developable')).toEqual([]);
        if (flatFoldable) expect(problems).toEqual([]);
        // The pattern changed: some sector of the vertex is not what it was.
        expect(r.positions).not.toEqual(sheet.positions);
    });

    it('refuses a vertex of the ground panel, which holds still', () => {
        const f = halvedSquare();
        const sheet = foldedBy(f, [Math.PI / 2]);
        expect(reshapeFolded(sheet, 0, sheet.panelVertices[0][0], [0, 0, 1])).toEqual({ ok: false, reason: 'fixed-vertex' });
    });

    it('keeps flat a panel whose corners at a third and two thirds round its loop lie in a line', () => {
        // The moving panel's bottom side is split six times: corners 0,
        // 3 and 6 of its loop are on it. Until 2026-11-30 the plane was
        // spanned by those three, which hold the panel to nothing.
        const xs = [0, 1 / 6, 2 / 6, 3 / 6, 4 / 6, 5 / 6, 1];
        const f = drawPattern(
            [[-1, -1], ...xs.map((x) => [x, -1] as [number, number]), [1, 1], [0, 1], [-1, 1]],
            [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
            [[1, 9]],
        );
        const moving = f.sheet.panelVertices.findIndex((loop) => loop.length > 4);
        const ground = 1 - moving;
        const solver = new RigidFoldSolver(f.sheet, { ground });
        expect(solver.pose(Float64Array.of(Math.PI / 2))).toBeLessThan(1e-9);
        const sheet = place(f.mesh, f.sheet, solver.positions());
        const loop = sheet.panelVertices[moving];
        for (const v of loop) {
            if (sheet.panelVertices[ground].includes(v)) continue;
            const p = at(sheet.positions, v);
            const r = reshapeFolded(sheet, ground, v, [p[0] + 0.2, p[1] + 0.3, p[2] - 0.2]);
            if (!r.ok) throw new Error(r.reason);
            const corners = loop.map((q) => at(r.positions, q));
            const n = [0, 0, 0];
            corners.forEach((a, i) => {
                const b = corners[(i + 1) % corners.length];
                n[0] += (a[1] - b[1]) * (a[2] + b[2]);
                n[1] += (a[2] - b[2]) * (a[0] + b[0]);
                n[2] += (a[0] - b[0]) * (a[1] + b[1]);
            });
            const len = Math.hypot(n[0], n[1], n[2]);
            const depth = corners.map((c) => (c[0] * n[0] + c[1] * n[1] + c[2] * n[2]) / len);
            expect(Math.max(...depth) - Math.min(...depth), `corner ${v} dragged`).toBeLessThan(1e-8);
        }
    });
});
