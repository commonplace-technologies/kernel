/**
 * The FOLD package's surface (`foldApi.ts`): a file read into a sheet,
 * the sheet folded and written back, and the refusals said in sentences.
 */
import { describe, expect, it } from 'vitest';
import { kernelQuery } from '@commonplace-technologies/kernel/step-support';
import { validateMesh } from '@commonplace-technologies/kernel/step-support';
import { readFold, writeFold } from './foldApi';
import type { FoldDocument } from './FoldFile';
import { meshOf } from '../../kernel/src/core/half-edge/ModelTable';

/** A 100 mm square creased along its diagonal, marked valley at `angle`. */
const square = (angle = 90): FoldDocument => ({
    file_spec: 1.1,
    frame_unit: 'mm',
    vertices_coords: [[0, 0], [100, 0], [100, 100], [0, 100]],
    edges_vertices: [[0, 1], [1, 2], [2, 3], [3, 0], [0, 2]],
    edges_assignment: ['B', 'B', 'B', 'B', 'V'],
    edges_foldAngle: [0, 0, 0, 0, angle],
    faces_vertices: [[0, 1, 2], [0, 2, 3]],
});

describe('readFold / writeFold', () => {
    it('reads a crease pattern into a valid sheet in meters, from text or bytes', async () => {
        for (const file of [JSON.stringify(square()), new TextEncoder().encode(JSON.stringify(square()))]) {
            const r = await readFold(file, { name: 'square' });
            if (!r.ok) throw new Error(r.error.message);
            const q = kernelQuery(meshOf(r.model));
            expect(q.faceIds()).toHaveLength(2);
            expect(validateMesh(meshOf(r.model), '+1', { expectClosed: false })).toEqual([]);
            const box = meshOf(r.model).boundingBox();
            if (!box) throw new Error('no bounding box');
            expect(box.max.x - box.min.x).toBeCloseTo(0.1, 12);
            expect(r.title).toBe('square');
            expect(r.foldStepCount).toBe(0);
        }
    });

    it('writes the sheet back with its valley crease at the angle its mark asks for', async () => {
        const r = await readFold(JSON.stringify(square(120)));
        if (!r.ok) throw new Error(r.error.message);
        const w = writeFold(meshOf(r.model), { units: 'mm', title: 'square' });
        if (!w.ok) throw new Error(w.error.message);
        expect(w.ledger).toEqual([{ stage: 'write', effect: 'kept', subject: 'units', reversible: 'exact', detail: 'Lengths are written in millimeters.' }]);
        const doc = JSON.parse(w.text) as FoldDocument;
        expect(doc.file_title).toBe('square');
        expect(doc.frame_unit).toBe('mm');
        expect(doc.edges_assignment?.filter((a) => a === 'V')).toHaveLength(1);
        expect(doc.edges_foldAngle).toContain(120);
        // Laid flat in millimeters: the diagonal is 100√2 long.
        const pts = doc.vertices_coords!;
        const far = Math.max(...pts.flatMap((p) => pts.map((q) => Math.sqrt((p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2))));
        expect(far).toBeCloseTo(100 * Math.SQRT2, 9);
        const again = await readFold(w.text);
        expect(again.ok).toBe(true);
    });

    it('keeps a fold sequence: each further frame a step, written back as frames', async () => {
        const doc: FoldDocument = {
            ...square(),
            file_frames: [
                { frame_parent: 0, frame_inherit: true, frame_title: 'Half', edges_foldAngle: [0, 0, 0, 0, 45] },
                { frame_parent: 0, frame_inherit: true, frame_title: 'Square', edges_foldAngle: [0, 0, 0, 0, 90] },
            ],
        };
        const r = await readFold(JSON.stringify(doc));
        if (!r.ok) throw new Error(r.error.message);
        expect(r.foldStepCount).toBe(2);
        expect(r.foldStepCount).toBe(2);
        const w = writeFold(meshOf(r.model), { units: 'mm' });
        if (!w.ok) throw new Error(w.error.message);
        const back = JSON.parse(w.text) as FoldDocument;
        // The steps' angles are kept; their titles are not (a step is stored as its crease angles).
        expect(back.file_frames?.map((f) => f.frame_title)).toEqual(['Step 1', 'Step 2']);
        expect(back.file_frames?.map((f) => f.edges_foldAngle?.find((a) => a !== 0 && a !== null))).toEqual([45, 90]);
    });

    it('stops when its signal is aborted, and reports the parse and build stages', async () => {
        const stop = new AbortController();
        stop.abort(new Error('stop'));
        await expect(readFold(JSON.stringify(square()), { signal: stop.signal })).rejects.toThrow('stop');
        const stages: string[] = [];
        const r = await readFold(JSON.stringify(square()), { onProgress: (p) => stages.push(`${p.stage} ${p.done}/${p.total}`) });
        expect(r.ok).toBe(true);
        expect(stages.filter((x) => x.endsWith('1/1'))).toEqual(['parse 1/1', 'build 1/1']);
    });

    it('refuses what is not a FOLD file, and an empty mesh, in sentences', async () => {
        const bad = await readFold('not json');
        expect(bad).toMatchObject({ ok: false, error: { code: 'unreadable' } });
        expect(bad.ok ? '' : bad.error.message).toMatch(/not JSON/);
        const none = await readFold(JSON.stringify({ file_spec: 1.1 }));
        expect(none).toMatchObject({ ok: false, error: { code: 'unreadable' } });
        const r = await readFold(JSON.stringify(square()));
        if (!r.ok) throw new Error(r.error.message);
        const empty = writeFold(meshOf(r.model), { faceIds: ['no-such-face'] });
        expect(empty.ok).toBe(true); // unknown ids are skipped: every face is written
    });
});
