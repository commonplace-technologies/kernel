import { Vector3 } from '../math/linear';
import { addedSince, markPresence } from './PresenceMark';
import { isDetachedWire, releaseFromRing, removeFromRing, writeRingFromThreading } from './VertexRing';
import { facesAroundVertexRegion, faceRegionWires } from './FaceRegion';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import type { Vertex, HalfEdge, Face } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { collectVertexFans, isRingCorruption, edgeStoresRadialRing } from './RadialRingCore';
import { invalidateFaceSimpleCache } from './MeshFaceSimple';

// ---------------------------------------------------------------------------
// Result types
// ---------------------------------------------------------------------------

/** @internal */
export interface MEVResult {
    vertex: Vertex;
    edge: HalfEdge;
}

/** @internal */
export interface MEFResult {
    edge: HalfEdge;
    /**
     * The face MEF *created*, or `null` when the operation closed no loop
     * (a pure wire bridge between two open chains creates an edge and no
     * face — the `F += 1` half of MEF's Euler delta does not fire).
     *
     * Contract: a non-null value is ALWAYS live in `mesh.faces` and is
     * ALWAYS a face that did not exist before the call. MEF never
     * synthesizes a placeholder `Face`, and never reports a pre-existing
     * face as "the new face".
     */
    face: Face | null;
    /**
     * Every face that appeared during the operation, in `mesh.faces`
     * iteration order. Normally length 1 (MEF is `F += 1`); length 0 for
     * the no-loop-closed wire bridge. Length ≥ 2 means the underlying
     * `detectFace` cascade closed more than one region on a single edge
     * insertion — i.e. the call was NOT a single MEF and the Euler delta
     * `E += 1, F += 1` does not describe it. Callers that need the
     * operator's algebraic guarantee should check this.
     */
    createdFaces: Face[];
}

/** @internal */
export interface KEFResult {
    survivingFace: Face;
}

/** @internal */
export interface KVEResult {
    mergedEdge: HalfEdge;
}

/** @internal */
export interface KEMRResult {
    /** The face that now contains both an outer loop and an inner ring. */
    face: Face;
}

/** @internal */
export interface MEKRResult {
    /** The new half-edge connecting the outer boundary vertex to the inner ring vertex. */
    edge: HalfEdge;
    /** The face whose inner ring was absorbed into the outer boundary. */
    face: Face;
}

// ---------------------------------------------------------------------------
// Validation helpers
// ---------------------------------------------------------------------------

function assertVertexExists(mesh: HalfEdgeMesh, vertexId: string, label: string): Vertex {
    const v = mesh.vertices.get(vertexId);
    if (!v) {
        throw new Error(`${label}: vertex ${vertexId} does not exist in mesh`);
    }
    return v;
}

function assertEdgeExists(mesh: HalfEdgeMesh, edgeId: string, label: string): HalfEdge {
    const he = mesh.halfEdges.get(edgeId);
    if (!he) {
        throw new Error(`${label}: half-edge ${edgeId} does not exist in mesh`);
    }
    return he;
}

function runPostcondition(mesh: HalfEdgeMesh, validate: boolean, label: string): void {
    if (!validate) return;
    const errors = validateMesh(mesh);
    if (errors.length > 0) {
        throw new Error(`${label} postcondition failure:\n  ${errors.join('\n  ')}`);
    }
}

function getVertexDegree(mesh: HalfEdgeMesh, v: Vertex): number {
    let degree = 0;
    const h0 = v.halfEdge;
    if (!h0) return 0;
    // Bounded rotation walk (see
    // HalfEdgeMesh.warnStepCapExceeded). A rho-corrupted rotation
    // (`h.twin.next` chain that never returns to `v.halfEdge`) spun
    // this forever. On overrun, return the over-count as-is: it
    // exceeds any valid degree, so degree-gated callers (KVE's
    // `degree === 2` precondition) refuse the op instead of operating
    // on a corrupted fan.
    //
    // ADR-110 phase 2 — every fan at `v` (D4). A ring that does not close
    // warns and returns more than any valid degree.
    const maxSteps = mesh.loopWalkBound();
    try {
        for (const fan of collectVertexFans(v, maxSteps, 'getVertexDegree')) degree += fan.length;
    } catch (e) {
        if (!isRingCorruption(e)) throw e;
        mesh.warnStepCapExceeded(/* internal */ `getVertexDegree: vertex ${v.id} rotation`, maxSteps);
        return maxSteps + 1;
    }
    return degree;
}

