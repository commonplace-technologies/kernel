/**
 * A vertex that keeps edges keeps an anchor through `deleteEntities`
 * (nightly tool soak, 2026-12-12).
 *
 * The fixture is a solid with a sheet meeting it only at one vertex,
 * (-2.008, -0.340, 0). The vertex holds two ring cycles, the solid's and
 * the sheet's, and its anchor is on the solid's. A carve copies the sheet
 * out by deleting the solid (`sketchPartOf`). Deleting the solid emptied
 * the anchor's cycle, so the vertex's anchor became `null` while the
 * sheet's edges still named it. The carve's result kept that state, and
 * a later erase there read the vertex as free and removed it from under
 * the sheet's edges. The anchor now moves to a surviving cycle.
 */
import { describe, expect, it } from 'vitest';
import { STRANDED_ANCHOR_MODEL as fixture } from './DeleteStrandedAnchor.fixture.testutil';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { findSolidShells, sketchPartOf } from './DisjointShells';
import { meshVerbContext } from '../commands/MeshHistory';
import { offsetVerb } from '../verbs/offsetVerb';
import { loadKernel } from '../kernelLoad';

const PUSHED_FACE = '7cup1x6f_2w';

function load(): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    mesh.fromJSON(fixture);
    return mesh;
}

/** Each vertex an edge names that has no anchor. */
function unanchored(mesh: HalfEdgeMesh): string[] {
    const named = new Set<string>();
    for (const h of mesh.halfEdges.values()) named.add(h.vertex.id);
    return [...named].filter((id) => !mesh.vertices.get(id)?.halfEdge);
}

describe('deleteEntities keeps the anchor of a vertex that keeps edges', () => {
    it('the sheet copied out beside a solid it meets at one vertex', () => {
        const mesh = load();
        expect(validateMesh(mesh)).toEqual([]);
        const sketch = sketchPartOf(mesh, findSolidShells(mesh).solids);
        expect(sketch).not.toBeNull();
        expect(unanchored(sketch!)).toEqual([]);
        expect(validateMesh(sketch!)).toEqual([]);
    });

    it('a push of the solid keeps the sheet\'s vertex anchored', async () => {
        await loadKernel();
        const mesh = load();
        const r = await offsetVerb(meshVerbContext(mesh), { mode: 'push', faceIds: [PUSHED_FACE], edgeIds: [], vertexIds: [], distance: -0.25 });
        expect(r.ok).toBe(true);
        expect(unanchored(mesh)).toEqual([]);
        expect(validateMesh(mesh)).toEqual([]);
    });
});
