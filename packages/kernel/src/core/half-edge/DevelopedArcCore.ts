/**
 * ADR-026 Phase 4c, slice 4c-2 — the EAGER half of the developed-arc trim.
 *
 * `DevelopedArcTrim.ts` (the evaluator, the host adapter over
 * `RuledDevelopment`, and the rule-15 (d–g) checks) is kept OFF the
 * first-paint path: it is loaded with a memoized `import()` and registers
 * itself here when its module evaluates. What stays eager is only what an
 * ordinary document needs to be read without it: the typed refusal, the
 * self-loop side rule, and the registry.
 *
 * **Contract.** Any code that CREATES a `developed-arc` trim imports
 * `DevelopedArcTrim` statically (so it is registered before the trim
 * exists). The one other way a developed-arc enters memory is loading a
 * document: `fromJSON` starts the load when it meets one
 * ({@link loadDevelopedArcEvaluator}). Until the evaluator is registered,
 * evaluating a developed-arc throws `SurfaceTrimUnresolved`
 * (`evaluator-not-loaded`) — never a chord — and rule 15 reports it; an
 * async load path can `await loadDevelopedArcEvaluator()` first.
 */

import type { HostPatchImpl } from './HostPatchCore';
import type { GridPatchImpl } from './TrimmedPatchCore';
import type { PatchIntersectionImpl } from './PatchIntersectionCore';
import type { TrimmedRailImpl } from './TrimmedRailCore';
import type { SurfaceIntersectionImpl } from './SurfaceIntersectionCore';
import type { CurvedEdgeOpsImpl } from './CurvedEdgeGeometry';
import type { CurvedPickImpl } from './CurvedFacePick';
import type { DiscBumpImpl } from './DevelopedDiscBump';
import type { liftedRailHost } from './LiftedRailArea';
import type { relocateClosedBandSeam, relocateSeamIfStraddled } from './ClosedBandSeamRelocation';
import type { DiscThroughCutImpl } from './DevelopedDiscThroughCut';
import type { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import type { DevelopedArcTrim, EdgeCurve, GeodesicCircleTrim, IntrinsicCircleTrim, SurfaceTrim } from './EdgeCurve';
import { SurfaceTrimUnresolved } from './EdgeCurve';
import { kernelPart } from '../kernelPart';
import type { HostDevelopment } from './DevelopedArcTrim';
import type { DevelopedArcCrossings, DevelopedPathCrossing } from './DevelopedArcCrossing';
import type { GeodesicPathCrossing } from './GeodesicArcCrossing';
import type { TrimRimImpl } from './TrimRimRail';
import type { RevolutionPatchRefit } from './RevolutionRecord';
import type { LoftRailRefit } from './LoftResample';
import type { HostedCircleCarryImpl } from './HostedCircleCarry';
import type { HostedWallImpl } from './HostedWallCopy';

// ─── Rail access (injected) ─────────────────────────────────────

/**
 * The rail operations the evaluator borrows from `EdgeTessellation`.
 * @internal
 */
export interface RailAccess {
    /** Does this arc half-edge walk its `ArcCurve` at `t = 0 → 1`? */
    arcForward(he: HalfEdge): boolean;
    /** `sampleHalfEdgeAtParameters`: points at params, origin → dest. */
    sampleRail(he: HalfEdge, params: number[]): Vector3[];
}

/**
 * The surface a ring lies on, as the Offset bump, the drill and the lifted
 * emitters read it — a developable host through its development, a host
 * that does not unroll through the geodesic integrator's rail jets
 * (ADR-108 D7). `u` may be unwrapped on a closed band.
 * @internal
 */
export interface HostSurfaceView {
    /** The host unrolls (its circles are developed arcs). */
    developable: boolean;
    /** `S(u, v)`, read through the rail sampler every trim uses. */
    surfaceAt(u: number, v: number): Vector3;
    /** The unit FRONT normal `(S_u × S_v)/|…|` (zero where it degenerates). */
    frontNormal(u: number, v: number): Vector3;
    /** The principal curvatures `[κ₁ ≤ κ₂]`, signed against the front (a
     * surface curving away from its front reads negative); `null` where
     * the metric degenerates. The offset surface `S + d·n̂` folds at
     * `d = 1/κ` for each non-zero one. */
    principalCurvatures(u: number, v: number): [number, number] | null;
}

// ─── Typed refusal ──────────────────────────────────────────────

/**
 * Why an operation on a developed-circle trim was refused (ADR-026
 * §4c.5). The document is untouched in every case.
 *
 * - `host-kind-unsupported` / `non-developable-host` /
 *   `development-deferred`: the host has no v1 development (see
 *   `HostDevelopmentFailureReason` in `DevelopedArcTrim`).
 * - `promote-region-unsupported`: `PromoteRegion` cannot build the
 *   Option-A chord prism (4c-10) of a developed-arc source: the loop is
 *   not one full-circle ring (sub-arcs are 4c-X), the rail host is gone
 *   or no longer develops, or the ring wraps too far round the wall to
 *   project convex.
 * - ADR-026 4c-3b, the imprint (`imprintDevelopedCircle`):
 *   `face-not-in-mesh`; `degenerate-host` (collapsed ruling / zero-radius
 *   rail); `invalid-radius` / `exits-host-face` / `wraps-band` (4c-1 disc
 *   admissibility, or the center in an opening / outside a patch);
 *   `crosses-edge` (the ring meets an existing boundary — 4c-X).
 * - ADR-026 4c-7, the Offset bump of a disc: `offset-past-focal` (an
 *   offset reaching the host's focal distance over the disc — the offset
 *   surface would fold); `bump-unsupported` (a disc carrying a nested
 *   decal, a tapered extrude, a cap pushed through its base). Panes never
 *   reach the disc path (`HostPatchCore.isDevelopedDiscFace`).
 * - ADR-108 D7, a geodesic circle (a circle on a wall that does not
 *   unroll): `past-cut-locus` (at this radius geodesics from the center
 *   meet before reaching it, so the ring crosses itself or its copy round
 *   the band); `geodesic-unconverged` (the integrator could not certify
 *   the ring to the model's accuracy). `non-developable-host` is no longer
 *   raised by the imprint: such a host takes the geodesic circle.
 * - ADR-026 4c-8, the Offset through-cut of a disc:
 *   `decal-too-wide-for-straight-cut` (the wall turns more than 80°
 *   across the disc, so no straight drill exists — the graph condition);
 *   `through-cut-unsupported` (a raised circle, nothing to come out of,
 *   something in the way, or the composer could not cut it cleanly).
 * - ADR-107 Q3, a transform that changes a wall carrying circles
 *   (`HostedCircleCarry`): `stretch-unsupported` (a circle meeting
 *   another edge, a raised circle on a wall that stops unrolling, a
 *   mirror); and the imprint's own admission refusals when a circle no
 *   longer fits on the new wall.
 * @internal
 */
export type DevelopedTrimRejectionReason =
    | 'host-kind-unsupported'
    | 'non-developable-host'
    | 'development-deferred'
    | 'promote-region-unsupported'
    | 'face-not-in-mesh'
    | 'degenerate-host'
    | 'invalid-radius'
    | 'exits-host-face'
    | 'wraps-band'
    | 'crosses-edge'
    | 'offset-past-focal'
    | 'bump-unsupported'
    | 'decal-too-wide-for-straight-cut'
    | 'through-cut-unsupported'
    | 'past-cut-locus'
    | 'geodesic-unconverged'
    | 'stretch-unsupported';

/**
 * Typed refusal for developed-circle trims (ADR-026 §4c.5), with a
 * toast-ready `message`.
 * @internal
 */
export class DevelopedTrimRejection extends Error {
    readonly reason: DevelopedTrimRejectionReason;
    /** `cause`: internal text for a bug report, never shown. */
    constructor(reason: DevelopedTrimRejectionReason, message: string, cause?: string) {
        super(message, cause === undefined ? undefined : { cause });
        this.name = 'DevelopedTrimRejection';
        this.reason = reason;
    }
}

// ─── Registry ───────────────────────────────────────────────────

/**
 * The lazily loaded developed-arc implementation.
 * @internal
 */
export interface DevelopedArcImpl {
    developHost(host: Face): HostDevelopment;
    /** The development's twisted-or-not verdict on a rail-pair face
     * (`ruledDevelopmentVerdict`), `null` when it cannot answer. */
    ruledDevelopmentVerdict(face: Face): boolean | null;
    /** The host as a {@link HostSurfaceView}: its development when it
     * unrolls, else the geodesic integrator's view of it (ADR-108 D7);
     * `null` when it is neither. */
    hostSurface(host: Face): HostSurfaceView | null;
    /** `FaceArea`'s rail-pair measure of a cap lifted `d` off a wall that
     * does not unroll (`LiftedRailArea.ts`). */
    liftedRailHost: typeof liftedRailHost;
    /** Points at curve parameters. Every `developedArc*` entry takes a
     * geodesic circle too (ADR-108 D7) and dispatches on its kind. */
    developedArcPoints(trim: IntrinsicCircleTrim, host: Face, ts: readonly number[]): Vector3[];
    developedArcPolyline(trim: IntrinsicCircleTrim, host: Face, maxDeviation: number): Vector3[];
    /** ADR-026 4c-3b — the `(u, v)` pre-images of `developedArcPolyline`'s
     * points (same `t`s), `u` UNWRAPPED about the center. */
    developedArcUVSamples(
        trim: IntrinsicCircleTrim, host: Face, maxDeviation: number, densityOffset?: number,
    ): Array<[number, number]>;
    /** ADR-026 4c-4 — the `(u, v)` pre-images of `developedArcPoints`
     * at the same explicit `ts` (canonical `t` order), `u` UNWRAPPED about
     * the center. The BSP gateway's descriptor fast path. */
    developedArcUVAt(trim: IntrinsicCircleTrim, host: Face, ts: readonly number[]): Array<[number, number]>;
    /** Rule 15 (d–g); pushes into `errors`, returns `false` when the trim cannot be evaluated. */
    checkDevelopedArcDescriptor(
        h: HalfEdge,
        trim: DevelopedArcTrim,
        hostFace: Face,
        tag: string,
        errors: string[],
    ): boolean;
    /** ADR-108 D7 — the geodesic circle (`GeodesicCircleTrim.ts`). */
    geodesic: GeodesicCircleImpl;
    /** ADR-026 4c-3a — the `host-patch` implementation rides in this chunk
     * (see `HostPatchCore.ts`). */
    hostPatch: HostPatchImpl;
    /** ADR-026 §G — the `trimmed-rail` face kind. */
    trimmedRail: TrimmedRailImpl;
    /** ADR-126 D7 — does `h` run along a rail of its `trimmed-rail` face (`TrimmedRailOnRail.ts`)? */
    liesOnTrimmedRail(face: Face, h: HalfEdge): boolean;
    /** ADR-108 K4 — the grid kinds' cell emitter and the `trimmed-patch`
     * face kind (`TrimmedPatch.ts`). */
    gridPatch: GridPatchImpl;
    /** ADR-108 K4 — the `patch-intersection` edge kind (`PatchIntersectionEdge.ts`). */
    patchIntersection: PatchIntersectionImpl;
    /** ADR-106 — the `surface-intersection` edge kind (`SurfaceIntersectionEdge.ts`). */
    surfaceIntersection: SurfaceIntersectionImpl;
    /** A freeform curve's nearest point, cutter crossings and split
     * (`CurvedEdgeOps.ts`; the eager half is `CurvedEdgeGeometry.ts`). */
    curvedEdge: CurvedEdgeOpsImpl;
    /** ADR-026 4c-10 — build the Option-A chord prism of a developed-arc
     * disc into a fresh `mesh` (`DevelopedDiscPromote.ts`). */
    promoteDisc(mesh: HalfEdgeMesh, trim: IntrinsicCircleTrim, host: Face, distance: number): void;
    /** Plan 026 4c-X — the chord prism of a region bounded by pieces of
     * circles on a wall (and lines) into a fresh `mesh` (`DevelopedDiscPromote.ts`). */
    promoteLoop(
        mesh: HalfEdgeMesh, loop: ReadonlyArray<{ curve: EdgeCurve; start: Vector3 }>,
        source: HalfEdgeMesh, distance: number,
    ): void;
    /** ADR-026 4c-5 — curved-face picking (`CurvedFacePick.ts`). */
    pick: CurvedPickImpl;
    /** ADR-026 4c-7 — the Offset bump of a disc (`DevelopedDiscBump.ts`). */
    bump: DiscBumpImpl;
    /** ADR-006 H2 — a loop's orientation on a curved rail host
     * (`RailLoopOrientation.ts`). */
    railLoopRunsWithHost(mesh: HalfEdgeMesh, host: Face, loop: readonly HalfEdge[]): boolean | null;
    /** ADR-026 4c-X — the same, read from the loop's tessellation (curved sides). */
    railLoopRunsWithHostDense(mesh: HalfEdgeMesh, host: Face, loop: readonly HalfEdge[]): boolean | null;
    /** ADR-026 4c-X — is a wall point inside a loop, read in the host's `(u, v)` from its tessellation. */
    railPointInLoopDense(mesh: HalfEdgeMesh, host: Face, loop: readonly HalfEdge[], p: Vector3): boolean | null;
    /** ADR-026 4c-8 — the Offset through-cut of a disc (`DevelopedDiscThroughCut.ts`). */
    throughCut: DiscThroughCutImpl;
    /** ADR-026 §4c.4.1 — the self-loop side rule (`TrimSideRule.ts`). */
    trimForward(he: HalfEdge): boolean | null;
    /** ADR-026 4c-S — move a monogon wall's seam pillar off whatever is
     * drawn across it (`ClosedBandSeamRelocation.ts`). */
    seam: {
        relocateClosedBandSeam: typeof relocateClosedBandSeam;
        relocateSeamIfStraddled: typeof relocateSeamIfStraddled;
    };
    /** ADR-108 K1 — two developed circles on one host, in its development
     * (`DevelopedArcCrossing.ts`); `null` when the host has none. */
    crossDevelopedArcs(a: DevelopedArcTrim, b: DevelopedArcTrim, host: Face, tol: number): DevelopedArcCrossings | null;
    /** ADR-026 4c-X — a developed arc and a curve in space lying on its
     * wall (`pointAt(s)`, `s ∈ [0, 1]`), in the development
     * (`DevelopedArcCrossing.crossDevelopedArcWithCurve`); `null` when the
     * host has no development or the curve is not on the wall. */
    crossDevelopedArcWithCurve(
        arc: DevelopedArcTrim, host: Face, pointAt: (s: number) => Vector3, tol: number,
    ): DevelopedPathCrossing[] | null;
    /** ADR-108 K4 — a trim rim carried by value (`TrimRimRail.ts`). */
    trimRim: TrimRimImpl;
    /** ADR-107 Q3 — put the circles a changed wall carries back on it
     * (`HostedCircleCarry.ts`). */
    hostedCircles: HostedCircleCarryImpl;
    /** A decal or window copied or moved along its wall (`HostedWallCopy.ts`). */
    hostedWall: HostedWallImpl;
    /** ADR-028 R4 slice 5 — a revolve with patches re-derived after a
     * profile edit (`RevolutionPatchRefit.ts`). */
    revolutionPatchRefit: RevolutionPatchRefit;
    /** ADR-027 L4 — a Loft along rails re-derived after an edit of a
     * rail or a profile (`LoftRailMath.ts`). */
    loftRailRefit: LoftRailRefit;
}

/**
 * ADR-108 D7 — what the geodesic circle adds to the lazy implementation.
 * @internal
 */
export interface GeodesicCircleImpl {
    /** Rule 15 (d–g) for a `geodesic-circle`; `false` when it cannot be evaluated. */
    checkDescriptor(h: HalfEdge, trim: GeodesicCircleTrim, host: Face, tag: string, errors: string[]): boolean;
    /** Would a full geodesic circle of `radius` about `center` be an embedded disc on `host`? */
    admit(
        host: Face, center: readonly [number, number], radius: number, startAngle?: number,
    ): { ok: true } | { ok: false; reason: DevelopedTrimRejectionReason; detail: string };
    /** Uniform sample count under a chord budget. */
    sampleCount(trim: GeodesicCircleTrim, host: Face, maxDeviation: number): number;
    /** `(u, v) ↦ inside the disc?`, from the ring's `(u, v)` polygon; `null` when unreadable. */
    discTest(trim: GeodesicCircleTrim, host: Face, maxDeviation: number): ((u: number, v: number) => boolean) | null;
    /** Geodesic distance from `center` to `target` (both `(u, v)`) on `host`. */
    radiusTo(host: Face, center: readonly [number, number], target: readonly [number, number]): number | null;
    /** K1 — the crossings of two geodesic trims on one host (curve
     * parameters and the point); `null` when the pair is not this solve's. */
    cross(
        a: GeodesicCircleTrim, b: GeodesicCircleTrim, host: Face, tol: number,
    ): Array<{ tA: number; tB: number; point: Vector3 }> | null;
    /** ADR-026 4c-X — a geodesic circle and a curve in space lying on its
     * wall (`pointAt(s)`, `s ∈ [0, 1]`): `ring(t) = path(s)` in the wall's
     * `(u, v)` (`GeodesicArcCrossing.crossGeodesicArcWithCurve`); `null`
     * when the ring cannot be evaluated or the curve is not on the wall. */
    crossWithCurve(
        trim: GeodesicCircleTrim, host: Face, pointAt: (s: number) => Vector3, tol: number,
    ): GeodesicPathCrossing[] | null;
    /** The curve parameter of the circle's point at `(u, v)`, by the log
     * map (exact for a point on the circle); `null` off the arc. */
    paramAt(trim: GeodesicCircleTrim, host: Face, uv: readonly [number, number]): number | null;
    /** Offset's sentence for a `host-patch` whose geodesic ring has been
     * split, or `null`. */
    splitRimRefusal(face: Face): string | null;
}

let registered: DevelopedArcImpl | null = null;

/**
 * Called once by `DevelopedArcTrim.ts` when its module evaluates.
 * @internal
 */
export function registerDevelopedArcImpl(impl: DevelopedArcImpl): void {
    registered = impl;
}

/**
 * Load (once) the developed-arc evaluator off the first-paint path.
 * @internal
 */
export const loadDevelopedArcEvaluator = kernelPart('developed-arc', async () => {
    const mod = await import('./DevelopedArcTrim');
    registerDevelopedArcImpl(mod.DEVELOPED_ARC_IMPL);
    return mod;
});

/**
 * The registered implementation, or `null` (and the load started).
 * @internal
 */
export function developedArcImplOrNull(): DevelopedArcImpl | null {
    if (!registered) void loadDevelopedArcEvaluator().catch(() => undefined);
    return registered;
}

/**
 * The registered implementation; throws `SurfaceTrimUnresolved`
 * (`evaluator-not-loaded`) — never a chord — while it is still loading.
 * @internal
 */
export function requireDevelopedArcImpl(trim: SurfaceTrim): DevelopedArcImpl {
    const impl = developedArcImplOrNull();
    if (!impl) {
        throw new SurfaceTrimUnresolved(
            'evaluator-not-loaded',
            trim.hostFaceId,
            /* internal */ 'await loadDevelopedArcEvaluator()',
        );
    }
    return impl;
}

// ─── The self-loop side rule ────────────────────────────────────

/**
 * ADR-026 §4c.4.1 — which half of a SELF-LOOP `surface-trim` walks the
 * trim forward (the direction of its sweep): `true` / `false`, or `null`
 * when nothing decides (validator rule 15(g) reports that state). The
 * rule itself lives in the lazy chunk (`TrimSideRule.ts`); a trim can only
 * be evaluated once that chunk has loaded, so until then this is `null`.
 * @internal
 */
export function selfLoopTrimForward(he: HalfEdge): boolean | null {
    return developedArcImplOrNull()?.trimForward(he) ?? null;
}
