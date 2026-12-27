/**
 * An icosahedron drawn as twenty closed triangles, in an order where a
 * corner's five triangles close a pentagon early (a small solid through the
 * corner) before a triangle beside it is drawn. The pentagon must go, and
 * the triangle drawn on its rim must get its face once its edges are drawn
 * again (https://github.com/commonplace-technologies/kernel/issues/1404).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { loadKernel } from '../kernelLoad';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { meshVerbContext } from '../commands/MeshHistory';
import { drawPolyline } from '../verbs/lineVerb';
import { activeMesh } from '../verbs/VerbCore';

/** Order 20053 of the hand-drawn solids replay. */
const TRIANGLES: ReadonlyArray<ReadonlyArray<readonly [number, number, number]>> = [
        [[-0.5, 0.8090169943749475, 0], [-0.8090169943749475, 0, 0.5], [-0.8090169943749475, 0, -0.5]],
        [[0, -0.5, -0.8090169943749475], [0.5, -0.8090169943749475, 0], [-0.5, -0.8090169943749475, 0]],
        [[-0.8090169943749475, 0, -0.5], [-0.8090169943749475, 0, 0.5], [-0.5, -0.8090169943749475, 0]],
        [[0, -0.5, 0.8090169943749475], [-0.8090169943749475, 0, 0.5], [-0.5, -0.8090169943749475, 0]],
        [[0.8090169943749475, 0, 0.5], [0, 0.5, 0.8090169943749475], [0.5, 0.8090169943749475, 0]],
        [[0, -0.5, 0.8090169943749475], [-0.5, -0.8090169943749475, 0], [0.5, -0.8090169943749475, 0]],
        [[-0.8090169943749475, 0, -0.5], [0, -0.5, -0.8090169943749475], [-0.5, -0.8090169943749475, 0]],
        [[0.5, 0.8090169943749475, 0], [-0.5, 0.8090169943749475, 0], [0, 0.5, -0.8090169943749475]],
        [[0.8090169943749475, 0, -0.5], [0, -0.5, -0.8090169943749475], [0, 0.5, -0.8090169943749475]],
        [[0, -0.5, 0.8090169943749475], [0, 0.5, 0.8090169943749475], [-0.8090169943749475, 0, 0.5]],
        [[0.5, -0.8090169943749475, 0], [0.8090169943749475, 0, -0.5], [0.8090169943749475, 0, 0.5]],
        [[-0.8090169943749475, 0, 0.5], [0, 0.5, 0.8090169943749475], [-0.5, 0.8090169943749475, 0]],
        [[-0.8090169943749475, 0, -0.5], [-0.5, 0.8090169943749475, 0], [0, 0.5, -0.8090169943749475]],
        [[0.8090169943749475, 0, -0.5], [0.5, 0.8090169943749475, 0], [0, 0.5, -0.8090169943749475]],
        [[0, -0.5, 0.8090169943749475], [0.8090169943749475, 0, 0.5], [0.5, -0.8090169943749475, 0]],
        [[0.8090169943749475, 0, -0.5], [0.5, 0.8090169943749475, 0], [0.8090169943749475, 0, 0.5]],
        [[0.5, -0.8090169943749475, 0], [0.8090169943749475, 0, -0.5], [0, -0.5, -0.8090169943749475]],
        [[0, -0.5, 0.8090169943749475], [0.8090169943749475, 0, 0.5], [0, 0.5, 0.8090169943749475]],
        [[-0.8090169943749475, 0, -0.5], [0, -0.5, -0.8090169943749475], [0, 0.5, -0.8090169943749475]],
        [[-0.5, 0.8090169943749475, 0], [0, 0.5, 0.8090169943749475], [0.5, 0.8090169943749475, 0]],
];

describe('an icosahedron drawn face by face', () => {
    beforeAll(async () => { await loadKernel(); await loadCurveIntersectionSolver(); });

    it('gets its twenty triangles and nothing inside, in an order that closes a corner early', async () => {
        const ctx = meshVerbContext(new HalfEdgeMesh());
        for (const points of TRIANGLES) expect((await drawPolyline(ctx, { points, closed: true })).ok).toBe(true);
        const mesh = activeMesh(ctx);
        expect(validateMesh(mesh)).toEqual([]);
        expect([...mesh.faces.values()].map((f) => mesh.getFaceVertices(f).length)).toEqual(Array(20).fill(3));
    });
});
