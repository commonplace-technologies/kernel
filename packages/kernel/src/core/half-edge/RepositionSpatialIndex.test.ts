/**
 * Revolve, Sweep and Loft build each strip by `extrudeFace` at a
 * 1e-9 seed and then move the new ring to its station. Re-indexing only
 * the faces left the moved vertices and edges at their seed positions in
 * the spatial index, so picking and snapping near the result missed
 * them. After each operation every vertex and edge entry is where the
 * element is.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { revolveProfileFaceted } from './Revolve';
import { sweepProfileAlongPath } from './Sweep';
import { loftFaceThroughProfiles, loftFaceToProfile } from './Loft';

function square(mesh: HalfEdgeMesh, at: Vector3, r: number): Face {
    const pts = [[-r, -r], [r, -r], [r, r], [-r, r]].map(([x, y]) => at.clone().add(new Vector3(x, y, 0)));
    const v0 = mesh.addVertex(pts[0]);
    let prev = v0;
    for (let i = 1; i < 4; i++) prev = mesh.makeEdgeVertex(prev, pts[i]).vertex;
    return mesh.makeFaceEdge(prev, v0).face!;
}

/** Every vertex and edge entry at the element's current position. */
function expectIndexCurrent(mesh: HalfEdgeMesh): void {
    const stale: string[] = [];
    for (const v of mesh.vertices.values()) {
        const hit = mesh.spatialIndex.query(v.position, 1e-6).find((it) => it.id === v.id && it.type === 'vertex');
        if (!hit || hit.position.distanceTo(v.position) > 1e-12) stale.push(`vertex ${v.id}`);
    }
    for (const h of mesh.halfEdges.values()) {
        if (!h.twin) continue;
        const a = h.twin.vertex.position, b = h.vertex.position;
        const mid = a.clone().add(b).multiplyScalar(0.5);
        const hit = mesh.spatialIndex.query(mid, a.distanceTo(b)).find((it) => it.id === h.id && it.type === 'edge');
        if (!hit) continue; // only one half of an edge may be indexed
        const ok = (hit.start!.distanceTo(a) < 1e-12 && hit.end!.distanceTo(b) < 1e-12)
            || (hit.start!.distanceTo(b) < 1e-12 && hit.end!.distanceTo(a) < 1e-12);
        if (!ok) stale.push(`edge ${h.id}`);
    }
    expect(stale).toEqual([]);
}

describe('a faceted reposition leaves no stale spatial-index entry', () => {
    it('Revolve (faceted)', () => {
        const mesh = new HalfEdgeMesh();
        const face = square(mesh, new Vector3(3, 0, 0), 0.5);
        revolveProfileFaceted(mesh, face, { origin: new Vector3(), direction: new Vector3(0, 1, 0) }, 8, Math.PI);
        expectIndexCurrent(mesh);
    });

    it('Sweep (faceted, a set station count)', () => {
        const mesh = new HalfEdgeMesh();
        const face = square(mesh, new Vector3(), 0.25);
        const a = mesh.addVertex(new Vector3(0, 0, 0));
        const b = mesh.makeEdgeVertex(a, new Vector3(0, 0, 2)).vertex;
        const c = mesh.makeEdgeVertex(b, new Vector3(2, 0, 3)).vertex;
        const path = [mesh.findHalfEdge(a, b)!, mesh.findHalfEdge(b, c)!];
        sweepProfileAlongPath(mesh, face, path, 4);
        expectIndexCurrent(mesh);
    });

    it('Loft to one profile and through several', () => {
        const mesh = new HalfEdgeMesh();
        const face = square(mesh, new Vector3(), 1);
        const ring = (z: number, r: number) => mesh.getFaceVertices(face).map((v) => new Vector3(v.position.x * r, v.position.y * r, z));
        loftFaceToProfile(mesh, face, ring(2, 0.5));
        expectIndexCurrent(mesh);
        const mesh2 = new HalfEdgeMesh();
        const face2 = square(mesh2, new Vector3(), 1);
        const ring2 = (z: number, r: number) => mesh2.getFaceVertices(face2).map((v) => new Vector3(v.position.x * r, v.position.y * r, z));
        loftFaceThroughProfiles(mesh2, face2, [ring2(1, 0.7), ring2(2, 0.4)]);
        expectIndexCurrent(mesh2);
    });
});
