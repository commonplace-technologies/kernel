/**
 * The grid rim split is kept from one build of the sampler to the next
 * while everything it reads is unchanged (`memoGridRimSplit`): a second
 * build gives the same soup, number for number, and an edit that moves a
 * vertex changes the soup where it moved.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { readStepBodies } from '../io/generated-import/stepBodies';
import { emitCoreSoup } from './MeshGLEmit';
import { OWN_SIZE_DEVIATION } from './RenderDeviation';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import './CurvedSurfaceBuilders';
import { loadKernel } from '../kernelLoad';
import { meshOf } from './ModelTable';

beforeAll(async () => { await Promise.all([loadDevelopedArcEvaluator(), loadKernel()]); }, 60_000);

describe('a rebuilt sampler keeps the grid rim splits it can', () => {
    for (const part of ['nist_ctc_01_asme1_rd', 'nist_ftc_11_asme1_rb']) {
        it(part, async () => {
            const r = await readStepBodies(new Uint8Array(readFileSync(`test-models/cases/files/public/nist/${part}.stp`)));
            if (!r.ok) throw new Error(r.error.message);
            const mesh = meshOf(r.bodies[0].model);
            const a = emitCoreSoup(mesh, OWN_SIZE_DEVIATION);
            const b = emitCoreSoup(mesh, OWN_SIZE_DEVIATION);
            expect(b.positions).toEqual(a.positions);
            expect(b.tris).toEqual(a.tris);
            expect([...b.edgeSampleIndices]).toEqual([...a.edgeSampleIndices]);
            const v = [...mesh.vertices.values()][0];
            v.position.x += 1e-3 * Math.max(1, Math.abs(v.position.x));
            const c = emitCoreSoup(mesh, OWN_SIZE_DEVIATION);
            expect(c.positions).not.toEqual(a.positions);
        }, 300_000);
    }
});
