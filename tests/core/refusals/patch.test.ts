/**
 * Patch's refusals no other test produced (testing audit 2027-01-01,
 * lane F), through the public API.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Model, draw, erase, loadKernel, loadModel, patch, query, saveModel } from '@commonplace-technologies/kernel';
import { refuses } from './refusal';

beforeAll(async () => { await loadKernel(); });

describe('patch', () => {
    it('unsupported-side: a frame with a quartic Bézier side, as a loaded file can hold', async () => {
        const drawn = new Model();
        await draw.cuboid(drawn, { base: { kind: 'rectangle', corners: [[0, 0, 0], [2, 0, 0], [2, 2, 0], [0, 2, 0]] }, height: 2 });
        const q = query(drawn);
        const top = q.faceIds().find((f) => q.face(f)!.normal![2] > 0.9)!;
        const rim = q.face(top)!.edgeIds;
        expect((await erase(drawn, { entityIds: [top] })).ok).toBe(true);
        // One side of the rim as a quartic Bézier along the same straight line.
        const side = q.edge(rim[0])!;
        const [a, b] = [q.position(side.start!)!, q.position(side.end)!];
        const at = (t: number) => a.map((x, i) => x + (b[i] - x) * t);
        const doc = saveModel(drawn) as unknown as { mesh: { halfEdges: { id: string; twin: string; curve: unknown }[] } };
        for (const h of doc.mesh.halfEdges) {
            if (h.id === rim[0] || h.twin === rim[0]) h.curve = { type: 'bezier-general', controls: [0, 0.25, 0.5, 0.75, 1].map(at) };
        }
        const loaded = loadModel(doc);
        if (!loaded.ok) throw new Error(loaded.error.message);
        await refuses(loaded.model, 'unsupported-side', (m) => patch(m, { kind: 'frame', edgeIds: rim }));
    });
});