// ---------------------------------------------------------------------------
// Loop / ring helpers
// ---------------------------------------------------------------------------

/**
 * Find a half-edge on `face` that starts at `vertex` (i.e., the previous
 * half-edge in the loop has `vertex` as its destination, so `he.prev.vertex === vertex`
 * and `he` is the outgoing half-edge from `vertex` on this face loop).
 */
function findOutgoingOnFace(
    mesh: HalfEdgeMesh,
    face: Face,
    vertex: Vertex,
): HalfEdge | null {
    for (const he of mesh.halfEdges.values()) {
        if (he.face === face && he.twin && he.twin.vertex === vertex) {
            return he;
        }
    }
    return null;
}

/**
 * Determine whether two half-edges (both on the same face) belong to the
 * same boundary loop or different loops (outer vs inner ring).
 */
function sameLoop(a: HalfEdge, b: HalfEdge, maxSteps: number): boolean {
    let h: HalfEdge | null = a;
    let steps = 0;
    do {
        if (h === b) return true;
        h = h!.next;
        steps++;
    } while (h && h !== a && steps < maxSteps);
    return false;
}

// ---------------------------------------------------------------------------
// Euler Operators
// ---------------------------------------------------------------------------

/**
 * Make Edge-Vertex (MEV): Create a new vertex connected to an existing vertex
 * by a new edge. This is the fundamental operator for extending wireframes.
 *
 * Euler formula effect: V += 1, E += 1 (V - E + F unchanged).
 *
 * @param mesh - The half-edge mesh to mutate.
 * @param fromVertexId - ID of the existing vertex to extrude from.
 * @param position - World-space position for the new vertex.
 * @param validate - When true, run MeshValidator after the operation.
 * @returns The newly created vertex and edge.
 * @internal
 */
export function MEV(
    mesh: HalfEdgeMesh,
    fromVertexId: string,
    position: Vector3,
    validate = false
): MEVResult {
    // Precondition: fromVertex exists
    const fromVertex = assertVertexExists(mesh, fromVertexId, 'MEV');

    // Perform the topology mutation
    const { edge, vertex } = mesh.makeEdgeVertex(fromVertex, position);

    // Postcondition
    runPostcondition(mesh, validate, 'MEV');

    return { vertex, edge };
}

/**
 * Make Edge-Face (MEF): Connect two vertices that share a common face boundary,
 * splitting the face into two. If no face exists yet (wireframe case), the
 * edge is created and face detection runs automatically.
 *
 * Euler formula effect: E += 1, F += 1 (V - E + F unchanged).
 *
 * The `F += 1` half is conditional on the insertion actually closing a
 * loop: bridging two open wire chains is `E += 1, F += 0` (still Euler-
 * consistent — the connected-component count `C` drops by one, so
 * `V − E + F − H = 2(C − G)` balances). `MEFResult.face` is `null` in
 * exactly that case, and is otherwise the face that did not exist before
 * the call — determined by diffing `mesh.faces` membership, never by
 * fabricating a `Face`.
 *
 * @param mesh - The half-edge mesh to mutate.
 * @param v1Id - ID of the first vertex.
 * @param v2Id - ID of the second vertex.
 * @param validate - When true, run MeshValidator after the operation.
 * @returns The new edge, the created face (or `null` — see
 *          {@link MEFResult}), and every face the operation created.
 * @internal
 */
