/**
 * ADR-110 phase 3 — the ADR-080 arrangement sync and the drawing path
 * read only the uses whose faces lie in the plane: a wall standing on the
 * line between two floor faces (the 2 × 1 × 1 box with an inner wall) is
 * out of the plane and out of the arrangement, and the line holds it
 * (Q3). A line drawn on a floor face, and one drawn across the line the
 * wall stands on (which splits every use of that edge, D6), leave every
 * rule clean and the wall attached.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { validateMesh } from '../half-edge/MeshValidator';
import { collectRadialRing, edgeStoresRadialRing } from '../half-edge/RadialRingCore';
import { RADIAL_FRAMES, at, boxWithInnerWall } from '../half-edge/RadialFixtures.testutil';
import type { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import type { Vertex } from '../half-edge/types';
import { sketchDrawSegment } from './ArrangementFaceSync';
import { setEngineTally } from './EngineTally';

afterEach(() => setEngineTally(null));

/** Draws `a b`, every piece of it on an arrangement route (none left to the legacy cutter). */
function drawRouted(mesh: HalfEdgeMesh, a: Vertex, b: Vertex): void {
    const events: string[] = [];
    setEngineTally((e) => events.push(e));
    sketchDrawSegment(mesh, a, b);
    setEngineTally(null);
    expect(events).toContain('draw:routed');
    expect(events).not.toContain('draw:legacy');
}

const EVERY_RULE = {
    checkRotationClosure: true,
    checkLoopMembership: true,
    checkFaceLiveness: true,
    checkRotationRing: true,
    checkRadialRing: true,
    checkComplexCounts: true,
} as const;

const wallUses = (mesh: HalfEdgeMesh) =>
    [...mesh.halfEdges.values()].filter((h) => h.radialNext).length;

describe('the sketch plane (z = 0): a floor under an inner wall', () => {
    const f = RADIAL_FRAMES['axis-aligned'];

    it('a line drawn inside one floor face leaves the wall on its line', () => {
        const { mesh, shared } = boxWithInnerWall(f);
        const before = mesh.faces.size;
        const a = mesh.addVertex(at(f, 0.2, 0.2, 0));
        const b = mesh.addVertex(at(f, 0.6, 0.8, 0));
        drawRouted(mesh, a, b);
        expect(validateMesh(mesh, undefined, EVERY_RULE)).toEqual([]);
        expect(mesh.faces.size).toBe(before);
        for (const h of shared) expect(collectRadialRing(h, mesh.loopWalkBound(), 'test').length).toBe(3);
    });

    it('a line drawn across the wall\'s line splits every use of it at one vertex', () => {
        const { mesh } = boxWithInnerWall(f);
        const stored = wallUses(mesh);
        const a = mesh.addVertex(at(f, 0.5, 0.5, 0));
        const b = mesh.addVertex(at(f, 1.5, 0.5, 0));
        drawRouted(mesh, a, b);
        expect(validateMesh(mesh, undefined, EVERY_RULE)).toEqual([]);
        // The ring edge is now two pieces, each with its three faces.
        expect(wallUses(mesh)).toBe(stored + 3);
    });
});

for (const [frame, f] of Object.entries(RADIAL_FRAMES)) {
    describe(`the drawing path off the sketch plane — ${frame}`, () => {
        it('a line across the top face, over the wall\'s top edge, splits every use of it', () => {
            const { mesh } = boxWithInnerWall(f);
            const stored = wallUses(mesh);
            const a = mesh.addVertex(at(f, 0.5, 0.5, 1));
            const b = mesh.addVertex(at(f, 1.5, 0.5, 1));
            drawRouted(mesh, a, b);
            expect(validateMesh(mesh, undefined, EVERY_RULE)).toEqual([]);
            expect(wallUses(mesh)).toBe(stored + 3);
            expect([...mesh.halfEdges.values()].filter(edgeStoresRadialRing).length).toBeGreaterThan(stored);
        });

        it('a line from edge to edge of the top, over the wall, divides both faces beside it', () => {
            const { mesh } = boxWithInnerWall(f);
            const stored = wallUses(mesh);
            const faces = mesh.faces.size;
            const a = mesh.splitEdge(mesh.findHalfEdge(mesh.findVertexAt(at(f, 0, 0, 1))!, mesh.findVertexAt(at(f, 0, 1, 1))!)!, at(f, 0, 0.5, 1));
            const b = mesh.splitEdge(mesh.findHalfEdge(mesh.findVertexAt(at(f, 2, 0, 1))!, mesh.findVertexAt(at(f, 2, 1, 1))!)!, at(f, 2, 0.5, 1));
            sketchDrawSegment(mesh, a, b);
            expect(validateMesh(mesh, undefined, EVERY_RULE)).toEqual([]);
            expect(wallUses(mesh)).toBe(stored + 3);
            expect(mesh.faces.size).toBe(faces + 2);
        });
    });
}
