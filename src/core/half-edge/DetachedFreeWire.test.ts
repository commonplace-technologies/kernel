/**
 * ADR-109 phase 4, slice 3 — a free wire is detached.
 *
 * A wire with no face on either side (a free polyline, a stem in the gap
 * of an open fan) is in both vertex rings and in no `.next` chain. Face
 * detection walks the rings (slice 2), so the faces a free wire closes
 * are the ones it closed when it was threaded. A wire that lies in a
 * face's sector is still a slit of that face (threaded, labeled), until
 * the slice that retires ADR-058 Path Y.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type HalfEdge, type Vertex } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { faceOfWire } from './FaceRegion.testutil';
import { collectVertexRing, isDetachedWire } from './VertexRing';
import { FRAMES, P, box, toLocal, type Frame } from './PlaneResolve.testutil';
import { MeshHistory } from '../commands/MeshHistory';
import { SnapshotCommand } from '../commands/MeshCommands';
import { eraseEdges } from '../controller/EraseController';
import { arcFromThreePoints } from '../math/ArcMath';
import { threadEveryWire } from './VertexRing.testutil';
import { imprintWirePierces } from './Imprint';

const ALL_RULES = {
    checkRotationClosure: true,
    checkCoplanarFold: true,
    checkLoopMembership: true,
    checkFaceLiveness: true,
    checkRotationRing: true,
} as const;

const counts = (m: HalfEdgeMesh) => [m.vertices.size, m.halfEdges.size / 2, m.faces.size];
const detachedEdges = (m: HalfEdgeMesh) => [...m.halfEdges.values()].filter(isDetachedWire).length / 2;
const inRing = (m: HalfEdgeMesh, h: HalfEdge) =>
    collectVertexRing(h.twin!.vertex, m.loopWalkBound(), 'test').includes(h)
    && collectVertexRing(h.vertex, m.loopWalkBound(), 'test').includes(h.twin!);

/** The `.next` cycle through `root`, as half-edges. */
function threadedLoop(root: HalfEdge): HalfEdge[] {
    const out: HalfEdge[] = [];
    let h: HalfEdge | null = root;
    do { out.push(h!); h = h!.next; } while (h && h !== root && out.length < 1000);
    return out;
}

function polyline(m: HalfEdgeMesh, f: Frame, pts: [number, number, number][]): { vs: Vertex[]; edges: HalfEdge[] } {
    const vs = [m.addVertex(P(f, ...pts[0]))];
    const edges: HalfEdge[] = [];
    for (let i = 1; i < pts.length; i++) {
        const { vertex, edge } = m.makeEdgeVertex(vs[i - 1], P(f, ...pts[i]));
        vs.push(vertex);
        edges.push(edge);
    }
    return { vs, edges };
}

