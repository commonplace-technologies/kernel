/**
 * A model far denser in one place than its box (a finely faceted thread
 * on a part: ABC 00067941, 215k vertices, 92k of them in one cell of the
 * scale floor) gets cells finer than the floor, toward its median edge,
 * until no cell is crowded: each point query near the dense place read
 * every item of that cell.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { MODEL_CELLS_ACROSS, modelCellSize } from '../half-edge/HalfEdgeMeshIO';

/** The most of `mesh`'s vertices in one cell of `cell`. */
function crowding(mesh: HalfEdgeMesh, cell: number): number {
    const n = new Map<string, number>();
    for (const v of mesh.vertices.values()) {
        const k = [v.position.x, v.position.y, v.position.z].map((c) => Math.floor(c / cell)).join();
        n.set(k, (n.get(k) ?? 0) + 1);
    }
    return Math.max(...n.values());
}

describe('modelCellSize on a model crowded in one place', () => {
    it('gives cells finer than the floor until no cell holds more than a few hundred vertices', () => {
        const mesh = new HalfEdgeMesh();
        // A 1 m part (the floor: 1/32 m cells) ...
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 0.5) });
        // ... with 400 one-millimeter facets' worth of corners packed in 2 cm.
        const mm = 0.001;
        for (let i = 0; i < 400; i++) {
            const x = 0.2 + (i % 20) * mm, y = 0.2 + Math.floor(i / 20) * mm;
            addCuboidShell(mesh, { min: new Vector3(x, y, 0.5), max: new Vector3(x + mm * 0.8, y + mm * 0.8, 0.5 + mm * 0.8) });
        }
        const floor = 2 ** Math.ceil(Math.log2(Math.hypot(1, 1, 0.5) / MODEL_CELLS_ACROSS));
        expect(crowding(mesh, floor)).toBeGreaterThan(3000);
        const cell = modelCellSize(mesh);
        expect(cell).toBeLessThan(floor);
        expect(crowding(mesh, cell)).toBeLessThanOrEqual(512);
    });

    it('a model with no crowded cell keeps the cell it had', () => {
        const mesh = new HalfEdgeMesh();
        for (let i = 0; i < 20; i++) addCuboidShell(mesh, { min: new Vector3(i * 0.05, 0, 0), max: new Vector3(i * 0.05 + 0.04, 0.04, 0.04) });
        const lengths = 0.04; // every edge
        const floor = 2 ** Math.ceil(Math.log2(Math.hypot(0.99, 0.04, 0.04) / MODEL_CELLS_ACROSS));
        expect(modelCellSize(mesh)).toBe(Math.max(floor, 2 ** Math.floor(Math.log2(lengths))));
    });
});
