import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import '../../kernel';
import { addCuboidShell } from '../../half-edge/CuboidBuilder';
import { HalfEdgeMesh } from '../../half-edge/HalfEdgeMesh';
import { Matrix4, Vector3 } from '../../math/linear';
import { exportPlacements } from '../../../../../kernel-step/src/StepExporter';
import { METERS_PER_UNIT } from './ImportIR';
import { boxDiagonal } from './importShellMeasure';
import { readStep } from './readers/stepReader';
import { importSizeBound, type ReadProgress } from './readControl';
import { readStepBodies } from './stepBodies';
import { meshOf } from '../../half-edge/ModelTable';

const FIXTURE = join(__dirname, '../../../../../../test-models/import/step/occt/box-blind-hole.step');

/** Three boxes of different sizes, each its own part, in millimeters. */
function threeBoxes(): Uint8Array {
    const placements = [1, 2, 4].map((s, i) => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(s, s / 2, 3 * s) });
        return { mesh, world: new Matrix4().makeTranslation(10 * i, 0, 0) };
    });
    const { text } = exportPlacements(placements, { projectName: 'boxes', author: '', timestamp: new Date(0), units: 'mm' });
    return new TextEncoder().encode(text);
}

describe('readStepBodies with a read control', () => {
    it('reads the same bodies with progress and bodies-as-built as without', async () => {
        const bytes = threeBoxes();
        const plain = await readStepBodies(bytes);
        const progress: ReadProgress[] = [];
        const early: string[] = [];
        let ended = false;
        const read = await readStepBodies(bytes, {
            onProgress: (p) => progress.push(p),
            onBody: (b, placements) => { expect(ended).toBe(false); expect(placements.every((p) => p.bodyId === b.id)).toBe(true); early.push(b.id); },
        }).finally(() => { ended = true; });
        if (!plain.ok || !read.ok) throw new Error('not read');
        expect(read.bodies.map((b) => b.id)).toEqual(plain.bodies.map((b) => b.id));
        expect(read.bodies.map((b) => meshOf(b.model).faces.size)).toEqual(plain.bodies.map((b) => meshOf(b.model).faces.size));
        expect(read.placements).toEqual(plain.placements);
        expect(read.ledger).toEqual(plain.ledger);
        expect([...early].sort()).toEqual(read.bodies.map((b) => b.id).sort());
        for (const stage of ['parse', 'build', 'check'] as const) {
            const last = progress.filter((p) => p.stage === stage).at(-1);
            expect(last && last.done === last.total).toBe(true);
        }
    });

    it('rejects with the abort reason when stopped before it starts', async () => {
        const abort = new AbortController();
        abort.abort();
        await expect(readStepBodies(threeBoxes(), { signal: abort.signal })).rejects.toMatchObject({ name: 'AbortError' });
    });

    it('stops while building when the signal fires there, and hands over no body after', async () => {
        const abort = new AbortController();
        let afterAbort = 0;
        const read = readStepBodies(threeBoxes(), {
            signal: abort.signal,
            onProgress: (p) => { if (p.stage === 'build') abort.abort(); },
            onBody: () => { if (abort.signal.aborted) afterAbort++; },
        });
        await expect(read).rejects.toMatchObject({ name: 'AbortError' });
        expect(afterAbort).toBe(0);
    });

    it('bounds every built part by importSizeBound', async () => {
        const bytes = new Uint8Array(readFileSync(FIXTURE));
        const { ir } = readStep(bytes);
        const read = await readStepBodies(bytes);
        if (!read.ok) throw new Error(read.error.message);
        const bound = importSizeBound(ir.definitions, METERS_PER_UNIT[read.unit]);
        for (const b of read.bodies) expect(boxDiagonal(meshOf(b.model))).toBeLessThanOrEqual(bound);
    });
});
