/**
 * killVertex on an isolated (degree-0) vertex must actually delete it.
 *
 * The bug: the docstring says "Isolated vertices (degree 0) are simply
 * deleted" and the early return reported `true`, but it returned before
 * the cleanup at the bottom of the function — the vertex stayed in
 * `mesh.vertices` and in the spatial index. `deleteEntities` on the same
 * vertex did remove it, so the two deletion paths disagreed.
 *
 * "Isolated" is the validator's definition (`isolatedVertices`): a null
 * `halfEdge` pointer AND no half-edge headed at the vertex. The pointer
 * alone is not the test — it is transiently null mid-`makeFaceEdge` /
 * mid-`splitEdge` — so a vertex that is still some half-edge's head is
 * refused rather than deleted out from under it.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { validateMesh } from './MeshValidator';

const LOOSE = new Vector3(10.5, 10.5, 10.5);

function indexHas(mesh: HalfEdgeMesh, id: string, at: Vector3): boolean {
    const near = mesh.spatialIndex.query(at, 0.25).some((item) => item.id === id);
    const boxed = mesh.spatialIndex
        .queryBox(at.clone().subScalar(0.25), at.clone().addScalar(0.25))
        .some((item) => item.id === id);
    return near || boxed;
}

describe('killVertex — isolated (degree-0) vertex', () => {
    it('deletes the vertex from the vertex map and the spatial index', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(2, 2, 2) });
        expect(mesh.vertices.size).toBe(8);
        const halfEdgesBefore = mesh.halfEdges.size;
        const facesBefore = mesh.faces.size;

        const loose = mesh.addVertex(LOOSE.clone());
        expect(mesh.vertices.size).toBe(9);
        expect(indexHas(mesh, loose.id, LOOSE)).toBe(true);

        expect(mesh.killVertex(loose)).toBe(true);

        expect(mesh.vertices.has(loose.id)).toBe(false);
        expect(mesh.vertices.size).toBe(8);
        expect(indexHas(mesh, loose.id, LOOSE)).toBe(false);
        // The cuboid is untouched.
        expect(mesh.halfEdges.size).toBe(halfEdgesBefore);
        expect(mesh.faces.size).toBe(facesBefore);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('agrees with deleteEntities on the same mesh', () => {
        const build = () => {
            const mesh = new HalfEdgeMesh();
            addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(2, 2, 2) });
            return { mesh, loose: mesh.addVertex(LOOSE.clone()) };
        };
        const a = build();
        const b = build();
        expect(a.mesh.killVertex(a.loose)).toBe(true);
        b.mesh.deleteEntities(new Set([b.loose.id]));

        expect(a.mesh.vertices.size).toBe(b.mesh.vertices.size);
        expect(indexHas(a.mesh, a.loose.id, LOOSE)).toBe(indexHas(b.mesh, b.loose.id, LOOSE));
    });

    it('deletes a plotted point', () => {
        const mesh = new HalfEdgeMesh();
        const point = mesh.addVertex(LOOSE.clone(), { point: true });
        expect(mesh.killVertex(point)).toBe(true);
        expect(mesh.vertices.size).toBe(0);
        expect(indexHas(mesh, point.id, LOOSE)).toBe(false);
    });

    it('is idempotent: a second kill of the same vertex still reports true and changes nothing', () => {
        const mesh = new HalfEdgeMesh();
        const keep = mesh.addVertex(new Vector3(0, 0, 0));
        const loose = mesh.addVertex(LOOSE.clone());
        expect(mesh.killVertex(loose)).toBe(true);
        expect(mesh.killVertex(loose)).toBe(true);
        expect(mesh.vertices.size).toBe(1);
        expect(mesh.vertices.has(keep.id)).toBe(true);
    });

    it('refuses a vertex whose halfEdge pointer is null but which is still a half-edge head', () => {
        // Wire A — B. Null A's pointer: A is still the head of B→A, so it
        // is NOT isolated, and deleting it would leave that half-edge
        // pointing at a vertex the mesh no longer owns.
        const mesh = new HalfEdgeMesh();
        const a = mesh.addVertex(new Vector3(0, 0, 0));
        const b = mesh.addVertex(new Vector3(1, 0, 0));
        mesh.makeFaceEdge(a, b);
        a.halfEdge = null;

        expect(mesh.killVertex(a)).toBe(false);
        expect(mesh.vertices.has(a.id)).toBe(true);
        expect(indexHas(mesh, a.id, a.position)).toBe(true);
        for (const he of mesh.halfEdges.values()) {
            expect(mesh.vertices.has(he.vertex.id)).toBe(true);
        }
    });
});
