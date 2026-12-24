/**
 * ADR-080 P8 (plan 080, family 3): a line across an opening takes the
 * arrangement route. The face beside the opening takes it in: the line
 * has that face on both sides, in different loops, as ADR-108 K9 row 2
 * rules (`BridgeAcrossHole.test.ts` and `HoleBridge.outline.test.ts`
 * check the answer on both routes; here, that no legacy draw is left),
 * also for a line drawn on from one already across an opening.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { HalfEdgeMesh, type Vertex } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { loadKernel } from '../kernelLoad';
import { subRegionOffset } from '../half-edge/SubRegionExtrude';
import { FRAMES, L_FOOTPRINT, U_FOOTPRINT, buildPrism } from '../half-edge/ConcavePrismFixtures.testutil';
import { buildWindowedBox, inFrame } from '../half-edge/InscribedThroughCut.testutil';
import { isDetachedWire } from '../half-edge/VertexRing';
import { loadRailSweep } from '../scene/railSweepLoader';
import { sketchDrawSegment } from './ArrangementFaceSync';
import { setEngineTally } from './EngineTally';
import { eraseEdges } from '../controller/EraseController';
import { resolveDrawVertex } from '../controller/DrawCommit';

beforeAll(async () => {
    await loadKernel(); await loadRailSweep();
}, 30000);
afterEach(() => setEngineTally(null));

const RULES = { expectClosed: true, checkCoplanarFold: true, checkLoopMembership: true, checkFaceLiveness: true, checkRotationRing: true };

function routed(mesh: HalfEdgeMesh, a: Vertex, b: Vertex): string[] {
    const events: string[] = [];
    setEngineTally((e) => events.push(e));
    sketchDrawSegment(mesh, a, b);
    setEngineTally(null);
    return events;
}

describe('a line across an opening takes the arrangement route', () => {
    for (const frame of FRAMES) {
        const at = (mesh: HalfEdgeMesh, x: number, y: number, z: number) => mesh.findVertexAt(inFrame(frame, x, y, z), 1e-6 * frame.scale)!;

        it(`across a tunnel's mouth, corner to corner (${frame.name})`, () => {
            const mesh = new HalfEdgeMesh();
            const { cap, inner } = buildWindowedBox(mesh, frame);
            expect(subRegionOffset(mesh, cap, inner, -1.5 * frame.scale).path).toBe('through-cut');
            const [a, b] = [at(mesh, 1.2, 0.3, 1), at(mesh, 1.8, 0.7, 1)];
            const events = routed(mesh, a, b);
            expect(events).toContain('draw:routed');
            expect(events).not.toContain('draw:plain');
            const line = mesh.findHalfEdge(a, b)!;
            expect(line.face).toBe(line.twin!.face);
            expect(line.face!.innerLoops).toHaveLength(2);
            expect(validateMesh(mesh, '+1', RULES)).toEqual([]);
        });

        it.each([
            ['corner to corner', [1.2, 0.3], [1.8, 0.7]],
            ['between points of two rim edges', [1.4, 0.3], [1.6, 0.7]],
        ] as const)(`erased across a tunnel's mouth, %s, gives the mouth back (${frame.name})`, (_case, p, q) => {
            const mesh = new HalfEdgeMesh();
            const { cap, inner } = buildWindowedBox(mesh, frame);
            expect(subRegionOffset(mesh, cap, inner, -1.5 * frame.scale).path).toBe('through-cut');
            const count = () => [mesh.vertices.size, mesh.halfEdges.size / 2, mesh.faces.size];
            const before = count();
            const [a, b] = [p, q].map(([x, y]) => resolveDrawVertex(mesh, inFrame(frame, x, y, 1)));
            sketchDrawSegment(mesh, a, b);
            const events: string[] = [];
            setEngineTally((e) => events.push(e));
            eraseEdges(mesh, new Set([mesh.findHalfEdge(a, b)!.id]));
            setEngineTally(null);
            expect(events).toContain('erase:routed');
            expect(count()).toEqual(before);
            expect(validateMesh(mesh, '+1', RULES)).toEqual([]);
        });

        it(`across the mouth after a line joins its corner to the face's outline (${frame.name})`, () => {
            const mesh = new HalfEdgeMesh();
            const { cap, inner } = buildWindowedBox(mesh, frame);
            expect(subRegionOffset(mesh, cap, inner, -1.5 * frame.scale).path).toBe('through-cut');
            const a = at(mesh, 1.2, 0.3, 1);
            sketchDrawSegment(mesh, at(mesh, 0, 0, 1), a);
            const events = routed(mesh, a, at(mesh, 1.8, 0.7, 1));
            expect(events).toContain('draw:routed');
            expect(events).not.toContain('draw:plain');
            expect(validateMesh(mesh, '+1', RULES)).toEqual([]);
        });

        it(`from an end of a line across the mouth, to a loose line in the opening (${frame.name})`, () => {
            const mesh = new HalfEdgeMesh();
            const { cap, inner } = buildWindowedBox(mesh, frame);
            expect(subRegionOffset(mesh, cap, inner, -1.5 * frame.scale).path).toBe('through-cut');
            const a = at(mesh, 1.2, 0.3, 1);
            sketchDrawSegment(mesh, a, at(mesh, 1.8, 0.7, 1));
            const tip = mesh.addVertex(inFrame(frame, 1.4, 0.65, 1));
            sketchDrawSegment(mesh, mesh.addVertex(inFrame(frame, 1.3, 0.6, 1)), tip);
            const events = routed(mesh, a, tip);
            expect(events).toContain('draw:routed');
            expect(events).not.toContain('draw:plain');
            expect(isDetachedWire(mesh.findHalfEdge(a, tip)!)).toBe(true);
            expect(validateMesh(mesh, '+1', RULES)).toEqual([]);
        });

        it(`from an end of a line across the mouth, onto the face beside it (${frame.name})`, () => {
            const mesh = new HalfEdgeMesh();
            const { cap, inner } = buildWindowedBox(mesh, frame);
            expect(subRegionOffset(mesh, cap, inner, -1.5 * frame.scale).path).toBe('through-cut');
            const a = at(mesh, 1.2, 0.3, 1);
            sketchDrawSegment(mesh, a, at(mesh, 1.8, 0.7, 1));
            const tip = mesh.addVertex(inFrame(frame, 0.8, 0.1, 1));
            const events = routed(mesh, a, tip);
            expect(events).toContain('draw:routed');
            expect(events).not.toContain('draw:plain');
            expect(isDetachedWire(mesh.findHalfEdge(a, tip)!)).toBe(true);
            expect(validateMesh(mesh, '+1', RULES)).toEqual([]);
        });

        it(`from an end of a line across the mouth, into the opening (${frame.name})`, () => {
            const mesh = new HalfEdgeMesh();
            const { cap, inner } = buildWindowedBox(mesh, frame);
            expect(subRegionOffset(mesh, cap, inner, -1.5 * frame.scale).path).toBe('through-cut');
            const a = at(mesh, 1.2, 0.3, 1);
            sketchDrawSegment(mesh, a, at(mesh, 1.8, 0.7, 1));
            const tip = mesh.addVertex(inFrame(frame, 1.5, 0.6, 1));
            const events = routed(mesh, a, tip);
            expect(events).toContain('draw:routed');
            expect(events).not.toContain('draw:plain');
            expect(isDetachedWire(mesh.findHalfEdge(a, tip)!)).toBe(true);
            expect(validateMesh(mesh, '+1', RULES)).toEqual([]);
        });

        it(`from the face's outline to an end of a line across the mouth: a wire in the face (${frame.name})`, () => {
            for (const [x, y] of [[1.2, 0.3], [1.8, 0.3]] as const) {
                const mesh = new HalfEdgeMesh();
                const { cap, inner } = buildWindowedBox(mesh, frame);
                expect(subRegionOffset(mesh, cap, inner, -1.5 * frame.scale).path).toBe('through-cut');
                sketchDrawSegment(mesh, at(mesh, 1.2, 0.3, 1), at(mesh, 1.8, 0.7, 1));
                const faces = mesh.faces.size;
                const [a, b] = [at(mesh, 0, 0, 1), at(mesh, x, y, 1)];
                const events = routed(mesh, a, b);
                expect(events).toContain('draw:routed');
                expect(events).not.toContain('draw:plain');
                expect(mesh.faces.size).toBe(faces);
                expect(isDetachedWire(mesh.findHalfEdge(a, b)!)).toBe(true);
                expect(validateMesh(mesh, '+1', RULES)).toEqual([]);
            }
        });

        it(`from both ends of a line across an L's notch, into the notch (${frame.name})`, () => {
            const mesh = buildPrism(L_FOOTPRINT, frame);
            const [a, b] = [at(mesh, 3, 1, 1), at(mesh, 1, 3, 1)];
            sketchDrawSegment(mesh, a, b);
            for (const [from, x, y] of [[b, 1.5, 2], [a, 2, 1.5]] as const) {
                const tip = mesh.addVertex(inFrame(frame, x, y, 1));
                const events = routed(mesh, from, tip);
                expect(events).toContain('draw:routed');
                expect(events).not.toContain('draw:plain');
                expect(isDetachedWire(mesh.findHalfEdge(from, tip)!)).toBe(true);
            }
            expect(validateMesh(mesh, '+1', RULES)).toEqual([]);
        });

        for (const [name, footprint, from, to] of [
            ['across an L\'s notch', L_FOOTPRINT, [3, 1], [1, 3]],
            ['across a U\'s slot', U_FOOTPRINT, [2, 3], [1, 3]],
        ] as const) {
            it(`${name}, on the top and the bottom (${frame.name})`, () => {
                for (const z of [1, 0]) {
                    const mesh = buildPrism(footprint, frame);
                    const [a, b] = [at(mesh, from[0], from[1], z), at(mesh, to[0], to[1], z)];
                    const events = routed(mesh, a, b);
                    expect(events, `z = ${z}`).toContain('draw:routed');
                    expect(events, `z = ${z}`).not.toContain('draw:plain');
                    const line = mesh.findHalfEdge(a, b)!;
                    expect(line.face, `z = ${z}`).toBe(line.twin!.face);
                    expect(line.face!.innerLoops, `z = ${z}`).toHaveLength(1);
                    expect(validateMesh(mesh, '+1', RULES), `z = ${z}`).toEqual([]);
                }
            });
        }
    }
});
