import { describe, expect, it } from 'vitest';
import { checkFlatFold, checkFoldSheet, sectorAngles } from './FoldChecks';
import { readFoldSheet } from './FoldSheet';
import { miuraSheet, singleVertex } from './FoldSheet.testutil';

describe('FoldChecks', () => {
    it('reads the sector angles of a vertex in ring order, summing to 360°', () => {
        const { sheet } = singleVertex([0, 60, 160, 280]);
        const sectors = sectorAngles(sheet, 0);
        expect(sectors.reduce((s, a) => s + a, 0)).toBeCloseTo(360, 9);
        expect([...sectors].sort((a, b) => a - b).map((a) => Math.round(a))).toEqual([60, 80, 100, 120]);
    });

    it('passes a flat-foldable vertex with no marks', () => {
        expect(checkFoldSheet(singleVertex().sheet)).toEqual([]);
    });

    it('flags a vertex that breaks Kawasaki, by half its alternate-sum defect', () => {
        const problems = checkFoldSheet(singleVertex([0, 60, 170, 280]).sheet);
        expect(problems).toHaveLength(1);
        expect(problems[0].check).toBe('kawasaki');
        expect(Math.abs(problems[0].by)).toBeCloseTo(10, 6);
    });

    it('flags an odd-degree vertex as never flat-foldable', () => {
        expect(checkFoldSheet(singleVertex([0, 120, 240]).sheet).map((p) => p.check)).toEqual(['kawasaki']);
    });

    it('checks Maekawa only where every crease at a vertex is marked', () => {
        const f = singleVertex();
        const marked = [...f.mesh.halfEdges.values()].filter((h) => h.face && h.twin?.face);
        for (const h of marked) h.crease = { kind: 'mountain' };
        const read = readFoldSheet(f.q, f.q.faceIds());
        expect(read.ok).toBe(true);
        if (!read.ok) return;
        expect(checkFoldSheet(read.sheet)).toEqual([{ vertexId: read.sheet.vertexIds[read.sheet.interior[0]], check: 'maekawa', by: 2 }]);
    });

    it('passes a flat-foldable vertex whose coordinates are written to six decimals, as a FOLD file writes them', () => {
        // A FOLD file rounds each coordinate; the rounding turns each crease
        // by about 1e-6 / its length, which a check at the drawing
        // resolution read as a Kawasaki failure.
        const f = singleVertex([0, 60, 160, 280]);
        for (const v of f.mesh.vertices.values()) {
            v.position.set(Number(v.position.x.toFixed(6)), Number(v.position.y.toFixed(6)), v.position.z);
        }
        const read = readFoldSheet(f.q, f.q.faceIds());
        expect(read.ok).toBe(true);
        if (!read.ok) return;
        expect(checkFoldSheet(read.sheet)).toEqual([]);
    });

    it('still flags a vertex a twentieth of a degree off Kawasaki', () => {
        const problems = checkFoldSheet(singleVertex([0, 60, 160.1, 280]).sheet);
        expect(problems.map((p) => p.check)).toEqual(['kawasaki']);
    });

    it('passes every vertex of a Miura sheet', () => {
        expect(checkFoldSheet(miuraSheet(3, 3).sheet)).toEqual([]);
    });

    it('answers headless for a set of faces, and refuses faces that are no sheet', () => {
        const f = singleVertex([0, 60, 170, 280]);
        const check = checkFlatFold(f.q, f.q.faceIds());
        expect(check.ok && check.problems.map((p) => p.check)).toEqual(['kawasaki']);
        expect(checkFlatFold(f.q, [])).toEqual({ ok: false, code: 'empty', message: 'Fold needs the faces of a sheet.' });
    });
});

describe('FoldChecks: the layers', () => {
    /** Sectors 50°, 80°, 130°, 100°, each crease marked by its direction. */
    const marked = (kinds: Record<number, 'mountain' | 'valley' | undefined>) => {
        const f = singleVertex([0, 50, 130, 260]);
        for (const h of f.mesh.halfEdges.values()) {
            if (!h.face || !h.twin?.face) continue;
            const [o, e] = h.twin.vertex.position.lengthSq() === 0 ? [h.twin.vertex, h.vertex] : [h.vertex, h.twin.vertex];
            let d = Math.round((Math.atan2(e.position.y - o.position.y, e.position.x - o.position.x) * 180) / Math.PI);
            if (d < 0) d += 360;
            const kind = kinds[d];
            if (kind) h.crease = { kind };
        }
        return f;
    };

    it('finds a vertex that passes Kawasaki and Maekawa but whose smallest sector has two mountains cannot fold flat, naming its creases', () => {
        const f = marked({ 0: 'mountain', 50: 'mountain', 130: 'mountain', 260: 'valley' });
        const r = checkFlatFold(f.q, f.q.faceIds());
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(r.problems).toEqual([]);
        expect(r.layers.kind).toBe('not-flat-foldable');
        expect(r.layers.verdict).toBe('not-flat-foldable');
        if (r.layers.kind !== 'not-flat-foldable') return;
        expect(r.layers.edgeIds.length).toBeGreaterThan(0);
    });

    it('passes the same vertex marked so it folds, and checks no layers until every crease is marked', () => {
        const good = marked({ 0: 'mountain', 50: 'valley', 130: 'mountain', 260: 'mountain' });
        const r = checkFlatFold(good.q, good.q.faceIds());
        expect(r.ok && r.layers).toEqual({ kind: 'flat-foldable', verdict: 'flat-foldable' });
        const part = marked({ 0: 'mountain', 50: 'valley' });
        const s = checkFlatFold(part.q, part.q.faceIds());
        expect(s.ok && s.layers).toEqual({ kind: 'not-checked', verdict: 'not-checked', why: 'unmarked' });
    });
});
