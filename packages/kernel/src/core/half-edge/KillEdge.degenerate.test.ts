/**
 * Degenerate-input matrix for the two edge-dissolve splices:
 * `HalfEdgeMesh.killEdge` and `EulerOperators.KEF`.
 *
 * The two implementations grew divergent bug-fix histories: KEF carries `??`-fallbacks for null `prev`/`next`
 * and self-loop rescues (`twin.next !== twin`) that killEdge's
 * non-null-asserting splice lacks; they pick different face-reassignment
 * walk roots; and neither's monogon (single-edge-loop) behavior was
 * test-pinned. This matrix pins the behavior of BOTH paths on the same
 * fixtures so unifying KEF onto `mesh.killEdge` is provably
 * behavior-preserving:
 *
 *  - normal interior edge (the only input production reaches via
 *    MergeController / EraseController / MergeTriangles / MergeTrianglePair)
 *    — both paths must produce the same contract-level post-state, before
 *    and after unification;
 *  - rejection surface (wire edge, open-sheet boundary edge, same-face
 *    seam) — both paths refuse, mesh untouched;
 *  - monogon circle edge (a self-loop side, e.g. the cap↔wall circle of a
 *    `makeCircleEdge` + `extrudeFace` cylinder) — pre-unification BOTH
 *    paths corrupted the mesh, each differently (see this file's history
 *    at the pinning commit); the unified splice REJECTS it instead;
 *  - open-boundary null `prev`/`next` (mid-construction states) — KEF's
 *    graceful `??`-fallback outcomes, preserved verbatim by the unified
 *    splice; pre-unification killEdge crashed with a TypeError mid-splice
 *    on the same inputs, now it matches KEF.
 *
 * Spatial-index hygiene for these operators is covered separately by
 * `EulerOperators.spatialIndex.test.ts`.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import type { Face, HalfEdge } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { KEF } from './EulerOperators';
import { closeBottomFromNullFaceLoop } from './CuboidBuilder';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

/**
 * Open quad sheet split by a diagonal: two triangle faces sharing the
 * diagonal edge; every boundary twin has `face === null`.
 */
function makeSplitQuad() {
    const mesh = new HalfEdgeMesh();
    const v1 = mesh.addVertex(new Vector3(0, 0, 0));
    const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(1, 0, 0));
    const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(1, 1, 0));
    const { vertex: v4 } = mesh.makeEdgeVertex(v3, new Vector3(0, 1, 0));
    mesh.makeFaceEdge(v4, v1);
    const diag = mesh.makeFaceEdge(v1, v3);
    const faceA = diag.face;
    const faceB = diag.twin?.face;
    if (!faceA || !faceB || faceA === faceB) {
        throw new Error('makeSplitQuad: expected two distinct faces on the diagonal');
    }
    return { mesh, diag, faceA, faceB };
}

/**
 * Closed monogon cylinder (`makeCircleEdge` disk, extruded, bottom
 * closed): two monogon caps (single self-looped arc half-edge each), one
 * ruled wall whose 4-half-edge loop contains both circle twins and both
 * halves of the seam pair.
 */
function buildMonogonCylinder() {
    const mesh = new HalfEdgeMesh();
    const { face: disk } = mesh.makeCircleEdge(
        new Vector3(0, 0, 0), 1, new Vector3(0, 0, 1));
    const baseOuterTwin = disk.outerLoop!.twin!;
    mesh.extrudeFace(disk, 2);
    closeBottomFromNullFaceLoop(mesh, baseOuterTwin);

    let wall: Face | null = null;
    const caps: Face[] = [];
    for (const f of mesh.faces.values()) {
        if (f.outerLoop && f.outerLoop.next === f.outerLoop) caps.push(f);
        else if (f.surface.kind === 'ruled') wall = f;
    }
    if (!wall || caps.length !== 2) {
        throw new Error('buildMonogonCylinder: expected 2 monogon caps + 1 ruled wall');
    }
    // A cap whose circle twin sits on the wall, and the wall-side seam
    // half-edge (its twin is also on the wall).
    const cap = caps.find(c => c.outerLoop!.twin!.face === wall)!;
    let seam: HalfEdge | null = null;
    let h = wall.outerLoop!;
    for (let i = 0; i < 8; i++) {
        if (h.twin && h.twin.face === wall) { seam = h; break; }
        h = h.next!;
    }
    if (!cap || !seam) {
        throw new Error('buildMonogonCylinder: cap/seam identification failed');
    }
    return { mesh, wall, cap, seam };
}

