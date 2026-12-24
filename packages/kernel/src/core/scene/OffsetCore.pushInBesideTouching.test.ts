/**
 * A push straight in on a solid that another solid rests on (fuzz hunt
 * bucket 2f572970a6, run 92 and the 23 December case). A push only joins
 * the solids it runs into (decision 2026-11-25, `PushJoinsSolids`), and
 * solids that only touch stay apart (decision 2026-12-19). A push in only
 * shrinks its solid, so it runs into nothing; but the join read every
 * closed shell whose box met the pushed face's, so a box sitting on the
 * pushed one was united with it. Where a sheet or a loose line lay on the
 * face they touched, the union left a model the postcondition gate
 * rolled back.
 */
import { describe, expect, it } from 'vitest';
import { draw, MeshHistory, offset } from '../../kernel';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { computeSignedVolume } from '../half-edge/MeshValidator';
import { findSolidShells, solidPartOf } from '../half-edge/DisjointShells';
import { kernelQuery } from '../half-edge/KernelQuery';
import { meshVerbContext } from '../kernelApi';

async function box(mesh: HalfEdgeMesh, history: MeshHistory, lo: [number, number, number], hi: [number, number, number]): Promise<void> {
    const made = await draw.cuboid(meshVerbContext(mesh, history), {
        base: { kind: 'rectangle', corners: [[lo[0], lo[1], lo[2]], [hi[0], lo[1], lo[2]], [hi[0], hi[1], lo[2]], [lo[0], hi[1], lo[2]]] },
        height: hi[2] - lo[2],
    });
    expect(made.ok).toBe(true);
}

/** Two boxes drawn in one mesh, the upper resting on the lower's top and standing out past its side: two solids. */
async function stacked(): Promise<{ mesh: HalfEdgeMesh; history: MeshHistory }> {
    const history = new MeshHistory();
    const mesh = new HalfEdgeMesh();
    await box(mesh, history, [0, 0, 0], [2, 1, 1]);
    await box(mesh, history, [-1, 0, 1], [1, 1, 2]);
    expect(findSolidShells(mesh).solids).toHaveLength(2);
    return { mesh, history };
}

/** The face of `mesh` facing `n` whose corners all lie at `x`. */
function wallAt(mesh: HalfEdgeMesh, n: [number, number, number], x: number): string {
    const face = [...mesh.faces.values()].find((f) => {
        const q = kernelQuery(mesh)?.face(f.id)?.normal;
        return q && q[0] * n[0] + q[1] * n[1] + q[2] * n[2] > 0.999 && mesh.getFaceVertices(f, 'outer').every((v) => Math.abs(v.position.x - x) < 1e-12);
    });
    expect(face).toBeDefined();
    return face!.id;
}

describe('a push straight in beside a solid resting on the pushed one', () => {
    it('leaves the two apart', async () => {
        const { mesh, history } = await stacked();
        // The lower box's side at x = 0, facing -x: the face meets the upper box's bottom along its top edge.
        const pushed = await offset(meshVerbContext(mesh, history), { mode: 'push', faceIds: [wallAt(mesh, [-1, 0, 0], 0)], distance: -0.25 });
        expect(pushed.ok).toBe(true);
        const shells = findSolidShells(mesh).solids;
        expect(shells).toHaveLength(2);
        // The lower box lost 0.25 × 1 × 1; the upper box is as it was.
        expect(computeSignedVolume(solidPartOf(mesh, shells))).toBeCloseTo(4 - 0.25, 9);
    });
});
