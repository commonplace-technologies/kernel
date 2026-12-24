/**
 * Plan 080 P7: a line across a solid's face from a corner that also has a
 * loose line, drawn earlier in the face's plane and out from the corner. The
 * loose line meets the new one at that corner only, so the face is divided
 * on an arrangement route and the loose line stays as it is.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { isDetachedWire } from '../half-edge/VertexRing';
import { validateMesh } from '../half-edge/MeshValidator';
import { addOrientedCuboidShell } from '../half-edge/CuboidBuilder';
import { RADIAL_FRAMES, at } from '../half-edge/RadialFixtures.testutil';
import { resolveDrawVertex } from '../controller/DrawCommit';
import { sketchDrawSegment } from './ArrangementFaceSync';
import { setEngineTally } from './EngineTally';

afterEach(() => setEngineTally(null));

const RULES = { checkLoopMembership: true, checkFaceLiveness: true, checkRotationRing: true, checkPlanarFlatness: true } as const;

describe.each(Object.entries(RADIAL_FRAMES))('a line from a corner with a loose line (%s)', (_name, f) => {
    it.each([
        ['straight on from the loose line', [-1, -1], [1, 1]],
        ['with the loose line along an edge of the face', [-1, 0], [1, 1]],
        ['to a point of the far edge', [-1, -0.5], [1, 0.5]],
        ['to a point of the edge beside it', [-1, -1], [0.5, 1]],
    ] as const)('%s', (_case, loose, to) => {
        const mesh = new HalfEdgeMesh();
        addOrientedCuboidShell(mesh, [at(f, 0, 0, 0), at(f, 1, 0, 0), at(f, 1, 1, 0), at(f, 0, 1, 0)], f.s);
        const corner = mesh.findVertexAt(at(f, 0, 0, 1))!;
        const out = resolveDrawVertex(mesh, at(f, loose[0], loose[1], 1));
        sketchDrawSegment(mesh, corner, out);
        const target = resolveDrawVertex(mesh, at(f, to[0], to[1], 1));

        const events: string[] = [];
        setEngineTally((e) => events.push(e));
        sketchDrawSegment(mesh, corner, target);
        setEngineTally(null);

        expect(events.filter((e) => e.startsWith('draw:'))).toEqual(['draw:routed']);
        expect(mesh.faces.size).toBe(7);
        expect(mesh.findHalfEdge(corner, target)!.face).not.toBeNull();
        expect(isDetachedWire(mesh.findHalfEdge(corner, out)!)).toBe(true);
        expect(validateMesh(mesh, undefined, RULES)).toEqual([]);
    });
});
