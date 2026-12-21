import { describe, expect, it } from 'vitest';
import { foldMechanism, type FoldMechanism } from './FoldMechanism';
import { planFold } from './planFold';
import { miuraSheet, singleVertex } from './FoldSheet.testutil';

type Read = Extract<FoldMechanism, { ok: true }>;

function read(m: FoldMechanism): Read {
    if (!m.ok) throw new Error(`not a sheet: ${m.code}`);
    return m;
}

/** The loop's rows at `degrees`, flattened. */
function rowsAt(m: FoldMechanism): number[] {
    return read(m).loops.flatMap((l) => [...l.residual]);
}

describe('foldMechanism', () => {
    it('reads a flat vertex of four creases: two freedoms flat, closed, each turn row a crease direction', () => {
        const { q, sheet } = singleVertex([0, 60, 160, 280]);
        const m = read(foldMechanism(q, q.faceIds()));
        expect(m.creases).toHaveLength(4);
        expect(m.loops).toHaveLength(1);
        expect(m.loops[0].vertexId).toBe(sheet.vertexIds[sheet.interior[0]]);
        for (const r of m.loops[0].residual) expect(Math.abs(r)).toBeLessThan(1e-12);
        // Flat, every direction lies in the sheet's plane: the rows have rank 2.
        expect(m.freedomCount).toBe(2);
        for (const d of m.loops[0].derivatives) {
            expect(Math.hypot(d[0], d[1], d[2])).toBeCloseTo(1, 12);
            expect(Math.abs(d[2])).toBeLessThan(1e-12);
        }
    });

    it('has one freedom once folded, and reads the angles Fold left', () => {
        const { q } = singleVertex([0, 60, 160, 280]);
        const plan = planFold(q, { faceIds: q.faceIds(), angles: [{ edgeId: q.edgeIds().find((id) => q.edge(id)!.faceIds.length === 2)!, degrees: 40 }] });
        expect(plan.ok && plan.outcome).toBe('reached');
        if (!plan.ok) return;
        // planFold moved the solver, not the mesh: read the rows at its angles.
        const degrees: Record<string, number> = {};
        plan.sheet.creases.forEach((c, i) => { degrees[c.edgeId] = (plan.solver.angle(i) * 180) / Math.PI; });
        const m = read(foldMechanism(q, q.faceIds(), { degrees }));
        expect(m.freedomCount).toBe(1);
        for (const r of rowsAt(m)) expect(Math.abs(r)).toBeLessThan(1e-8);
        for (const c of m.creases) expect(c.degrees).toBeCloseTo(degrees[c.edgeId], 12);
    });

    it('gives derivatives that match a central difference of the rows, per degree', () => {
        const { q } = singleVertex([0, 60, 160, 280]);
        const off: Record<string, number> = {};
        const flat = read(foldMechanism(q, q.faceIds()));
        flat.creases.forEach((c, i) => { off[c.edgeId] = [25, -40, 30, -20][i]; });
        // Off the states the sheet can take, the loop does not close.
        expect(Math.max(...rowsAt(foldMechanism(q, q.faceIds(), { degrees: off })).map(Math.abs))).toBeGreaterThan(1);
        // At a closed state the rows' derivative is the crease direction:
        // a central difference agrees to second order in the step.
        const h = 1e-4;
        flat.loops[0].creases.forEach((c, j) => {
            const id = flat.creases[c].edgeId;
            const plus = rowsAt(foldMechanism(q, q.faceIds(), { degrees: { [id]: h } }));
            const minus = rowsAt(foldMechanism(q, q.faceIds(), { degrees: { [id]: -h } }));
            for (let d = 0; d < 3; d++) expect((plus[d] - minus[d]) / (2 * h)).toBeCloseTo(flat.loops[0].derivatives[j][d], 8);
        });
    });

    it('has one freedom on a Miura-ori sheet, folded or flat', () => {
        const { q } = miuraSheet(3, 3);
        const m = read(foldMechanism(q, q.faceIds()));
        expect(m.loops).toHaveLength(4);
        // Flat, each vertex's rows lie in the sheet's plane: rank 2 each,
        // 12 creases less 8. Folded, the sheet has its one way to go.
        expect(m.freedomCount).toBe(4);
        const plan = planFold(q, { faceIds: q.faceIds(), angles: [{ edgeId: m.creases[0].edgeId, degrees: 60 }], followMarks: false });
        expect(plan.ok && plan.outcome).toBe('reached');
        if (!plan.ok) return;
        const degrees: Record<string, number> = {};
        plan.sheet.creases.forEach((c, i) => { degrees[c.edgeId] = (plan.solver.angle(i) * 180) / Math.PI; });
        expect(read(foldMechanism(q, q.faceIds(), { degrees })).freedomCount).toBe(1);
    });

    it('refuses faces that are not a sheet, a ground face not among them, and an unknown crease', () => {
        const { q } = singleVertex();
        expect(foldMechanism(q, [])).toMatchObject({ ok: false, code: 'empty' });
        expect(foldMechanism(q, q.faceIds(), { groundFaceId: 'nope' })).toMatchObject({ ok: false, code: 'not-in-operand' });
        expect(foldMechanism(q, q.faceIds(), { degrees: { nope: 10 } })).toMatchObject({ ok: false, code: 'unknown-crease' });
    });
});
