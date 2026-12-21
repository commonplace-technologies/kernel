/**
 * The refusal codes of the kernel's public verbs:
 * per verb, the codes it may return besides {@link GENERAL_REFUSALS}. The
 * runner reports any other code as `threw` (its tag kept as `cause`), and
 * under the test runner a refusal a verb states itself but does not list
 * here fails the test (`VerbCore.ts`), so a list cannot fall behind its
 * verb's tests. Where a verb passes a kernel union through, the list is
 * built with {@link refusalsCovering}, which does not compile while a
 * member of that union is missing.
 *
 * The public names (`LineRefusalCode`, …) are in `kernelApi.ts`; the
 * reference for hosts is `docs/kernel/REFUSALS.md`. Adding a code here is
 * an observable change.
 * @internal
 */
import type { BooleanResult } from '../bsp/MeshBoolean';
import type { FoldPlanRefusal, ReshapePlanRefusal } from '../folding/planFold';
import type { CurvedFoldSheetRefusal } from './curvedFoldVerb';
import type { LayerFoldRefusal } from '../folding/LayerFold';
import type { DevelopedTrimRejectionReason } from '../half-edge/DevelopedArcCore';
import type { IntersectAndImprintRefusal } from '../half-edge/Imprint';
import type { LoftRailRefusalCode } from '../half-edge/LoftRails';
import type { LoftProfileRejection } from '../half-edge/LoftTargets';
import type { PatchFillRefusal } from '../half-edge/PatchFill';
import type { RevolveRefusalReason } from '../half-edge/RevolveCompose';
import type { RevolveProfileRejection } from '../half-edge/RevolveOperands';
import type { SolidFilletRefusalReason } from '../half-edge/SolidEdgeFillet';
import type { SweepRefusalReason } from '../half-edge/SweepRefusal';
import type { TrimmedRailOffsetRejectionReason } from '../half-edge/TrimmedRailOffset';
import { refusalsCovering } from './VerbCore';

/**
 * A drawn edge the non-manifold policy refuses (ADR-034: a line run off
 * the face it starts in along a slit, a fan it would make non-manifold,
 * …); the policy's own tag is the error's `cause`. And `edge-unplaceable`:
 * an edge no face can take, which the drawing path's last resort would
 * have threaded into two faces' loops (`LegacyDrawRejection`). Every draw
 * verb that makes edges can meet them.
 */
const NON_MANIFOLD = ['non-manifold', 'edge-unplaceable'] as const;

/**
 * `draw.line`.
 * @internal
 */
export const LINE_CODES = ['zero-length-segment', 'unknown-face', 'not-a-ruled-host', ...NON_MANIFOLD] as const;

/**
 * `draw.rectangle`.
 * @internal
 */
export const RECTANGLE_CODES = ['degenerate-rectangle', 'not-a-rectangle', ...NON_MANIFOLD] as const;

/**
 * `draw.points`: only the general codes.
 * @internal
 */
export const POINT_CODES = [] as const;

/** Where a circle or an ellipse is placed (`placement` in `circleVerb.ts`). */
const PLACEMENT = ['zero-normal', 'unknown-face', 'degenerate-face', 'normal-off-host', 'center-off-host'] as const;

/** A developed trim's refusals: a shape drawn on a curved wall. */
const ON_CURVED_WALL = refusalsCovering<DevelopedTrimRejectionReason>()([
    'host-kind-unsupported', 'non-developable-host', 'development-deferred', 'promote-region-unsupported',
    'face-not-in-mesh', 'degenerate-host', 'invalid-radius', 'exits-host-face', 'wraps-band', 'crosses-edge',
    'offset-past-focal', 'bump-unsupported', 'decal-too-wide-for-straight-cut', 'through-cut-unsupported',
    'past-cut-locus', 'geodesic-unconverged', 'stretch-unsupported',
] as const);

/**
 * `draw.circle`: its placement, and on a curved wall the developed trim's reasons.
 * @internal
 */
export const CIRCLE_CODES = ['radius-too-small', ...PLACEMENT, 'unsupported-host', ...ON_CURVED_WALL, ...NON_MANIFOLD] as const;

/**
 * `draw.ellipse`.
 * @internal
 */
export const ELLIPSE_CODES = ['radius-too-small', 'ellipse-on-curved-wall', ...PLACEMENT, ...NON_MANIFOLD] as const;

/**
 * `draw.arc`, `draw.arcTwoPoint`, `draw.arcCenterRadius`.
 * @internal
 */
export const ARC_CODES = [
    'zero-chord', 'collinear-points', 'zero-normal', 'zero-radius', 'start-off-plane', 'zero-sweep', 'full-turn', ...ON_CURVED_WALL,
    ...NON_MANIFOLD,
] as const;

/**
 * `draw.curve`.
 * @internal
 */
export const CURVE_CODES = ['zero-chord', ...NON_MANIFOLD] as const;

