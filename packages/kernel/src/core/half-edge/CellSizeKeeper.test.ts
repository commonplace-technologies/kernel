/**
 * The kept cell size (`CellSizeKeeper.ts`) follows a half-edge object put
 * in place under an old id, as an undo or a redo can do. The keeper
 * counted edges by object, so the old object's count stayed and the
 * median edge drifted (found by the nightly fuzz soak, where
 * `settleAsLoaded` compares the kept size with one measured whole under
 * the test runner and threw: kept 0.5, a load's 1).
 */
import { describe, expect, it } from 'vitest';
import { Box3, Vector3 } from '../math/linear';
import { HalfEdgeMesh, type HalfEdge } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { keepCellSize, keptCellSize } from './CellSizeKeeper';
import { MODEL_CELLS_ACROSS, modelCellSize } from './HalfEdgeMeshIO';

describe('the kept cell size', () => {
    it('counts an edge again when a new object takes its id', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, new Box3(new Vector3(0, 0, 0), new Vector3(1, 1, 1)));
        keepCellSize(mesh, MODEL_CELLS_ACROSS);
        expect(keptCellSize(mesh, [], [], [])).toBe(modelCellSize(mesh));

        // Every horizontal edge's two halves replaced by new objects under
        // the same ids, then the box squeezed to a quarter across: eight
        // edges a quarter long, four still one long.
        const horizontal = [...mesh.halfEdges.values()].filter((h) => h.twin && h.vertex.position.z === h.twin.vertex.position.z);
        const fresh = new Map<HalfEdge, HalfEdge>();
        for (const h of horizontal) fresh.set(h, Object.assign(Object.create(Object.getPrototypeOf(h)) as HalfEdge, h));
        for (const [old, h] of fresh) {
            h.twin = fresh.get(old.twin!) ?? old.twin;
            mesh.halfEdges.set(h.id, h);
        }
        for (const v of mesh.vertices.values()) v.position.set(v.position.x / 4, v.position.y / 4, v.position.z);

        // The journal names the objects the mesh holds now.
        const kept = keptCellSize(mesh, [...mesh.halfEdges.values()], [], [...mesh.vertices.values()]);
        expect(modelCellSize(mesh)).toBe(0.25);
        expect(kept).toBe(0.25);
    });
});
