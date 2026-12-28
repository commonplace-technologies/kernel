/**
 * ADR-108 K4 — the eager core of the grid kinds' cell emitter and of the
 * `trimmed-patch` face kind.
 *
 * Only what first paint needs: the implementation's interface, its lookup
 * through the developed-arc chunk's registry, and the fallbacks used while
 * that chunk loads. The implementation (validator rule 27, the ADR-043
 * policy, the render / compose emitter, fill, area, point-in-face) is
 * `TrimmedPatch.ts`, lazy — the split `TrimmedRailCore.ts` makes, for the
 * first-paint budget.
 *
 * Until it is registered:
 *  - rule 27 reports `trimmed-patch not loaded` (never a silent pass);
 *  - the ADR-043 policy refuses every edit on a `trimmed-patch` face;
 *  - the compose converter takes the planar path for a grid-kind face
 *    (filled by its boundary, the pre-K4 behavior) and the load is started.
 * @internal
 */
import type { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import type { EditAnalysis, FaceKindInvariantPolicy, TopologyEdit } from './FaceKindInvariantPolicy';
import { developedArcImplOrNull } from './DevelopedArcCore';
import type { GridSurfaceValue } from '../math/GridSurface';
import type { SurfaceMoments } from './SurfaceMoments';
import { type ChordDeviation } from './RenderDeviation';
import { ownGridParts } from './GridSurfaceTwins';
import { forgetNurbsPieces } from '../math/NurbsPieceCache';
import { say, sentences } from '../messages/say';

/**
 * The lazily-loaded implementation.
 * @internal
 */
export interface GridPatchImpl {
    /** Validator rule 27. */
    validateTrimmedPatchFaces(mesh: HalfEdgeMesh, lentVertexTubes?: ReadonlyMap<Vertex, number>): string[];
    /** The ADR-043 policy for `trimmed-patch`. */
    analyzeEdit(face: Face, edit: TopologyEdit, mesh: HalfEdgeMesh): EditAnalysis;
    /** The face as flat triangles (xyz per vertex) on its surface's
     * cells, wound like the face; `null` when it will not place. */
    fill(mesh: HalfEdgeMesh, face: Face, deviation: ChordDeviation): number[] | null;
    /** `∬ |S_u × S_v|` over the face's region; `null` when it will not place. */
    area(mesh: HalfEdgeMesh, face: Face): number | null;
    /** The area with `∬ S_u × S_v` and the position field's flux about
     * `origin` through the region, those two signed by the surface's
     * `S_u × S_v`, which may face either way from the face's front;
     * `null` when it will not place. */
    flux(mesh: HalfEdgeMesh, face: Face, origin: Vector3): RegionMeasure | null;
    /** The region's {@link SurfaceMoments} about `origin`, on the same
     * tilings as {@link flux} and signed as it is; `null` when it will not place. */
    moments(mesh: HalfEdgeMesh, face: Face, origin: Vector3): SurfaceMoments | null;
    /** Is `point` on the face: on its surface, inside the outer `(u, v)`
     * ring and outside every inner one? */
    contains(face: Face, point: Vector3): 'inside' | 'outside' | 'indeterminate';
    /** {@link contains} for many points of a face that does not change
     * meanwhile: its surface and rings read once, not at every point. */
    prepareContains(face: Face): (point: Vector3) => 'inside' | 'outside' | 'indeterminate';
    /** The signed area, in the unit domain of `g`, of the closed
     * chain of on-surface points `pts` (each projected from the one
     * before it): positive when it runs counter-clockwise in `(u, v)`. */
    ringArea(g: GridSurfaceValue, pts: readonly Vector3[]): number;
    /** The signed area of `loop` (half-edges in walk order) in the unit domain of `g`, positive counter-clockwise; `null` when it will not place. */
    loopArea(g: GridSurfaceValue, loop: readonly HalfEdge[]): number | null;
    /** Does the loop `loop` (half-edges in walk order) hold the point of `g` nearest `point` in its unit domain? `null`: cannot say. */
    loopHolds(g: GridSurfaceValue, loop: readonly HalfEdge[], point: Vector3): boolean | null;
    /** How far `p` lies from the surface `g` (its nearest point, searched
     * near a pole too, to within `tol`). */
    distance(g: GridSurfaceValue, p: Vector3, tol: number): number;
    /** ADR-041(b) amended 2026-11-13: trims recording the deviation a grid-kind face's boundary had, once it is a `trimmed-patch` (`GridBoundaryTrim.ts`). */
    recordBoundaryTrims(mesh: HalfEdgeMesh, face: Face, g: GridSurfaceValue): number;
}

/**
 * A face's region measured on its exact surface: `area = ∬ |S_u × S_v|`,
 * `vectorArea = ∬ S_u × S_v` and `flux = ∬ (S − o) · (S_u × S_v)`.
 * @internal
 */
export interface RegionMeasure {
    area: number;
    vectorArea: Vector3;
    flux: number;
}

/** The loaded implementation, or `null` (and the load started).
 * @internal */
export function gridPatchImplOrNull(): GridPatchImpl | null {
    return developedArcImplOrNull()?.gridPatch ?? null;
}

/**
 * Validator rule 27 entry point. Free for a mesh with no such face (but
 * for 27(e)'s pass over the half-edges for a stray trim curve); reports
 * rather than passes one it cannot check yet.
 * @internal
 */
export function checkTrimmedPatchFaces(mesh: HalfEdgeMesh, lentVertexTubes?: ReadonlyMap<Vertex, number>): string[] {
    // 27(e): a trim curve (ADR-006 addendum) only on a `trimmed-patch` face's half-edge.
    const stray: string[] = [];
    for (const he of mesh.halfEdges.values()) {
        if (he.paramTrim && he.face?.surface.kind !== 'trimmed-patch') {
            stray.push(`HalfEdge ${he.id}: carries a trim curve but its face is not a trimmed-patch`);
        }
    }
    for (const [id, f] of mesh.faces) {
        if (f.surface.kind !== 'trimmed-patch') continue;
        const impl = gridPatchImplOrNull();
        return [...stray, ...(impl ? impl.validateTrimmedPatchFaces(mesh, lentVertexTubes) : [`Face ${id}: trimmed-patch not loaded`])];
    }
    return stray;
}

/**
 * The registry entry for `trimmed-patch` (ADR-043). Delegates to the
 * loaded implementation; refuses every edit while it loads.
 * @internal
 */
export const TRIMMED_PATCH_POLICY: FaceKindInvariantPolicy = {
    kind: 'trimmed-patch',
    analyzeEdit: (face, edit, mesh) => gridPatchImplOrNull()?.analyzeEdit(face, edit, mesh)
        ?? { resultKind: 'trimmed-patch', brokenInvariants: [], permitted: 'reject', userExplanation: sentences(say('face-kind.loading')) },
};

/**
 * The positions a grid surface carried by value is made of (a grid-kind
 * face's own surface, a `trimmed-patch` face's, a `patch-intersection`
 * edge's): every affine map moves these and leaves the weights and knots.
 * A NURBS surface's cached Bézier pieces are dropped when `moving`, since
 * they are read off the controls.
 * @internal
 */
export function gridControlPoints(g: object, moving: boolean): Vector3[] {
    const r = g as { kind: string; controls?: Vector3[]; surface?: { controls: Vector3[] }; directrix?: { controls: Vector3[] }; cachedPatches?: unknown };
    // A `patch-intersection` edge's copy may hold arrays other edges' copies hold (`GridSurfaceTwins.ts`).
    if (moving) ownGridParts(g);
    if (r.kind === 'nurbs-surface-bicubic' || r.kind === 'nurbs-surface') {
        if (moving) forgetNurbsPieces(r);
        return r.surface?.controls ?? [];
    }
    return (r.kind === 'tangent-developable' ? r.directrix?.controls : r.controls) ?? [];
}
