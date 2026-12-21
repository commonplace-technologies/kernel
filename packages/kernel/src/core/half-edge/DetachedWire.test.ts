/**
 * ADR-109 phase 4 (D4; ADR-108 K9 row 1) — a line through a solid between
 * two of its corners is a wire: in both vertex rings and in no face loop.
 *
 * Before ADR-109 the kernel derived the ring around a vertex from the face
 * loops, so a wire at a closed corner (every sector a face) had to be
 * threaded into some face's loop, which joined two faces' loops into one
 * cycle; the sanitizer refused the input (`manifold-vertex-fan`). With the
 * ring stored, the wire sits in the ring between two faces' edges and the
 * faces are untouched.
 */
import { describe, it, expect } from 'vitest';
import { HalfEdgeMesh, type HalfEdge, type Vertex } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { NonManifoldRejection } from './NonManifoldSanitizer';
import { collectVertexRing, isDetachedWire } from './VertexRing';
import { FRAMES, P, box, type Frame } from './PlaneResolve.testutil';
import { MeshHistory } from '../commands/MeshHistory';
import { SnapshotCommand } from '../commands/MeshCommands';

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

/** Every face's loops as id sequences, from its own roots. */
function faceLoops(m: HalfEdgeMesh): string {
    const out: string[] = [];
    for (const [id, face] of m.faces) {
        const loops = [face.outerLoop, ...face.innerLoops].map((root) => {
            const ids: string[] = [];
            let h: HalfEdge | null = root;
            do {
                ids.push(`${h!.id}>${h!.next?.id}<${h!.prev?.id}:${h!.face?.id}`);
                h = h!.next;
            } while (h && h !== root && ids.length < 1000);
            return ids.join(',');
        });
        out.push(`${id}[${loops.join('|')}]`);
    }
    return out.join('\n');
}

describe('ADR-109 phase 4 — the corner-to-corner line through a box is a detached wire', () => {
    for (const f of FRAMES) {
        describe(f.name, () => {
            it('is in both rings, in no face loop, and the faces are untouched', () => {
                const m = box(f);
                const before = faceLoops(m);
                const a = corner(m, f, -1, -1, 0);
                const b = corner(m, f, 1, 1, 1);
                const h = m.makeFaceEdge(a, b);

                expect(h.face).toBeNull();
                expect(h.twin!.face).toBeNull();
                expect(isDetachedWire(h)).toBe(true);
                expect(h.next).toBeNull();
                expect(h.twin!.next).toBeNull();
                expect(collectVertexRing(a, m.loopWalkBound(), 'test')).toContain(h);
                expect(collectVertexRing(b, m.loopWalkBound(), 'test')).toContain(h.twin);
                expect(m.findHalfEdge(a, b)).toBe(h);
                expect(m.findHalfEdge(b, a)).toBe(h.twin);
                expect([m.vertices.size, m.halfEdges.size / 2, m.faces.size]).toEqual([8, 13, 6]);
                expect(faceLoops(m)).toBe(before);
                expect(validateMesh(m, '+1', ALL_RULES)).toEqual([]);
                // The same edge asked for again is the one there.
                expect(m.makeFaceEdge(a, b)).toBe(h);
            });

            it('both diagonals can be drawn; each is its own wire', () => {
                const m = box(f);
                const before = faceLoops(m);
                const h1 = m.makeFaceEdge(corner(m, f, -1, -1, 0), corner(m, f, 1, 1, 1));
                const h2 = m.makeFaceEdge(corner(m, f, 1, -1, 0), corner(m, f, -1, 1, 1));
                expect(isDetachedWire(h1) && isDetachedWire(h2)).toBe(true);
                expect(faceLoops(m)).toBe(before);
                expect(validateMesh(m, '+1', ALL_RULES)).toEqual([]);
            });

            it('saves its ring and loads back the same wire', () => {
                const m = box(f);
                m.makeFaceEdge(corner(m, f, -1, -1, 0), corner(m, f, 1, 1, 1));
                const json = m.toJSON();
                const keyed = json.halfEdges.filter((r: object) => Object.prototype.hasOwnProperty.call(r, 'rotationNext'));
                // The two halves of the wire and the threaded entry before
                // each of them: the ring differs from the threading there.
                expect(keyed.length).toBeGreaterThan(0);
                const back = new HalfEdgeMesh();
                back.fromJSON(JSON.parse(JSON.stringify(json)));
                const w = [...back.halfEdges.values()].filter(isDetachedWire);
                expect(w.length).toBe(2);
                expect(validateMesh(back, '+1', ALL_RULES)).toEqual([]);
                expect(JSON.stringify(back.toJSON())).toBe(JSON.stringify(json));
            });

            it('undo and redo are exact, through a command', () => {
                const m = box(f);
                const cm = new MeshHistory();
                const start = JSON.stringify(m.toJSON());
                let made: HalfEdge | null = null;
                cm.execute(new SnapshotCommand(m, () => {
                    made = m.makeFaceEdge(corner(m, f, -1, -1, 0), corner(m, f, 1, 1, 1));
                }, 'Diagonal'));
                expect(made).not.toBeNull();
                const after = JSON.stringify(m.toJSON());
                cm.undo();
                expect(JSON.stringify(m.toJSON())).toBe(start);
                cm.redo();
                expect(JSON.stringify(m.toJSON())).toBe(after);
                expect(validateMesh(m, '+1', ALL_RULES)).toEqual([]);
            });

            it('erasing it gives the box back', () => {
                const m = box(f);
                const before = faceLoops(m);
                const h = m.makeFaceEdge(corner(m, f, -1, -1, 0), corner(m, f, 1, 1, 1));
                m.deleteEntities(new Set([h.id, h.twin!.id]));
                expect(faceLoops(m)).toBe(before);
                expect(m.halfEdges.size).toBe(24);
                expect(validateMesh(m, '+1', ALL_RULES)).toEqual([]);
            });

            it('a segment ON the surface between corners that share no face is still refused', () => {
                // The top face divided along one diagonal: the other two top
                // corners are on different triangles, so they share no face,
                // and the segment between them lies in the top's plane,
                // across the chord. That is not a line through space; a
                // detached wire there would lie over the faces without
                // dividing them.
                const m = box(f);
                m.makeFaceEdge(corner(m, f, -1, -1, 1), corner(m, f, 1, 1, 1));
                expect(m.faces.size).toBe(7);
                const json = JSON.stringify(m.toJSON());
                expect(() => m.makeFaceEdge(corner(m, f, 1, -1, 1), corner(m, f, -1, 1, 1))).toThrow(NonManifoldRejection);
                expect(JSON.stringify(m.toJSON())).toBe(json);
            });

            it('an edge added at the corner afterwards keeps the wire detached', () => {
                const m = box(f);
                const a = corner(m, f, -1, -1, 0);
                const h = m.makeFaceEdge(a, corner(m, f, 1, 1, 1));
                // A chord across the bottom face from the same corner.
                m.makeFaceEdge(a, corner(m, f, 1, 1, 0));
                expect(isDetachedWire(h)).toBe(true);
                expect(m.faces.size).toBe(7);
                expect(validateMesh(m, '+1', ALL_RULES)).toEqual([]);
            });

            it('a corner carrying a post still takes the line through the box (the post opens no gap)', () => {
                // ADR-108 §8, re-tested after ADR-109: the post is detached,
                // so the corner stays closed (was refused, "two shells
                // touching at a single point").
                const m = box(f);
                const a = corner(m, f, -1, -1, 1);
                const post = m.makeFaceEdge(a, m.addVertex(P(f, -1.5, -1.5, 2)));
                expect(isDetachedWire(post)).toBe(true);
                const h = m.makeFaceEdge(a, corner(m, f, 1, 1, 0));
                expect(isDetachedWire(h)).toBe(true);
                expect(m.faces.size).toBe(6);
                expect(validateMesh(m, '+1', ALL_RULES)).toEqual([]);
            });
        });
    }
});