/**
 * `draw.cuboid`.
 * @internal
 */
export const CUBOID_CODES = ['degenerate-base', 'degenerate-height', 'invalid-sweep', 'non-planar-base', 'rim-off-plane', ...NON_MANIFOLD] as const;

/**
 * `loft`: its operands, the profile predicate, the rails, and the loft's own.
 * @internal
 */
export const LOFT_CODES = refusalsCovering<LoftProfileRejection | LoftRailRefusalCode>()([
    'unknown-face', 'unknown-edge', 'unknown-corner', 'not-in-operand', 'same-face', 'empty',
    'inner-loops', 'non-line-edge', 'too-few-corners', 'chain-unequal-counts', 'chain-curved',
    'rail-not-a-wire', 'rail-misses-profile', 'rail-curve-kind', 'rails-share-corner',
    'curved-unpaired', 'degenerate-profile', 'uncorrespondable-profiles', 'kernel-rejected',
] as const);

/**
 * `revolve`: its operands, the profile predicate, and the planner's reasons.
 * @internal
 */
export const REVOLVE_CODES = refusalsCovering<RevolveProfileRejection | RevolveRefusalReason>()([
    'unknown-face', 'unknown-edge', 'profile-not-a-wire', 'profile-not-open-chain',
    'face-has-holes', 'face-too-few-corners', 'face-curved-edges',
    'degenerate-axis', 'axis-pierces-face', 'axis-crosses-outline-often', 'profile-shares-edges',
    'curve-not-revolvable', 'curve-meets-axis', 'corner-touches-axis', 'curve-evaluator-loading',
] as const);

/**
 * `skin`.
 * @internal
 */
export const SKIN_CODES = ['unknown-edge', 'same-edge', 'skin-rejected'] as const;

/**
 * `sweep`.
 * @internal
 */
export const SWEEP_CODES = refusalsCovering<SweepRefusalReason>()([
    'unknown-face', 'unknown-edge', 'path-not-a-wire', 'path-not-open-chain',
    'sweep.path-folds-back', 'sweep.curved-profile-path', 'sweep.translation-path', 'sweep.walls-fold-flat',
] as const);

/**
 * `imprint`: its operands and the cut's refusals.
 * @internal
 */
export const IMPRINT_CODES = refusalsCovering<IntersectAndImprintRefusal>()([
    'unknown-face', 'same-face', 'kernel-rejected',
    'not-loaded', 'face-not-in-mesh', 'surface-unresolved', 'no-intersection', 'faces-overlap', 'surface-kind-unsupported',
    'face-kind-unsupported', 'rails-not-carried', 'off-face', 'outside-face', 'wraps-band', 'band-hosts-features',
    'edge-unreadable', 'runs-beside-edge', 'curve-unsplittable', 'on-boundary',
] as const);

/**
 * `merge`.
 * @internal
 */
export const MERGE_CODES = ['nothing-to-merge'] as const;

/**
 * `regrain` (flip, propagate, rationalize).
 * @internal
 */
export const GRAIN_CODES = ['nothing-to-flip', 'unknown-face', 'no-ruled-quads'] as const;

type BooleanRefusal = Extract<BooleanResult, { ok: false }>['reason'];

/**
 * `unite`, `subtract`, `intersect`: the Boolean's own reasons.
 * @internal
 */
export const COMBINE_CODES = refusalsCovering<BooleanRefusal>()([
    'same-operand', 'empty-result', 'disjoint', 'numerical-failure', 'unsupported-input', 'non-manifold-result',
    'tolerance-over-cap', 'coincidence-contradicts', 'invalid-operand', 'inverted-operand', 'exact-refused',
] as const);

/**
 * `erase`: an id that names no vertex, edge or face of the mesh.
 * @internal
 */
export const ERASE_CODES = ['unknown-entity'] as const;

/**
 * `move`.
 * @internal
 */
export const MOVE_CODES = ['not-rigid'] as const;

/**
 * `offset`: the operand policy, every mode's commit refusals, and the curved walls'.
 * @internal
 */
export const OFFSET_CODES = refusalsCovering<TrimmedRailOffsetRejectionReason>()([
    'unknown-face', 'unknown-edge', 'unknown-vertex', 'nothing-to-offset',
    'offset.curved-push-unsupported', 'offset.cannot-slant', 'offset.frame-inset-curved', 'offset.frame-inset-not-flat',
    'offset.not-a-chain', 'offset.mixed-selection',
    'offset-ladder-intersection-edge', 'offset-ladder-curve-kind', 'offset-ladder-zero', 'offset-ladder-refused', 'offset-ladder-loading',
    'offset-wall-refused', 'offset-chain-refused', 'offset-group-zero', 'offset-group-refused',
    'offset.rejected', 'offset.void-through-wall', 'offset.face-too-far', 'offset.invalid-result', 'offset.fuse-not-exact',
    'offset.self-crossing-solid', 'offset.sheet-wall-overlap', 'offset.degenerate-face', 'offset.island-undercut',
    'offset.frame-inset-zero', 'offset.frame-inset-too-far', 'offset.frame-inset-failed', 'offset.frame-outset-off-face',
    'offset.carve-not-exact', 'offset.composer-failed', 'offset.composer-loading', 'offset.join-loading',
    'offset.patch-push-refused', 'offset.strip-through-unsupported', 'offset.sub-region-failed', 'offset.sweep-failed',
    'offset.through-cut-failed', 'offset.rail-drill-unavailable', 'offset.rail-offset-failed', 'offset.rail-sweep-failed',
    'offset.rail-sweep-loading', 'offset.rail-sweep-unavailable',
    'offset-surface-not-a-rail-pair', 'offset-past-focal', 'reaches-far-wall', 'boundary-would-change', 'boundary-unsupported',
] as const);

