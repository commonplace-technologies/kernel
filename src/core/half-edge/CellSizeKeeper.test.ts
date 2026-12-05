/**
 * The kept index cell size against the one measured over every edge,
 * across a rollback inside an edit.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { keepCellSize, keptCellSize } from './CellSizeKeeper';

const ACROSS = 1e6;

describe('CellSizeKeeper', () => {
    // Two short edges and one long one: the median edge is short. An edit
    // that touched the long edge rolled back (`fromJSON`), which puts a new
    // object in place under each id; the settle then names the new one. The
    // old object must not stay counted beside it, or the long edges reach
    // the median and the cell size grows eightfold.
    it('counts an edge once after a rollback replaces its object under the same id', () => {
        const mesh = new HalfEdgeMesh();
        const a = mesh.addVertex(new Vector3(0, 0, 0));
        const b = mesh.makeEdgeVertex(a, new Vector3(1, 0, 0)).vertex;
        const c = mesh.makeEdgeVertex(b, new Vector3(1, 1, 0)).vertex;
        const { edge: long } = mesh.makeEdgeVertex(c, new Vector3(1, 9, 0));
        keepCellSize(mesh, ACROSS);
        expect(keptCellSize(mesh, [], [], [])).toBe(1);

        const counted = long.twin && long.twin.id < long.id ? long.twin : long;
        mesh.fromJSON(mesh.toJSON());
        const replaced = mesh.halfEdges.get(counted.id)!;
        expect(replaced).not.toBe(counted);

        expect(keptCellSize(mesh, [replaced], [], [])).toBe(1);
    });
});
