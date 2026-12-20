/**
 * Seams as data (K5): runs, match marks and cut paths for strip-split
 * faces and gores (`PieceSeams.ts`).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector2, Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { makeQuadRuledSurface } from '../half-edge/FaceSurface';
import { loadHostPatchImpl } from '../half-edge/HostPatchCore';
import { splitToTolerance, type GoreSplit, type StripSplit } from './StripSplit';
import { goreSeams, seamOptionsFor, stripSplitSeams, type PieceSeams, type SeamOptions } from './PieceSeams';
import { materialFromSheetStock } from './Material';
import { presetStock } from './Material.presets.testutil';

beforeAll(async () => { await loadHostPatchImpl(); });

let mesh = new HalfEdgeMesh();
function hypar(L: number, h: number): Face {
    mesh = new HalfEdgeMesh();
    const c = [new Vector3(0, 0, 0), new Vector3(L, 0, 0), new Vector3(L, L, h), new Vector3(0, L, 0)];
    const v1 = mesh.addVertex(c[0]);
    const { vertex: v2 } = mesh.makeEdgeVertex(v1, c[1]);
    const { vertex: v3 } = mesh.makeEdgeVertex(v2, c[2]);
    const { vertex: v4 } = mesh.makeEdgeVertex(v3, c[3]);
    mesh.makeFaceEdge(v4, v1);
    const face = [...mesh.faces.values()][0];
    face.surface = makeQuadRuledSurface(mesh.getFaceHalfEdges(face));
    return face;
}

const split = (face: Face): StripSplit => splitToTolerance(face, { mode: 'strain', value: 0.001 })!;
const opts = (allowance: number, kerf = 0): SeamOptions => ({ allowance, kerf, markSpacing: 0.1 });

function area(loop: readonly Vector2[]): number {
    let a = 0;
    for (let i = 0; i < loop.length; i++) { const p = loop[i], q = loop[(i + 1) % loop.length]; a += p.x * q.y - q.x * p.y; }
    return a / 2;
}

/** Distance from `p` to the closed polyline `loop`. */
function distToLoop(p: Vector2, loop: readonly Vector2[]): number {
    let best = Infinity;
    for (let i = 0; i < loop.length; i++) {
        const a = loop[i], b = loop[(i + 1) % loop.length];
        const ab = b.clone().sub(a);
        const t = Math.max(0, Math.min(1, p.clone().sub(a).dot(ab) / Math.max(ab.lengthSq(), 1e-30)));
        best = Math.min(best, a.clone().addScaledVector(ab, t).distanceTo(p));
    }
    return best;
}

function outlineOf(s: PieceSeams): Vector2[] {
    return s.runs.filter((r) => r.kind !== 'fold').flatMap((r) => r.path.slice(0, -1));
}

describe('stripSplitSeams, uncut', () => {
    it('one piece: a run on each face edge, the folds marked', () => {
        const face = hypar(1, 0.5);
        const s = split(face);
        const [piece] = stripSplitSeams(face, s, opts(0))!;
        const edgeRuns = piece.runs.filter((r) => r.kind === 'edge');
        const folds = piece.runs.filter((r) => r.kind === 'fold');
        expect(edgeRuns).toHaveLength(4);
        expect(new Set(edgeRuns.map((r) => r.halfEdgeId)).size).toBe(4);
        for (const r of edgeRuns) {
            const h = mesh.getFaceHalfEdges(face).find((e) => e.id === r.halfEdgeId)!;
            expect(h).toBeDefined();
            expect(r.key).toBe(`edge:${[h.id, h.twin!.id].sort()[0]}`);
        }
        expect(folds).toHaveLength(s.strips - 1);
        expect(area(outlineOf(piece))).toBeGreaterThan(0);
        // A 1 m edge at 0.1 m spacing: ten intervals, nine marks.
        const bottom = edgeRuns.find((r) => Math.abs(r.length - 1) < 0.02)!;
        expect(bottom.marks).toHaveLength(9);
    });

    it('a zero allowance and kerf cut on the seam line; an allowance cuts that far outside', () => {
        const face = hypar(1, 0.5);
        const s = split(face);
        const [flush] = stripSplitSeams(face, s, opts(0))!;
        const outline = outlineOf(flush);
        for (const p of flush.cutPath) expect(distToLoop(p, outline)).toBeLessThan(1e-9);
        const [wide] = stripSplitSeams(face, s, opts(0.01, 0.004))!;
        expect(wide.cutPathSimple).toBe(true);
        for (const p of wide.cutPath) expect(distToLoop(p, outline)).toBeGreaterThan(0.012 - 1e-9);
        expect(area(wide.cutPath)).toBeGreaterThan(area(outline));
    });
});

describe('stripSplitSeams, cut along the folds', () => {
    it('one piece per strip; neighbors share the fold key, length and marks', () => {
        const face = hypar(1, 0.5);
        const s = split(face);
        const pieces = stripSplitSeams(face, s, opts(0.005), true)!;
        expect(pieces).toHaveLength(s.strips);
        for (let k = 0; k + 1 < pieces.length; k++) {
            const key = `fold:${face.id}:${k}`;
            const a = pieces[k].runs.find((r) => r.key === key)!;
            const b = pieces[k + 1].runs.find((r) => r.key === key)!;
            expect(a.length).toBeCloseTo(b.length, 9);
            expect(a.marks).toHaveLength(b.marks.length);
        }
        for (const p of pieces) {
            expect(p.runs).toHaveLength(4);
            expect(p.cutPathSimple).toBe(true);
        }
        // The face's end edges sit on the first and last strips only.
        const ends = pieces.map((p) => p.runs.filter((r) => r.kind === 'edge' && !r.key.includes('@')).length);
        expect(ends[0]).toBe(1);
        expect(ends.at(-1)).toBe(1);
        expect(ends.slice(1, -1).every((x) => x === 0)).toBe(true);
    });
});

describe('goreSeams', () => {
    it('neighboring gores share a side key and the same number of marks', () => {
        // Three synthetic gores, 1 m long, their shared sides a little apart in length.
        const gore = (x: number, w: number, stretch: number): GoreSplit['gores'][number] => {
            const a0 = [0, 0.25, 0.5, 0.75, 1].map((y) => new Vector2(x, y));
            const a1 = [0, 0.25, 0.5, 0.75, 1].map((y) => new Vector2(x + w, y * stretch));
            return { loop: [...a0, ...a1.slice().reverse()], strain: { relative: 0, absolute: 0 }, sides: { a0, a1 } };
        };
        const gores = [gore(0, 0.3, 1.0004), gore(0.3, 0.3, 1), gore(0.6, 0.3, 1)];
        const seams = goreSeams('f', gores, opts(0.01));
        expect(seams).toHaveLength(3);
        for (let k = 1; k < 3; k++) {
            const key = `gore:f:${k}`;
            const a = seams[k - 1].runs.find((r) => r.key === key)!;
            const b = seams[k].runs.find((r) => r.key === key)!;
            expect(a.marks).toHaveLength(b.marks.length);
        }
        for (const s of seams) expect(s.cutPathSimple).toBe(true);
    });
});

describe('seamOptionsFor', () => {
    it('reads the seam and kerf from a material', () => {
        const m = materialFromSheetStock(presetStock('ply-birch-6'));
        expect(seamOptionsFor(m, 0.1)).toEqual({ allowance: 0, kerf: m.kerf, markSpacing: 0.1 });
        expect(seamOptionsFor(m, 0.1, 'welded')).toMatchObject({ code: 'no-such-seam', message: expect.stringMatching(/no welded seam/) });
    });
});