/**
 * `develop`.
 * @internal
 */
export const DEVELOP_CODES = ['degenerate-rail', 'degenerate-ruling', 'degenerate-directrix'] as const;

/**
 * `markCrease`.
 * @internal
 */
export const MARK_CREASE_CODES = ['not-a-crease', 'nothing-to-mark'] as const;

/**
 * `fold`: the sheet's, the drive's and the reshape's reasons.
 * @internal
 */
export const FOLD_CODES = refusalsCovering<FoldPlanRefusal | ReshapePlanRefusal>()([
    'empty', 'unknown-face', 'not-in-operand', 'not-flat', 'not-connected', 'not-a-disk', 'branching-edge', 'curved-edge', 'corrupt-ring',
    'unknown-crease', 'nothing-to-fold', 'locked', 'contact', 'no-rigid-path', 'steps-lost', 'no-such-step', 'plate', 'not-flexible',
    'has-holes', 'curved-sides', 'fixed-vertex', 'odd-vertex', 'not-closed',
] as const);

/**
 * `foldLayers`: the sheet's reasons and the layer fold's.
 * @internal
 */
export const FOLD_LAYERS_CODES = refusalsCovering<LayerFoldRefusal>()([
    'empty', 'unknown-face', 'not-in-operand', 'not-flat', 'not-connected', 'not-a-disk', 'branching-edge', 'curved-edge', 'corrupt-ring',
    'has-holes', 'curved-sides', 'not-folded-flat', 'layers-unknown', 'degenerate-line', 'nothing-to-fold',
    'line-crosses-twice', 'layers-joined', 'not-a-reverse', 'not-flat-foldable',
] as const);

/**
 * `foldCurvedCrease`: the sheet's reasons and the reflection's.
 * @internal
 */
export const FOLD_CURVED_CREASE_CODES = refusalsCovering<CurvedFoldSheetRefusal>()([
    'unknown-crease', 'crease-not-curved', 'not-two-panels', 'not-flat', 'panel-shape', 'sheet-edited',
    'fold-out-of-range', 'degenerate', 'crease-not-graph', 'crease-corner', 'too-steep', 'arc-wraps', 'no-fit',
] as const);

/**
 * `layOutNet`.
 * @internal
 */
export const LAY_OUT_NET_CODES = [
    'not-one-net', 'not-flat', 'has-hole', 'curved-edge', 'refused-face', 'hem-mold-line', 'curved-fold', 'corner-relief', 'failed',
] as const;

/**
 * `foldUpNet`: the fold's reasons, and the seams'.
 * @internal
 */
export const FOLD_UP_NET_CODES = refusalsCovering<FoldPlanRefusal>()([
    'empty', 'unknown-face', 'not-in-operand', 'not-flat', 'not-connected', 'not-a-disk', 'branching-edge', 'curved-edge', 'corrupt-ring',
    'unknown-crease', 'nothing-to-fold', 'locked', 'contact', 'no-rigid-path', 'steps-lost', 'no-such-step', 'plate', 'not-flexible',
    'seam-gap', 'not-closed',
] as const);

/**
 * `fillet` (a solid's edge, or a corner of two edges): the corner's and the solid fillet's reasons.
 * @internal
 */
export const FILLET_CODES = refusalsCovering<SolidFilletRefusalReason>()([
    'unknown-edge', 'not-a-line', 'same-edge', 'invalid-geometry', 'manifold-edge',
    'not-a-solid-edge', 'curved-face', 'flat-edge', 'vertex-blend', 'end-face-not-square', 'radius-too-large', 'invalid-radius', 'shared-edge',
] as const);

/**
 * `patch` (a frame's fill, or a bicubic patch).
 * @internal
 */
export const PATCH_CODES = refusalsCovering<PatchFillRefusal>()([
    'unknown-edge', 'not-a-frame', 'unsupported-side', 'arc-too-wide', 'corners-do-not-meet', 'weight-not-positive',
    'not-divisible', 'no-nudge', 'degenerate-patch', 'patch-rejected',
] as const);
