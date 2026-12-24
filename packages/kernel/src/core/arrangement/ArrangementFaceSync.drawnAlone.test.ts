/**
 * Decision 2026-11-28: a face drawn on its own gives way when a solid
 * closes around it. An octahedron drawn with the Line tool's draw, its
 * middle square first: the upper half closes on the square as a pyramid;
 * each lower triangle closes as a new use of the square's edges (ADR-110
 * phase 4), joined to the lower triangles drawn before it; and once the
 * lower half is closed the square, enclosed, goes (`EnclosedFace.ts`):
 * one closed octahedron.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { isMeshClosed, validateMesh } from '../half-edge/MeshValidator';
import { FRAMES, OCTAHEDRON, censusOf, fullCensus, type Edge } from '../half-edge/HandDrawnSolids.testutil';
import { sketchDrawSegment } from './ArrangementFaceSync';
import { setEngineTally } from './EngineTally';

afterEach(() => setEngineTally(null));

const EQUATOR_FIRST: Edge[] = [[0, 1], [1, 2], [2, 3], [3, 0], [4, 0], [4, 1], [4, 2], [4, 3], [5, 0], [5, 1], [5, 2], [5, 3]];

function draw(order: readonly Edge[], frame: (typeof FRAMES)[number]): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    const vs = OCTAHEDRON.points.map((p) => mesh.addVertex(new Vector3(p[0], p[1], p[2]).applyMatrix4(frame.m)));
    for (const [a, b] of order) sketchDrawSegment(mesh, vs[a], vs[b]);
    return mesh;
}

describe('a face drawn on its own gives way when a solid closes around it', () => {
    it.each(FRAMES)('an octahedron drawn middle square first closes, the square gone ($name)', (frame) => {
        const events: string[] = [];
        setEngineTally((e) => events.push(e));
        const mesh = draw(EQUATOR_FIRST, frame);
        expect(events.filter((e) => e.startsWith('draw:'))).toEqual(EQUATOR_FIRST.map(() => 'draw:routed'));
        expect(censusOf(mesh, OCTAHEDRON, frame)).toEqual(fullCensus(OCTAHEDRON));
        expect(isMeshClosed(mesh)).toBe(true);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it.each(FRAMES)('the square stays while the lower half is still open ($name)', (frame) => {
        const mesh = draw(EQUATOR_FIRST.slice(0, -1), frame);
        const census = censusOf(mesh, OCTAHEDRON, frame);
        expect(census).toContain('0,1,2,3');
        expect(census.filter((c) => c.endsWith(',5'))).toEqual(['0,1,5', '1,2,5']);
        expect(validateMesh(mesh)).toEqual([]);
    });
});
