import { FaceLoopCorruption } from './DegeneracyErrors';
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import type { HalfEdge, Face } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { KEF, KVE } from './EulerOperators';
import { shellsHaveAnyOverlap } from './DisjointShells';
import { writeRingFromThreading } from './VertexRing';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';

/**
 * Step-cap guard, out-of-band walks.
 *
 * An earlier change budgeted every unbounded loop / rotation walk reachable
 * from the kernel DRAW / ERASE cascades at `halfEdges.size + 1`
 * steps. This suite covers the walks found during that audit that
 * live OUTSIDE the draw path and were deliberately left out of its
 * scope:
 *
 * - `HalfEdgeMesh.reverseFaceWinding` (extrude / offset commit):
 *   the precondition outer-loop walk, the component-BFS `visit`
 *   closure, and the two loop-collection walks. All four run before
 *   the first mutation, so a cap overrun abandons the reversal with
 *   the mesh untouched.
 * - `EulerOperators.getVertexDegree` (KVE precondition; merge
 *   family): unbounded `h = h.twin.next` rotation. On overrun the
 *   over-count is returned, so degree-gated callers refuse the op.
 * - `EulerOperators.KEF` (MergeTriangles / merge tool): the dying-face
 *   reassignment do-while.
 * - `DisjointShells.shellAabb` (scene graph boolean composition):
 *   face outer-loop walk. On overrun the shell gets a conservative
 *   infinite AABB — the composer runs (pre-optimization behavior)
 *   instead of being wrongly skipped off an under-sized box.
 *
 * Corruption model mirrors `StepCap.test.ts`: a "rho"
 * chain — `.next` (or rotation) pointers that lead into a sub-cycle
 * which never returns to the walk's start, a genuine pre-guard hang.
 */

/** Build a unit square face on z=0 via the draw path, offset by `dx`. */
function buildSquare(mesh: HalfEdgeMesh, dx = 0) {
    const v1 = mesh.addVertex(new Vector3(dx + 0, 0, 0));
    const v2 = mesh.addVertex(new Vector3(dx + 1, 0, 0));
    const v3 = mesh.addVertex(new Vector3(dx + 1, 1, 0));
    const v4 = mesh.addVertex(new Vector3(dx + 0, 1, 0));
    sketchDrawSegment(mesh, v1, v2);
    sketchDrawSegment(mesh, v2, v3);
    sketchDrawSegment(mesh, v3, v4);
    sketchDrawSegment(mesh, v4, v1);
    const face = [...mesh.faces.values()][mesh.faces.size - 1];
    return { v1, v2, v3, v4, face };
}

/** Build a small triangle face via the draw path, offset by `dx`. */
function buildTriangle(mesh: HalfEdgeMesh, dx = 0) {
    const w1 = mesh.addVertex(new Vector3(dx + 0, 0, 0));
    const w2 = mesh.addVertex(new Vector3(dx + 1, 0, 0));
    const w3 = mesh.addVertex(new Vector3(dx + 0.5, 1, 0));
    sketchDrawSegment(mesh, w1, w2);
    sketchDrawSegment(mesh, w2, w3);
    const facesBefore = new Set(mesh.faces.keys());
    sketchDrawSegment(mesh, w3, w1);
    const face = [...mesh.faces.values()].find((f) => !facesBefore.has(f.id))!;
    expect(face).toBeTruthy();
    return { w1, w2, w3, face };
}

/**
 * Corrupt a face's outer loop into a rho-shaped `.next` chain: the
 * last edge of the loop is rewired to skip the loop head, so a walk
 * from `face.outerLoop` enters a sub-cycle that never returns to its
 * start. Returns an `undo` that restores the pointer.
 */
function corruptLoopRho(face: Face): { undo: () => void } {
    const start = face.outerLoop!;
    let last: HalfEdge = start;
    for (let i = 0; i < 8; i++) {
        if (last.next === start) break;
        last = last.next!;
    }
    expect(last.next).toBe(start);
    const saved = last.next!;
    last.next = start.next; // skip the head — rho chain
    writeRingFromThreading([last]); // ADR-109: the stored ring too
    return {
        undo: () => {
            last.next = saved;
            writeRingFromThreading([last]); // ADR-109: the stored ring too
        },
    };
}

function collectWarnings(mesh: HalfEdgeMesh): string[] {
    const warnings: string[] = [];
    mesh.onWarning = (msg) => warnings.push(msg);
    return warnings;
}