export function MEF(
    mesh: HalfEdgeMesh,
    v1Id: string,
    v2Id: string,
    validate = false
): MEFResult {
    // Precondition: both vertices exist
    const v1 = assertVertexExists(mesh, v1Id, 'MEF');
    const v2 = assertVertexExists(mesh, v2Id, 'MEF');

    if (v1Id === v2Id) {
        throw new Error('MEF: v1 and v2 must be different vertices');
    }

    // Precondition: an edge between them must not already exist
    const existing = mesh.findHalfEdge(v1, v2);
    if (existing) {
        throw new Error(`MEF: edge already exists between ${v1Id} and ${v2Id}`);
    }

    // Snapshot face identity BEFORE the mutation. `mesh.faces` membership
    // is the only reliable "which face is new" signal:
    //   - the `splitFace` path keeps the ORIGINAL `Face` object for one
    //     half of the split loop and mints a fresh one for the chord's own
    //     side, so object identity distinguishes them but the edge's `face`
    //     pointer alone does not tell you which is which;
    //   - the `detectFace` path mints new faces and DELETES any face its
    //     new cycle consumed, so a face reachable from the new edge may be
    //     brand new, pre-existing, or (for the object the caller of a prior
    //     op still holds) already evicted from the mesh.
    // The pre-op key set answers all three cases without heuristics (a
    // presence mark: the key set, without copying every id).
    const faceIdsBefore = markPresence(mesh, 'faces');
    let edge: HalfEdge;
    let createdFaces: Face[];
    let isCreated: (f: Face | null | undefined) => f is Face;
    try {
        // Perform the topology mutation (makeFaceEdge handles face detection)
        edge = mesh.makeFaceEdge(v1, v2);

        // Faces that appeared during the mutation. Live-and-absent-before is
        // the definition of "created"; the identity check (`get(id) === f`)
        // additionally refuses any object that is no longer the mesh's own
        // entry for that id.
        createdFaces = addedSince(mesh, 'faces', faceIdsBefore);
        const created = new Set(createdFaces);
        isCreated = (f: Face | null | undefined): f is Face => !!f && created.has(f);
    } finally {
        faceIdsBefore.release();
    }

    // Prefer a created face the new edge actually bounds — that is the
    // face MEF made. `edge.face` first: `splitFace` returns the chord
    // half-edge whose own side carries the newly minted face, so this
    // resolves the dominant path in one test. Fall back to the twin side
    // (the `detectFace` path can close the cycle on either side), then to
    // an unambiguous single creation elsewhere in the mesh (a cycle that
    // detectFace closed without the new edge on its loop).
    //
    // If nothing was created, `face` is null — MEF made an edge and no
    // face. Reporting a pre-existing face here (the pre-fix behavior's
    // `edge.face || edge.twin.face` fallback) would be a lie, and
    // synthesizing an `{ id: 'none' }` Face — as the pre-fix code did
    // when both sides were faceless — handed callers a phantom entity
    // that reads and writes fine but is in no mesh.
    let newFace: Face | null = null;
    if (isCreated(edge.face)) newFace = edge.face;
    else if (edge.twin && isCreated(edge.twin.face)) newFace = edge.twin.face;
    else if (createdFaces.length === 1) newFace = createdFaces[0];

    // Postcondition
    runPostcondition(mesh, validate, 'MEF');

    return { edge, face: newFace, createdFaces };
}

/**
 * Kill Edge-Face (KEF): Remove an edge shared by two faces, merging them into
 * one face. This is the inverse of MEF.
 *
 * Euler formula effect: E -= 1, F -= 1 (V - E + F unchanged).
 *
 * Thin wrapper over `mesh.killEdge` — the single edge-dissolve splice
 * (null-tolerant open-boundary handling, dying-loop reassignment, loop
 * root / vertex-pointer rescue, spatial-index hygiene, and the survivor's
 * simple-cache invalidation all live there). KEF adds the throwing
 * preconditions and the optional validate postcondition.
 *
 * @param mesh - The half-edge mesh to mutate.
 * @param edgeId - ID of the half-edge to remove. Must border two distinct
 *                 faces, and neither side may be a self-loop (monogon
 *                 boundary — e.g. a `makeCircleEdge` cap circle).
 * @param validate - When true, run MeshValidator after the operation.
 * @returns The surviving face (the named half-edge's own face) after the merge.
 * @internal
 */
