/**
 * Plan 080 P7: a fin on a solid's upright whose top edge runs from the
 * corner into the solid's top face. That edge is a wire in the top face,
 * so the fin's plane may hold it at the corner, where every face is off
 * the plane; the loop closes on the upright as a new use of it (ADR-110
 * phase 4).
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { box } from '../half-edge/DrawnFin.testutil';
import { RADIAL_FRAMES, at } from '../half-edge/RadialFixtures.testutil';
import { resolveDrawVertex } from '../controller/DrawCommit';
import { sketchDrawSegment } from './ArrangementFaceSync';
import { setEngineTally } from './EngineTally';

afterEach(() => setEngineTally(null));

type P = readonly [number, number, number];
const RULES = { checkLoopMembership: true, checkFaceLiveness: true, checkRotationRing: true, checkRadialRing: true, checkPlanarFlatness: true } as const;

/** The far top point of the fin: inside the top face, off its diagonals. */
const TIP: P = [1.2, 0.9, 2];
const ORDERS: Record<string, readonly (readonly [P, P])[]> = {
    'top edge first': [[[2, 2, 2], TIP], [TIP, [1.2, 0.9, 0.5]], [[1.2, 0.9, 0.5], [2, 2, 0.5]]],
    'top edge last': [[[2, 2, 0.5], [1.2, 0.9, 0.5]], [[1.2, 0.9, 0.5], TIP], [TIP, [2, 2, 2]]],
};

describe.each(Object.entries(RADIAL_FRAMES))('a fin from a corner into the top (%s)', (_name, f) => {
    const draw = (mesh: HalfEdgeMesh, lines: readonly (readonly [P, P])[]): string[] => {
        const events: string[] = [];
        setEngineTally((e) => events.push(e));
        for (const [p, q] of lines) sketchDrawSegment(mesh, resolveDrawVertex(mesh, at(f, ...p)), resolveDrawVertex(mesh, at(f, ...q)));
        setEngineTally(null);
        return events.filter((e) => e.startsWith('draw:'));
    };

    it.each(Object.entries(ORDERS))('is one face, the box as it was (%s)', (_order, lines) => {
        const mesh = box(f);
        const boxFaces = [...mesh.faces.keys()];
        const events = draw(mesh, lines);
        expect(events).toEqual(lines.map(() => 'draw:routed'));
        expect(mesh.faces.size).toBe(7);
        expect(boxFaces.every((id) => mesh.faces.has(id))).toBe(true);
        const fin = [...mesh.faces.values()].find((x) => !boxFaces.includes(x.id))!;
        expect(mesh.getFaceVertices(fin)).toHaveLength(4);
        expect(validateMesh(mesh, undefined, RULES)).toEqual([]);
    });
});
