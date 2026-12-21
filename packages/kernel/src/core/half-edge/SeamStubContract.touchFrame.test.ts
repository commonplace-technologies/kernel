/**
 * A touch at a point is told from a cut by the lens a tangency can hide,
 * `sqrt(2 tol D)` across: `D` is the operand's diameter, the same in every
 * frame. Its box diagonal grew 41% when a flat square turned 45 degrees,
 * so the same seams were a touch in one frame and a cut in another.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { seamsOnlyTouch } from './SeamStubContract';

function verdict(turn: number): boolean {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 0.01) });
    const c = Math.cos(turn), s = Math.sin(turn);
    for (const v of mesh.vertices.values()) {
        const { x, y, z } = v.position;
        v.position.set(c * x - s * y, s * x + c * y, z);
    }
    // One short (0.01) edge left without a partner, on a solid 1.414 across:
    // the band 3e-5 hides a lens sqrt(2 * 3e-5 * 1.414) = 0.0092 across.
    const lonely = [...mesh.halfEdges.values()].find((h) => h.twin && Math.abs(h.vertex.position.z - h.twin.vertex.position.z) > 0.005)!;
    return seamsOnlyTouch([lonely], [], () => true, 3e-5, mesh);
}

describe('a point touch reads the same in every frame', () => {
    it('a flat square turned 0, 30 and 45 degrees', () => {
        expect(verdict(0)).toBe(false);
        expect(verdict(Math.PI / 6)).toBe(false);
        expect(verdict(Math.PI / 4)).toBe(false);
    });
});
