/**
 * The developed-arc chunk (ADR-026 Phase 4c): the one lazy load that
 * brings the curved-wall decal machinery, and registers it with
 * `DevelopedArcCore` as {@link DEVELOPED_ARC_IMPL}.
 *
 * The evaluation itself (host development, the descriptor evaluator, the
 * kernel's rail sampler) lives in `DevelopedArcHost.ts`, re-exported here
 * for callers that import this module. The split keeps the pieces this
 * literal gathers (hosted circles, the rim rail, the disc promote, the
 * trimmed-rail Offset, …) importing the evaluator without importing the
 * literal that imports them (plan 132 W1: no runtime import cycles in the
 * kernel package).
 */

// The evaluator's names first: under a module runner that hands a
// concurrent importer this module before it finishes (vitest), the names
// are readable as soon as `DevelopedArcHost` has loaded, not only after
// every implementation below has.
export {
    RAIL_ACCESS,
    arcHalfEdgeWalksForward,
    checkDevelopedArcDescriptor,
    developHost,
    developRailPairValue,
    developSurfaceTrimHost,
    developedArcPoints,
    developedArcPolyline,
    developedArcSampleCount,
    developedArcTrimPointsAt,
    developedArcUV,
    developedArcUVAt,
    developedArcUVSamples,
    developmentReadsRails,
    hostFrontNormal,
    hostSurfaceView,
    ruledDevelopmentVerdict,
    selfLoopTrimForward,
    DevelopedTrimRejection,
    type DevelopedTrimRejectionReason,
    type HostDevelopment,
    type HostDevelopmentFailureReason,
    type RailAccess,
} from './DevelopedArcHost';
export { imprintDevelopedCircle } from './DevelopedCircleImprint';

import { CURVED_EDGE_OPS } from './CurvedEdgeOps';
import {
    admitGeodesicCircle,
    checkGeodesicCircleDescriptor,
    crossGeodesicTrims,
    geodesicCircleSampleCount,
    geodesicDiscTest,
    geodesicRadiusTo,
    geodesicTrimParamAt,
    splitGeodesicRimRefusal,
} from './GeodesicCircleTrim';
import { registerDevelopedArcImpl, type DevelopedArcImpl } from './DevelopedArcCore';
import { trimSideForward } from './TrimSideRule';
import {
    RAIL_ACCESS,
    checkDevelopedArcDescriptor,
    developHost,
    developedArcPoints,
    developedArcPolyline,
    developedArcUVAt,
    developedArcUVSamples,
    hostSurfaceView,
    ruledDevelopmentVerdict,
} from './DevelopedArcHost';
import { HOST_PATCH_IMPL } from './HostPatch';
import { GRID_PATCH_IMPL } from './TrimmedPatch';
import { distanceToGrid } from './TrimmedPatchProjection';
import { PATCH_INTERSECTION_IMPL } from './PatchIntersectionEdge';
import { TRIMMED_RAIL_IMPL } from './TrimmedRail';
import { TRIMMED_RAIL_OFFSET_IMPL } from './TrimmedRailOffset';
import { liesOnRail } from './TrimmedRailOnRail';
import { SURFACE_INTERSECTION_IMPL } from './SurfaceIntersectionEdge';
import { buildDevelopedDiscChordPrism, buildIntrinsicLoopChordPrism } from './DevelopedDiscPromote';
import { CURVED_PICK_IMPL } from './CurvedFacePick';
import { DISC_THROUGH_CUT_IMPL } from './DevelopedDiscThroughCut';
import { CIRCLE_BUMP_IMPL } from './CirclePieceBump';
import { railLoopRunsWithHost, railLoopRunsWithHostDense, railPointInLoopDense } from './RailLoopOrientation';
import { liftedRailHost } from './LiftedRailArea';
import { relocateClosedBandSeam, relocateSeamIfStraddled } from './ClosedBandSeamRelocation';
import { crossDevelopedArcWithCurve, crossDevelopedArcs } from './DevelopedArcCrossing';
import { crossGeodesicArcWithCurve } from './GeodesicArcCrossing';
import { HOSTED_CIRCLE_CARRY_IMPL } from './HostedCircleCarry';
import { HOSTED_WALL_IMPL } from './HostedWallCopy';
import { TRIM_RIM_IMPL } from './TrimRimRail';
import { refitLoftRail } from './LoftRailMath';
import { refitPatchedRevolution } from './RevolutionPatchRefit';