/** Bounded outer-loop walk; returns the visited half-edges. */
function walkOuterLoop(face: Face, cap = 64): HalfEdge[] {
    const out: HalfEdge[] = [];
    let h = face.outerLoop;
    if (!h) return out;
    for (let i = 0; i < cap; i++) {
        out.push(h);
        if (!h.next) break;
        h = h.next;
        if (h === face.outerLoop) break;
    }
    return out;
}

/** Every live vertex's `halfEdge` pointer resolves in `mesh.halfEdges`. */
function vertexPointersLive(mesh: HalfEdgeMesh): boolean {
    for (const v of mesh.vertices.values()) {
        if (v.halfEdge && !mesh.halfEdges.has(v.halfEdge.id)) return false;
    }
    return true;
}

// ---------------------------------------------------------------------------
// 1. Parity on the production input: interior edge between two faces
// ---------------------------------------------------------------------------

describe('killEdge ⟷ KEF parity: interior diagonal on an open quad sheet', () => {
    it('killEdge merges the faces; the killed half-edge\'s own face survives', () => {
        const { mesh, diag, faceA, faceB } = makeSplitQuad();

        const ret = mesh.killEdge(diag);

        expect(ret).toBe(true);
        // MergeController depends on this orientation contract:
        // "`killEdge(h)` keeps `h.face` and deletes `h.twin.face`."
        expect(mesh.faces.has(faceA.id)).toBe(true);
        expect(mesh.faces.has(faceB.id)).toBe(false);
        // Pair evicted.
        expect(mesh.halfEdges.has(diag.id)).toBe(false);
        expect(mesh.halfEdges.has(diag.twin!.id)).toBe(false);
        // Merged sheet: 4 vertices, 4 edge pairs, 1 face.
        expect(mesh.vertices.size).toBe(4);
        expect(mesh.halfEdges.size).toBe(8);
        expect(mesh.faces.size).toBe(1);
        // Survivor's loop is live, closed, and wholly owned by the survivor;
        // no half-edge anywhere still references the dead face.
        const loop = walkOuterLoop(faceA);
        expect(loop).toHaveLength(4);
        expect(loop.every(h => mesh.halfEdges.has(h.id))).toBe(true);
        expect(loop.every(h => h.face === faceA)).toBe(true);
        for (const h of mesh.halfEdges.values()) {
            expect(h.face).not.toBe(faceB);
        }
        expect(vertexPointersLive(mesh)).toBe(true);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('KEF produces the same contract-level post-state', () => {
        const { mesh, diag, faceA, faceB } = makeSplitQuad();

        const { survivingFace } = KEF(mesh, diag.id, true);

        expect(survivingFace).toBe(faceA);
        expect(mesh.faces.has(faceB.id)).toBe(false);
        expect(mesh.halfEdges.has(diag.id)).toBe(false);
        expect(mesh.halfEdges.has(diag.twin!.id)).toBe(false);
        expect(mesh.vertices.size).toBe(4);
        expect(mesh.halfEdges.size).toBe(8);
        expect(mesh.faces.size).toBe(1);
        const loop = walkOuterLoop(faceA);
        expect(loop).toHaveLength(4);
        expect(loop.every(h => mesh.halfEdges.has(h.id))).toBe(true);
        expect(loop.every(h => h.face === faceA)).toBe(true);
        expect(vertexPointersLive(mesh)).toBe(true);
        expect(validateMesh(mesh)).toEqual([]);
    });
});

// ---------------------------------------------------------------------------
// 2. Rejection surface: both paths refuse, mesh untouched
// ---------------------------------------------------------------------------

describe('killEdge ⟷ KEF rejection parity', () => {
    it('wire edge (no faces): killEdge false, KEF throws', () => {
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(0, 0, 0));
        const { edge } = mesh.makeEdgeVertex(v1, new Vector3(1, 0, 0));

        expect(mesh.killEdge(edge)).toBe(false);
        expect(() => KEF(mesh, edge.id)).toThrow(/no adjacent face/);
        expect(mesh.halfEdges.size).toBe(2);
    });

    it('open-sheet boundary edge (twin.face null): killEdge false, KEF throws', () => {
        const { mesh } = makeSplitQuad();
        let boundary: HalfEdge | null = null;
        for (const h of mesh.halfEdges.values()) {
            if (h.face && h.twin && !h.twin.face) { boundary = h; break; }
        }
        expect(boundary).not.toBeNull();
        const edgesBefore = mesh.halfEdges.size;
        const facesBefore = mesh.faces.size;

        expect(mesh.killEdge(boundary!)).toBe(false);
        expect(() => KEF(mesh, boundary!.id)).toThrow(/no adjacent face/);
        expect(mesh.halfEdges.size).toBe(edgesBefore);
        expect(mesh.faces.size).toBe(facesBefore);
    });

    it('seam edge (same face both sides): killEdge false, KEF throws', () => {
        const { mesh, seam } = buildMonogonCylinder();
        const edgesBefore = mesh.halfEdges.size;
        const facesBefore = mesh.faces.size;

        expect(mesh.killEdge(seam)).toBe(false);
        expect(() => KEF(mesh, seam.id)).toThrow(/belong to the same face/);
        expect(mesh.halfEdges.size).toBe(edgesBefore);
        expect(mesh.faces.size).toBe(facesBefore);
        expect(validateMesh(mesh)).toEqual([]);
    });
});

// ---------------------------------------------------------------------------
// 3. Monogon circle edge (self-loop side) — unified behavior: REJECTED.
//
//    Pre-unification pin (this file's history at the pinning commit): both
//    paths corrupted here, each differently — killEdge returned true and
//    dangled the survivor's outerLoop at the deleted half-edge with
//    validateMesh SILENT about it; KEF nulled the cap survivor's outerLoop,
//    and both directions could leave the dead circle half-edge threaded in
//    the wall's loop still owned by the deleted cap. Neither outcome was
//    worth preserving; the unified splice bails before mutating.
// ---------------------------------------------------------------------------

describe('monogon circle edge — unified behavior (rejection, was silent corruption)', () => {
    it('killEdge, cap survivor: returns false, mesh untouched', () => {
        const { mesh, wall, cap } = buildMonogonCylinder();
        const circle = cap.outerLoop!; // self-loop: circle.next === circle
        const edgesBefore = mesh.halfEdges.size;

        const ret = mesh.killEdge(circle);

        expect(ret).toBe(false);
        expect(mesh.faces.has(wall.id)).toBe(true);
        expect(mesh.faces.has(cap.id)).toBe(true);
        expect(mesh.halfEdges.size).toBe(edgesBefore);
        expect(cap.outerLoop).toBe(circle);
        expect(mesh.halfEdges.has(circle.id)).toBe(true);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('KEF, cap survivor: throws the monogon rejection, mesh untouched', () => {
        const { mesh, wall, cap } = buildMonogonCylinder();
        const circle = cap.outerLoop!;
        const edgesBefore = mesh.halfEdges.size;

        expect(() => KEF(mesh, circle.id)).toThrow(/monogon/);

        expect(mesh.faces.has(wall.id)).toBe(true);
        expect(mesh.faces.has(cap.id)).toBe(true);
        expect(mesh.halfEdges.size).toBe(edgesBefore);
        expect(cap.outerLoop).toBe(circle);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('killEdge, wall survivor (self-loop on the dying side): returns false, mesh untouched', () => {
        const { mesh, wall, cap } = buildMonogonCylinder();
        const circle = cap.outerLoop!;
        const wallSide = circle.twin!;
        const edgesBefore = mesh.halfEdges.size;

        const ret = mesh.killEdge(wallSide);

        expect(ret).toBe(false);
        expect(mesh.faces.has(cap.id)).toBe(true);
        expect(mesh.faces.has(wall.id)).toBe(true);
        expect(mesh.halfEdges.size).toBe(edgesBefore);
        const loop = walkOuterLoop(wall);
        expect(loop.every(h => mesh.halfEdges.has(h.id))).toBe(true);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('KEF, wall survivor: throws the monogon rejection, mesh untouched', () => {
        const { mesh, wall, cap } = buildMonogonCylinder();
        const circle = cap.outerLoop!;
        const wallSide = circle.twin!;
        const edgesBefore = mesh.halfEdges.size;

        expect(() => KEF(mesh, wallSide.id)).toThrow(/monogon/);

        expect(mesh.faces.has(cap.id)).toBe(true);
        expect(mesh.faces.has(wall.id)).toBe(true);
        expect(mesh.halfEdges.size).toBe(edgesBefore);
        const loop = walkOuterLoop(wall);
        expect(loop.every(h => mesh.halfEdges.has(h.id))).toBe(true);
        expect(loop.every(h => h.face === wall || h.face === cap)).toBe(true);
        expect(validateMesh(mesh)).toEqual([]);
    });
});

// ---------------------------------------------------------------------------
// 4. Open-boundary null prev/next — unified behavior: BOTH paths degrade
//    gracefully with KEF's pinned ??-fallback outcomes (preserved verbatim
//    from the pre-unification KEF; killEdge previously threw a raw
//    TypeError mid-splice on these inputs, leaving the mesh half-mutated).
// ---------------------------------------------------------------------------

describe('open-boundary null pointers — unified behavior (KEF\'s fallbacks, both paths)', () => {
    it('twin.next === null: both paths complete with KEF\'s pinned fallback splice', () => {
        for (const path of ['killEdge', 'KEF'] as const) {
            const { mesh, diag, faceB } = makeSplitQuad();
            diag.twin!.next = null;
            const hePrev = diag.prev!;
            const heNext = diag.next!;
            const twinPrev = diag.twin!.prev!;

            if (path === 'killEdge') {
                expect(mesh.killEdge(diag)).toBe(true);
            } else {
                expect(() => KEF(mesh, diag.id)).not.toThrow();
            }

            // The ??-fallback splice: with twinNext null, the survivor
            // loop shortcuts hePrev → heNext and the dying side closes
            // twinPrev → heNext.
            expect(hePrev.next).toBe(heNext);
            expect(heNext.prev).toBe(twinPrev);
            expect(twinPrev.next).toBe(heNext);
            expect(mesh.faces.has(faceB.id)).toBe(false);
            expect(mesh.halfEdges.has(diag.id)).toBe(false);
            expect(mesh.halfEdges.has(diag.twin!.id)).toBe(false);
        }
    });

    it('edge.prev === null: both paths complete with KEF\'s pinned fallback splice', () => {
        for (const path of ['killEdge', 'KEF'] as const) {
            const { mesh, diag, faceB } = makeSplitQuad();
            diag.prev = null;
            const heNext = diag.next!;
            const twinPrev = diag.twin!.prev!;
            const twinNext = diag.twin!.next!;

            if (path === 'killEdge') {
                expect(mesh.killEdge(diag)).toBe(true);
            } else {
                expect(() => KEF(mesh, diag.id)).not.toThrow();
            }

            // With hePrev null, twinNext's prev falls back to twinPrev.
            expect(twinNext.prev).toBe(twinPrev);
            expect(heNext.prev).toBe(twinPrev);
            expect(twinPrev.next).toBe(heNext);
            expect(mesh.faces.has(faceB.id)).toBe(false);
            expect(mesh.halfEdges.has(diag.id)).toBe(false);
            expect(mesh.halfEdges.has(diag.twin!.id)).toBe(false);
        }
    });
});

describe('killEdge — surviving ruled face whose rail is dissolved (2026-07-25)', () => {
    // Latent gap surfaced the moment the per-op hook gained
    // killEdge coverage: dissolving a half-edge pair that a SURVIVING
    // ruled face referenced as railA/railB left the descriptor dangling
    // ("railB ... not in mesh" under validator rule 7a). The ADR-080 R3
    // 3D fuzz corpus hit it on an erase step (seed 63971498). killEdge
    // now mirrors splitEdge's conservative ruled→planar downgrade.
    it('downgrades the merged face to planar instead of leaving a dangling rail', () => {
        // Extruded half-disk: the curved side face is ruled with the
        // bottom/top arcs as rails; each rail's twin borders a digon cap.
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(-1, 0, 0));
        const v2 = mesh.addVertex(new Vector3(1, 0, 0));
        mesh.makeFaceEdge(v1, v2);
        mesh.makeArcEdge(v1, v2, {
            type: 'arc',
            center: new Vector3(0, 0, 0),
            normal: new Vector3(0, 0, 1),
            radius: 1,
            startAngle: Math.PI,
            sweepAngle: -Math.PI,
            refAxis: new Vector3(1, 0, 0),
        }, false, true);
        let digon: Face | null = null;
        for (const f of mesh.faces.values()) {
            if (mesh.getFaceHalfEdges(f).length === 2) { digon = f; break; }
        }
        if (!digon) throw new Error('fixture: digon not formed');
        mesh.extrudeFace(digon, 1);

        // Pick a ruled face + rail where BOTH sides of the rail carry a
        // face (some rails of the extruded sheet border the open null
        // side, which killEdge rightly refuses).
        let ruled: Face | null = null;
        let rail: HalfEdge | null = null;
        for (const f of mesh.faces.values()) {
            if (f.surface.kind !== 'ruled') continue;
            for (const r of [f.surface.railA, f.surface.railB]) {
                if (r.face === f && r.twin?.face && r.twin.face !== f) {
                    ruled = f;
                    rail = r;
                    break;
                }
            }
            if (rail) break;
        }
        if (!ruled || !rail) throw new Error('fixture: no dissolvable rail found');

        // Dissolve the rail from the ruled face's side so the ruled face
        // is faceA (the SURVIVOR) and its own rail is the dying pair.
        expect(rail.face).toBe(ruled);
        const removed = mesh.killEdge(rail);
        expect(removed).toBe(true);

        // The survivor downgraded to planar — no dangling rail reference.
        expect(ruled.surface.kind).toBe('planar');
        const railErrors = validateMesh(mesh).filter(e => /rail[AB] .* not in mesh/.test(e));
        expect(railErrors).toEqual([]);
    });
});
