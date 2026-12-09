/**
 * A line joining an island to a face's outline, where the outline is a
 * circle (ADR-109 D5: the island stays an inner loop, the line a detached
 * wire). The reconcile anchors the face on its outline; the outline's
 * leftmost point is on an arc, not at a vertex, so the anchor is read off
 * the curves (`cycleStart`). Anchored on the island instead, the face kept
 * the island as its outline and the circle's arcs, still labeled with
 * the face, were on none of its loops (validator rule 22; tool-fuzz
 * `line-across-hole-crossing`).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { resolveDrawVertex } from '../controller/DrawCommit';
import { sketchDrawSegment } from './ArrangementFaceSync';

beforeAll(async () => {
    await loadCurveIntersectionSolver();
});

/** A disc of radius 5 holed by a 2 × 2 square island at its center. */
function discWithIsland(): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    mesh.makeCircleEdge(new Vector3(0, 0, 0), 5, new Vector3(0, 0, 1));
    const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, y]) => resolveDrawVertex(mesh, new Vector3(x, y, 0)));
    for (let k = 0; k < 4; k++) sketchDrawSegment(mesh, corners[k], corners[(k + 1) % 4]);
    return mesh;
}

describe('a line from an island to a circular outline', () => {
    it('is a fixture of a holed disc and the island', () => {
        const mesh = discWithIsland();
        expect(validateMesh(mesh)).toEqual([]);
        const holed = [...mesh.faces.values()].filter((f) => f.innerLoops.length === 1);
        expect(holed).toHaveLength(1);
        expect(holed[0].outerLoop!.curve.type).toBe('arc');
    });

    // The island's corner (-1, 1) lies left of both of the outline's
    // vertices (the seam and the line's end on the circle, at x ≥ 0).
    for (const [name, end] of [
        ['to the top of the circle', [0, 5]],
        ['to the right of the circle', [4, 3]],
    ] as const) {
        it(`${name}: the disc keeps the circle as its outline and the island as its hole`, () => {
            const mesh = discWithIsland();
            const onCircle = resolveDrawVertex(mesh, new Vector3(end[0], end[1], 0));
            const corner = mesh.findVertexAt(new Vector3(1, 1, 0), 1e-9)!;
            const drawn = sketchDrawSegment(mesh, corner, onCircle);
            expect(drawn).toHaveLength(1);
            expect(drawn[0].face).toBeNull();
            expect(drawn[0].twin!.face).toBeNull();

            expect(validateMesh(mesh)).toEqual([]);
            const disc = [...mesh.faces.values()].find((f) => f.innerLoops.length === 1);
            expect(disc).toBeDefined();
            const outline = mesh.getFaceHalfEdges(disc!, 'outer');
            expect(outline).toHaveLength(2);
            expect(outline.every((h) => h.curve.type === 'arc')).toBe(true);
            expect(mesh.getFaceHalfEdges(disc!, 0)).toHaveLength(4);
        });
    }
});