export function KEF(
    mesh: HalfEdgeMesh,
    edgeId: string,
    validate = false
): KEFResult {
    const he = assertEdgeExists(mesh, edgeId, 'KEF');

    // Precondition: edge must have a twin
    if (!he.twin) {
        throw new Error(`KEF: half-edge ${edgeId} has no twin`);
    }

    const twin = he.twin;

    // Precondition: both half-edges must border faces
    if (!he.face) {
        throw new Error(`KEF: half-edge ${edgeId} has no adjacent face`);
    }
    if (!twin.face) {
        throw new Error(`KEF: twin of half-edge ${edgeId} has no adjacent face`);
    }

    // Precondition: must be two distinct faces
    if (he.face === twin.face) {
        throw new Error(`KEF: both sides of edge ${edgeId} belong to the same face`);
    }
    // ADR-110 Q3 — an edge another face stands on is not killed under it.
    if (edgeStoresRadialRing(he)) {
        throw new Error(`KEF: edge ${edgeId} carries another face`);
    }

    const survivingFace = he.face;

    if (!mesh.killEdge(he)) {
        // The preconditions above cover every other refusal, so the only
        // remaining false path is killEdge's self-loop (monogon) bail.
        throw new Error(
            `KEF: edge ${edgeId} bounds a single-edge (monogon) loop; ` +
            `dissolving it would leave the merged face without a coherent boundary`
        );
    }

    // Postcondition
    runPostcondition(mesh, validate, 'KEF');

    return { survivingFace };
}

/**
 * Kill Vertex-Edge (KVE): Remove a degree-2 vertex, merging its two incident
 * edges into one. This is the inverse of MEV.
 *
 * Euler formula effect: V -= 1, E -= 1 (V - E + F unchanged).
 *
 * @param mesh - The half-edge mesh to mutate.
 * @param vertexId - ID of the vertex to remove. Must have exactly degree 2.
 * @param validate - When true, run MeshValidator after the operation.
 * @returns The merged edge that now spans the two neighbors.
 * @internal
 */
export function KVE(
    mesh: HalfEdgeMesh,
    vertexId: string,
    validate = false
): KVEResult {
    const v = assertVertexExists(mesh, vertexId, 'KVE');

    // Precondition: vertex must have degree 2
    const degree = getVertexDegree(mesh, v);
    if (degree !== 2) {
        throw new Error(`KVE: vertex ${vertexId} has degree ${degree}, expected 2`);
    }

    // Capture the outgoing half-edge that will survive (h_in extends to cover h_out)
    const h_out = v.halfEdge!;
    const h_in = h_out.prev!;

    // h_in is the surviving edge after killVertex extends it
    const success = mesh.killVertex(v);
    if (!success) {
        throw new Error(`KVE: mesh.killVertex failed for vertex ${vertexId}`);
    }

    // h_in now spans from its original origin to h_out's original destination
    const mergedEdge = h_in;

    // Postcondition
    runPostcondition(mesh, validate, 'KVE');

    return { mergedEdge };
}

/**
 * Kill Edge, Make Ring (KEMR): Remove an edge whose both half-edges belong
 * to the SAME face, splitting the face boundary into two loops — an outer
 * boundary and an inner ring (hole). The face keeps both loops.
 *
 * Euler formula effect: E -= 1, R += 1 (V - E + F unchanged when counting
 * rings as part of the Euler formula: V - E + F - (L - F) = 2 where L is
 * the number of boundary loops).
 *
 * @param mesh - The half-edge mesh to mutate.
 * @param edgeId - ID of a half-edge of the edge to remove. Both half-edges
 *                 must belong to the same face.
 * @param validate - When true, run MeshValidator after the operation.
 * @returns The face that now contains an inner ring.
 * @internal
 */
