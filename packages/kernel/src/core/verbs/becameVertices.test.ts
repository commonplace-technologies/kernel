/**
 * `became` says what became of the corners an edit touched
 * (`became.vertices`), and an edge that erasing heals says which pieces it
 * was healed from, as a merged face does: kernel issue
 * https://github.com/commonplace-technologies/kernel/issues/1800.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Model, diff, draw, erase, loadKernel, loadModel, offset, query, saveModel } from '../../kernel/index';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { noteVertexMerged, noteVertexSplit, recordFaceLineage } from '../half-edge/FaceLineage';
import { Vector3 } from '../math/linear';
import { readBecame } from './VerbBecame';

type P = [number, number, number];
const rect: [P, P, P, P] = [[0, 0, 0], [4, 0, 0], [4, 3, 0], [0, 3, 0]];

describe('became: corners, and the pieces of a healed edge', () => {
    beforeAll(async () => {
        await loadKernel();
    });

    it('erasing the line across a rectangle heals each side, merged from its two pieces', async () => {
        const m = new Model();
        await draw.rectangle(m, { corners: rect });
        const line = await draw.line(m, { points: [[2, 0, 0], [2, 3, 0]] });
        // Drawing the line cut each side: each half kept, and gained a piece.
        const pieces = line.became.halfEdges.filter((l) => l.kind === 'split');
        expect(pieces).toHaveLength(4);
        const erased = await erase(m, { entityIds: line.value!.halfEdgeIds });
        const healed = erased.became.halfEdges.filter((l) => l.kind === 'merged');
        expect(healed).toHaveLength(4);
        // Each healed half came from one half and the piece cut from it.
        for (const p of pieces) {
            expect(healed.some((h) => h.from.includes(p.halfEdge) && h.from.includes(p.from[0]))).toBe(true);
        }
        // No half of the sides is new from nothing.
        expect(erased.became.halfEdges.filter((l) => l.kind === 'made')).toEqual([]);
    });

    it('the corners a line makes on an edge are made, and removed when erasing the line heals it', async () => {
        const m = new Model();
        const drawn = await draw.rectangle(m, { corners: rect });
        expect(drawn.became.vertices.map((l) => l.kind)).toEqual(['made', 'made', 'made', 'made']);
        const line = await draw.line(m, { points: [[2, 0, 0], [2, 3, 0]] });
        const made = line.became.vertices.filter((l) => l.kind === 'made').map((l) => l.vertex).sort();
        expect(made).toHaveLength(2);
        const erased = await erase(m, { entityIds: line.value!.halfEdgeIds });
        expect(erased.became.vertices.map((l) => [l.vertex, l.kind]).sort()).toEqual(made.map((v) => [v, 'removed']));
    });

    it('a push makes the corners of the new side, and a second push moves them: kept', async () => {
        const m = new Model();
        await draw.rectangle(m, { corners: rect });
        const sheet = query(m).vertexIds();
        const first = await offset(m, { mode: 'push', faceIds: query(m).faceIds(), distance: 1 });
        expect(first.ok).toBe(true);
        // The sheet stays where it was; the pushed side is new.
        expect(first.became.vertices.map((l) => l.kind)).toEqual(['made', 'made', 'made', 'made']);
        const top = query(m).faceIds().find((id) => query(m).face(id)!.outline.every((v) => !sheet.includes(v)))!;
        const topCorners = [...query(m).face(top)!.outline].sort();
        const second = await offset(m, { mode: 'push', faceIds: [top], distance: 1 });
        expect(second.ok).toBe(true);
        expect(second.became.vertices.map((l) => [l.vertex, l.kind, l.from]).sort()).toEqual(topCorners.map((v) => [v, 'kept', [v]]));
    });

    it('a welded corner is merged from both, and a parted one split from the one it shared', () => {
        const mesh = new HalfEdgeMesh();
        const a = mesh.addVertex(new Vector3(0, 0, 0));
        const b = mesh.addVertex(new Vector3(1, 0, 0));
        const c = mesh.addVertex(new Vector3(2, 0, 0));
        const { log } = recordFaceLineage(() => {
            // `b` welded into `a`; `d` parted from `c`.
            mesh.vertices.delete(b.id);
            noteVertexMerged(b, a);
            const d = mesh.addVertex(new Vector3(2, 0, 0));
            noteVertexSplit(d, c);
            return d;
        });
        const d = [...mesh.vertices.keys()].find((id) => ![a.id, c.id].includes(id))!;
        const lines = readBecame(mesh, log, { faces: [], halfEdges: [], vertices: [d] }, { faces: [], halfEdges: [], vertices: [b.id] });
        expect(lines.vertices).toEqual(expect.arrayContaining([
            { vertex: a.id, kind: 'merged', from: [a.id, b.id] },
            { vertex: d, kind: 'split', from: [c.id] },
            { vertex: c.id, kind: 'kept', from: [c.id] },
        ]));
        expect(lines.vertices).toHaveLength(3);
    });

    it('diff and a save say what became of the corners, and a save without corner lines still loads', async () => {
        const m = new Model();
        await draw.rectangle(m, { corners: rect });
        const before = saveModel(m);
        const line = await draw.line(m, { points: [[2, 0, 0], [2, 3, 0]] });
        const made = line.became.vertices.map((l) => l.vertex).sort();
        const after = saveModel(m);
        expect(diff(before, after).vertices.filter((l) => l.kind === 'made').map((l) => l.vertex).sort()).toEqual(made);

        // A copy loaded from `before`, edited and saved, says the same in `since`.
        const loaded = loadModel(before);
        if (!loaded.ok) throw new Error(loaded.error.message);
        const copy = loaded.model;
        await draw.line(copy, { points: [[2, 0, 0], [2, 3, 0]] });
        const saved = saveModel(copy) as unknown as { since: { became: { vertices: { kind: string }[] } } };
        expect(saved.since.became.vertices.filter((l) => l.kind === 'made')).toHaveLength(2);

        // An older save's `since` has no corner lines: it loads, and reads as none.
        delete (saved.since.became as { vertices?: unknown }).vertices;
        const old = loadModel(saved);
        if (!old.ok) throw new Error(old.error.message);
        const again = saveModel(old.model) as unknown as { since: { became: { vertices: unknown[] } } };
        expect(again.since.became.vertices).toEqual([]);
    });
});
