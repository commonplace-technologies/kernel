/**
 * ADR-080 Phase 3 (W19b, W23) — the last edge of a hand-drawn solid that
 * closes a loop in two planes at once (the ridge of a roof, the last side
 * of a pyramid, which closes its base as well).
 *
 * The draw is routed in one plane, whose sync makes the edge and the face
 * it closes there, and the loop it closes in the other plane is filled
 * (`closeInTwoPlanes`), both or neither. It used to go to the legacy
 * cutter's face detection. A base filled across a face that faces away
 * is a provisional lid, as detection marks it, so the faces drawn below
 * it replace it (the octahedron).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { sketchDrawSegment, legacyRoute } from './ArrangementFaceSync';
import {
    CLOSED_STRICT, FRAMES, HOUSE, OCTAHEDRON, OPEN_STRICT,
    type Edge, type Solid,
    censusOf, faceLoopOrder, fullCensus,
} from '../half-edge/HandDrawnSolids.testutil';

afterEach(() => { vi.restoreAllMocks(); });

/** Draw `order` with the sketch route; the legacy draws, of the last edge and in all, are counted. */
function draw(solid: Solid, order: readonly Edge[], frame = FRAMES[0]): { mesh: HalfEdgeMesh; lastLegacy: number; legacy: number } {
    const mesh = new HalfEdgeMesh();
    const vs = solid.points.map((p) => mesh.addVertex(new Vector3(p[0], p[1], p[2]).applyMatrix4(frame.m)));
    const spy = vi.spyOn(legacyRoute, 'draw');
    let lastLegacy = 0;
    order.forEach(([a, b], k) => {
        const before = spy.mock.calls.length;
        sketchDrawSegment(mesh, vs[a], vs[b]);
        if (k === order.length - 1) lastLegacy = spy.mock.calls.length - before;
    });
    return { mesh, lastLegacy, legacy: spy.mock.calls.length };
}

describe('an edge that closes loops in two planes', () => {
    it.each(FRAMES)('the ridge of the house makes both roof faces, with no legacy draw ($name)', (frame) => {
        const order: Edge[] = [[0, 1], [1, 2], [2, 3], [3, 0], [0, 4], [1, 5], [2, 6], [3, 7], [4, 7], [5, 6], [4, 8], [8, 5], [7, 9], [9, 6], [8, 9]];
        const { mesh, lastLegacy } = draw(HOUSE, order, frame);
        expect(lastLegacy).toBe(0);
        expect(censusOf(mesh, HOUSE, frame)).toEqual(fullCensus(HOUSE));
        expect(validateMesh(mesh, '+1', CLOSED_STRICT)).toEqual([]);
    });

    it('the last side of a pyramid closes its base too, as a lid', () => {
        const upper = faceLoopOrder(OCTAHEDRON.faces, [0, 1, 2, 3], [true, true, true, true]);
        const { mesh, lastLegacy } = draw(OCTAHEDRON, upper);
        expect(lastLegacy).toBe(0);
        expect(censusOf(mesh, OCTAHEDRON, FRAMES[0])).toEqual(['0,1,2,3', '0,1,4', '0,3,4', '1,2,4', '2,3,4']);
        const base = [...mesh.faces.values()].filter((f) => mesh.getFaceVertices(f).length === 4);
        expect(base.map((f) => f.lid === true)).toEqual([true]);
        expect(validateMesh(mesh, '+1', OPEN_STRICT)).toEqual([]);
    });

    it.each(FRAMES)('the faces drawn below the lid replace it, with no legacy draw ($name)', (frame) => {
        const order = faceLoopOrder(OCTAHEDRON.faces, [0, 1, 2, 3, 4, 5, 6, 7], [true, true, true, true, true, true, true, true]);
        const { mesh, legacy } = draw(OCTAHEDRON, order, frame);
        // Only the base, of the two faces the upper half's last edge makes,
        // is a lid; the squares through the middle take no face.
        expect(legacy).toBe(0);
        expect(censusOf(mesh, OCTAHEDRON, frame)).toEqual(fullCensus(OCTAHEDRON));
        expect(validateMesh(mesh, '+1', CLOSED_STRICT)).toEqual([]);
    });
});
