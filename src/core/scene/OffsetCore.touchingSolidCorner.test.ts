/**
 * A pull of a face whose edge a touching solid shares (fuzz hunt run 33):
 * two boxes that touch along one edge, united into one mesh, keep that
 * edge as one edge with two uses. The face of the small box that holds the
 * edge, pulled out, used to move in place and carry the shared corners
 * with it, leaning the large box's side in (it lost volume). The small box
 * now takes corners of its own before it moves, and the push's join merges
 * it with the large box where its grown side meets the large box's side.
 */
import { describe, expect, it } from 'vitest';
import { draw, meshVerbContext, MeshHistory, offset, unite } from '../../kernel';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { computeSignedVolume } from '../half-edge/MeshValidator';
import { findSolidShells, solidPartOf } from '../half-edge/DisjointShells';
import { kernelQuery } from '../half-edge/KernelQuery';
import { expectCleanReplay } from '../tests/fuzz/hunt/guard';

async function box(mesh: HalfEdgeMesh, history: MeshHistory, lo: [number, number, number], hi: [number, number, number]): Promise<void> {
    const made = await draw.cuboid(meshVerbContext(mesh, history), {
        base: { shape: 'rectangle', corners: [[lo[0], lo[1], lo[2]], [hi[0], lo[1], lo[2]], [hi[0], hi[1], lo[2]], [lo[0], hi[1], lo[2]]] },
        height: hi[2] - lo[2],
    });
    expect(made.ok).toBe(true);
}

describe('pull of a face on an edge a touching solid shares', () => {
    it('leaves the touching solid as it was and joins the two', async () => {
        const history = new MeshHistory();
        const large = new HalfEdgeMesh();
        const small = new HalfEdgeMesh();
        await box(large, history, [-0.5, 0.5, 0], [1, 1.5, 1.5]);
        await box(small, history, [1, 0, 0], [1.5, 0.5, 1.5]);
        const united = await unite(meshVerbContext(large, history), { other: small });
        expect(united.ok).toBe(true);
        expect(findSolidShells(large).solids).toHaveLength(2);
        // The small box's side at y = 0.5, facing +y: it holds the shared edge x = 1, y = 0.5.
        const face = [...large.faces.values()].find((f) => {
            const q = kernelQuery(large)?.face(f.id);
            return q && q.normal && q.normal[1] > 0.999 && large.getFaceVertices(f, 'outer').every((v) => Math.abs(v.position.y - 0.5) < 1e-12 && v.position.x >= 1 - 1e-12);
        });
        expect(face).toBeDefined();
        const corners = [...large.vertices.values()].filter((v) => v.position.x === -0.5).map((v) => v.position.toArray());
        const pulled = await offset(meshVerbContext(large, history), { mode: 'push', faceIds: [face!.id], distance: 0.5 });
        expect(pulled.ok).toBe(true);
        // The large box's far corners did not move, and no corner of it slid off y = 0.5.
        expect([...large.vertices.values()].filter((v) => v.position.x === -0.5).map((v) => v.position.toArray()).sort()).toEqual(corners.sort());
        const shells = findSolidShells(large).solids;
        expect(shells).toHaveLength(1);
        // 1.5 × 1 × 1.5 + 0.5 × 1 × 1.5: the small box grown by the pull, joined to the large one.
        expect(computeSignedVolume(solidPartOf(large, shells))).toBeCloseTo(2.25 + 0.75, 9);
    });

    it('still carries a sheet skinned onto the solid with the pull', async () => {
        // A sheet joined to the solid's edges is not another solid: the pull moves its edge with the face
        // (ADR-110 Q6), as before. Splitting it off left it inside the grown solid (offset.invalid-result).
        await expectCleanReplay('verbs/random', '601336d9b9', {
            steps: [
                { op: 'loft', size: [1, 1, 1], top: [0, 0, 0], turn: 0, circle: false },
                { op: 'skin', a: 0, b: 7 },
                { op: 'push', face: 0, steps: 1, reach: 0 },
            ],
        });
    }, 120_000);
});
