/**
 * Plan 202 K5:
 * the grid face kinds read by carrier, and a face's grid surface read the
 * same way whether the face is the surface (a grid kind) or a region of
 * it (a `trimmed-patch`).
 *
 * - `rational-bezier-bicubic-patch`, `nurbs-surface-bicubic` and
 *   `nurbs-surface` (today only a trimmed patch's surface) are one
 *   carrier, `nurbs`: a Bézier patch is a single-span NURBS.
 * - `tangent-developable` is a grid kind too, but its carrier is a rail
 *   pair (`FaceCarrier.ts`).
 *
 * Readers that ask "is this a NURBS face?" or "what grid is this face
 * on?" go through these instead of naming kinds, so that the step that
 * lets a face be a bare NURBS surface (decision, 2026-11-25, overturning
 * ADR-127 D1; import only, ADR-035) changes these functions, not them.
 *
 * Type-only imports: a leaf, safe on the first-paint path.
 * @internal
 */
import type { FaceSurface } from './FaceSurface';
import type { GridSurfaceValue } from '../math/GridSurface';

/**
 * The grid kinds on the `nurbs` carrier.
 * @internal
 */
export type NurbsGridKind = 'rational-bezier-bicubic-patch' | 'nurbs-surface-bicubic' | 'nurbs-surface';

/**
 * The grid kinds: the `nurbs` carrier's and the tangent developable.
 * @internal
 */
export type GridKind = NurbsGridKind | 'tangent-developable';

/**
 * Is `kind` a grid kind on the `nurbs` carrier?
 * @internal
 */
export function isNurbsGridKind(kind: string): kind is NurbsGridKind {
    return kind === 'rational-bezier-bicubic-patch' || kind === 'nurbs-surface-bicubic' || kind === 'nurbs-surface';
}

/**
 * Is `kind` a grid kind (a surface carried as a control grid, by value)?
 * @internal
 */
export function isGridKind(kind: string): kind is GridKind {
    return isNurbsGridKind(kind) || kind === 'tangent-developable';
}

/**
 * The grid surface a face lies on: the face's own surface for a grid
 * kind, its patch for a `trimmed-patch`; `null` for any other face.
 * @internal
 */
export function gridOfSurface(s: FaceSurface): GridSurfaceValue | null {
    const g = s.kind === 'trimmed-patch' ? s.patch : s;
    return isGridKind(g.kind) ? (g as GridSurfaceValue) : null;
}

/**
 * Is the face on the `nurbs` carrier (a NURBS or Bézier grid, bare or
 * trimmed)?
 * @internal
 */
export function isNurbsCarrierSurface(s: FaceSurface): boolean {
    const g = gridOfSurface(s);
    return g !== null && isNurbsGridKind(g.kind);
}
