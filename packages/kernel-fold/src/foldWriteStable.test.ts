/**
 * A FOLD file written from a sheet depends on the sheet alone: written
 * again from the file read back it is the same file, character for
 * character, and the order a file numbers its vertices, edges and faces
 * in does not change what is written from it (https://github.com/commonplace-technologies/kernel/issues/572).
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readFold, writeFold } from './foldApi';
import type { HalfEdgeMesh } from '@commonplace-technologies/kernel/step-support';
import { kernelQuery } from '@commonplace-technologies/kernel/step-support';
import { miuraSheet } from '../../kernel/src/core/folding/FoldSheet.testutil';
import { threeFolds } from '../../kernel/src/core/folding/FoldSequence.testutil';
import { planFold } from '../../kernel/src/core/folding/planFold';
import type { FoldDocument, FoldFrame } from './FoldFile';
import { meshOf as meshOfModel } from '../../kernel/src/core/half-edge/ModelTable';

const FIXTURES = join(__dirname, '../../../test-models/import/fold');
const fixtures = readdirSync(FIXTURES).filter((f) => f.endsWith('.fold'));

async function meshOf(text: string, label: string): Promise<HalfEdgeMesh> {
    const r = await readFold(text);
    if (!r.ok) throw new Error(`${label}: readFold refused: ${r.error.message}`);
    return meshOfModel(r.model);
}

function textOf(mesh: HalfEdgeMesh, label: string, units: 'mm' | 'in' | 'm' = 'mm'): string {
    const w = writeFold(mesh, { units, title: label });
    if (!w.ok) throw new Error(`${label}: writeFold refused: ${w.error.message}`);
    return w.text;
}

/** Written, read back and written again: the same text. */
async function expectFixedPoint(mesh: HalfEdgeMesh, label: string, units: 'mm' | 'in' | 'm' = 'mm'): Promise<string> {
    const first = textOf(mesh, label, units);
    expect(textOf(mesh, label, units), `${label}: the same sheet written twice`).toBe(first);
    const second = textOf(await meshOf(first, label), label, units);
    expect(second, `${label}: written, read back and written again`).toBe(first);
    return first;
}

/** A seeded shuffle (a linear congruential generator, Numerical Recipes' constants). */
function shuffled(n: number, seed: number): number[] {
    let s = seed >>> 0;
    const next = () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 2 ** 32; };
    const out = Array.from({ length: n }, (_, i) => i);
    for (let i = n - 1; i > 0; i--) {
        const j = Math.floor(next() * (i + 1));
        [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
}

/**
 * `doc` with its vertices, edges and faces numbered in another order, and
 * each face starting at another corner: the same sheet.
 */
function renumbered(doc: FoldDocument, seed: number): FoldDocument {
    const coords = doc.vertices_coords ?? [];
    const vOrder = shuffled(coords.length, seed);
    const to = new Map(vOrder.map((old, k) => [old, k]));
    const eOrder = shuffled(doc.edges_vertices?.length ?? 0, seed + 1);
    const fOrder = shuffled(doc.faces_vertices?.length ?? 0, seed + 2);
    const byEdge = <T>(list: T[] | undefined) => list && eOrder.map((e) => list[e]);
    const frame = (f: FoldFrame): FoldFrame => ({
        ...f,
        ...(f.vertices_coords ? { vertices_coords: vOrder.map((v) => f.vertices_coords![v]) } : {}),
        ...(f.edges_foldAngle ? { edges_foldAngle: byEdge(f.edges_foldAngle) } : {}),
    });
    return {
        ...frame(doc),
        ...(doc.edges_vertices ? { edges_vertices: eOrder.map((e) => doc.edges_vertices![e].map((v) => to.get(v)!).reverse() as [number, number]) } : {}),
        ...(doc.edges_assignment ? { edges_assignment: byEdge(doc.edges_assignment) } : {}),
        ...(doc.faces_vertices ? {
            faces_vertices: fOrder.map((f, k) => {
                const loop = doc.faces_vertices![f].map((v) => to.get(v)!);
                const at = k % loop.length;
                return [...loop.slice(at), ...loop.slice(0, at)];
            }),
        } : {}),
        ...(doc.file_frames ? { file_frames: doc.file_frames.map(frame) } : {}),
    };
}

describe('writeFold writes a sheet the same way every time', () => {
    it.each(fixtures)('%s: read back and written again, the file is the same', async (file) => {
        await expectFixedPoint(await meshOf(readFileSync(join(FIXTURES, file), 'utf8'), file), file);
    });

    it.each(fixtures)('%s: a file written from it, numbered in another order, is written the same', async (file) => {
        // A file this writes (a flat crease pattern and its steps): one whose key frame is a folded state is laid
        // flat from its first face, so its order does change the sheet read.
        const want = textOf(await meshOf(readFileSync(join(FIXTURES, file), 'utf8'), file), file);
        for (const seed of [1, 2, 3]) {
            const other = JSON.stringify(renumbered(JSON.parse(want) as FoldDocument, seed));
            expect(textOf(await meshOf(other, file), file), `${file}, renumbered with seed ${seed}`).toBe(want);
        }
    });

    it('a sheet folded in place, its folded state a frame: read back and written again, the same', async () => {
        const f = miuraSheet(3, 2);
        let k = 0;
        for (const c of f.sheet.creases) {
            const h = [...f.mesh.halfEdges.values()].find((e) => f.q.edgeIdOf(e.id) === c.edgeId)!;
            h.crease = { kind: k++ % 2 ? 'mountain' : 'valley', angle: 90 };
            h.twin!.crease = { ...h.crease };
        }
        const q = kernelQuery(f.mesh)!;
        const plan = planFold(q, { faceIds: q.faceIds(), progress: 0.5 });
        if (!plan.ok) throw new Error(plan.message);
        const p = plan.solver.positions();
        plan.sheet.vertexIds.forEach((id, i) => f.mesh.vertices.get(id)!.position.set(p[i * 3], p[i * 3 + 1], p[i * 3 + 2]));
        const text = await expectFixedPoint(f.mesh, 'folded Miura', 'm');
        expect((JSON.parse(text) as FoldDocument).file_frames).toHaveLength(1);
    });

    it('a sheet with a fold sequence, in inches: read back and written again, the same', async () => {
        const { mesh } = threeFolds();
        const text = await expectFixedPoint(mesh, 'three folds', 'in');
        expect((JSON.parse(text) as FoldDocument).file_frames?.length).toBeGreaterThan(0);
    });

    it('a sheet lying on the ground keeps the layout it was drawn in', async () => {
        const text = readFileSync(join(FIXTURES, 'diagonal-cp.fold'), 'utf8');
        const doc = JSON.parse(textOf(await meshOf(text, 'diagonal-cp'), 'diagonal-cp')) as FoldDocument;
        const corners = (doc.vertices_coords ?? []).map((p) => p.join(',')).sort();
        expect(corners).toEqual(['0,0', '0,200', '200,0', '200,200']);
    });
});