describe('ADR-109 phase 4 — a free wire is detached', () => {
    for (const f of FRAMES) {
        describe(f.name, () => {
            it('a free polyline is detached edge by edge, and closing it mints the same face', () => {
                const m = new HalfEdgeMesh();
                const { vs, edges } = polyline(m, f, [[0, 0, 0], [3, 0, 0], [3, 2, 0], [0, 2, 0]]);
                for (const e of edges) {
                    expect(isDetachedWire(e)).toBe(true);
                    expect(inRing(m, e)).toBe(true);
                    expect(e.next).toBeNull();
                }
                expect(counts(m)).toEqual([4, 3, 0]);
                expect(validateMesh(m, undefined, ALL_RULES)).toEqual([]);

                const close = m.makeFaceEdge(vs[3], vs[0]);
                expect(counts(m)).toEqual([4, 4, 1]);
                expect(detachedEdges(m)).toBe(0);
                const face = [...m.faces.values()][0];
                expect(threadedLoop(face.outerLoop!).length).toBe(4);
                expect(threadedLoop(face.outerLoop!.twin!).length).toBe(4);
                expect(close.face === face || close.twin!.face === face).toBe(true);
                expect(validateMesh(m, undefined, ALL_RULES)).toEqual([]);
            });

            it('a stem in the gap at a sheet corner is detached; the open boundary skips it', () => {
                const m = new HalfEdgeMesh();
                const q = [[0, 0], [2, 0], [2, 1], [0, 1]].map(([x, y]) => m.addVertex(P(f, x, y, 0)));
                for (let i = 0; i < 4; i++) m.makeFaceEdge(q[i], q[(i + 1) % 4]);
                const face = [...m.faces.values()][0];
                const boundary = face.outerLoop!.twin!;
                const before = threadedLoop(boundary).map((h) => h.id);
                const stem = m.makeFaceEdge(q[1], m.addVertex(P(f, 3, -1, 0)));
                expect(isDetachedWire(stem)).toBe(true);
                expect(inRing(m, stem)).toBe(true);
                expect(threadedLoop(boundary).map((h) => h.id)).toEqual(before);
                expect(threadedLoop(face.outerLoop!).length).toBe(4);
                expect(counts(m)).toEqual([5, 5, 1]);
                expect(validateMesh(m, undefined, ALL_RULES)).toEqual([]);
            });

            it('a free chain joined to a face from inside it lies in that face, detached', () => {
                // A chain floating on a box top, then joined to the top's
                // corner: the whole chain lies in the top (read off the
                // rings), detached — ADR-109 phase 4 detaches slits too.
                const m = box(f);
                const top = [...m.faces.values()].find((x) =>
                    m.getFaceVertices(x).every((v) => Math.abs(toLocal(f, v.position).z - 1) < 1e-9))!;
                const { vs, edges } = polyline(m, f, [[0.5, 0.5, 1], [0, 0.5, 1], [0, 0, 1]]);
                expect(edges.every(isDetachedWire)).toBe(true);
                const corner = m.findVertexAt(P(f, 1, 1, 1), 1e-6 * f.s)!;
                m.makeFaceEdge(corner, vs[0]);
                expect(detachedEdges(m)).toBe(3);
                for (const e of edges) expect(faceOfWire(m, e)).toBe(top);
                expect(threadedLoop(top.outerLoop!).length).toBe(4);
                expect(counts(m)).toEqual([11, 15, 6]);
                expect(validateMesh(m, '+1', { ...ALL_RULES, expectClosed: true })).toEqual([]);
            });

            it('two crossing free arcs make the lens, and the four stubs stay detached', () => {
                const m = new HalfEdgeMesh();
                const at = (x: number, y: number) => P(f, x, y, 0);
                const loc = (x: number, y: number) => new Vector3(x, y, 0);
                const arc = (p0: Vector3, p1: Vector3, p2: Vector3) => arcFromThreePoints(
                    p0.clone().applyMatrix4(f.m), p1.clone().applyMatrix4(f.m), p2.clone().applyMatrix4(f.m),
                );
                const a0 = m.addVertex(at(-1, 0));
                const a1 = m.addVertex(at(1, 0));
                m.makeArcEdgeWithCrossings(a0, a1, arc(loc(-1, 0), loc(0, 1), loc(1, 0)), true);
                const b0 = m.addVertex(at(-1, 1.5));
                const b1 = m.addVertex(at(1, 1.5));
                m.makeArcEdgeWithCrossings(b0, b1, arc(loc(-1, 1.5), loc(0, 0.5), loc(1, 1.5)), true);
                expect(counts(m)).toEqual([6, 6, 1]);
                expect(detachedEdges(m)).toBe(4);
                const lens = [...m.faces.values()][0];
                expect(threadedLoop(lens.outerLoop!).length).toBe(2);
                expect(validateMesh(m, undefined, ALL_RULES)).toEqual([]);
            });

            it('erasing a free wire leaves the others detached and every ring closed', () => {
                const m = new HalfEdgeMesh();
                const hub = m.addVertex(P(f, 0, 0, 0));
                const spokes = [[1, 0], [0, 1], [-1, 0], [0, -1]].map(([x, y]) => m.makeEdgeVertex(hub, P(f, x, y, 0)).edge);
                expect(spokes.every(isDetachedWire)).toBe(true);
                eraseEdges(m, new Set([spokes[1].id]));
                expect(counts(m)).toEqual([4, 3, 0]);
                expect(detachedEdges(m)).toBe(3);
                expect(collectVertexRing(hub, m.loopWalkBound(), 'test').length).toBe(3);
                expect(validateMesh(m, undefined, ALL_RULES)).toEqual([]);
            });

            it('deleting a sheet\'s face leaves its outline as detached wires', () => {
                const m = new HalfEdgeMesh();
                const q = [[0, 0], [2, 0], [2, 1], [0, 1]].map(([x, y]) => m.addVertex(P(f, x, y, 0)));
                for (let i = 0; i < 4; i++) m.makeFaceEdge(q[i], q[(i + 1) % 4]);
                const face = [...m.faces.values()][0];
                m.deleteEntities(new Set([face.id]));
                expect(counts(m)).toEqual([4, 4, 0]);
                expect(detachedEdges(m)).toBe(4);
                expect(validateMesh(m, undefined, ALL_RULES)).toEqual([]);
            });

            it('erasing an outer edge of a divided sheet leaves the dead face\'s other edges as detached wires', () => {
                const m = new HalfEdgeMesh();
                const q = [[0, 0], [1, 0], [2, 0], [2, 1], [1, 1], [0, 1]].map(([x, y]) => m.addVertex(P(f, x, y, 0)));
                for (let i = 0; i < 6; i++) m.makeFaceEdge(q[i], q[(i + 1) % 6]);
                m.makeFaceEdge(q[1], q[4]);
                expect(counts(m)).toEqual([6, 7, 2]);
                eraseEdges(m, new Set([m.findHalfEdge(q[5], q[0])!.id]));
                expect(counts(m)).toEqual([6, 6, 1]);
                expect(isDetachedWire(m.findHalfEdge(q[0], q[1])!)).toBe(true);
                expect(isDetachedWire(m.findHalfEdge(q[4], q[5])!)).toBe(true);
                expect(detachedEdges(m)).toBe(2);
                expect(validateMesh(m, undefined, ALL_RULES)).toEqual([]);
            });

            it('a copy of a face\'s edges without the face is detached wires', () => {
                const m = new HalfEdgeMesh();
                const q = [[0, 0], [2, 0], [2, 1], [0, 1]].map(([x, y]) => m.addVertex(P(f, x, y, 0)));
                for (let i = 0; i < 4; i++) m.makeFaceEdge(q[i], q[(i + 1) % 4]);
                // Three of the four corners: the two edges between them are
                // copied, the face is not.
                const map = m.duplicateEntitiesMapped(new Set([q[0].id, q[1].id, q[2].id]));
                const copies = [...map.halfEdges.values()].map((id) => m.halfEdges.get(id)!);
                expect(copies.length).toBe(4);
                expect(copies.every(isDetachedWire)).toBe(true);
                expect(counts(m)).toEqual([7, 6, 1]);
                expect(validateMesh(m, undefined, ALL_RULES)).toEqual([]);
            });

            it('a document saved before free wires were detached loads with them detached', () => {
                // A sheet with a stem in its corner's gap and a free
                // polyline beside it, threaded as a pre-ADR-109 document
                // has them, saved without ring keys.
                const m = new HalfEdgeMesh();
                const q = [[0, 0], [2, 0], [2, 1], [0, 1]].map(([x, y]) => m.addVertex(P(f, x, y, 0)));
                for (let i = 0; i < 4; i++) m.makeFaceEdge(q[i], q[(i + 1) % 4]);
                m.makeFaceEdge(q[1], m.addVertex(P(f, 3, -1, 0)));
                polyline(m, f, [[4, 0, 0], [5, 0, 0], [5, 1, 0]]);
                threadEveryWire(m);
                expect(detachedEdges(m)).toBe(0);
                const old = m.toJSON() as { halfEdges: Record<string, unknown>[] };
                for (const r of old.halfEdges) delete r.rotationNext;
                expect(JSON.stringify(old)).not.toContain('rotationNext');

                const loaded = new HalfEdgeMesh();
                loaded.fromJSON(JSON.parse(JSON.stringify(old)));
                expect(counts(loaded)).toEqual([8, 7, 1]);
                expect(detachedEdges(loaded)).toBe(3);
                const face = [...loaded.faces.values()][0];
                expect(threadedLoop(face.outerLoop!).length).toBe(4);
                expect(threadedLoop(face.outerLoop!.twin!).length).toBe(4);
                expect(validateMesh(loaded, undefined, ALL_RULES)).toEqual([]);
                // Saved again, it carries the ring keys and loads back the same.
                const text = JSON.stringify(loaded.toJSON());
                expect(text).toContain('rotationNext');
                const again = new HalfEdgeMesh();
                again.fromJSON(JSON.parse(text));
                expect(JSON.stringify(again.toJSON())).toBe(text);
            });

            it('saves its ring, loads back detached, and undo / redo are exact', () => {
                const m = new HalfEdgeMesh();
                const cm = new MeshHistory();
                const cmd = new SnapshotCommand(m, () => {
                    polyline(m, f, [[0, 0, 0], [1, 0, 0], [1, 1, 0]]);
                });
                const empty = JSON.stringify(m.toJSON());
                cm.execute(cmd);
                const drawn = JSON.stringify(m.toJSON());
                const json = m.toJSON() as { halfEdges: { rotationNext?: string | null }[] };
                expect(json.halfEdges.filter((h) => 'rotationNext' in h).length).toBeGreaterThan(0);
                const copy = new HalfEdgeMesh();
                copy.fromJSON(JSON.parse(drawn));
                expect(detachedEdges(copy)).toBe(2);
                expect(JSON.stringify(copy.toJSON())).toBe(drawn);
                expect(validateMesh(copy, undefined, ALL_RULES)).toEqual([]);
                cm.undo();
                expect(JSON.stringify(m.toJSON())).toBe(empty);
                cm.redo();
                expect(JSON.stringify(m.toJSON())).toBe(drawn);
                expect(detachedEdges(m)).toBe(2);
            });

            it('a detached wire through two sheets is split at both pierces; every piece stays detached', () => {
                // Merged with the imprint on commit: the imprint finds the
                // piece holding its second pierce by walking the wire, which
                // is in no `.next` chain once detached; it walks the ring.
                const m = new HalfEdgeMesh();
                const sheets = [0, 1].map((z) => {
                    const { vs } = polyline(m, f, [[-2, -2, z], [2, -2, z], [2, 2, z], [-2, 2, z]]);
                    m.makeFaceEdge(vs[3], vs[0]);
                    return [...m.faces.values()].find((x) =>
                        m.getFaceVertices(x).every((v) => Math.abs(toLocal(f, v.position).z - z) < 1e-9))!;
                });
                expect(new Set(sheets).size).toBe(2);
                const a = m.addVertex(P(f, 0.3, 0.2, -1));
                const b = m.addVertex(P(f, -0.4, 0.5, 2));
                const wire = m.makeFaceEdge(a, b);
                expect(isDetachedWire(wire)).toBe(true);
                expect(counts(m)).toEqual([10, 9, 2]);

                const made = imprintWirePierces(m, wire, sheets);
                expect(made).toHaveLength(2);
                expect(counts(m)).toEqual([12, 11, 2]);
                const heights = made.map((v) => toLocal(f, v.position).z).sort((x, y) => x - y);
                expect(Math.abs(heights[0])).toBeLessThan(1e-9);
                expect(Math.abs(heights[1] - 1)).toBeLessThan(1e-9);
                expect(detachedEdges(m)).toBe(3);
                for (const h of m.halfEdges.values()) {
                    if (h.face === null && h.twin!.face === null) expect(inRing(m, h)).toBe(true);
                }
                expect(validateMesh(m, undefined, ALL_RULES)).toEqual([]);
            });
        });
    }
});
