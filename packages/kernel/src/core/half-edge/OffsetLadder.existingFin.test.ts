/**
 * The Offset edge rung where the fin is there already.
 *
 * A slab (a rectangle offset down by 0.25) has a sheet standing on one of
 * its top corners. Its top edge offset down by the slab's thickness would
 * sweep the slab's side: the copy lies on the side's bottom edge, and the
 * loft refused it ("could not skin the edge to its offset copy"; tool soak
 * 2026-12-20, seed 22). The side is that fin: the rung takes it and draws
 * nothing.
 *
 * The fixture is the mesh as the rung starts, with the edge and offset.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { ladderFin } from '../scene/OffsetLadder';
import { EXISTING_FIN_CASE as fixture } from './OffsetLadder.existingFin.fixture.testutil';

describe('Offset edge rung: a fin that is there already', () => {
    it('takes the slab side as the fin of its top edge offset down by its thickness', () => {
        const mesh = new HalfEdgeMesh();
        mesh.fromJSON(fixture.mesh as Parameters<HalfEdgeMesh['fromJSON']>[0]);
        const before = JSON.stringify(mesh.toJSON());
        const rail = mesh.halfEdges.get(fixture.rail)!;
        const [x, y, z] = fixture.offset;
        expect(ladderFin(mesh, rail, new Vector3(x, y, z))).toBe(fixture.fin);
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
        expect(validateMesh(mesh, undefined, { checkPlanarFlatness: true })).toEqual([]);
    });

    it('still sweeps a new fin past the side', () => {
        const mesh = new HalfEdgeMesh();
        mesh.fromJSON(fixture.mesh as Parameters<HalfEdgeMesh['fromJSON']>[0]);
        const faces = mesh.faces.size;
        const rail = mesh.halfEdges.get(fixture.rail)!;
        const made = ladderFin(mesh, rail, new Vector3(0, 0, 1));
        expect(made).not.toBe(fixture.fin);
        expect(mesh.faces.size).toBe(faces + 1);
    });
});
