import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import '../../kernel/src/core/kernel';
import { loadKernel } from '@commonplace-technologies/kernel/internal';
import { loadModel } from '../../kernel/src/core/modelApi';
import { meshOf } from '../../kernel/src/core/half-edge/ModelTable';
import { computeFaceSurfaceArea } from '../../kernel/src/core/half-edge/FaceArea';
import type { HalfEdgeMesh } from '../../kernel/src/core/half-edge/HalfEdgeMesh';
import { readStep, writeStep } from './stepApi';

const FILE = join(__dirname, '..', '..', '..', 'test-models', 'kernel', 'abc-72291-thread-runout-face.json');

function area(mesh: HalfEdgeMesh): number {
    return [...mesh.faces.values()].reduce((sum, f) => sum + computeFaceSurfaceArea(mesh, f), 0);
}

beforeAll(async () => { await loadKernel(); });

describe('writeStep, an open face saved with no twins on its edges', () => {
    it('writes the face as an open shell, every edge starting where the one before it ends', async () => {
        // One trimmed face of a thread's run-out; its document names no
        // twin for any of its 34 half-edges. The writer read an edge's
        // start from its twin and threw.
        const loaded = loadModel(JSON.parse(readFileSync(FILE, 'utf8')));
        if (!loaded.ok) throw new Error(loaded.error.message);
        const mesh = meshOf(loaded.model);
        expect([...mesh.halfEdges.values()].every((h) => h.twin === null)).toBe(true);

        const file = writeStep([{ model: loaded.model }], { name: 'run-out face', timestamp: new Date(0) });
        expect(file.ok).toBe(true);
        expect(file.text.match(/OPEN_SHELL\(/g)).toHaveLength(1);
        expect(file.text.match(/EDGE_CURVE\(/g)).toHaveLength(34);
        expect(file.ledger.filter((e) => e.effect !== 'kept')).toEqual([]);

        const read = await readStep(new TextEncoder().encode(file.text));
        if (!read.ok) throw new Error(read.error.message);
        expect(read.bodies).toHaveLength(1);
        const back = meshOf(read.bodies[0].model);
        expect(back.faces.size).toBe(1);
        expect(area(back)).toBeCloseTo(area(mesh), 8);
        expect(Math.abs(area(back) / area(mesh) - 1)).toBeLessThan(1e-3);
    });
});
