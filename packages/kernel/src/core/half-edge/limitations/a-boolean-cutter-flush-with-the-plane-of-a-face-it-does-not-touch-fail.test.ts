// Regression for docs/limitations/retired/a-boolean-cutter-flush-with-the-plane-of-a-face-it-does-not-touch-fail.md
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../../math/linear';
import { HalfEdgeMesh } from '../HalfEdgeMesh';
import { validateMesh } from '../MeshValidator';
import { addCuboidShell } from '../CuboidBuilder';
import { tessellateMeshForBsp } from '../../bsp/TessellationGateway';
import { meshDifference } from '../../bsp/MeshBoolean';
import { assembleBrep } from '../../bsp/AssembleBrep';
import { recombine } from '../../bsp/Recombine';
import { buildBspTree } from '../../bsp/BspTree';

// ---------------------------------------------------------------------------
// A cutter flush with a face's PLANE, away from the face — CLOSED 2026-10-01
// ---------------------------------------------------------------------------
// The limitations list: "A Boolean cutter flush with the plane of a face it
// does not touch failed or succeeded by the operand's face order".
describe('regression: a cutter flush with a notch jamb\'s plane, on the far side of the solid, failed by face order — CLOSED 2026-10-01', () => {
    it('a second notch on the planes of the first cuts a clean solid whichever face the tree splits on first', () => {
        const box = (min: [number, number, number], max: [number, number, number]) => {
            const m = new HalfEdgeMesh();
            addCuboidShell(m, { min: new Vector3(...min), max: new Vector3(...max) });
            return m;
        };
        const first = meshDifference(box([-5, -5, 0], [5, 5, 8]), box([-1.5, 3, 4.8], [1.5, 7, 10]));
        if (!first.ok) throw new Error('fixture failed');
        const pa = tessellateMeshForBsp(first.mesh, 'A');
        const pb = tessellateMeshForBsp(box([-1.5, -7, 5.6], [1.5, -3, 10.4]), 'B');
        const treeB = buildBspTree(pb)!;
        let open = 0;
        for (let i = 0; i < pa.length; i++) {
            // `buildBspTree` splits on the first polygon: rotate A's list.
            const a = [...pa.slice(i), ...pa.slice(0, i)];
            const mesh = assembleBrep(recombine(a, pb, buildBspTree(a)!, treeB, 'difference'));
            if (validateMesh(mesh, '+1', { expectClosed: true }).length > 0) open++;
        }
        // 20 of the 28 orders came back open before the fix.
        expect(open).toBe(0);
    });
});