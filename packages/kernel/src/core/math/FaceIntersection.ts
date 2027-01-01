/**
 * ADR-108 K3.2 — where two faces meet: the eager seam.
 *
 * The solver (`FaceFaceIntersection.ts`) is kept off first paint, as the
 * K1 curve solver is: this module holds the result types, the lazy load
 * and {@link faceFaceCurves}, which answers `not-loaded` (and starts the
 * load) until the solver has registered. The module doc of
 * `FaceFaceIntersection.ts` describes the records, the methods per pair
 * of surface kinds, the clip and the tolerance.
 * @internal
 */
import { checkWork } from '../WorkLimits';
import type { Vector3 } from './linear';
import type { Face } from '../half-edge/HalfEdgeMesh';
import { kernelPart } from '../kernelPart';
import type { PlaneFaceCurve } from './PlaneFaceIntersection';
import type { RuledIntersectionBranch } from './RuledRuledIntersection';

// ─── Public types ────────────────────────────────────────────────────

/**
 * What a curve of {@link FaceFaceIntersection} is, in its exact form.
 * `s0`, `s1` are the stretch of the parent kept by the clip (on a closed
 * parent `s1` may pass 1: the stretch runs on across the parent's start).
 *
 * - `plane-section`: one face is flat; the K3.1 record of its plane
 *   through the other face (segment, ellipse, circle, rational conic,
 *   ruling or traced section).
 * - `ruled-branch`: two rail pairs; an ADR-106 branch (the chart a
 *   `surface-intersection` edge stores).
 * - `ruling`: two rail pairs whose rulings are parallel; a straight
 *   shared ruling.
 * - `marched`: any other pair; the trace's nodes `[u, v, s, t]` (`(u, v)`
 *   on the first face, `(s, t)` on the second, `u` and `s` unwrapped
 *   across a closed band's seam), followed between nodes by Newton on both
 *   surfaces.
 * @internal
 */
export type FaceFaceForm =
    | { kind: 'plane-section'; record: PlaneFaceCurve; s0: number; s1: number }
    | { kind: 'ruled-branch'; branch: RuledIntersectionBranch; s0: number; s1: number }
    | { kind: 'ruling'; start: Vector3; end: Vector3 }
    | { kind: 'marched'; nodes: Array<[number, number, number, number]>; s0: number; s1: number };

/**
 * A curve where the two faces meet, inside both trimmed faces.
 * @internal
 */
export interface FaceFaceCurve {
    form: FaceFaceForm;
    /** The point at `s ∈ [0, 1]`, on both surfaces. */
    point(s: number): Vector3;
    /** The first face's `(u, v)` at `s`, as K2 reports it (a flat face's plane frame). */
    uvA(s: number): [number, number];
    /** The second face's `(u, v)` at `s`. */
    uvB(s: number): [number, number];
    /** The surfaces touch somewhere along it (ADR-108 D4). */
    tangent: boolean;
    /** A whole loop. */
    closed: boolean;
    /** The topology that produced it agreed at two resolutions. */
    certified: boolean;
}

/**
 * An isolated point where the two faces touch (ADR-108 D4).
 * @internal
 */
export interface FaceFaceContact {
    point: Vector3;
    uvA: [number, number];
    uvB: [number, number];
    tangent: true;
}

/**
 * A stretch of one face's boundary (a loop piece, or an edge of a curved
 * face's parameter domain) lying inside the other face: a piece of the
 * overlap region's boundary.
 * @internal
 */
export interface FaceFaceBoundaryPiece {
    /** Whose boundary it is. */
    of: 'A' | 'B';
    point(s: number): Vector3;
    uvA(s: number): [number, number];
    uvB(s: number): [number, number];
}

/**
 * The faces lie on one surface over an area (ADR-108 D3): the region
 * inside both, in the FIRST face's 2D domain.
 * @internal
 */
export interface FaceFaceOverlap {
    /** The domain of `contains`: the first face's plane frame, or its `(u, v)`. */
    space: 'plane' | 'uv';
    /** The plane frame, when `space` is `plane`. */
    frame: { origin: Vector3; e1: Vector3; e2: Vector3; normal: Vector3 } | null;
    /** Is the point of the first face's domain inside both faces? */
    contains(x: number, y: number): boolean;
    /** The overlap's boundary: each face's boundary where it lies inside the other. */
    boundary: FaceFaceBoundaryPiece[];
    /** Loops whose edge has no parametrization here (a decal's disc); left out of `boundary`. */
    unparametrizedLoops: number;
}

