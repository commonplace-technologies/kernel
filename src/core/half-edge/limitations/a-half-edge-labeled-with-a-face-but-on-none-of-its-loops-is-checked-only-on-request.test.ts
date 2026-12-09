// Regression for docs/limitations/retired/a-half-edge-labeled-with-a-face-but-on-none-of-its-loops-is-checked-only-on-request.md
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../../math/linear';
import { HalfEdgeMesh } from '../HalfEdgeMesh';
import type { Face } from '../HalfEdgeMesh';
import { validateMesh } from '../MeshValidator';
import { addCuboidShell } from '../CuboidBuilder';
import { sketchDrawSegment } from '../../arrangement/ArrangementFaceSync';

/**
 * A box with a square drawn inside its top face, then the square's ring
 * unregistered from the top face's inner loops: an orphaned cycle
 * (the ring's outer halves still name the top face, and none of its loops
 * reaches them).
 */
function strayLabeled(): { mesh: HalfEdgeMesh; top: Face } {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(4, 4, 1) });
    const at = (x: number, y: number) => mesh.findVertexAt(new Vector3(x, y, 1), 1e-6) ?? mesh.addVertex(new Vector3(x, y, 1));
    const ring: [number, number][] = [[1, 1], [3, 1], [3, 3], [1, 3], [1, 1]];
    for (let i = 0; i < 4; i++) sketchDrawSegment(mesh, at(...ring[i]), at(...ring[i + 1]));
    const top = [...mesh.faces.values()].find((f) => f.innerLoops.length === 1);
    if (!top) throw new Error('fixture: no holed top face');
    top.innerLoops = [];
    return { mesh, top };
}

describe('regression: rule 22 (loop membership) runs by default — CLOSED 2026-11-24', () => {
    it('rule 22 reports a half-edge that names a face none of its loops reaches, when asked', () => {
        const { mesh, top } = strayLabeled();
        const errors = validateMesh(mesh, '+1', { checkLoopMembership: true });
        expect(errors.some((e) => e.startsWith(`Face ${top.id}: 4 half-edge(s) labeled with it lie on none of its loops`))).toBe(true);
    });

    it('is reported by the default check (rule 22 on by default since 2026-11-24)', () => {
        const { mesh } = strayLabeled();
        expect(validateMesh(mesh)).not.toEqual([]);
    });
});
