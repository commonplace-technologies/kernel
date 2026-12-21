/**
 * The exact Boolean's seam heal keeps apart the faces either side of a
 * line where a solid touches itself (Thingi10K 229602: a push grows a
 * prism whose round groove touches the end wall along a vertical line).
 *
 * The upper prism's footprint touches itself at one corner, so its end
 * wall is two faces, either side of the line where the groove's walls
 * meet it; nothing is shared there (ADR-034 property 5). Joined to the
 * lower box, the coplanar merge of the end walls joined all three into one
 * face whose loop ran up the line and back down along the other edge, a
 * bridge of no width (validator rule 43), and the union was refused. The
 * merge now keeps the second join apart (`FoldedBackLoop.joinFoldsBack`).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addPolygonPrismShell } from '../half-edge/CuboidBuilder';
import { validateMesh } from '../half-edge/MeshValidator';
import { computeMassProperties } from '../half-edge/MassProperties';
import { loadKernel } from '../kernelLoad';
import { exactBoolean } from './ExactBoolean';
import { withOperandWeld } from './BooleanScale';

beforeAll(async () => {
    await loadKernel();
}, 120_000);

function prism(footprint: readonly (readonly [number, number])[], z: number, height: number): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    addPolygonPrismShell(mesh, footprint.map(([x, y]) => new Vector3(x, y, z)), height);
    return mesh;
}

describe('exact Boolean: a solid touching itself along a line, on a coplanar face', () => {
    it('union keeps the faces either side of the line apart', () => {
        const lower = prism([[0, 0], [10, 0], [10, 25], [0, 25]], 0, 15);
        // A V groove whose apex touches the wall x = 0 along y = 12.5.
        const upper = prism([[0, 0], [10, 0], [10, 25], [0, 25], [0, 12.5], [5, 15], [5, 10], [0, 12.5]], 15, 25);
        const res = withOperandWeld([lower, upper], () => exactBoolean(lower, upper, 'union'));
        if (res.kind !== 'exact') throw new Error(`refused at ${res.stage}: ${res.reason} — ${res.message}`);
        expect(validateMesh(res.mesh, '+1', { expectClosed: true })).toEqual([]);
        const want = 10 * 25 * 15 + (10 * 25 - 12.5) * 25;
        expect(Math.abs(computeMassProperties(res.mesh).volume! - want) / want).toBeLessThan(1e-9);
        // The wall x = 0 is two faces: the box's end joined to one side of the line, and the other side.
        const wall = [...res.mesh.faces.values()].filter((f) => res.mesh.getFaceVertices(f).every((v) => Math.abs(v.position.x) < 1e-9));
        expect(wall).toHaveLength(2);
    }, 120_000);
});