/**
 * Which solver answered.
 * @internal
 */
export type FaceFaceMethod = 'plane-section' | 'ruled-trace' | 'ruled-parallel' | 'march';

/**
 * The one refusal: a face that cannot be read (K2's `surface-unresolved`).
 * @internal
 */
export type FaceFaceRefusal = 'surface-unresolved';

/**
 * The outcome of {@link faceFaceCurves}.
 * @internal
 */
export type FaceFaceIntersection =
    | {
        kind: 'intersection';
        curves: FaceFaceCurve[];
        contacts: FaceFaceContact[];
        overlap: FaceFaceOverlap | null;
        method: FaceFaceMethod;
        /** Every trace and root search agreed at two resolutions. */
        certified: boolean;
        /** Inner loops of either face that could not be read (skipped, as in K2). */
        unreadableLoops: number;
        /** Surface point and partial evaluations through the two faces' evaluators. */
        evaluations: number;
        /** ADR-106 residual evaluations `g(u, s)` (four rail points each); 0 off the rail-pair path. */
        ruledResiduals: number;
    }
    | { kind: 'refused'; reason: FaceFaceRefusal; message: string; face: 'A' | 'B' };

/** @internal */
export interface FaceFaceCurvesOptions {
    /** Incidence band in world units. */
    tol?: number;
    /** The mesh's faces, to resolve a `host-patch`'s host. */
    faces?: ReadonlyMap<string, Face>;
    /**
     * `exists`: the caller reads only whether the faces overlap, so an
     * overlap's `boundary` holds its first pieces only (a cutter's cap on
     * the 2,917-edge face it was pushed from, ABC 00060833: every sample of
     * each outline lies on the other's, and read to the end it took 150 s).
     */
    overlap?: 'whole' | 'exists';
    /**
     * A point both surfaces hold: only the curve through it is traced, as
     * far as it stays on both faces, and nothing else is looked for. For a
     * curve too short for the marching method's seeds, of which another cut
     * tells an end (`ImprintLooseEnds`). A curve that runs up to a rim of
     * one surface lying on the other to `band` ends where it meets the rim,
     * its last hair a straight link. No curve where the pair is not marched.
     */
    through?: { readonly point: Vector3; readonly band: number };
}

// ─── The lazy solver ─────────────────────────────────────────────────

/**
 * The face × face solver, once loaded.
 * @internal
 */
export interface FaceIntersectionSolver {
    intersect(f: Face, g: Face, opts: FaceFaceCurvesOptions): FaceFaceIntersection;
}

let registeredSolver: FaceIntersectionSolver | null = null;

/**
 * Called once by `FaceFaceIntersection.ts` when its module evaluates.
 * @internal
 */
export function registerFaceIntersectionSolver(solver: FaceIntersectionSolver): void {
    registeredSolver = solver;
}

/**
 * Load (once) the face × face solver.
 * @internal
 */
export const loadFaceIntersectionSolver = kernelPart('face-intersection-solver', async () => {
    const mod = await import('./FaceFaceIntersection');
    registerFaceIntersectionSolver(mod.FACE_INTERSECTION_SOLVER);
    return mod;
});

/**
 * The registered solver, or `null` (and the load started).
 * @internal
 */
export function faceIntersectionSolverOrNull(): FaceIntersectionSolver | null {
    if (!registeredSolver) void loadFaceIntersectionSolver().catch(() => undefined);
    return registeredSolver;
}

/**
 * Where two faces meet (ADR-108 K3): the curves, clipped to both trimmed
 * faces, the isolated contacts and any overlap region. `not-loaded` until
 * the solver's chunk has loaded (the call starts the load).
 * @internal
 */
export function faceFaceCurves(
    f: Face, g: Face, opts: FaceFaceCurvesOptions = {},
): FaceFaceIntersection | { kind: 'not-loaded' } {
    checkWork();
    const solver = faceIntersectionSolverOrNull();
    return solver ? solver.intersect(f, g, opts) : { kind: 'not-loaded' };
}
