/**
 * ADR-007 Phase 4b — the spatial index under batch builds.
 *
 * `remove` deletes the stored object from each of its cells (no scan of
 * the cell), and a mesh built with the index deferred
 * (`HalfEdgeMesh.withSpatialIndexDeferred`, used by `meshGLToHalfEdge`)
 * ends with the same index a live build gives.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { SpatialIndex } from './SpatialIndex';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { halfEdgeToMeshGL, meshGLToHalfEdge } from '../half-edge/MeshGLConverter';

describe('SpatialIndex.remove', () => {
    it('removes an id from every cell, leaving the other items of a crowded cell', () => {
        const index = new SpatialIndex(1);
        for (let i = 0; i < 200; i++) index.insert({ id: `v${i}`, position: new Vector3(0.5, 0.5, 0.5), type: 'vertex' });
        index.insert({ id: 'e', position: new Vector3(0, 0.5, 0.5), type: 'edge', start: new Vector3(0, 0.5, 0.5), end: new Vector3(3.5, 0.5, 0.5) } as never);
        index.remove('v7');
        index.remove('e');
        const ids = index.query(new Vector3(0.5, 0.5, 0.5), 0.1).map((x) => x.id);
        expect(ids).toHaveLength(199);
        expect(ids).not.toContain('v7');
        expect(index.query(new Vector3(3, 0.5, 0.5), 0.1)).toEqual([]);
        expect(index.getOccupiedBounds()).not.toBeNull();
    });

    it('an update re-files the item: the old cells forget it', () => {
        const index = new SpatialIndex(1);
        index.insert({ id: 'v', position: new Vector3(0.5, 0.5, 0.5), type: 'vertex' });
        index.update({ id: 'v', position: new Vector3(5.5, 0.5, 0.5), type: 'vertex' });
        expect(index.query(new Vector3(0.5, 0.5, 0.5), 0.1)).toEqual([]);
        expect(index.query(new Vector3(5.5, 0.5, 0.5), 0.1).map((x) => x.id)).toEqual(['v']);
    });
});

describe('HalfEdgeMesh.withSpatialIndexDeferred', () => {
    /** Every element's id, from a query box around the whole mesh. */
    const indexed = (mesh: HalfEdgeMesh) =>
        mesh.spatialIndex.queryBox(new Vector3(-10, -10, -10), new Vector3(10, 10, 10)).map((x) => x.id).sort();

    it('a soup rebuilt with the index deferred is indexed exactly as its elements', () => {
        const box = new HalfEdgeMesh();
        addCuboidShell(box, { min: new Vector3(0, 0, 0), max: new Vector3(2, 1, 3) });
        const mesh = meshGLToHalfEdge(halfEdgeToMeshGL(box, 1), { mergeCoplanar: true });
        const expected = [...mesh.vertices.keys(), ...mesh.halfEdges.keys(), ...mesh.faces.keys()].sort();
        expect(indexed(mesh)).toEqual(expected);
        expect(mesh.spatialIndex.suspended).toBe(false);
    });

    it('suspends inserts inside, rebuilds once on the way out, and nests', () => {
        const mesh = new HalfEdgeMesh();
        mesh.withSpatialIndexDeferred(() => {
            mesh.withSpatialIndexDeferred(() => {
                addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
            });
            expect(mesh.spatialIndex.suspended).toBe(true);
            expect(indexed(mesh)).toEqual([]);
        });
        const expected = [...mesh.vertices.keys(), ...mesh.halfEdges.keys(), ...mesh.faces.keys()].sort();
        expect(indexed(mesh)).toEqual(expected);
    });

    it('builds the index when it is next read, and an edit before then is in it once', () => {
        const mesh = new HalfEdgeMesh();
        let builds = 0;
        mesh.withSpatialIndexDeferred(() => addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) }));
        const index = mesh.spatialIndex;
        const deferRebuild = index.deferRebuild.bind(index);
        // Count the rebuilds a second batch owes, then edit before any query.
        index.deferRebuild = (rebuild) => deferRebuild(() => { builds++; rebuild(); });
        mesh.withSpatialIndexDeferred(() => undefined);
        expect(builds).toBe(0);
        // An edit does not build it: it may come from inside a topology
        // op, where the faces being relinked do not close.
        const v = mesh.addVertex(new Vector3(5, 5, 5));
        expect(builds).toBe(0);
        const all = indexed(mesh);
        expect(builds).toBe(1);
        expect(all.filter((id) => id === v.id)).toHaveLength(1);
        expect(all).toEqual([...mesh.vertices.keys(), ...mesh.halfEdges.keys(), ...mesh.faces.keys()].sort());
        indexed(mesh);
        expect(builds).toBe(1);
    });

    it('an edit made before the index is next read does not walk the faces it is relinking', () => {
        // A Boolean result is assembled with the index deferred, then its
        // collinear vertices are killed (`finalizeMergedBoolean`). The
        // first index write came from inside `killVertex`, with a face's
        // loop half relinked: the rebuild walked it to the step cap and
        // indexed the partial loop.
        const mesh = new HalfEdgeMesh();
        let mid = null as ReturnType<HalfEdgeMesh['splitEdge']> | null;
        mesh.withSpatialIndexDeferred(() => {
            addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
            const he = [...mesh.halfEdges.values()].find((h) => h.face && h.twin?.face)!;
            const a = he.twin!.vertex.position, b = he.vertex.position;
            mid = mesh.splitEdge(he, a.clone().add(b).multiplyScalar(0.5));
            // Each face's loop starts at `mid`: the half-edge the kill
            // deletes on one side is that face's loop root, repointed
            // only once the surgery is done.
            for (const h of mesh.halfEdges.values()) if (h.face && h.twin?.vertex === mid) h.face.outerLoop = h;
        });
        const warnings: string[] = [];
        mesh.onWarning = (msg) => warnings.push(msg);
        expect(mesh.killVertex(mid!)).toBe(true);
        expect(warnings).toEqual([]);
        expect(indexed(mesh)).toEqual([...mesh.vertices.keys(), ...mesh.halfEdges.keys(), ...mesh.faces.keys()].sort());
    });
});
