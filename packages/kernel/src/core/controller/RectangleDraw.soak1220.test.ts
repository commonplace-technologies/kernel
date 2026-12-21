/**
 * Tool soak 2026-12-20 (nightly tool fuzz, seed 21): a rectangle drawn on
 * the ground across a circle that lies on a box's top and runs off it.
 *
 * The first side is a chord of the circle outside the box: it closes the
 * circle's outside part as a sheet on the box's top edge
 * (`closeSheetOnSharedEdges`). Where the chord meets the circle, four wires
 * met and nothing else (the chord's two halves, the arc's two halves), and
 * the ring there was their sort about the ground seen from below. The
 * sheet went on with that ring, so the arc beside the chord, outside the
 * sheet, read as lying in it; the next side's split of the sheet then
 * traced the sheet round that arc and faced the sliver between the arc and
 * the chord the other way round (two faces folded flat on each other). A
 * face now turns such a ring to its own side before it goes on
 * (`faceOnWireHalfEdges`).
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { faceRegionWires } from '../half-edge/FaceRegion';
import type { EntityLineage } from '../lineage';
import { soak1220Fixture as fixture } from './RectangleDraw.soak1220.testutil';
import { rectangleCommand, type RectangleCorners } from './RectangleDraw';

const lineage = { source: 'test' } as unknown as EntityLineage;
const CHECKS = { checkPlanarFlatness: true } as const;

describe('drawRectangleEdges — a side closing a sheet where only wires met (tool soak 2026-12-20)', () => {
    it('faces the rectangle without folding a face over another', () => {
        const mesh = new HalfEdgeMesh();
        mesh.fromJSON(fixture.mesh);
        expect(validateMesh(mesh, undefined, CHECKS)).toEqual([]);
        const facesBefore = new Set(mesh.faces.keys());
        const rect = fixture.corners.map(([x, y, z]) => new Vector3(x, y, z)) as unknown as RectangleCorners;
        rectangleCommand(mesh, rect, lineage).execute();
        expect(validateMesh(mesh, undefined, CHECKS)).toEqual([]);
        // The new faces hold no wire: the arc beside the first side lies
        // outside the rectangle and outside the circle's sheet.
        const fresh = [...mesh.faces.values()].filter((f) => !facesBefore.has(f.id));
        expect(fresh.length).toBeGreaterThan(0);
        for (const f of fresh) expect(faceRegionWires(mesh, f).size).toBe(0);
        // The rectangle is covered: its corner beyond the arc is a face too.
        const corner = new Vector3(...fixture.corners[1]);
        expect(fresh.some((f) => mesh.getFaceVertices(f).some((v) => v.position.distanceTo(corner) < 1e-9))).toBe(true);
    });
});
