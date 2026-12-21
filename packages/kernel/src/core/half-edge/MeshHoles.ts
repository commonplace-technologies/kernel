/**
 * MeshHoles — punching and filling inner loops.
 *
 * Plan 122 H7: moved out of `HalfEdgeMesh.ts` unchanged, as free functions
 * over the mesh. The class keeps a delegating method for each one that
 * was public, for one release.
 */
import { isAdmissibleLoopLength } from './ShortCurvedLoop';
import type { HalfEdgeMesh, HalfEdge, Face } from './HalfEdgeMesh';
import { invalidateFaceSimpleCache } from './MeshFaceSimple';

/**
 * Attach a closed half-edge loop as an inner loop (hole) of a face.
 * All half-edges in the loop (walked via `.next`) get `face` set to
 * `face`; the loop's start is appended to `face.innerLoops`.
 *
 * Per ADR-006, inner loops are wound *opposite* to the face's outer
 * loop (CW when the outer is CCW from the positive side). This
 * orientation is not enforced here — callers are expected to pass a
 * correctly wound loop. Validation lands in H4.
 *
 * ADR-026 4c-0: a loop of fewer than three edges is admitted when
 * every edge is curved (a full-circle arc self-loop, a two-arc lens);
 * a straight self-loop or straight digon still throws "loop too
 * short". See `ShortCurvedLoop.isAdmissibleLoopLength`.
 *
 * Does not re-index the face; centroid is unchanged by inner-loop
 * addition (centroid comes from outer-loop vertices).
 *
 * @throws If the loop is not closed or any half-edge lacks `.next`.
 * @returns Index of the newly added inner loop in `face.innerLoops`.
 *
 * @internal
 */
export function punchHole(mesh: HalfEdgeMesh, face: Face, innerLoopStart: HalfEdge): number {
    // Walk and verify closed; collect edges.
    const edges: HalfEdge[] = [];
    const visited = new Set<HalfEdge>();
    let h: HalfEdge = innerLoopStart;
    const maxSteps = mesh.loopWalkBound();
    for (let i = 0; i < maxSteps; i++) {
        if (visited.has(h)) {
            if (h === innerLoopStart) break;
            throw new Error('punchHole: loop revisits a half-edge that is not the start');
        }
        visited.add(h);
        edges.push(h);
        if (!h.next) throw new Error('punchHole: loop has null `.next`');
        h = h.next;
        if (h === innerLoopStart) break;
    }
    // ADR-026 4c-0: a 1- or 2-edge loop is admissible when every
    // edge is curved (a full-circle arc monogon, a two-arc lens).
    if (!isAdmissibleLoopLength(edges)) {
        throw new Error(`punchHole: loop too short (${edges.length} edges)`);
    }
    if (h !== innerLoopStart) {
        throw new Error('punchHole: loop did not close within the loop-walk bound');
    }
    for (const e of edges) e.face = face;
    face.innerLoops.push(innerLoopStart);
    // `punchHole` only mutates inner loops, not the
    // outer loop. The outer-loop simplicity check is unaffected,
    // but invalidate defensively in case the validator ever
    // extends rule 13 to inner loops (out of scope here).
    invalidateFaceSimpleCache(mesh, face);
    return face.innerLoops.length - 1;
}

/**
 * Remove an inner loop (hole) from a face. The half-edges of the
 * loop have their `face` set to `null` (they become boundary / wire
 * edges).
 *
 * Does not delete the half-edges themselves. Callers that want to
 * fully remove the loop's edges should follow up with `killEdge`
 * or `deleteEntities` on the resulting wire edges.
 *
 * @param face - The face to modify.
 * @param innerLoopIndex - Index into `face.innerLoops`.
 * @throws If `innerLoopIndex` is out of range.
 *
 * @internal
 */
export function fillHole(mesh: HalfEdgeMesh, face: Face, innerLoopIndex: number): void {
    if (innerLoopIndex < 0 || innerLoopIndex >= face.innerLoops.length) {
        throw new Error(
            `fillHole: index ${innerLoopIndex} out of range (innerLoops.length = ${face.innerLoops.length})`
        );
    }
    const start = face.innerLoops[innerLoopIndex];

    // Two-phase: walk and validate the loop FIRST, then mutate.
    // Previously the single pass could silently stop on a broken
    // loop (null `.next` or non-closing traversal) while still
    // splicing the entry out of `innerLoops`, leaving orphaned
    // half-edges with `face === face` but no loop registered —
    // latent topology corruption. Mirror `punchHole`'s pattern
    // so a malformed loop throws before any state changes.
    const edges: HalfEdge[] = [];
    const visited = new Set<HalfEdge>();
    let h: HalfEdge = start;
    const maxSteps = mesh.loopWalkBound();
    for (let i = 0; i < maxSteps; i++) {
        if (visited.has(h)) {
            if (h === start) break;
            throw new Error('fillHole: loop revisits a half-edge that is not the start');
        }
        visited.add(h);
        edges.push(h);
        if (!h.next) throw new Error('fillHole: loop has null `.next`');
        h = h.next;
        if (h === start) break;
    }
    if (!isAdmissibleLoopLength(edges)) {
        throw new Error(`fillHole: loop too short (${edges.length} edges)`);
    }
    if (h !== start) {
        throw new Error('fillHole: loop did not close within the loop-walk bound');
    }

    for (const e of edges) e.face = null;
    face.innerLoops.splice(innerLoopIndex, 1);
    // Symmetrically with punchHole, invalidate the
    // cache on fillHole (inner-loop change doesn't affect outer-
    // loop simplicity today, but the cache is cheap to reset).
    invalidateFaceSimpleCache(mesh, face);
}
