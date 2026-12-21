// Regression for docs/limitations/retired/zero-area-faces-are-reported-only-on-request.md
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../../math/linear';
import { HalfEdgeMesh } from '../HalfEdgeMesh';
import type { Face } from '../HalfEdgeMesh';
import { validateMesh } from '../MeshValidator';
import { addCuboidShell } from '../CuboidBuilder';

/** A box whose top face is folded onto its edge y = 0: the top encloses no area. */
function foldedTop(): { mesh: HalfEdgeMesh; top: Face } {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(2, 2, 1) });
    const top = [...mesh.faces.values()].find((f) =>
        mesh.getFaceVertices(f).every((v) => v.position.z === 1));
    if (!top) throw new Error('fixture: no top face');
    for (const v of mesh.getFaceVertices(top)) v.position.y = 0;
    return { mesh, top };
}

describe('regression: rule 34 (zero-area face) is opt-in — CLOSED 2026-11-25', () => {
    it('rule 34 reports the folded face when asked', () => {
        const { mesh, top } = foldedTop();
        expect(validateMesh(mesh, '+1', { checkZeroArea: true }))
            .toContain(`Face ${top.id}: zero-area face (its straight outer loop encloses no area)`);
    });

    it('is reported by the default check (rule 34 on by default since 2026-11-25)', () => {
        const { mesh } = foldedTop();
        expect(validateMesh(mesh)).not.toEqual([]);
    });
});
