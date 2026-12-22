/**
 * A host's nightly tool soak, seed 27 (2026-12-22): a flat face drawn
 * from its corners kept its last drawing after an edit seated one of its
 * half-edges on a new vertex where the old one stood. The kept drawing
 * named the old vertex as that corner, and the self-check (`sameDrawing`)
 * threw "kept a drawing the sampler does not draw now".
 *
 * The drawing names its corners' vertices, so a face's kept drawing is
 * its drawing only while each corner is the same vertex, not only the
 * same place.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { loadHostPatchImpl } from './HostPatchCore';
import { resolveHostPatchViewportFill } from './ViewportFill';

beforeAll(async () => { await loadHostPatchImpl(); });

/** The vertex ids a face's drawing names as its corners. */
function drawnCorners(mesh: HalfEdgeMesh, face: Face): Set<string> {
    const fill = resolveHostPatchViewportFill(mesh).fill;
    const drawn = fill?.faces.get(face.id);
    expect(drawn?.corners).toBeDefined();
    return new Set(drawn!.corners!.values());
}

describe('HostPatch viewport fill: a flat face drawn from its corners', () => {
    it('draws again when a corner is a new vertex at the same place', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(2, 1, 1) });
        const face = [...mesh.faces.values()][0];
        const before = drawnCorners(mesh, face);
        expect(before.size).toBe(4);

        // Seat every half-edge into one corner on a new vertex at the same
        // place: same half-edges, same positions, another vertex.
        const old = mesh.getFaceEdges(face, 'outer')[0].vertex;
        const fresh = mesh.addVertex(old.position.clone());
        fresh.halfEdge = old.halfEdge;
        for (const he of mesh.halfEdges.values()) if (he.vertex === old) he.vertex = fresh;
        mesh.vertices.delete(old.id);

        const after = drawnCorners(mesh, face);
        expect(after.has(fresh.id)).toBe(true);
        expect(after.has(old.id)).toBe(false);
    });
});