export function KEMR(
    mesh: HalfEdgeMesh,
    edgeId: string,
    validate = false
): KEMRResult {
    const he = assertEdgeExists(mesh, edgeId, 'KEMR');

    // Precondition: edge must have a twin
    if (!he.twin) {
        throw new Error(`KEMR: half-edge ${edgeId} has no twin`);
    }
    const twin = he.twin;

    // ADR-109 phase 4 — a bridge is a wire lying in the face, in the vertex
    // rings and in no face loop (MEKR above). Removing it takes it out of
    // both rings; the face's loops are as they were, and the ring it joined
    // to the outline counts as a hole again.
    if (isDetachedWire(he)) {
        const host = facesAroundVertexRegion(mesh, twin.vertex, 'KEMR')
            .find((f) => faceRegionWires(mesh, f).has(he)) ?? null;
        if (!host) {
            throw new Error(`KEMR: half-edge ${edgeId} has no adjacent face (a wire lying in no face)`);
        }
        removeFromRing(he);
        removeFromRing(twin);
        for (const [v, out] of [[twin.vertex, he], [he.vertex, twin]] as const) {
            if (v.halfEdge === out) v.halfEdge = out.rotationNext && out.rotationNext !== out ? out.rotationNext : null;
        }
        mesh.halfEdges.delete(he.id);
        mesh.halfEdges.delete(twin.id);
        mesh.spatialIndex.remove(he.id);
        mesh.spatialIndex.remove(twin.id);
        invalidateFaceSimpleCache(mesh, host);
        runPostcondition(mesh, validate, 'KEMR');
        return { face: host };
    }

    // Precondition: both half-edges must belong to the same face
    if (!he.face) {
        throw new Error(`KEMR: half-edge ${edgeId} has no adjacent face`);
    }
    if (!twin.face) {
        throw new Error(`KEMR: twin of half-edge ${edgeId} has no adjacent face`);
    }
    if (he.face !== twin.face) {
        throw new Error(
            `KEMR: half-edges of edge ${edgeId} belong to different faces ` +
            `(${he.face.id} and ${twin.face.id}). Use KEF for that case.`
        );
    }

    const face = he.face;

    // Precondition: the edge must not be a bridge (removing it must produce
    // exactly two loops, not disconnect a single loop into fragments).
    // If both he and twin are on the same loop, removing the edge splits
    // that loop into two. If they're already on different loops, something
    // is wrong (they share a face but are on different loops — which would
    // mean removing the edge disconnects the ring from the boundary).
    //
    // For KEMR, they MUST be on the same loop — the operation splits one
    // loop into two.
    if (!sameLoop(he, twin, mesh.halfEdges.size)) {
        throw new Error(
            `KEMR: half-edge ${edgeId} and its twin are already on different loops of face ${face.id}. ` +
            `Cannot split into two loops.`
        );
    }

    // Cache neighbors before unlinking
    const hePrev = he.prev!;
    const heNext = he.next!;
    const twinPrev = twin.prev!;
    const twinNext = twin.next!;

    // KEMR splits the face's single loop into outer +
    // inner ring; both loops have new walks. Invalidate before the
    // splice so the next read recomputes.
    invalidateFaceSimpleCache(mesh, face);

    // Relink: skip both half-edges
    // he goes from A -> B (he.twin.vertex = A, he.vertex = B)
    // twin goes from B -> A (twin.twin.vertex = B, twin.vertex = A)
    //
    // Before: ... -> hePrev -> he -> heNext -> ...
    //         ... -> twinPrev -> twin -> twinNext -> ...
    // After:  ... -> hePrev -> twinNext -> ... (one loop)
    //         ... -> twinPrev -> heNext -> ... (other loop)
    releaseFromRing(he); // ADR-109 phase 4: a detached ring predecessor is not rewritten from the threading
    releaseFromRing(twin);
    hePrev.next = twinNext;
    twinNext.prev = hePrev;

    twinPrev.next = heNext;
    heNext.prev = twinPrev;
    writeRingFromThreading([hePrev, twinPrev]); // ADR-109 phase 1

    // Update face's halfEdge pointer to point to the outer loop.
    // We'll point it to twinNext (part of one loop) — the other loop
    // (starting at heNext) becomes the inner ring.
    //
    // ADR-006: register the new inner ring in `face.innerLoops` so
    // the validator (rule 8), trim-aware tessellation, and downstream
    // operations actually see the hole. Without this the face looks
    // solid to every holes-aware consumer even though topologically
    // it has a ring. `heNext` is a half-edge on the inner ring (the
    // loop that was split off when we removed `he` and `twin`).
    face.outerLoop = twinNext;
    face.innerLoops.push(heNext);

    // Update vertex halfEdge pointers if they pointed to the removed edges
    const vA = twin.vertex; // origin of he (he goes from vA to vB)
    const vB = he.vertex;   // destination of he
    if (vA.halfEdge === he) {
        vA.halfEdge = twinNext !== twin ? twinNext : null;
    }
    if (vB.halfEdge === twin) {
        vB.halfEdge = heNext !== he ? heNext : null;
    }

    // Remove the edge pair from the mesh AND the spatial index (the
    // splitEdge-patch discipline, 2026-05-27: every halfEdges.delete
    // pairs with a spatialIndex.remove). Then reindex the face — its
    // outer loop just shrank to exclude the split-off ring, so the
    // indexed centroid (computed from the outer-loop walk) has moved.
    mesh.halfEdges.delete(he.id);
    mesh.halfEdges.delete(twin.id);
    mesh.spatialIndex.remove(he.id);
    mesh.spatialIndex.remove(twin.id);
    mesh.reindexFace(face);

    // Postcondition — KEMR now runs the SAME full-mesh
    // `runPostcondition` hook as the other five operators. The bespoke
    // two-loop check this replaces predated validator rule 8 (inner-loop
    // structure: each inner loop closes and references its face) — its
    // "the validator doesn't yet understand multi-loop faces" premise is
    // stale, and the full validator additionally catches damage outside
    // the two loops (twin integrity, vertex pointers, spatial rules)
    // that the local check could not see.
    runPostcondition(mesh, validate, 'KEMR');

    return { face };
}