/**
 * The implementation registered with `DevelopedArcCore`.
 * @internal
 */
export const DEVELOPED_ARC_IMPL: DevelopedArcImpl = {
    developHost: (host) => developHost(host, RAIL_ACCESS),
    ruledDevelopmentVerdict,
    hostSurface: (host) => hostSurfaceView(host, RAIL_ACCESS),
    liftedRailHost,
    developedArcPoints: (trim, host, ts) => developedArcPoints(trim, host, RAIL_ACCESS, ts),
    developedArcPolyline: (trim, host, dev) => developedArcPolyline(trim, host, RAIL_ACCESS, dev),
    developedArcUVSamples: (trim, host, dev, densityOffset) =>
        developedArcUVSamples(trim, host, RAIL_ACCESS, dev, densityOffset),
    developedArcUVAt: (trim, host, ts) => developedArcUVAt(trim, host, RAIL_ACCESS, ts),
    checkDevelopedArcDescriptor: (h, trim, host, tag, errors) =>
        checkDevelopedArcDescriptor(h, trim, host, RAIL_ACCESS, tag, errors),
    geodesic: {
        checkDescriptor: (h, trim, host, tag, errors) => checkGeodesicCircleDescriptor(h, trim, host, RAIL_ACCESS, tag, errors),
        admit: (host, center, radius, startAngle) => admitGeodesicCircle(host, center, radius, RAIL_ACCESS, startAngle),
        sampleCount: (trim, host, dev) => geodesicCircleSampleCount(trim, host, RAIL_ACCESS, dev),
        discTest: (trim, host, dev) => geodesicDiscTest(trim, host, RAIL_ACCESS, dev),
        radiusTo: (host, center, target) => geodesicRadiusTo(host, center, target, RAIL_ACCESS),
        cross: (a, b, host, tol) => crossGeodesicTrims(a, b, host, RAIL_ACCESS, tol),
        crossWithCurve: (trim, host, pointAt, tol) => crossGeodesicArcWithCurve(trim, host, RAIL_ACCESS, pointAt, tol),
        paramAt: (trim, host, uv) => geodesicTrimParamAt(trim, host, RAIL_ACCESS, uv),
        splitRimRefusal: splitGeodesicRimRefusal,
    },
    hostPatch: HOST_PATCH_IMPL,
    trimmedRail: { ...TRIMMED_RAIL_IMPL, offset: TRIMMED_RAIL_OFFSET_IMPL },
    liesOnTrimmedRail: liesOnRail,
    revolutionPatchRefit: refitPatchedRevolution,
    loftRailRefit: refitLoftRail,
    gridPatch: { ...GRID_PATCH_IMPL, distance: distanceToGrid },
    patchIntersection: PATCH_INTERSECTION_IMPL,
    surfaceIntersection: SURFACE_INTERSECTION_IMPL,
    curvedEdge: CURVED_EDGE_OPS,
    promoteDisc: (mesh, trim, host, distance) => buildDevelopedDiscChordPrism(mesh, trim, host, distance),
    promoteLoop: buildIntrinsicLoopChordPrism,
    pick: CURVED_PICK_IMPL,
    bump: CIRCLE_BUMP_IMPL,
    railLoopRunsWithHost,
    railLoopRunsWithHostDense,
    railPointInLoopDense,
    throughCut: DISC_THROUGH_CUT_IMPL,
    trimForward: trimSideForward,
    seam: { relocateClosedBandSeam, relocateSeamIfStraddled },
    crossDevelopedArcs: (a, b, host, tol) => crossDevelopedArcs(a, b, developHost(host, RAIL_ACCESS), tol),
    crossDevelopedArcWithCurve: (arc, host, pointAt, tol) =>
        crossDevelopedArcWithCurve(arc, developHost(host, RAIL_ACCESS), host, pointAt, tol),
    trimRim: TRIM_RIM_IMPL,
    hostedCircles: HOSTED_CIRCLE_CARRY_IMPL,
    hostedWall: HOSTED_WALL_IMPL,
};
registerDevelopedArcImpl(DEVELOPED_ARC_IMPL);
