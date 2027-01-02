/**
 * ADR-004 Phase 1 — Flip Grain (per-face).
 *
 * A ruled quad's `surface.railA`/`surface.railB` pair picks one of two
 * opposite-edge pairs on the face's outer loop as "rails"; the other
 * opposite pair becomes "rulings". Flipping grain swaps which pair is
 * rails vs rulings — equivalently, rotates the ruling direction 90°.
 *
 * Rail convention (from `FaceSurface.ts`): walking the CCW outer loop,
 * rail A goes u=0→1 and rail B goes u=1→0. On a CCW loop of four edges
 * `[e0, e1, e2, e3]`, the default assignment is `railA=e0`, `railB=e2`;
 * `e0` and `e2` are opposite and walk in opposite directions along the
 * loop, which matches the convention. Flipping gives `railA=e1`,
 * `railB=e3` — also a matching opposite pair on the same CCW loop, no
 * `.twin` indirection needed.
 *
 * Only ruled quads (outer loop of exactly 4 half-edges, `surface.kind
 * === 'ruled'`) whose rails are straight are eligible: a flip makes the
 * rails rulings, and a ruling is straight. Everything else in the selection — tris,
 * n-gons, planar-descriptor quads, non-face IDs — is silently skipped.
 *
 * Planar-descriptor quads (legacy data: `surface.kind === 'planar'` on
 * a 4-edge face) are **skipped** in Phase 1. Auto-promoting them to
 * ruled would be a silent data migration on an unrelated operation; we
 * keep this op narrow and let a dedicated migration (or the normal
 * quad-creation path) upgrade them instead.
 *
 * @see ADR-004
 * @see plan 004
 */
import type { Face, HalfEdgeMesh } from './HalfEdgeMesh';

/** @internal */
export interface FlipFaceGrainResult {
    /** Number of faces whose rail assignment was actually swapped. */
    flippedFaceCount: number;
}

/**
 * Whether {@link flipFaceGrain} would flip any face of `selection`: the
 * same test it makes per face, without changing the mesh.
 * @internal
 */
export function hasGrainFlippableFace(mesh: HalfEdgeMesh, selection: ReadonlySet<string>): boolean {
    for (const id of selection) {
        const face = mesh.faces.get(id);
        if (face && isGrainFlippable(mesh, face)) return true;
    }
    return false;
}

/**
 * A ruled quad: a face {@link flipFaceGrain} flips. The ruled surface
 * descriptor is defined only over the outer boundary, the loop
 * `getFaceHalfEdges(face)` reads by default.
 */
function isGrainFlippable(mesh: HalfEdgeMesh, face: Face): boolean {
    return face.surface.kind === 'ruled' && mesh.getFaceHalfEdges(face).length === 4 && railsCanBeRulings(face);
}

/**
 * Whether a ruled face's rails could become its rulings: both straight.
 * A ruling is a straight line (validator rule 7b), so a face whose rails
 * are arcs or curves, as on a swept circle's wall, has one grain only.
 * @internal
 */
export function railsCanBeRulings(face: Face): boolean {
    const s = face.surface;
    return s.kind === 'ruled' && s.railA.curve.type === 'line' && s.railB.curve.type === 'line';
}

/**
 * Flip grain on every eligible ruled quad in the selection.
 *
 * Selection entries that aren't face IDs, or that reference faces which
 * aren't ruled quads, are silently skipped. This mirrors
 * `mergeTriangles` — the caller hands us a mixed selection and we do the
 * right thing per face.
 *
 * Eligibility (must all hold):
 *   1. The ID is a face ID (`mesh.faces.has(id)`).
 *   2. The face has a ruled surface descriptor (`surface.kind === 'ruled'`).
 *   3. The face's outer loop has exactly 4 half-edges.
 *
 * @param mesh The half-edge mesh to mutate.
 * @param selection Set of entity IDs. Non-face IDs are ignored.
 * @returns How many faces were actually flipped.
 * @internal
 */
export function flipFaceGrain(
    mesh: HalfEdgeMesh,
    selection: Set<string>,
): FlipFaceGrainResult {
    let flippedFaceCount = 0;

    for (const id of selection) {
        const face = mesh.faces.get(id);
        if (!face) continue; // non-face ID — skip silently
        if (!isGrainFlippable(mesh, face) || face.surface.kind !== 'ruled') continue;
        const edges = mesh.getFaceHalfEdges(face);

        // Swap rail assignment: (edges[0], edges[2]) <-> (edges[1], edges[3]).
        // The face's outer loop is canonical; both opposite-edge pairs
        // are on this loop and already respect the CCW u-direction
        // convention (A goes forward, B goes backward along the loop).
        //
        // We don't rely on edges[0] being the *current* railA — we
        // flip based on which pair contains the current railA. That
        // makes the function an involution regardless of where
        // `outerLoop` points.
        const s = face.surface;
        const currentA = s.railA;
        const currentB = s.railB;

        // Find currentA's index in the loop; its partner is (idx+2)%4.
        const idxA = edges.indexOf(currentA);
        const idxB = edges.indexOf(currentB);

        // Defensive: if either rail isn't on the current outer loop, or
        // they're not opposite, the descriptor is stale/corrupt. Don't
        // silently "fix" it here — just skip and let the validator
        // catch it.
        if (idxA < 0 || idxB < 0) continue;
        if ((idxA + 2) % 4 !== idxB) continue;

        // Pick the *other* opposite pair (the one currentA isn't part
        // of). The two possible pairs on a 4-edge loop are
        // {edges[0], edges[2]} and {edges[1], edges[3]}; flipping
        // alternates between them. To keep the operation a strict
        // involution — flip twice returns the identical railA/railB —
        // always label the smaller-indexed edge in the new pair as
        // railA. This also respects the u=0→1 convention: on a CCW
        // loop, edges[0] and edges[1] both walk forward around the
        // loop, so assigning the forward-walker at the smaller index
        // to railA keeps parameterization consistent.
        const pairStart = (idxA + 1) % 2; // 0 when idxA∈{1,3}; 1 when idxA∈{0,2}
        const newRailA = edges[pairStart];
        const newRailB = edges[pairStart + 2];

        face.surface = {
            kind: 'ruled',
            railA: newRailA,
            railB: newRailB,
        };

        flippedFaceCount++;
    }

    return { flippedFaceCount };
}
