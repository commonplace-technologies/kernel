import { FaceLoopCorruption } from './DegeneracyErrors';
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import type { HalfEdge, Face } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { writeRingFromThreading } from './VertexRing';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';

/**
 * Step-cap guard for draw-path non-termination.
 *
 * The ADR-080 Phase 0 fuzz harness observed one probabilistic
 * ~9-minute non-termination in the kernel draw path under UNpinned
 * UUIDs: an id-order-sensitive corruption (the same family as the
 * order-variance findings) feeding an UNBOUNDED `.next` / rotation
 * walk. The canonical shape is a "rho" chain: a face's `.next`
 * pointers lead into a sub-cycle that never returns to the walk's
 * start half-edge, so a `do { h = h.next } while (h !== start)` loop
 * spins forever.
 *
 * The mitigation (this suite's subject) budgets every previously
 * unbounded loop walk on the draw / erase cascade at
 * `halfEdges.size + 1` steps — a VALID loop visits each half-edge at
 * most once, so the cap can only fire on an already-corrupted chain.
 * On exhaustion the walk warns (routed through `onWarning`, toast-
 * ready) and bails out of just that sub-operation. The structural fix
 * (faces as derived arrangement cells; no id-order iteration
 * participates) remains ADR-080 Phases 2–3.
 *
 * Guarded sites: `isVertexInFace` (runs on EVERY `makeFaceEdge` via
 * `findCommonFace` — the prime hang candidate), `splitFace` ×3,
 * `splitFaceByExistingWireChain` ×3, `detectFace`'s H2 free-sketch
 * walk, `deleteEntities`, `killVertex`, `killEdge` (the merge-faces
 * splice).
 */

/** Build a unit square face on z=0 via the draw path. */
function buildSquare(mesh: HalfEdgeMesh) {
    const v1 = mesh.addVertex(new Vector3(0, 0, 0));
    const v2 = mesh.addVertex(new Vector3(1, 0, 0));
    const v3 = mesh.addVertex(new Vector3(1, 1, 0));
    const v4 = mesh.addVertex(new Vector3(0, 1, 0));
    sketchDrawSegment(mesh, v1, v2);
    sketchDrawSegment(mesh, v2, v3);
    sketchDrawSegment(mesh, v3, v4);
    sketchDrawSegment(mesh, v4, v1);
    expect(mesh.faces.size).toBe(1);
    const face = [...mesh.faces.values()][0];
    return { v1, v2, v3, v4, face };
}

/**
 * Corrupt a face's outer loop into a rho-shaped `.next` chain: the
 * last edge of the loop is rewired to skip the loop head, so a walk
 * from `face.outerLoop` enters a 3-edge sub-cycle that never returns
 * to its start. Pre-guard, any `while (h !== start)` walk on this
 * loop is a genuine non-termination (not merely slow).
 *
 * Returns an `undo` that restores the pointer.
 */
function corruptLoopRho(face: Face): { undo: () => void } {
    const start = face.outerLoop!;
    // Find the edge whose .next is the loop head.
    let last: HalfEdge = start;
    for (let i = 0; i < 8; i++) {
        if (last.next === start) break;
        last = last.next!;
    }
    expect(last.next).toBe(start);
    const saved = last.next!;
    last.next = start.next; // skip the head — rho chain
    // ADR-109: the walks read the stored ring too; it follows the
    // corrupted threading, as an operation that relinked would write it.
    const savedRing = start.twin!.rotationNext;
    writeRingFromThreading([last]);
    return {
        undo: () => {
            last.next = saved;
            start.twin!.rotationNext = savedRing;
            writeRingFromThreading([last]);
        },
    };
}

function collectWarnings(mesh: HalfEdgeMesh): string[] {
    const warnings: string[] = [];
    mesh.onWarning = (msg) => warnings.push(msg);
    return warnings;
}

