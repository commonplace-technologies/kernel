/**
 * A rectangle drawn as a sheet on a solid's edge (`drawRectangleAsSheet`)
 * whose side's draw heals one of its corners: the point the corner split
 * on an edge is re-homed onto the coincident edge whose face holds the
 * line (`resolveCoincidentEdgeEndpoints`), and the corner's vertex is
 * deleted. The next side was drawn from the dead vertex, whose ring was
 * read through a half-edge of another vertex: `VertexRingCorruption`
 * (`foreign-member`) in `SheetOnSharedEdge`. The trial draw now finds a
 * healed corner again where it was, as `drawRectangleEdges` does.
 *
 * Found by the tool soak (seed 2, 20 gestures, Rectangle after Offset and
 * Circle) once a split point moved by an ulp; the fixture is the mesh and
 * the rectangle at that commit.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { operandExtentOf, toleranceContext } from '../ToleranceContext';
import { healedCornerFixture as fixture } from './RectangleDraw.healedCorner.testutil';
import { drawRectangleAsSheet, type RectangleCorners } from './RectangleDraw';

describe('drawRectangleAsSheet — a corner a side’s draw healed', () => {
    it('draws the remaining sides from the live corner', () => {
        const mesh = new HalfEdgeMesh();
        mesh.fromJSON(fixture.mesh);
        expect(validateMesh(mesh)).toEqual([]);
        // The corners where the soak's split points were (each an ulp from the gesture's point).
        const rect = fixture.rect.map(([x, y, z]) => new Vector3(x, y, z)) as unknown as RectangleCorners;
        expect(() => toleranceContext.withOperand(operandExtentOf(rect), () => drawRectangleAsSheet(mesh, rect))).not.toThrow();
        expect(validateMesh(mesh)).toEqual([]);
    });
});
