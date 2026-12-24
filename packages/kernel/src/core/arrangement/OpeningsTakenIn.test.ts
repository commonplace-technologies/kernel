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

        // The faces of the mesh by their corners, each loop from its first
        // corner on, for comparing meshes built from the same box.
        const facesOf = (mesh: HalfEdgeMesh) => {
            const index = new Map([...mesh.vertices.values()].map((v, i) => [v, i]));
            return [...mesh.faces.values()].map((f) => [mesh.getFaceVertices(f, 'outer'), ...f.innerLoops.map((_, k) => mesh.getFaceVertices(f, k))].map((loop) => {
                const ids = loop.map((v) => index.get(v)!);
                const k = ids.indexOf(Math.min(...ids));
                return [...ids.slice(k), ...ids.slice(0, k)].join(' ');
            }).sort().join(' / ')).sort();
        };
        const linesBeside = [
            [[1.2, 0.3], [1.8, 0.7]],
            [[0, 0], [1.2, 0.3]],
            [[0, 3], [1.2, 0.7]],
            [[3, 3], [1.8, 0.7]],
        ] as const;
        const drawn = (order: readonly number[]) => {
            const mesh = new HalfEdgeMesh();
            const { cap, inner } = buildWindowedBox(mesh, frame);
            expect(subRegionOffset(mesh, cap, inner, -1.5 * frame.scale).path).toBe('through-cut');
            const ends = (k: number) => linesBeside[k].map(([x, y]) => at(mesh, x, y, 1));
            for (const k of order) {
                const events = routed(mesh, ends(k)[0], ends(k)[1]);
                expect(events, `line ${k} of ${order.join()}`).toContain('draw:routed');
                expect(events, `line ${k} of ${order.join()}`).not.toContain('draw:plain');
                expect(validateMesh(mesh, '+1', RULES)).toEqual([]);
            }
            return { mesh, line: (k: number) => mesh.findHalfEdge(ends(k)[0], ends(k)[1])! };
        };

        it(`across the mouth and two lines from it to the outline: the same faces in every order (${frame.name})`, () => {
            const first = drawn([1, 2, 0]);
            const faces = facesOf(first.mesh);
            // The two joins divide the face, and the opening between the two
            // parts fills on both sides of the line across it.
            expect(faces).toHaveLength(13);
            for (const order of [[0, 1, 2], [0, 2, 1], [1, 0, 2], [2, 0, 1], [2, 1, 0]]) {
                expect(facesOf(drawn(order).mesh), order.join()).toEqual(faces);
            }
        });

        it(`across the mouth, then a line from each end of it to the outline: the face divides and the opening fills (${frame.name})`, () => {
            for (const order of [[0, 1, 3], [0, 3, 1], [1, 0, 3], [3, 0, 1]]) {
                const { mesh, line } = drawn(order);
                expect(mesh.faces.size, order.join()).toBe(13);
                for (const k of [0, 1, 3]) expect(line(k).face, order.join()).not.toBe(line(k).twin!.face);
            }
        });

        it(`any of those lines erased merges the faces beside it and leaves the rest (${frame.name})`, () => {
            for (const gone of [0, 1, 2]) {
                const { mesh, line } = drawn([0, 1, 2]);
                const events: string[] = [];
                setEngineTally((e) => events.push(e));
                eraseEdges(mesh, new Set([line(gone).id]));
                setEngineTally(null);
                expect(events, `line ${gone}`).toContain('erase:routed');
                expect(validateMesh(mesh, '+1', RULES)).toEqual([]);
                // One face fewer: the two parts of the opening are one, or
                // the two parts of the face round it.
                expect(mesh.faces.size, `line ${gone}`).toBe(12);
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
