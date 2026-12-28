/**
 * Which loop of a freeform face holds a point, where the point stands off
 * the surface as an imported edge does.
 *
 * A box cut across the rim of a hole in a round wall (ABC 00069950, imported
 * edges 1.4e-6 off the surface) left the hole's rest to the small piece cut
 * from it, because a point of the rim was too far off the surface to be
 * placed: the wall around it lost its surface, and the cut was refused.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { loadKernel } from '../kernelLoad';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { gridPatchImplOrNull } from './TrimmedPatchCore';
import { bumpPoint, buildTwoFaceBump } from './TrimmedNurbsFace.testutil';

beforeAll(async () => { await loadKernel(); }, 60_000);

describe('Which loop of a freeform face holds a point', () => {
    it.each([0, 1e-6, 1e-4])('read at the surface point nearest it, %d off the surface', (off) => {
        const mesh = new HalfEdgeMesh();
        buildTwoFaceBump(mesh);
        const faces = [...mesh.faces.values()];
        const holds = (u: number, v: number) => faces.map((f) => {
            if (f.surface.kind !== 'trimmed-patch' || f.surface.patch.kind !== 'nurbs-surface-bicubic') throw new Error('not a patch');
            const p = bumpPoint(f.surface.patch.surface, u, v);
            p.z += off;
            return gridPatchImplOrNull()!.loopHolds(f.surface.patch, mesh.getFaceHalfEdges(f, 'outer'), p);
        });
        expect(holds(0.35, 0.5)).toEqual([true, false]);
        expect(holds(0.65, 0.5)).toEqual([false, true]);
        expect(holds(0.1, 0.5)).toEqual([false, false]);
    });
});
