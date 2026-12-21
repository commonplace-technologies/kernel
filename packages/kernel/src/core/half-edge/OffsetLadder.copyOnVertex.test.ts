/**
 * The Offset edge rung where the copy of the edge lands on a corner there
 * already.
 *
 * A circle inside a rectangle, with a second rectangle drawn from a point
 * on the circle, leaves short edges between flat faces. The Offset ladder
 * raised a fin from one of them; raising the next, the copy of its first
 * end lands on that fin's top corner. The rung made a second vertex
 * there, and the loft refused the edge ("could not skin the edge to its
 * offset copy"; tool soak 2026-12-21, seed 26). The copy's end is that
 * corner: the new fin meets the one before along their shared upright edge.
 *
 * The fixture is the mesh as the rung starts, with the edge and offset.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { ladderFin } from '../scene/OffsetLadder';
import { edgeEndpoints } from '../scene/OffsetOperands';
import { COPY_ON_VERTEX_CASE as fixture } from './OffsetLadder.copyOnVertex.fixture.testutil';

describe('Offset edge rung: a copy that lands on a corner there already', () => {
    it('raises the fin to that corner, with no second vertex there', () => {
        const mesh = new HalfEdgeMesh();
        mesh.fromJSON(fixture.mesh as Parameters<HalfEdgeMesh['fromJSON']>[0]);
        const rail = mesh.halfEdges.get(fixture.rail)!;
        const [x, y, z] = fixture.offset;
        const delta = new Vector3(x, y, z);
        const { a } = edgeEndpoints(rail);
        const corner = mesh.findVertexAt(a.position.clone().add(delta))!;
        expect(corner).toBeDefined();
        const vertices = mesh.vertices.size;

        const fin = mesh.faces.get(ladderFin(mesh, rail, delta)!)!;
        expect(fin).toBeDefined();
        const corners = new Set<string>();
        let h = fin.outerLoop!;
        do { corners.add(h.vertex.id); h = h.next!; } while (h !== fin.outerLoop);
        expect(corners.has(corner.id)).toBe(true);
        expect(mesh.vertices.size).toBe(vertices + 1);
        expect(validateMesh(mesh, undefined, { checkPlanarFlatness: true })).toEqual([]);
    });
});
