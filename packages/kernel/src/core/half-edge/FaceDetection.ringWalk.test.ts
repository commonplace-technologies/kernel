/**
 * ADR-109 phase 4, slice 2 — face detection walks the stored vertex ring.
 *
 * `walkCandidateLoop` steps `h → h.twin.rotationNext` (the classic face
 * traversal of an embedding) instead of `h → h.next`. Where the ring and
 * the threading agree the two are the same step, so every mesh the kernel
 * builds today walks exactly as before. They differ at a detached wire
 * (in the ring, in no `.next` chain): a cycle of detached wires is now
 * found, and a face's loop does not leave its face at a closed corner
 * that carries a line through the solid.
 */
import { describe, it, expect } from 'vitest';
import { HalfEdgeMesh, type HalfEdge, type Vertex } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { candidateLoopSuccessor, walkCandidateLoop } from './FaceDetection';
import { collectVertexRing, isDetachedWire } from './VertexRing';
import { FRAMES, P, box, type Frame } from './PlaneResolve.testutil';

const ALL_RULES = {
    checkRotationClosure: true,
    checkCoplanarFold: true,
    checkLoopMembership: true,
    checkFaceLiveness: true,
    checkRotationRing: true,
} as const;

function corner(m: HalfEdgeMesh, f: Frame, x: number, y: number, z: number): Vertex {
    const p = P(f, x, y, z);
    const v = [...m.vertices.values()].find((u) => u.position.distanceTo(p) < 1e-9 * f.s);
    if (!v) throw new Error(`no corner at (${x}, ${y}, ${z})`);
    return v;
}

/** Every half-edge's walk step agrees with its `.next`. */
function stepsAgreeWithThreading(m: HalfEdgeMesh): string[] {
    const bad: string[] = [];
    for (const h of m.halfEdges.values()) {
        if (isDetachedWire(h)) continue;
        if (candidateLoopSuccessor(h) !== h.next) bad.push(h.id);
    }
    return bad;
}

/**
 * Take a wire out of every `.next` chain, keeping it in both rings: what
 * slice 3 of phase 4 makes every free wire. Each end's threading is
 * written again from its ring with the wire left out.
 */
function detach(m: HalfEdgeMesh, h: HalfEdge): void {
    const t = h.twin!;
    h.next = null; h.prev = null; t.next = null; t.prev = null;
    for (const v of [h.vertex, t.vertex]) {
        const ring = collectVertexRing(v, m.loopWalkBound(), 'test');
        const threaded = ring.filter((e) => !isDetachedWire(e));
        for (let i = 0; i < threaded.length; i++) {
            // ring order: e.twin.next = the next threaded member after e.
            const e = threaded[i];
            const after = threaded[(i + 1) % threaded.length];
            e.twin!.next = after;
            after.prev = e.twin!;
        }
    }
}

