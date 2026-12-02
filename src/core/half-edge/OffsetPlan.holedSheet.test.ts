/**
 * Offset (push) on a loose sheet with a hole (an imported sheet beside a
 * solid, NIST CTC 02): there is no solid to carve, so pushed either way
 * it is raised into a holed slab, as a sketch's cap is. Pushed in, it went
 * to the composer's carve, which refused the open sheet as non-manifold;
 * pulled out, the sheet only moved.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { meshVerbContext, type MeshHostContext } from '../commands/MeshHistory';
import { buildDefinitions } from '../io/generated-import/buildFromImportIR';
import type { ImportIR } from '../io/generated-import/ImportIR';
import { pushFaceVerb } from '../verbs/offsetVerb';
import { activeMesh } from '../verbs/VerbCore';
import { computeSignedVolume, validateMesh } from './MeshValidator';
import { planOffset } from './OffsetPlan';
import { loadKernel } from '../kernelLoad';

beforeAll(async () => { await loadKernel(); }, 60_000);

function holedSheet() {
    const ir: ImportIR = {
        irVersion: 1, units: { unit: 'm', basis: 'test' }, format: 'test', instances: [], notLoaded: [],
        definitions: [{ id: 'd', name: 'Sheet', faces: [{
            outer: [[0, 0, 0], [3, 0, 0], [3, 3, 0], [0, 3, 0]],
            holes: [[[1, 1, 0], [1, 2, 0], [2, 2, 0], [2, 1, 0]]],
        }] }],
    };
    return buildDefinitions(ir, { allowOpen: true })[0].mesh!;
}

describe('Offset (push) on a loose sheet with a hole', () => {
    it('plans a push either way as a raise', () => {
        const mesh = holedSheet();
        const face = [...mesh.faces.values()][0];
        expect(planOffset(mesh, face, 0.5).kind).toBe('sketch-cap');
        expect(planOffset(mesh, face, -0.5).kind).toBe('sketch-cap');
    });

    for (const d of [0.5, -0.5]) {
        it(`raises it into a closed holed slab by ${d}`, async () => {
            const ctx: MeshHostContext = meshVerbContext(new HalfEdgeMesh());
            const mesh = activeMesh(ctx);
            mesh.fromJSON(holedSheet().toJSON());
            const r = await pushFaceVerb(ctx, { faceId: [...mesh.faces.values()][0].id, distance: d });
            expect(r.error?.message).toBeUndefined();
            expect(r.ok).toBe(true);
            expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
            expect(computeSignedVolume(mesh)).toBeCloseTo(8 * 0.5, 9);
            // Top and bottom, each with its hole, and eight walls.
            expect(mesh.faces.size).toBe(10);
            expect([...mesh.faces.values()].filter((f) => f.innerLoops.length === 1)).toHaveLength(2);
        });
    }
});
