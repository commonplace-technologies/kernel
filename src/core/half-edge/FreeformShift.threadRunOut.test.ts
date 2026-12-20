/**
 * `shiftFreeformFace` asks whether the face folds back over itself along
 * the push (`foldsAlong`) by the area of its fill facing each way. A trimmed
 * patch's fill can turn triangles over where the surface itself does not:
 * slivers along the rim where ABC 0007-00072291's thread run-out meets its
 * end plane, and whole strips on a patch winding many thread turns (ABC
 * 00067941, 00069097). Read off the fill alone, those faces were refused
 * `offset.patch-push-refused` though their exact surface faces along the
 * push everywhere (kernel issue 824). A fill triangle facing against the
 * push is now asked of the surface under it.
 *
 * The fixture is the run-out face alone; its fill here turns no triangle
 * over by enough to matter, so the test turns some over itself, as the
 * fill in its solid did.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { foldsAlong } from './FreeformShift';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { loadHostPatchImpl } from './HostPatchCore';

const turnOver = { share: 0 };

vi.mock('./FaceFillTriangles', async (importOriginal) => {
    const real = await importOriginal<typeof import('./FaceFillTriangles')>();
    return {
        ...real,
        // The fill with every triangle whose index is a multiple of 1 / `share` wound the other way.
        faceFillTriangles: (...args: Parameters<typeof real.faceFillTriangles>) => {
            const fill = real.faceFillTriangles(...args);
            if (!fill || turnOver.share === 0) return fill;
            const every = Math.round(1 / turnOver.share);
            const out = fill.slice();
            for (let t = 0; 9 * t + 8 < out.length; t += every) {
                for (let k = 0; k < 3; k++) [out[9 * t + 3 + k], out[9 * t + 6 + k]] = [out[9 * t + 6 + k], out[9 * t + 3 + k]];
            }
            return out;
        },
    };
});

beforeAll(async () => { await Promise.all([loadDevelopedArcEvaluator(), loadHostPatchImpl()]); });

/** The run-out face of ABC 0007-00072291's thread, alone: a trimmed bicubic NURBS patch. */
function runOut(): { mesh: HalfEdgeMesh; id: string } {
    const mesh = new HalfEdgeMesh();
    mesh.fromJSON(JSON.parse(readFileSync(join(__dirname, '..', '..', '..', 'test-models', 'kernel', 'abc-72291-thread-runout-face.json'), 'utf8')));
    return { mesh, id: [...mesh.faces.keys()][0] };
}

/** The corpus push's direction for the face: its thread's axis, near +y. */
const ALONG = new Vector3(-0.1325786233419264, 0.991028419526469, 0.016899121978043625);

describe('foldsAlong on a thread run-out', () => {
    it('reads a fill turned over where the surface is not as not folding', () => {
        const { mesh, id } = runOut();
        turnOver.share = 0.05;
        try {
            expect(foldsAlong(mesh, mesh.faces.get(id)!, ALONG)).toBe(false);
        } finally {
            turnOver.share = 0;
        }
    });

    it('does not fold along its axis', () => {
        const { mesh, id } = runOut();
        expect(foldsAlong(mesh, mesh.faces.get(id)!, ALONG)).toBe(false);
    });

    it('folds across its axis, where the surface does turn past square', () => {
        const { mesh, id } = runOut();
        const across = new Vector3(1, 0, 0).addScaledVector(ALONG, -ALONG.x).normalize();
        expect(foldsAlong(mesh, mesh.faces.get(id)!, across)).toBe(true);
    });
});