describe('ADR-109 phase 4 — face detection walks the stored ring', () => {
    for (const f of FRAMES) {
        describe(f.name, () => {
            it('on a mesh with no detached wire, every walk step is `.next`', () => {
                // A box, and a box with a chord on its top: faces only.
                // (A slit is a detached wire since ADR-109 phase 4.)
                const b = box(f);
                const b2 = box(f);
                b2.makeFaceEdge(corner(b2, f, -1, -1, 1), corner(b2, f, 1, 1, 1));
                for (const m of [b, b2]) {
                    expect([...m.halfEdges.values()].some(isDetachedWire)).toBe(false);
                    expect(stepsAgreeWithThreading(m)).toEqual([]);
                }
            });

            it('a free polyline, and a stem off a sheet\'s corner, are detached; the walk steps into them', () => {
                const w = new HalfEdgeMesh();
                const a0 = w.addVertex(P(f, 0, 0, 0));
                const { vertex: a1, edge: e0 } = w.makeEdgeVertex(a0, P(f, 1, 0, 0));
                const { edge: e1 } = w.makeEdgeVertex(a1, P(f, 1, 1, 0));
                expect(isDetachedWire(e0) && isDetachedWire(e1)).toBe(true);
                // The walk runs out along the polyline and back: an
                // out-and-back of four half-edges, and no face.
                expect(walkCandidateLoop(w, e0)!.length).toBe(4);
                expect(w.faces.size).toBe(0);

                const s = new HalfEdgeMesh();
                const q = [P(f, 0, 0, 0), P(f, 2, 0, 0), P(f, 2, 1, 0), P(f, 0, 1, 0)].map((p) => s.addVertex(p));
                for (let i = 0; i < 4; i++) s.makeFaceEdge(q[i], q[(i + 1) % 4]);
                const stemTip = s.addVertex(P(f, 3, 0.5, 0));
                const stem = s.makeFaceEdge(q[1], stemTip);
                expect(s.faces.size).toBe(1);
                expect(isDetachedWire(stem)).toBe(true);
                // The open boundary's loop skips the stem; the walk along it
                // goes out along the stem and back.
                const face = [...s.faces.values()][0];
                const boundary = face.outerLoop!.twin!;
                expect(walkCandidateLoop(s, boundary)!.length).toBe(6);
                let threadedBoundary = 0;
                let h: HalfEdge | null = boundary;
                do { threadedBoundary++; h = h!.next; } while (h && h !== boundary && threadedBoundary < 20);
                expect(threadedBoundary).toBe(4);
                expect(validateMesh(s, undefined, ALL_RULES)).toEqual([]);
            });

            it('a face loop at a corner carrying a line through the solid stays on its face', () => {
                const m = box(f);
                const a = corner(m, f, -1, -1, 0);
                const g = corner(m, f, 1, 1, 1);
                const d = m.makeFaceEdge(a, g);
                expect(isDetachedWire(d)).toBe(true);
                // The ring at each end holds the wire between two faces'
                // edges; every face-bound walk still steps to `.next`.
                expect(stepsAgreeWithThreading(m)).toEqual([]);
                for (const face of m.faces.values()) {
                    const loop = walkCandidateLoop(m, face.outerLoop!);
                    expect(loop).not.toBeNull();
                    expect(loop!.every((e) => e.face === face)).toBe(true);
                    expect(loop!.length).toBe(4);
                }
                // At least one step arrives at a corner whose ring turns into
                // the wire straight after the arrival's twin.
                let turnsIntoWire = 0;
                for (const h of m.halfEdges.values()) {
                    if (h.face && h.twin?.rotationNext && isDetachedWire(h.twin.rotationNext)) turnsIntoWire++;
                }
                expect(turnsIntoWire).toBe(2);
            });

            it('a cycle of detached wires is found, and its face threaded', () => {
                // A free polyline A → B → C taken out of the threading (as
                // slice 3 makes every free wire), then closed by C → A.
                const m = new HalfEdgeMesh();
                const A = m.addVertex(P(f, 0, 0, 0));
                const { vertex: B, edge: ab } = m.makeEdgeVertex(A, P(f, 2, 0, 0));
                const { vertex: C, edge: bc } = m.makeEdgeVertex(B, P(f, 1, 1.5, 0));
                detach(m, ab);
                detach(m, bc);
                expect(isDetachedWire(ab) && isDetachedWire(bc)).toBe(true);
                expect(m.faces.size).toBe(0);

                const ca = m.makeFaceEdge(C, A);
                expect([m.vertices.size, m.halfEdges.size / 2, m.faces.size]).toEqual([3, 3, 1]);
                const face = [...m.faces.values()][0];
                const loop = walkCandidateLoop(m, face.outerLoop!)!;
                expect(loop.length).toBe(3);
                expect(new Set(loop.map((e) => e.vertex))).toEqual(new Set([A, B, C]));
                // Both sides are threaded now: the face loop and the boundary.
                for (const e of [ab, bc, ca]) {
                    expect(isDetachedWire(e)).toBe(false);
                    expect(e.next).not.toBeNull();
                    expect(e.twin!.next).not.toBeNull();
                }
                expect(stepsAgreeWithThreading(m)).toEqual([]);
                expect(validateMesh(m, undefined, ALL_RULES)).toEqual([]);
            });

            it('a detached cycle with a detached spur: the face is the cycle, the spur stays detached', () => {
                const m = new HalfEdgeMesh();
                const A = m.addVertex(P(f, 0, 0, 0));
                const { vertex: B, edge: ab } = m.makeEdgeVertex(A, P(f, 2, 0, 0));
                const { vertex: C, edge: bc } = m.makeEdgeVertex(B, P(f, 1, 1.5, 0));
                const { edge: spur } = m.makeEdgeVertex(B, P(f, 3, -1, 0));
                for (const e of [ab, bc, spur]) detach(m, e);
                m.makeFaceEdge(C, A);
                expect([m.vertices.size, m.halfEdges.size / 2, m.faces.size]).toEqual([4, 4, 1]);
                expect(isDetachedWire(spur)).toBe(true);
                expect(collectVertexRing(B, m.loopWalkBound(), 'test')).toContain(spur);
                const face = [...m.faces.values()][0];
                expect(walkCandidateLoop(m, face.outerLoop!)!.length).toBe(3);
                expect(validateMesh(m, undefined, ALL_RULES)).toEqual([]);
            });
        });
    }
});