describe('ADR-109 phase 4 — the detached wire through the kernel operations', () => {
    for (const f of FRAMES) {
        describe(f.name, () => {
            it('is erased by eraseEdges, leaving the box', async () => {
                const { eraseEdges } = await import('../controller/EraseController');
                const m = box(f);
                const before = faceLoops(m);
                const h = m.makeFaceEdge(corner(m, f, -1, -1, 0), corner(m, f, 1, 1, 1));
                eraseEdges(m, new Set([h.id]));
                expect(faceLoops(m)).toBe(before);
                expect([m.vertices.size, m.halfEdges.size / 2, m.faces.size]).toEqual([8, 12, 6]);
                expect(validateMesh(m, '+1', ALL_RULES)).toEqual([]);
            });

            it('splits into two detached wires', () => {
                const m = box(f);
                const before = faceLoops(m);
                const h = m.makeFaceEdge(corner(m, f, -1, -1, 0), corner(m, f, 1, 1, 1));
                const mid = m.splitEdge(h, P(f, 0, 0, 0.5));
                const out = collectVertexRing(mid, m.loopWalkBound(), 'test');
                expect(out.length).toBe(2);
                expect(out.every(isDetachedWire)).toBe(true);
                expect(faceLoops(m)).toBe(before);
                expect(validateMesh(m, '+1', ALL_RULES)).toEqual([]);
            });

            it('split, and the split vertex killed, is one detached wire again', () => {
                const m = box(f);
                const before = faceLoops(m);
                const a = corner(m, f, -1, -1, 0);
                const b = corner(m, f, 1, 1, 1);
                const h = m.makeFaceEdge(a, b);
                const mid = m.splitEdge(h, P(f, 0, 0, 0.5));
                expect(m.killVertex(mid)).toBe(true);
                const w = m.findHalfEdge(a, b)!;
                expect(isDetachedWire(w)).toBe(true);
                expect([m.vertices.size, m.halfEdges.size / 2]).toEqual([8, 13]);
                expect(faceLoops(m)).toBe(before);
                expect(validateMesh(m, '+1', ALL_RULES)).toEqual([]);
            });

            it('survives extruding a face at its corner, and the mesh validates', () => {
                const m = box(f);
                const a = corner(m, f, -1, -1, 0);
                const b = corner(m, f, 1, 1, 1);
                m.makeFaceEdge(a, b);
                const top = [...m.faces.values()].find((x) => m.getFaceVertices(x).includes(b)
                    && m.getFaceVertices(x).every((v) => Math.abs(v.position.clone().sub(P(f, 0, 0, 1)).dot(P(f, 0, 0, 1).sub(P(f, 0, 0, 0)))) < 1e-6 * f.s * f.s))!;
                expect(top).toBeTruthy();
                m.extrudeFace(top, 0.5 * f.s);
                const w = m.findHalfEdge(a, b)!;
                expect(isDetachedWire(w)).toBe(true);
                expect(validateMesh(m, undefined, ALL_RULES)).toEqual([]);
            });

            it('is copied with the box as a detached wire', () => {
                const m = box(f);
                m.makeFaceEdge(corner(m, f, -1, -1, 0), corner(m, f, 1, 1, 1));
                const ids = new Set(m.vertices.keys());
                m.duplicateEntitiesMapped(ids);
                expect(m.faces.size).toBe(12);
                expect([...m.halfEdges.values()].filter(isDetachedWire).length).toBe(4);
                expect(validateMesh(m, undefined, ALL_RULES)).toEqual([]);
            });
        });
    }
});
