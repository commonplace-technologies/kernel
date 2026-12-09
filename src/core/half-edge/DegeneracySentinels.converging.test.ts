/**
 * Validator rule 7c on a face tagged `converging` whose
 * rail A has no span at any sample, so no scale ratio is measured. The
 * classifier tags `converging` only once it has measured that ratio on
 * the same grid, so the tag is forced here (the rule guards the two
 * staying in step). It used to pass with nothing checked.
 */
import { describe, it, expect, vi } from 'vitest';
import { Vector3 } from '../math/linear';

vi.mock('../analysis/RulingClassifier', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../analysis/RulingClassifier')>()),
    classifyRuling: vi.fn(() => 'converging'),
}));

import { HalfEdgeMesh } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { validateMesh } from './MeshValidator';

describe('a converging ruled face with no measured ratio is reported', () => {
    it('rail A collapsed to a point: no span, no ratio, an error', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(2, 2, 1) });
        const side = [...mesh.faces.values()].find((f) =>
            mesh.getFaceVertices(f).every((v) => v.position.y === 0))!;
        const edges = mesh.getFaceHalfEdges(side);
        side.surface = { kind: 'ruled', railA: edges[0], railB: edges[2] };
        const rule = (m: HalfEdgeMesh) => validateMesh(m).filter((e) => e.includes('could not be checked'));
        expect(rule(mesh)).toEqual([]);
        // Rail A's far end onto its near end: zero span at every sample.
        edges[0].vertex.position.copy(edges[0].twin!.vertex.position);
        expect(rule(mesh)).toHaveLength(1);
    });
});