describe('step-cap guard fires on rho-corrupted walks', () => {
    it('isVertexInFace bails (fast, warn, no mutation) on a rho loop', () => {
        const mesh = new HalfEdgeMesh();
        const { face } = buildSquare(mesh);
        const warnings = collectWarnings(mesh);
        const vFree = mesh.addVertex(new Vector3(5, 5, 0));

        const { undo } = corruptLoopRho(face);
        // Pre-guard this call never returned. Post-guard: bounded,
        // false, warns with the step-cap tag.
        expect(mesh.isVertexInFace(vFree, face)).toBe(false);
        expect(warnings.some((w) => w.includes('step-cap guard'))).toBe(true);
        expect(warnings.some((w) => w.includes('isVertexInFace'))).toBe(true);

        // Read-only guard: undoing the corruption restores a
        // validator-clean mesh — the bail-out mutated nothing.
        undo();
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('makeFaceEdge (draw path) completes when findCommonFace touches a rho face', () => {
        const mesh = new HalfEdgeMesh();
        const { v2, face } = buildSquare(mesh);
        const warnings = collectWarnings(mesh);
        // A dangling wire target far from the square.
        const vFar = mesh.addVertex(new Vector3(4, -3, 0));

        corruptLoopRho(face);
        // Pre-guard: `makeFaceEdge` → `findCommonFace(v2, vFar)` →
        // `isVertexInFace(vFar, face)` hung forever on the rho loop.
        // Post-guard: the containment test bails false and the draw
        // degrades to a wire edge; since an earlier fix the loop fill that then
        // reads the square's loop reports it, typed, instead of reading
        // part of it (a command restores its before-state).
        expect(() => mesh.makeFaceEdge(v2, vFar)).toThrow(FaceLoopCorruption);
        expect(warnings.some((w) => w.includes('step-cap guard'))).toBe(true);
    });

    it('deleteEntities terminates and removes a rho-corrupted face', () => {
        const mesh = new HalfEdgeMesh();
        const { face } = buildSquare(mesh);
        const warnings = collectWarnings(mesh);

        corruptLoopRho(face);
        mesh.deleteEntities(new Set([face.id]));

        expect(mesh.faces.size).toBe(0);
        expect(warnings.some((w) => w.includes('step-cap guard'))).toBe(true);
        expect(warnings.some((w) => w.includes('deleteEntities'))).toBe(true);
    });

    it('killVertex refuses (safe no-op) on a rho-corrupted vertex rotation', () => {
        const mesh = new HalfEdgeMesh();
        // Wire path A — B — C; B has degree 2 (killVertex-eligible).
        const vA = mesh.addVertex(new Vector3(0, 0, 0));
        const vB = mesh.addVertex(new Vector3(1, 0, 0));
        const vC = mesh.addVertex(new Vector3(2, 0, 0));
        const hAB = mesh.makeFaceEdge(vA, vB); // A→B
        const hBC = mesh.makeFaceEdge(vB, vC); // B→C
        const warnings = collectWarnings(mesh);

        // Rho-corrupt B's rotation (`h → h.twin.next`): from hBA the
        // rotation reaches hBC, and hBC's rotation successor is made
        // hBC itself — the walk cycles on hBC and never returns to
        // B.halfEdge. Pre-guard this was a genuine hang.
        const hBA = hAB.twin!; // B→A
        vB.halfEdge = hBA;
        hAB.next = hBC; // hBA.twin.next → hBC
        hBC.twin!.next = hBC; // hBC.twin.next → hBC (self-cycle)
        // ADR-109: the stored ring is corrupted the same way.
        writeRingFromThreading([hAB, hBC.twin]);

        expect(mesh.killVertex(vB)).toBe(false);
        expect(warnings.some((w) => w.includes('step-cap guard'))).toBe(true);
        expect(warnings.some((w) => w.includes('killVertex'))).toBe(true);
    });
});

describe('the cap NEVER fires on healthy draw-path inputs', () => {
    it('square + diagonal splitFace + inscribed H2 hole: zero step-cap warnings', () => {
        const mesh = new HalfEdgeMesh();
        const warnings = collectWarnings(mesh);
        const { v1, v3 } = buildSquare(mesh);

        // splitFace path (common face diagonal).
        sketchDrawSegment(mesh, v1, v3);
        expect(mesh.faces.size).toBe(2);

        // Inscribed loop in one half → detectFace + H2 free-sketch
        // walk + hole routing.
        const w1 = mesh.addVertex(new Vector3(0.6, 0.2, 0));
        const w2 = mesh.addVertex(new Vector3(0.8, 0.2, 0));
        const w3 = mesh.addVertex(new Vector3(0.8, 0.4, 0));
        sketchDrawSegment(mesh, w1, w2);
        sketchDrawSegment(mesh, w2, w3);
        sketchDrawSegment(mesh, w3, w1);

        expect(warnings.filter((w) => w.includes('step-cap guard'))).toEqual([]);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('crossing strokes + erase (deleteEntities): zero step-cap warnings', () => {
        const mesh = new HalfEdgeMesh();
        const warnings = collectWarnings(mesh);

        // Two crossing strokes (splitEdgesBySegment + wire chains),
        // then a triangle that closes a face against them.
        const a1 = mesh.addVertex(new Vector3(0, 0, 0));
        const a2 = mesh.addVertex(new Vector3(2, 2, 0));
        sketchDrawSegment(mesh, a1, a2);
        const b1 = mesh.addVertex(new Vector3(0, 2, 0));
        const b2 = mesh.addVertex(new Vector3(2, 0, 0));
        sketchDrawSegment(mesh, b1, b2);
        sketchDrawSegment(mesh, a1, b1);

        // Erase one stroke's remains — exercises deleteEntities walks.
        const someEdge = [...mesh.halfEdges.values()][0];
        mesh.deleteEntities(new Set([someEdge.id]));

        expect(warnings.filter((w) => w.includes('step-cap guard'))).toEqual([]);
    });
});
