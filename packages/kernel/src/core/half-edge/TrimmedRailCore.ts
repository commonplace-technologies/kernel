/**
 * ADR-026 §G — the eager core of the `trimmed-rail` face kind.
 *
 * Only what first paint needs: the implementation's interface, its
 * lookup through the developed-arc chunk's registry, and the typed
 * fallbacks used while that chunk loads. The implementation (validator
 * rule 21, the ADR-043 policy, the render emitter, the pick) is
 * `TrimmedRail.ts`, lazy — the same split `HostPatchCore.ts` makes, for
 * the same reason (the first-paint budget).
 *
 * Until the implementation is registered:
 *  - rule 21 reports `trimmed-rail not loaded` (never a silent pass);
 *  - the ADR-043 policy refuses every edit on such a face;
 *  - the render path fills the face by its boundary (the planar path)
 *    and the pick misses it; the load is started, nothing throws.
 *
 * A mesh acquires a `trimmed-rail` face by deserializing one (which
 * starts the load) or from the BSP re-fit, which is lazy itself.
 * @internal
 */
import type { Ray, Vector3 } from '../math/linear';
import type { Face, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import type { EditAnalysis, FaceKindInvariantPolicy, TopologyEdit } from './FaceKindInvariantPolicy';
import { developedArcImplOrNull } from './DevelopedArcCore';
import type { TrimmedRailOffsetImpl } from './TrimmedRailOffset';
import type { RailPairValue } from '../math/RailPairSurface';
import { type ChordDeviation } from './RenderDeviation';
import type { RegionMeasure } from './TrimmedPatchCore';
import type { SurfaceMoments } from './SurfaceMoments';
import { say, sentences } from '../messages/say';

/**
 * The lazily-loaded implementation.
 * @internal
 */
export interface TrimmedRailImpl {
    /** Validator rule 21. */
    validateTrimmedRailFaces(mesh: HalfEdgeMesh, only?: Face, lentVertexTubes?: ReadonlyMap<Vertex, number>): string[];
    /** The ADR-043 policy. */
    analyzeEdit(face: Face, edit: TopologyEdit, mesh: HalfEdgeMesh): EditAnalysis;
    /** The pick; `null` when the face is not a `trimmed-rail`. */
    raycast(face: Face, ray: Ray, out: Vector3): boolean | null;
    /** The face as flat triangles (xyz per vertex) on its surface's grid,
     * wound like the face; `null` when it will not place. */
    fill(mesh: HalfEdgeMesh, face: Face, deviation: ChordDeviation): number[] | null;
    /** `∬ |S_u × S_v|` over the face's region; `null` when it will not place. */
    area(mesh: HalfEdgeMesh, face: Face): number | null;
    /** As `GridPatchImpl.flux`, on the face's rail-pair surface. */
    flux(mesh: HalfEdgeMesh, face: Face, origin: Vector3): RegionMeasure | null;
    /** As `GridPatchImpl.moments`, on the face's rail-pair surface. */
    moments(mesh: HalfEdgeMesh, face: Face, origin: Vector3): SurfaceMoments | null;
    /** ADR-026 §G slice 3 — is `point` on the face: on its surface, inside
     * the outer `(u, v)` ring and outside every inner one? */
    contains(face: Face, point: Vector3): 'inside' | 'outside' | 'indeterminate';
    /** A cone tip's loop in `(u, v)` opened at its apex (`openCollapsedSide`
     * for the exact pick's region): each edge's ends, and the stretch of
     * the collapsed side before edge `i`; `null` when no rail is a point. */
    apexEnds(
        rails: RailPairValue, starts: readonly Vector3[], uvs: ReadonlyArray<readonly [number, number]>,
        lines: readonly boolean[], turn?: number,
    ): { from: [number, number][]; to: [number, number][]; gap: ([number, number] | null)[] } | null;
    /** `(u, v)` of a closed chain of on-surface points, read continuously. */
    loopUV(rails: RailPairValue, pts: readonly Vector3[]): Array<readonly [number, number]>;
    /** ADR-026 §G slice 3 — the rail view of a `trimmed-rail` face
     * (`RailHostView`), or `null` when none can be built. */
    railView(face: Face): Face | null;
    /** Is `face` a rail view? */
    isRailView(face: Face): boolean;
    /** ADR-026 §G slice 2 — Offset on a `trimmed-rail` face. */
    offset: TrimmedRailOffsetImpl;
}

/** The loaded implementation, or `null` (and the load started).
 * @internal */
export function trimmedRailImplOrNull(): TrimmedRailImpl | null {
    return developedArcImplOrNull()?.trimmedRail ?? null;
}

/** Does the mesh carry a `trimmed-rail` face? O(F), no allocation.
 * @internal */
export function meshHasTrimmedRail(mesh: HalfEdgeMesh): boolean {
    for (const f of mesh.faces.values()) if (f.surface.kind === 'trimmed-rail') return true;
    return false;
}

/**
 * Validator rule 21 entry point. Free for a mesh with no such face;
 * reports rather than passes one it cannot check yet.
 * @internal
 */
export function checkTrimmedRailFaces(mesh: HalfEdgeMesh, lentVertexTubes?: ReadonlyMap<Vertex, number>): string[] {
    for (const [id, f] of mesh.faces) {
        if (f.surface.kind !== 'trimmed-rail') continue;
        const impl = trimmedRailImplOrNull();
        return impl ? impl.validateTrimmedRailFaces(mesh, undefined, lentVertexTubes) : [`Face ${id}: trimmed-rail not loaded`];
    }
    return [];
}

/**
 * The registry entry for `trimmed-rail` (ADR-043). Delegates to the
 * loaded implementation; refuses every edit while it loads.
 * @internal
 */
export const TRIMMED_RAIL_POLICY: FaceKindInvariantPolicy = {
    kind: 'trimmed-rail',
    analyzeEdit: (face, edit, mesh) => trimmedRailImplOrNull()?.analyzeEdit(face, edit, mesh)
        ?? { resultKind: 'trimmed-rail', brokenInvariants: [], permitted: 'reject', userExplanation: sentences(say('face-kind.loading')) },
};
