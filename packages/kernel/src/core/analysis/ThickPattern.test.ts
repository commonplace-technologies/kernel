/**
 * ADR-135 D4 reading 2: a part drawn as surfaces, unfolded for a plate of
 * thickness t. Each fold's flat length loses its bend deduction, half from
 * each side, and the net closes up so the folds still meet.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addPolygonPrismShell } from '../half-edge/CuboidBuilder';
import { loadUnfolding, type PatternPiece, type Point2 } from '../half-edge/KernelQuery';
import { bendDeduction, dinKFactor, insideDepth } from '../folding/BendAllowance';
import { thickenPattern } from './ThickPattern';
import { unfoldFaces } from './Unfolding';

beforeAll(async () => { await loadUnfolding(); });

const DEG = Math.PI / 180;

function box(size: number): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    addPolygonPrismShell(
        mesh,
        [new Vector3(0, 0, 0), new Vector3(size, 0, 0), new Vector3(size, size, 0), new Vector3(0, size, 0)],
        size,
    );
    return mesh;
}

/** Two quads, `a` long and `b` long, sharing a 20-wide edge, at fold angle `deg`. */
function bracket(a: number, b: number, deg: number): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    const t = deg * DEG; // the fold angle: the far leg's turn away from the near leg's line
    const far = (y: number) => new Vector3(b * Math.cos(t), y, b * Math.sin(t));
    const p = [
        new Vector3(-a, 0, 0), new Vector3(0, 0, 0), new Vector3(0, 20, 0), new Vector3(-a, 20, 0),
        far(0), far(20),
    ].map((v) => mesh.addVertex(v));
    for (const [i, j] of [[0, 1], [1, 2], [2, 3], [3, 0], [1, 4], [4, 5], [5, 2]]) mesh.makeFaceEdge(p[i], p[j]);
    return mesh;
}

const area = (ring: readonly Point2[]) =>
    Math.abs(ring.reduce((s, p, i) => {
        const q = ring[(i + 1) % ring.length];
        return s + p[0] * q[1] - q[0] * p[1];
    }, 0)) / 2;

const near = (p: Point2, q: Point2) => Math.hypot(p[0] - q[0], p[1] - q[1]);

function folds(pieces: readonly PatternPiece[]) {
    return pieces.flatMap((p) => p.edges.filter((e) => e.role === 'fold').map((e) => ({ piece: p, e })));
}