/**
 * Make Edge, Kill Ring (MEKR): Create a new edge connecting a vertex on the
 * outer boundary of a face to a vertex on an inner ring of the same face —
 * a bridge. This is the inverse of KEMR.
 *
 * ADR-109 phase 4: the bridge is a wire lying in the face, in the vertex
 * rings and in no face loop. It goes into each end's ring in the face's
 * sector there (between the loop's arriving half-edge's twin and the loop's
 * way out), and the face's loops are untouched: the ring stays an inner
 * loop, and the Euler–Poincaré count skips it (decision, 2026-10-04,
 * `FaceRegion.effectiveHoleCount`).
 *
 * Euler formula effect: E += 1, H −= 1 (V − E + F − H unchanged).
 *
 * @param mesh - The half-edge mesh to mutate.
 * @param outerVertexId - ID of a vertex on the outer boundary of the face.
 * @param innerVertexId - ID of a vertex on the inner ring of the face.
 * @param faceId - ID of the face containing both loops.
 * @param validate - When true, run MeshValidator after the operation.
 * @returns The new edge and the face whose ring it joins to the outline.
 * @internal
 */
export function MEKR(
    mesh: HalfEdgeMesh,
    outerVertexId: string,
    innerVertexId: string,
    faceId: string,
    validate = false
): MEKRResult {
    const outerVertex = assertVertexExists(mesh, outerVertexId, 'MEKR');
    const innerVertex = assertVertexExists(mesh, innerVertexId, 'MEKR');

    if (outerVertexId === innerVertexId) {
        throw new Error('MEKR: outerVertex and innerVertex must be different');
    }

    const face = mesh.faces.get(faceId);
    if (!face) {
        throw new Error(`MEKR: face ${faceId} does not exist in mesh`);
    }
    if (!face.outerLoop) {
        throw new Error(`MEKR: face ${faceId} has no halfEdge`);
    }

    const outerOut = findOutgoingOnFace(mesh, face, outerVertex);
    if (!outerOut) {
        throw new Error(`MEKR: vertex ${outerVertexId} is not on face ${faceId}`);
    }
    const innerOut = findOutgoingOnFace(mesh, face, innerVertex);
    if (!innerOut) {
        throw new Error(`MEKR: vertex ${innerVertexId} is not on face ${faceId}`);
    }
    if (sameLoop(outerOut, innerOut, mesh.halfEdges.size)) {
        throw new Error(
            `MEKR: vertices ${outerVertexId} and ${innerVertexId} are on the same boundary loop of face ${faceId}. ` +
            `They must be on different loops (one outer, one inner ring).`
        );
    }

    // The face's sector at each end: between the arriving loop half-edge's
    // twin and the loop's way out (`outerOut` / `innerOut`).
    const outerPrev = outerOut.prev!;
    const innerPrev = innerOut.prev!;
    const { h1: newHe, h2: newTwin } = mesh.createHalfEdgePair(outerVertex, innerVertex);
    for (const [arrival, out] of [[outerPrev, newHe], [innerPrev, newTwin]] as const) {
        const t = arrival.twin!;
        out.rotationNext = t.rotationNext;
        t.rotationNext = out;
    }
    invalidateFaceSimpleCache(mesh, face);

    runPostcondition(mesh, validate, 'MEKR');

    return { edge: newHe, face };
}
