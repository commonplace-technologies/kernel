/**
 * ADR-080 Phase 3 (W19b, W23) — a loop blocked by a sheet's winding or a
 * provisional lid, routed.
 *
 * Two faces drawn apart (a box's floor and top, both the same way round)
 * are wound opposite ways round the solid they will bound, so each wall
 * between them needs a half-edge one of them owns; a hip roof drawn before
 * its walls is closed across its eaves by a provisional lid (`Face.lid`)
 * that the walls replace. The kernel's cutter turns the sheet over or
 * takes the lid out before face detection (`SheetReorientation`); the
 * arrangement route now does the same first (`routeAfterReorienting`),
 * on copies of the mesh, and only when the draw then routes and a face
 * replaces each lid taken out.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { sketchDrawSegment, legacyRoute } from './ArrangementFaceSync';
import {
    BOX, CLOSED_STRICT, FRAMES, HIP_HOUSE, HOUSE,
    type Edge, type Solid,
    censusOf, faceLoopOrder, fullCensus,
} from '../half-edge/HandDrawnSolids.testutil';

afterEach(() => { vi.restoreAllMocks(); });

function draw(solid: Solid, order: readonly Edge[], frame: (typeof FRAMES)[number]): { mesh: HalfEdgeMesh; legacy: number } {
    const mesh = new HalfEdgeMesh();
    const vs = solid.points.map((p) => mesh.addVertex(new Vector3(p[0], p[1], p[2]).applyMatrix4(frame.m)));
    const spy = vi.spyOn(legacyRoute, 'draw');
    for (const [a, b] of order) sketchDrawSegment(mesh, vs[a], vs[b]);
    return { mesh, legacy: spy.mock.calls.length };
}

const cases: [string, Solid, Edge[]][] = [
    ['a box, floor and top the same way round, then the posts', BOX,
        [[0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4], [0, 4], [1, 5], [2, 6], [3, 7]]],
    ['the house, gables first', HOUSE, faceLoopOrder(HOUSE.faces, [1, 2, 0, 3, 4, 5, 6], [true, true, true, true, true, true, true])],
    ['the house, roof then outline', HOUSE, faceLoopOrder(HOUSE.faces, [5, 6, 0, 1, 2, 3, 4], [true, true, false, true, true, true, true])],
    ['a hip roof, then the walls, then the floor', HIP_HOUSE,
        faceLoopOrder(HIP_HOUSE.faces, [0, 1, 2, 3, 4, 5, 6, 7, 8], [true, true, true, true, true, true, true, true, true])],
];

describe('a loop blocked by a sheet drawn the other way round, or by a lid', () => {
    describe.each(FRAMES)('$name', (frame) => {
        it.each(cases)('%s closes every face with no legacy draw', (_label, solid, order) => {
            const { mesh, legacy } = draw(solid, order, frame);
            expect(legacy).toBe(0);
            expect(censusOf(mesh, solid, frame)).toEqual(fullCensus(solid));
            expect(validateMesh(mesh, '+1', CLOSED_STRICT)).toEqual([]);
        });
    });
});
