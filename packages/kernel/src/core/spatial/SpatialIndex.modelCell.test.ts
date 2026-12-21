/**
 * ADR-122 P1 — the cell sized to the model (`modelCellSize`) changes which
 * cells hold an item: a point query on a small part reads its
 * neighborhood and finds what unit cells find, and which models keep the
 * cell they had. That the snaps picked do not change is pinned beside the
 * host's snapping.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { indexEdgesAndFaces, modelCellSize } from '../half-edge/HalfEdgeMeshIO';

function field(n: number, s = 1): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    const side = Math.ceil(Math.sqrt(n));
    const at = (x: number, y: number, z: number) => new Vector3(x * s, y * s, z * s);
    for (let i = 0; i < n; i++) {
        const x = (i % side) * 3, y = Math.floor(i / side) * 3;
        addCuboidShell(mesh, { min: at(x, y, 0), max: at(x + 2, y + 2.5, 2 + (i % 3)) });
    }
    // Wires across the field, so edges cross cells at every angle.
    for (let k = 0; k < 12; k++) {
        const t = k * 2.3;
        mesh.makeFaceEdge(mesh.addVertex(at(t, -1, 1.5)), mesh.addVertex(at(30 - t, 31, 1.5)), true);
    }
    return mesh;
}

/** `json` loaded, then indexed again with cells of `cell`. */
function loadedWithCells(json: ReturnType<HalfEdgeMesh['toJSON']>, cell: number): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    mesh.fromJSON(json);
    mesh.spatialIndex.setCellSize(cell);
    for (const v of mesh.vertices.values()) mesh.spatialIndex.insert({ id: v.id, position: v.position, type: 'vertex' });
    indexEdgesAndFaces(mesh, cell);
    return mesh;
}

describe('ADR-122 P1: a cell sized to the model', () => {
    // A part under a unit across (a meter-scale import) gets
    // cells under a unit, so a point query reads its neighborhood, not the
    // whole part.
    it('a point query on a small part reads its neighborhood, and finds what unit cells find', () => {
        const json = field(100, 1 / 64).toJSON();
        const fine = new HalfEdgeMesh();
        fine.fromJSON(json);
        const unit = loadedWithCells(json, 1);
        const tol = 1e-4;
        const near = (m: HalfEdgeMesh, p: Vector3) => m.spatialIndex.query(p, tol)
            .filter((c) => c.type === 'vertex' && m.vertices.get(c.id)!.position.distanceTo(p) <= tol)
            .map((c) => c.id).sort();
        let fineRead = 0, unitRead = 0;
        for (const v of fine.vertices.values()) {
            expect(near(fine, v.position)).toEqual(near(unit, v.position));
            fineRead += fine.spatialIndex.query(v.position, tol).length;
            unitRead += unit.spatialIndex.query(v.position, tol).length;
        }
        // Unit cells hold the whole part in a cell or two.
        expect(fineRead * 10).toBeLessThan(unitRead);
    });

    it('a model 32 units wide or more, or with edges a unit long, keeps the cell it had', () => {
        const unitEdges = new HalfEdgeMesh();
        unitEdges.fromJSON(field(100).toJSON());
        expect(modelCellSize(unitEdges)).toBe(2);
        // Short edges (median 1/4) over a model 40 units wide: unit cells, as before.
        const wide = field(100, 1 / 8);
        wide.makeFaceEdge(wide.addVertex(new Vector3(0, 0, 0)), wide.addVertex(new Vector3(40, 0, 0)), true);
        expect(modelCellSize(wide)).toBe(1);
        // The same short edges on their own, 4 units wide: 4/32 = 1/8, under the median's 1/4.
        expect(modelCellSize(field(100, 1 / 8))).toBe(1 / 4);
    });

    it('a query box wider than the model walks only the occupied cells', () => {
        const m = new HalfEdgeMesh();
        m.fromJSON(field(4, 1 / 64).toJSON());
        const all = m.spatialIndex.query(new Vector3(), 1e6);
        expect(all.filter((c) => c.type === 'vertex')).toHaveLength(m.vertices.size);
    });
});
