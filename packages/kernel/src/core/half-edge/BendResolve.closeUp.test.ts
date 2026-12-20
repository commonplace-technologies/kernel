/**
 * ADR-100 Phase 3 (Q4) for a gesture that bends nothing, or only twists:
 * an edge the plain transform shrinks to nothing welds, its two ends one
 * corner, as it does in a re-solve. Before 2026-11-29 the plain transform
 * left the edge at zero length (validator rule 40).
 */
import { describe, expect, it } from 'vitest';
import { FRAMES } from './PlaneResolve.testutil';
import { D, sheet } from './BendResolve.testutil';
import { validateMesh } from './MeshValidator';
import { resolveMoveBend } from './BendResolve';
import { applyBendEdits } from './BendEdits';

describe.each(FRAMES)('an edge a plain move closes up welds — $name', (f) => {
    it('a sheet\'s corner slid in its plane onto its neighbor: the square becomes a triangle', () => {
        const { mesh: m, vertices } = sheet(f, [[0, 0], [2, 0], [2, 2], [0, 2]]);
        const pristine = JSON.stringify(m.toJSON());
        const delta = D(f, -2, 0, 0);
        const r = resolveMoveBend(m, [vertices[1].id], delta);
        expect(JSON.stringify(m.toJSON())).toBe(pristine);
        expect(r.kind).toBe('translate');
        if (r.kind !== 'translate') return;
        expect(r.welds).toEqual([{ keepId: vertices[1].id, dropId: vertices[0].id }]);
        applyBendEdits(m, r);
        vertices[1].position.add(delta);
        expect(m.vertices.size).toBe(3);
        expect(m.getFaceVertices([...m.faces.values()][0], 'outer')).toHaveLength(3);
        expect(validateMesh(m)).toEqual([]);
    });

    it('a triangle\'s corner slid onto its neighbor cannot weld: edge-collapses, the mesh untouched', () => {
        const { mesh: m, vertices } = sheet(f, [[0, 0], [2, 0], [0, 2]]);
        const pristine = JSON.stringify(m.toJSON());
        const r = resolveMoveBend(m, [vertices[1].id], D(f, -2, 0, 0));
        expect(r.kind === 'refused' && r.rejection.reason).toBe('edge-collapses');
        expect(JSON.stringify(m.toJSON())).toBe(pristine);
    });

    it('a move that shortens an edge but does not close it is the plain translate, with no weld', () => {
        const { mesh: m, vertices } = sheet(f, [[0, 0], [2, 0], [2, 2], [0, 2]]);
        const r = resolveMoveBend(m, [vertices[1].id], D(f, -1, 0, 0));
        expect(r.kind).toBe('translate');
        expect(r.kind === 'translate' && r.welds).toBeUndefined();
    });
});