describe('step-cap guard (out-of-band) — reverseFaceWinding', () => {
    it('precondition walk bails (warn, no mutation) on a rho outer loop', () => {
        const mesh = new HalfEdgeMesh();
        const { face } = buildSquare(mesh);
        const warnings = collectWarnings(mesh);

        const { undo } = corruptLoopRho(face);
        // Pre-guard this call never returned. Post-guard: bounded,
        // returns void without mutating, warns with the step-cap tag.
        mesh.reverseFaceWinding(face);
        expect(warnings.some((w) => w.includes('step-cap guard'))).toBe(true);
        expect(
            warnings.some((w) => w.includes('reverseFaceWinding')),
        ).toBe(true);
        expect(warnings.some((w) => w.includes('precondition'))).toBe(true);

        // The bail happens before any rewiring: undoing the pointer
        // corruption restores a validator-clean mesh.
        undo();
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('component-BFS walk bails when a reachable plug face is rho-corrupted', () => {
        const mesh = new HalfEdgeMesh();
        const { face: square } = buildSquare(mesh);
        // Inscribe a triangle → H2 hole routing gives the square an
        // inner loop, with the triangle as a separate plug face.
        const w1 = mesh.addVertex(new Vector3(0.3, 0.3, 0));
        const w2 = mesh.addVertex(new Vector3(0.7, 0.3, 0));
        const w3 = mesh.addVertex(new Vector3(0.5, 0.7, 0));
        sketchDrawSegment(mesh, w1, w2);
        sketchDrawSegment(mesh, w2, w3);
        sketchDrawSegment(mesh, w3, w1);
        expect(mesh.faces.size).toBe(2);
        const annulus = square;
        expect(annulus.innerLoops.length).toBe(1);
        const plug = [...mesh.faces.values()].find((f) => f !== annulus)!;

        const warnings = collectWarnings(mesh);
        // The annulus's own loops are healthy — the precondition walk
        // passes and the BFS reaches the plug through the inner-loop
        // twins, where the rho chain lives.
        const { undo } = corruptLoopRho(plug);
        mesh.reverseFaceWinding(annulus);
        expect(warnings.some((w) => w.includes('step-cap guard'))).toBe(true);
        expect(warnings.some((w) => w.includes('component BFS'))).toBe(true);

        // The BFS abort happens before any rewiring.
        undo();
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('healthy annulus reversal completes with zero step-cap warnings', () => {
        const mesh = new HalfEdgeMesh();
        const { face: square } = buildSquare(mesh);
        const w1 = mesh.addVertex(new Vector3(0.3, 0.3, 0));
        const w2 = mesh.addVertex(new Vector3(0.7, 0.3, 0));
        const w3 = mesh.addVertex(new Vector3(0.5, 0.7, 0));
        sketchDrawSegment(mesh, w1, w2);
        sketchDrawSegment(mesh, w2, w3);
        sketchDrawSegment(mesh, w3, w1);
        const warnings = collectWarnings(mesh);

        mesh.reverseFaceWinding(square);
        expect(warnings.filter((w) => w.includes('step-cap guard'))).toEqual([]);
        expect(validateMesh(mesh)).toEqual([]);
    });
});

describe('step-cap guard (out-of-band) — EulerOperators', () => {
    it('KVE refuses (throws, no hang) when getVertexDegree hits a rho rotation', () => {
        const mesh = new HalfEdgeMesh();
        // Wire path A — B — C; B has degree 2 (KVE-eligible).
        const vA = mesh.addVertex(new Vector3(0, 0, 0));
        const vB = mesh.addVertex(new Vector3(1, 0, 0));
        const vC = mesh.addVertex(new Vector3(2, 0, 0));
        const hAB = mesh.makeFaceEdge(vA, vB); // A→B
        const hBC = mesh.makeFaceEdge(vB, vC); // B→C
        const warnings = collectWarnings(mesh);

        // Rho-corrupt B's rotation (`h → h.twin.next`): from hBA the
        // rotation reaches hBC, whose rotation successor is hBC
        // itself — the walk cycles on hBC and never returns to
        // B.halfEdge. Pre-guard, getVertexDegree spun forever.
        const hBA = hAB.twin!; // B→A
        vB.halfEdge = hBA;
        hAB.next = hBC; // hBA.twin.next → hBC
        writeRingFromThreading([hAB]); // ADR-109: the stored ring too
        hBC.twin!.next = hBC; // hBC.twin.next → hBC (self-cycle)
        writeRingFromThreading([hBC.twin!]); // ADR-109: the stored ring too

        // The capped rotation over-counts past any valid degree, so
        // KVE's `degree === 2` precondition refuses the op.
        expect(() => KVE(mesh, vB.id)).toThrow(/degree/);
        expect(warnings.some((w) => w.includes('step-cap guard'))).toBe(true);
        expect(warnings.some((w) => w.includes('getVertexDegree'))).toBe(true);
    });

    it('KEF terminates (warn) when the dying-face loop is rho-corrupted', () => {
        const mesh = new HalfEdgeMesh();
        const { v1, v3 } = buildSquare(mesh);
        // Diagonal split → two triangular faces sharing one edge.
        sketchDrawSegment(mesh, v1, v3);
        expect(mesh.faces.size).toBe(2);
        // A separate far-away triangle supplies the sub-cycle the rho
        // chain drains into (its loop never contains the walk start).
        const { face: farTriangle } = buildTriangle(mesh, 100);

        // The shared diagonal: the one half-edge pair with two
        // distinct non-null faces (excluding the far triangle).
        const diag = [...mesh.halfEdges.values()].find(
            (h) =>
                h.face &&
                h.twin?.face &&
                h.face !== h.twin.face &&
                h.face !== farTriangle &&
                h.twin.face !== farTriangle,
        )!;
        expect(diag).toBeTruthy();
        const twin = diag.twin!;
        const dyingFace = twin.face!;

        // Rho-corrupt the dying face's loop at an edge whose `.next`
        // KEF's pre-walk relinking does not touch: e1 = twin.next
        // (relinking rewrites e1.prev, not e1.next). The reassignment
        // walk runs e1 → far-triangle loop → cycles forever pre-guard.
        const e1 = twin.next!;
        dyingFace.outerLoop = e1;
        e1.next = farTriangle.outerLoop;
        writeRingFromThreading([e1]); // ADR-109: the stored ring too

        const warnings = collectWarnings(mesh);
        // Pre-guard this call never returned. Post-guard: the
        // reassignment walk bails at the cap, warned and labeled with
        // the delegate KEF splices through (`mesh.killEdge`); since an
        // earlier fix the surviving face's loop, still rho, is then reported
        // typed where it is re-indexed rather than indexed in part.
        // The input was corrupt: a command restores its before-state.
        expect(() => KEF(mesh, diag.id)).toThrow(FaceLoopCorruption);
        expect(warnings.some((w) => w.includes('step-cap guard'))).toBe(true);
        expect(warnings.some((w) => w.includes('killEdge'))).toBe(true);
    });

    it('healthy KEF diagonal dissolve: zero step-cap warnings', () => {
        const mesh = new HalfEdgeMesh();
        const { v1, v3 } = buildSquare(mesh);
        sketchDrawSegment(mesh, v1, v3);
        expect(mesh.faces.size).toBe(2);
        const diag = [...mesh.halfEdges.values()].find(
            (h) => h.face && h.twin?.face && h.face !== h.twin.face,
        )!;
        const warnings = collectWarnings(mesh);

        KEF(mesh, diag.id);
        expect(mesh.faces.size).toBe(1);
        expect(warnings.filter((w) => w.includes('step-cap guard'))).toEqual([]);
    });
});

describe('step-cap guard (out-of-band) — DisjointShells.shellAabb', () => {
    it('falls back to the conservative infinite box on a rho outer loop', () => {
        const mesh = new HalfEdgeMesh();
        // Two far-apart squares — two disjoint shells whose AABBs do
        // NOT overlap on healthy topology.
        const { face: near } = buildSquare(mesh, 0);
        buildSquare(mesh, 100);
        const warnings = collectWarnings(mesh);

        corruptLoopRho(near);
        // Pre-guard, the AABB walk on the corrupted loop never
        // returned. Post-guard: the corrupted shell gets an infinite
        // box, which conservatively reports overlap — the composer
        // runs instead of being skipped off an under-sized box.
        expect(shellsHaveAnyOverlap(mesh)).toBe(true);
        // ADR-109 phase 3: the rho relink also wrote the stored ring, and
        // the shell search's ring walk now reports that as corruption
        // before `shellAabb` walks the loop; the answer is the same
        // conservative overlap, reported under the shell search.
        // Since an earlier fix the face loop's own walk may report it first ('is broken').
        expect(warnings.some((w) => w.includes('shellsHaveAnyOverlap') && (w.includes('is corrupt') || w.includes('is broken')))
            || (warnings.some((w) => w.includes('step-cap guard')) && warnings.some((w) => w.includes('shellAabb')))).toBe(true);
    });

    it('healthy disjoint shells still short-circuit: no overlap, zero warnings', () => {
        const mesh = new HalfEdgeMesh();
        buildSquare(mesh, 0);
        buildSquare(mesh, 100);
        const warnings = collectWarnings(mesh);

        expect(shellsHaveAnyOverlap(mesh)).toBe(false);
        expect(warnings.filter((w) => w.includes('step-cap guard'))).toEqual([]);
    });
});