describe('thickenPattern (ADR-135 D4, reading 2)', () => {
    it('reports each fold tighter than the material\'s smallest radius, the stricter of the two, without refusing', () => {
        const pattern = unfoldFaces(box(10));
        const limit = { axisAlongGrain: 0.5, axisAcrossGrain: 3 };
        const tight = thickenPattern(pattern, { thickness: 1, side: 'front', radius: 2, minFoldRadius: limit });
        expect(tight.ok).toBe(true);
        if (!tight.ok) return;
        expect(tight.tightFolds).toHaveLength(tight.folds.length);
        for (const b of tight.tightFolds!) expect(b).toMatchObject({ radius: 2, minFoldRadius: 3 });
        const gentle = thickenPattern(pattern, { thickness: 1, side: 'front', radius: 3, minFoldRadius: limit });
        expect(gentle.ok && gentle.tightFolds).toEqual([]);
        const none = thickenPattern(pattern, { thickness: 1, side: 'front', radius: 2 });
        expect(none.ok && 'tightFolds' in none).toBe(false);
    });

    it('a 10 box of 1 mm board, faces its outside: each fold loses BD(t), and every fold still meets its mate', () => {
        const pattern = unfoldFaces(box(10));
        const thick = thickenPattern(pattern, { thickness: 1, side: 'front', radius: 0, kFactor: 0.5 });
        expect(thick.ok).toBe(true);
        if (!thick.ok) return;
        // A convex box: every fold a 90° mountain, so the faces are the outside skin (d = t).
        const bd = bendDeduction(90 * DEG, 0, 1, 0.5, 1);
        expect(bd).toBeCloseTo(2 - Math.PI / 4, 12);
        const pieces = thick.pattern.islands[0].pieces;
        for (const p of pieces) {
            const n = p.edges.filter((e) => e.role === 'fold').length;
            // A square losing BD/2 on each folded side: opposite folds take a whole BD off one span.
            const original = pattern.islands[0].pieces.find((q) => q.faceId === p.faceId)!;
            expect(area(original.loops[0])).toBeCloseTo(100, 9);
            const sides = p.edges.map((e) => near(e.path[0], e.path[e.path.length - 1]));
            for (const [i, e] of p.edges.entries()) {
                const before = 10;
                const prev = p.edges[(i + p.edges.length - 1) % p.edges.length];
                const next = p.edges[(i + 1) % p.edges.length];
                const lost = (prev.role === 'fold' ? bd / 2 : 0) + (next.role === 'fold' ? bd / 2 : 0);
                expect(sides[i]).toBeCloseTo(before - lost, 9);
                void e;
            }
            expect(n).toBeGreaterThan(0);
        }
        // Every fold record still lies on its mate's line. Their lengths may
        // differ: each side is cut back by its own piece's other folds (the
        // corner relief of a real box).
        const all = folds(pieces);
        expect(all).toHaveLength(10);
        for (const { piece, e } of all) {
            const mate = all.find((f) => f.piece.faceId === e.mateFaceIds[0] && f.e.mateFaceIds[0] === piece.faceId)!;
            expect(mate).toBeDefined();
            const [a, b] = e.path;
            const len = near(a, b);
            const off = (q: Point2) => Math.abs((b[0] - a[0]) * (q[1] - a[1]) - (b[1] - a[1]) * (q[0] - a[0])) / len;
            for (const q of mate.e.path) expect(off(q)).toBeLessThan(1e-9);
        }
        expect(thick.folds).toHaveLength(5);
        for (const f of thick.folds) expect(f.deduction).toBeCloseTo(bd, 12);
    });

    it('an L bracket, 50 + 30 legs, 2 mm, r = 2, DIN K: the strip is 80 − BD long', () => {
        const pattern = unfoldFaces(bracket(50, 30, 90));
        expect(pattern.islands).toHaveLength(1);
        const fold = folds(pattern.islands[0].pieces)[0].e;
        const theta = Math.abs(fold.foldDegrees!) * DEG;
        const d = insideDepth('front', 2, Math.sign(fold.foldDegrees!));
        const bd = bendDeduction(theta, 2, 2, dinKFactor(2, 2), d);
        const thick = thickenPattern(pattern, { thickness: 2, side: 'front', radius: 2 });
        expect(thick.ok).toBe(true);
        if (!thick.ok) return;
        const pieces = thick.pattern.islands[0].pieces;
        const total = pieces.reduce((s, p) => s + area(p.loops[0]), 0);
        expect(total).toBeCloseTo(20 * (80 - bd), 9);
        // The two pieces still meet along the fold, so the strip is one span.
        const xs = pieces.flatMap((p) => p.loops[0]);
        const span = (k: 0 | 1) => Math.max(...xs.map((q) => q[k])) - Math.min(...xs.map((q) => q[k]));
        expect(Math.max(span(0), span(1))).toBeCloseTo(80 - bd, 9);
    });

    it('takes K as given, and the middle as the faces when asked', () => {
        const pattern = unfoldFaces(bracket(50, 30, 90));
        const thick = thickenPattern(pattern, { thickness: 2, side: 'middle', radius: 1, kFactor: 0.4 });
        expect(thick.ok).toBe(true);
        if (!thick.ok) return;
        expect(thick.folds[0].deduction).toBeCloseTo(bendDeduction(90 * DEG, 1, 2, 0.4, 1), 12);
    });

    it('takes a fold\'s allowance from the shop\'s bend table, over kFactor, when its radius is in it', () => {
        const pattern = unfoldFaces(bracket(50, 30, 90));
        const fold = folds(pattern.islands[0].pieces)[0].e;
        const d = insideDepth('front', 2, Math.sign(fold.foldDegrees!));
        const bendTable = [{ degrees: 90, radius: 2, allowance: 4.4 }];
        const thick = thickenPattern(pattern, { thickness: 2, side: 'front', radius: 2, kFactor: 0.45, bendTable });
        expect(thick.ok).toBe(true);
        if (!thick.ok) return;
        // BD = 2·SB − BA, with the table's BA.
        expect(thick.folds[0].deduction).toBeCloseTo(2 * (2 + d) * Math.tan(45 * DEG) - 4.4, 9);
        // A table of another radius leaves the fold to kFactor.
        const other = thickenPattern(pattern, { thickness: 2, side: 'front', radius: 2, kFactor: 0.45, bendTable: [{ degrees: 90, radius: 6, allowance: 12 }] });
        expect(other.ok && other.folds[0].deduction).toBeCloseTo(bendDeduction(90 * DEG, 2, 2, 0.45, d), 9);
    });

    it('refuses a closed hem off the inside skin, naming the fold', () => {
        // The 90° bracket's pattern with its fold records set to a closed hem.
        const base = unfoldFaces(bracket(50, 30, 90));
        const sign = Math.sign(folds(base.islands[0].pieces)[0].e.foldDegrees!);
        const pattern = {
            ...base,
            islands: base.islands.map((i) => ({
                pieces: i.pieces.map((p) => ({
                    ...p,
                    edges: p.edges.map((e) => (e.role === 'fold' ? { ...e, foldDegrees: sign * 179.5 } : e)),
                })),
            })),
        };
        const records = folds(pattern.islands[0].pieces);
        const fold = records[0].e;
        // Put the faces on the outside of this hem.
        const side = Math.sign(fold.foldDegrees!) > 0 ? 'front' : 'back';
        const thick = thickenPattern(pattern, { thickness: 1, side, radius: 0 });
        expect(thick.ok).toBe(false);
        if (thick.ok) return;
        expect(thick.code).toBe('hem-mold-line');
        expect(records.map((r) => r.e.halfEdgeId)).toContain(thick.halfEdgeId);
    });

    it('leaves a pattern with no folds as it was', () => {
        const pattern = unfoldFaces(box(10), undefined, { connect: false });
        const thick = thickenPattern(pattern, { thickness: 1, side: 'front', radius: 0 });
        expect(thick.ok).toBe(true);
        if (thick.ok) expect(thick.pattern).toEqual(pattern);
    });
});
