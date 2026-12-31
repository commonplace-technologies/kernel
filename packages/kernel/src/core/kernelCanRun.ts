/**
 * The refusal codes of the kernel's verbs by name, and `canRun`
 * (contract in `docs/kernel/REFUSALS.md`). Split out
 * of `kernelApi.ts`, which re-exports the public names; the per-verb lists
 * themselves are in `verbs/verbCodes.ts`.
 * @internal
 */
import { verbHost } from './commands/ModelHistory';
import type { Model } from './Model';
import type { FoldParams, FoldUpNetParams, LayOutNetParams, MarkCreaseParams } from './kernelApi';
import type { FoldCurvedCreaseParams } from './kernelCurvedFold';
import type { FoldLayersParams } from './kernelLayerFold';
import type {
    CombineParams, DevelopParams, DrawArcCenterRadiusParams, DrawArcParams, DrawArcTwoPointParams, DrawArcValue, DrawCircleParams, DrawCuboidParams,
    DrawCurveParams, DrawEllipseParams, DrawLineParams, DrawPointsParams, DrawRectangleParams, FilletCornerParams, FilletEdgeParams,
    FilletParams, ImprintParams, LoftParams, MergeParams, MoveParams, InsertParams, MirrorParams, OffsetParams, PatchParams, RegrainParams, RevolveParams, SkinParams, SweepParams,
    TransformEntitiesParams,
} from './verbTypes';
import { drawArc, drawArcParams, drawCenterRadiusArc, drawCenterRadiusArcParams, drawTwoPointArc, type DrawCenterRadiusArcInput } from './verbs/arcVerb';
import { intersect as intersectImpl, move as moveImpl, subtract as subtractImpl, unite as uniteImpl } from './verbs/combineVerb';
import { bicubicPatch, type BicubicPatchParams } from './verbs/bicubicPatchVerb';
import { drawCircle, drawEllipse } from './verbs/circleVerb';
import { cuboid } from './verbs/cuboidVerb';
import { drawCurve } from './verbs/curveVerb';
import { makeDevelopable, tangentDevelopable, type MakeDevelopableParams, type TangentDevelopableParams } from './verbs/developableVerb';
import { filletCornerVerb, type FilletCornerCheckParams } from './verbs/filletCornerVerb';
import { filletSolidEdgeVerb, type FilletSolidEdgeCheckParams } from './verbs/filletSolidEdgeVerb';
import {
    foldUpNet as foldUpNetImpl, foldUpNetParams, layOutNet as layOutNetImpl, layOutNetParams,
    type FoldUpNetParams as FoldUpNetParamsImpl, type FoldUpNetValue as FoldUpNetValueImpl,
    type LayOutNetParams as LayOutNetParamsImpl, type LayOutNetValue as LayOutNetValueImpl,
} from './verbs/netVerb';
import { fold as foldImpl, foldParams, markCrease as markCreaseImpl, markCreaseParams, type FoldParams as FoldParamsImpl, type FoldValue as FoldValueImpl, type MarkCreaseParams as MarkCreaseParamsImpl } from './verbs/foldVerb';
import { foldCurvedCrease as foldCurvedCreaseImpl, foldCurvedCreaseParams, type FoldCurvedCreaseParams as FoldCurvedCreaseParamsImpl, type FoldCurvedCreaseValue as FoldCurvedCreaseValueImpl } from './verbs/curvedFoldVerb';
import { foldLayers as foldLayersImpl, foldLayersParams, type FoldLayersParams as FoldLayersParamsImpl, type FoldLayersValue as FoldLayersValueImpl } from './verbs/layerFoldVerb';
import { flipGrain, propagateGrain, rationalizeGrain, type FlipGrainParams, type PropagateGrainParams, type RationalizeGrainParams } from './verbs/grainVerb';
import { imprintIntersections } from './verbs/imprintIntersectionsVerb';
import { drawPolyline } from './verbs/lineVerb';
import { eraseEntities, eraseEntitiesParams, type EraseParams, type EraseValue } from './verbs/eraseEntitiesVerb';
import { annotateFaces, annotateParams, type AnnotateParams } from './verbs/annotateVerb';
import { loft as loftImpl } from './verbs/loftVerb';
import { offsetCheckParams, offsetVerb, type OffsetOutcome } from './verbs/offsetVerb';
import { toMatrix4, type Matrix4Like } from './math/Vec3Like';
import { mergeTriangles } from './verbs/mergeTrianglesVerb';
import { insertModel } from './verbs/insertVerb';
import { mirror as mirrorImpl } from './verbs/mirrorVerb';
import { patchFill, type PatchFillParams } from './verbs/patchFillVerb';
import { pathSweep } from './verbs/pathSweepVerb';
import { drawPoints } from './verbs/pointVerb';
import { drawRectangle } from './verbs/rectangleVerb';
import { revolveVerb } from './verbs/revolveVerb';
import { TRANSFORM_REFUSAL_CODES, transformEntities as transformEntitiesImpl, type TransformParams } from './verbs/transformEntitiesVerb';
import { skin as skinImpl } from './verbs/skinVerb';
import {
    GENERAL_REFUSALS,
    type GeneralRefusalCode,
    type MeshVerbContext as MeshVerbContextImpl,
    type VerbResult as VerbResultImpl,
    type VerbRunOptions,
} from './verbs/VerbCore';
import {
    ARC_CODES, CIRCLE_CODES, COMBINE_CODES, CUBOID_CODES, CURVE_CODES, DEVELOP_CODES, ELLIPSE_CODES, FILLET_CODES,
    FOLD_CODES, FOLD_CURVED_CREASE_CODES, FOLD_LAYERS_CODES, FOLD_UP_NET_CODES, GRAIN_CODES, IMPRINT_CODES, LAY_OUT_NET_CODES, LINE_CODES, LOFT_CODES, MARK_CREASE_CODES,
    ANNOTATE_CODES, ERASE_CODES, MERGE_CODES, MOVE_CODES, INSERT_CODES, MIRROR_CODES, OFFSET_CODES, PATCH_CODES, POINT_CODES, RECTANGLE_CODES, REVOLVE_CODES, SKIN_CODES, SWEEP_CODES,
} from './verbs/verbCodes';
import type { Refusal } from './kernelShapes';
import { refusalFields } from './kernelShapes';
import { misplacedAdjunctFault, type Mutable } from './kernelDryRun';
import { operandFault, operandFaultText } from './kernelOperands';

// --- Verbs -------------------------------------------------------------------

/** A verb as the package gives it: `(ctx, params)`, the runner's options kept inside. */

/**
 * The refusal for operands that do not parse, the mesh untouched.
 * @internal
 */
export function invalidOperands<T>(issues: readonly { message: string }[]): Promise<VerbResultImpl<T, GeneralRefusalCode>> {
    const none = () => ({ vertices: [], halfEdges: [], faces: [] });
    const message = issues.map((i) => i.message).join(' ');
    return Promise.resolve({ ok: false, error: { code: 'invalid-operands', message, kind: 'operands' }, notices: [], created: none(), removed: none(), became: { faces: [], halfEdges: [], bodies: [] } });
}

/**
 * `draw.arc` about a center (and `draw.arcCenterRadius`, its earlier
 * name): the operands checked, then the arc drawn.
 * @internal
 */
export function drawArcAboutCenter(ctx: MeshVerbContextImpl, params: DrawCenterRadiusArcInput, run?: VerbRunOptions) {
    const parsed = drawCenterRadiusArcParams.safeParse(params);
    return parsed.success ? drawCenterRadiusArc(ctx, parsed.data, run) : invalidOperands<DrawArcValue>(parsed.error.issues);
}

/**
 * `draw.arc`, either shape: about a center when the operands name a
 * `center`, else through three points.
 * @internal
 */
export function drawArcEitherShape(ctx: MeshVerbContextImpl, params: DrawArcParams, run?: VerbRunOptions) {
    if (params !== null && typeof params === 'object' && params.center !== undefined) return drawArcAboutCenter(ctx, params as DrawCenterRadiusArcInput, run);
    const parsed = drawArcParams.safeParse(params);
    return parsed.success ? drawArc(ctx, parsed.data, run) : invalidOperands<DrawArcValue>(parsed.error.issues);
}

/** Each verb's own refusal codes, by the name {@link canRun} takes. */
const VERB_CODES = {
    'draw.line': LINE_CODES,
    'draw.rectangle': RECTANGLE_CODES,
    'draw.points': POINT_CODES,
    'draw.circle': CIRCLE_CODES,
    'draw.ellipse': ELLIPSE_CODES,
    'draw.arc': ARC_CODES,
    'draw.arcTwoPoint': ARC_CODES,
    'draw.arcCenterRadius': ARC_CODES,
    'draw.curve': CURVE_CODES,
    'draw.cuboid': CUBOID_CODES,
    loft: LOFT_CODES,
    revolve: REVOLVE_CODES,
    skin: SKIN_CODES,
    sweep: SWEEP_CODES,
    imprint: IMPRINT_CODES,
    merge: MERGE_CODES,
    erase: ERASE_CODES,
    annotate: ANNOTATE_CODES,
    unite: COMBINE_CODES,
    subtract: COMBINE_CODES,
    intersect: COMBINE_CODES,
    move: MOVE_CODES,
    insert: INSERT_CODES,
    mirror: MIRROR_CODES,
    transformEntities: TRANSFORM_REFUSAL_CODES,
    offset: OFFSET_CODES,
    develop: DEVELOP_CODES,
    regrain: GRAIN_CODES,
    markCrease: MARK_CREASE_CODES,
    fold: FOLD_CODES,
    foldCurvedCrease: FOLD_CURVED_CREASE_CODES,
    foldLayers: FOLD_LAYERS_CODES,
    layOutNet: LAY_OUT_NET_CODES,
    foldUpNet: FOLD_UP_NET_CODES,
    fillet: FILLET_CODES,
    patch: PATCH_CODES,
} as const;

/**
 * A verb's name as {@link canRun} and {@link refusalCodes} take it: the
 * bare verb (`offset`, `revolve`), or `draw.` and the shape (`draw.line`).
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type KernelVerbName = keyof typeof VERB_CODES;

/**
 * The codes verb `V` may refuse with: its own, and the ones every verb
 * may return (`invalid-operands`, `postcondition-refused`,
 * `read-only-context`, `not-committed`, `load-failed`,
 * `unsupported-geometry`, `threw`). A code outside them is never
 * returned: a kernel failure the verb does not name comes back as
 * `threw`. `RefusalCode<'offset'>` is Offset's; `RefusalCode` alone is
 * any verb's. A code added to a verb is an observable change.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type RefusalCode<V extends KernelVerbName = KernelVerbName> = (typeof VERB_CODES)[V][number] | GeneralRefusalCode;

/**
 * Every code verb `verb` may refuse with ({@link RefusalCode}), its own
 * first, then the general ones: for a host's table of messages or
 * enablement rules, and for a test that a host handles each.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function refusalCodes<V extends KernelVerbName>(verb: V): readonly RefusalCode<V>[] {
    return [...VERB_CODES[verb], ...GENERAL_REFUSALS] as readonly RefusalCode<V>[];
}

/** Each verb's checks, by name: the verb itself, run with `checkOnly`. */
const VERB_CHECKS = {
    'draw.line': drawPolyline,
    'draw.rectangle': drawRectangle,
    'draw.points': drawPoints,
    'draw.circle': drawCircle,
    'draw.ellipse': drawEllipse,
    'draw.arc': drawArcEitherShape,
    'draw.arcTwoPoint': drawTwoPointArc,
    'draw.arcCenterRadius': drawArcAboutCenter,
    'draw.curve': drawCurve,
    'draw.cuboid': cuboid,
    loft: loftImpl,
    revolve: revolveVerb,
    skin: skinImpl,
    sweep: pathSweep,
    imprint: imprintIntersections,
    merge: mergeTriangles,
    erase: (ctx: MeshVerbContextImpl, params: EraseParams, run?: VerbRunOptions) => {
        const parsed = eraseEntitiesParams.safeParse(params);
        return parsed.success ? eraseEntities(ctx, parsed.data, run) : invalidOperands<EraseValue>(parsed.error.issues);
    },
    annotate: (ctx: MeshVerbContextImpl, params: AnnotateParams, run?: VerbRunOptions) => {
        const parsed = annotateParams.safeParse(params);
        return parsed.success ? annotateFaces(ctx, parsed.data, run) : invalidOperands<undefined>(parsed.error.issues);
    },
    unite: uniteImpl,
    subtract: subtractImpl,
    intersect: intersectImpl,
    move: (ctx: MeshVerbContextImpl, params: { matrix: Matrix4Like }, run?: VerbRunOptions) => moveImpl(ctx, { matrix: toMatrix4(params.matrix) }, run),
    insert: (ctx: MeshVerbContextImpl, params: InsertParams, run?: VerbRunOptions) => insertModel(ctx, params, run),
    mirror: (ctx: MeshVerbContextImpl, params: MirrorParams, run?: VerbRunOptions) => mirrorImpl(ctx, params, run),
    transformEntities: (ctx: MeshVerbContextImpl, params: TransformParams, run?: VerbRunOptions) => transformEntitiesImpl(ctx, params, run),
    offset: (ctx: MeshVerbContextImpl, params: OffsetParams, run?: VerbRunOptions) => {
        const parsed = offsetCheckParams.safeParse(params);
        return parsed.success ? offsetVerb(ctx, parsed.data, run) : invalidOperands<OffsetOutcome>(parsed.error.issues);
    },
    develop: (ctx: MeshVerbContextImpl, params: MakeDevelopableParams | TangentDevelopableParams, run?: VerbRunOptions) =>
        'directrix' in params ? tangentDevelopable(ctx, params, run) : makeDevelopable(ctx, params, run),
    regrain: (ctx: MeshVerbContextImpl, params: FlipGrainParams | PropagateGrainParams | RationalizeGrainParams, run?: VerbRunOptions) => {
        if ('faceIds' in params) return flipGrain(ctx, params, run);
        return 'faceId' in params ? propagateGrain(ctx, params, run) : rationalizeGrain(ctx, params, run);
    },
    markCrease: (ctx: MeshVerbContextImpl, params: MarkCreaseParamsImpl, run?: VerbRunOptions) => {
        const parsed = markCreaseParams.safeParse(params);
        return parsed.success ? markCreaseImpl(ctx, parsed.data, run) : invalidOperands<{ markedEdgeCount: number }>(parsed.error.issues);
    },
    fold: (ctx: MeshVerbContextImpl, params: FoldParamsImpl, run?: VerbRunOptions) => {
        const parsed = foldParams.safeParse(params);
        return parsed.success ? foldImpl(ctx, parsed.data, run) : invalidOperands<FoldValueImpl>(parsed.error.issues);
    },
    foldCurvedCrease: (ctx: MeshVerbContextImpl, params: FoldCurvedCreaseParamsImpl, run?: VerbRunOptions) => {
        const parsed = foldCurvedCreaseParams.safeParse(params);
        return parsed.success ? foldCurvedCreaseImpl(ctx, parsed.data, run) : invalidOperands<FoldCurvedCreaseValueImpl>(parsed.error.issues);
    },
    foldLayers: (ctx: MeshVerbContextImpl, params: FoldLayersParamsImpl, run?: VerbRunOptions) => {
        const parsed = foldLayersParams.safeParse(params);
        return parsed.success ? foldLayersImpl(ctx, parsed.data, run) : invalidOperands<FoldLayersValueImpl>(parsed.error.issues);
    },
    layOutNet: (ctx: MeshVerbContextImpl, params: LayOutNetParamsImpl, run?: VerbRunOptions) => {
        const parsed = layOutNetParams.safeParse(params);
        return parsed.success ? layOutNetImpl(ctx, parsed.data, run) : invalidOperands<LayOutNetValueImpl>(parsed.error.issues);
    },
    foldUpNet: (ctx: MeshVerbContextImpl, params: FoldUpNetParamsImpl, run?: VerbRunOptions) => {
        const parsed = foldUpNetParams.safeParse(params);
        return parsed.success ? foldUpNetImpl(ctx, parsed.data, run) : invalidOperands<FoldUpNetValueImpl>(parsed.error.issues);
    },
    fillet: (ctx: MeshVerbContextImpl, params: FilletSolidEdgeCheckParams | FilletCornerCheckParams, run?: VerbRunOptions) =>
        'edgeId' in params ? filletSolidEdgeVerb(ctx, params, run) : filletCornerVerb(ctx, params, run),
    patch: (ctx: MeshVerbContextImpl, params: PatchFillParams | BicubicPatchParams, run?: VerbRunOptions) =>
        'edgeIds' in params ? patchFill(ctx, params, run) : bicubicPatch(ctx, params, run),
} satisfies { [V in KernelVerbName]: (ctx: MeshVerbContextImpl, params: Mutable<CanRunOperands<V>>, run?: VerbRunOptions) => Promise<VerbResultImpl<unknown, string>> };

/**
 * Run the verb named `verb` on `ctx` with `params` as given, committing
 * one step: an edit a save recorded (`since.edits`), run again. `null`
 * when no verb has that name.
 * @internal
 */
export function runNamedVerb(ctx: MeshVerbContextImpl, verb: string, params: unknown): Promise<VerbResultImpl<unknown, string>> | null {
    if (!Object.prototype.hasOwnProperty.call(VERB_CHECKS, verb)) return null;
    const run = VERB_CHECKS[verb as KernelVerbName] as (ctx: MeshVerbContextImpl, params: unknown) => Promise<VerbResultImpl<unknown, string>>;
    return run(ctx, params);
}

/**
 * The operands {@link canRun} takes for verb `V`: the verb's own, with
 * its amount left optional where it has one (`offset`'s `distance` and
 * `vector`, `revolve`'s `degrees`, `fillet`'s `radius`), since a host asks
 * before the user has chosen it.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type CanRunOperands<V extends KernelVerbName> =
    V extends 'revolve' ? Omit<RevolveParams, 'degrees'> & { readonly degrees?: number }
    : V extends 'fillet' ? (Omit<FilletEdgeParams, 'radius'> | Omit<FilletCornerParams, 'radius'>) & { readonly radius?: number }
    : VerbParamsMap[V];

/**
 * Every verb's operands, by the verb's name ({@link KernelVerbName}):
 * `VerbParamsMap['draw.circle']` is `DrawCircleParams`. For a host that
 * runs verbs by name (a command line, an agent's tools).
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface VerbParamsMap {
    /** The operands of `draw.line`. */
    'draw.line': DrawLineParams;
    /** The operands of `draw.rectangle`. */
    'draw.rectangle': DrawRectangleParams;
    /** The operands of `draw.points`. */
    'draw.points': DrawPointsParams;
    /** The operands of `draw.circle`. */
    'draw.circle': DrawCircleParams;
    /** The operands of `draw.ellipse`. */
    'draw.ellipse': DrawEllipseParams;
    /** The operands of `draw.arc`. */
    'draw.arc': DrawArcParams;
    /** The operands of `draw.arcTwoPoint`. */
    'draw.arcTwoPoint': DrawArcTwoPointParams;
    /** The operands of `draw.arcCenterRadius`. */
    'draw.arcCenterRadius': DrawArcCenterRadiusParams;
    /** The operands of `draw.curve`. */
    'draw.curve': DrawCurveParams;
    /** The operands of `draw.cuboid`. */
    'draw.cuboid': DrawCuboidParams;
    /** The operands of `loft`. */
    loft: LoftParams;
    /** The operands of `revolve`. */
    revolve: RevolveParams;
    /** The operands of `skin`. */
    skin: SkinParams;
    /** The operands of `sweep`. */
    sweep: SweepParams;
    /** The operands of `imprint`. */
    imprint: ImprintParams;
    /** The operands of `merge`. */
    merge: MergeParams;
    /** The operands of `erase`. */
    erase: EraseParams;
    /** The operands of `annotate`. */
    annotate: AnnotateParams;
    /** The operands of `unite`. */
    unite: CombineParams;
    /** The operands of `subtract`. */
    subtract: CombineParams;
    /** The operands of `intersect`. */
    intersect: CombineParams;
    /** The operands of `move`. */
    move: MoveParams;
    /** The operands of `insert`. */
    insert: InsertParams;
    /** The operands of `mirror`. */
    mirror: MirrorParams;
    /** The operands of `transformEntities`. */
    transformEntities: TransformEntitiesParams;
    /** The operands of `offset`. */
    offset: OffsetParams;
    /** The operands of `develop`. */
    develop: DevelopParams;
    /** The operands of `regrain`. */
    regrain: RegrainParams;
    /** The operands of `markCrease`. */
    markCrease: MarkCreaseParams;
    /** The operands of `fold`. */
    fold: FoldParams;
    /** The operands of `foldCurvedCrease`. */
    foldCurvedCrease: FoldCurvedCreaseParams;
    /** The operands of `foldLayers`. */
    foldLayers: FoldLayersParams;
    /** The operands of `layOutNet`. */
    layOutNet: LayOutNetParams;
    /** The operands of `foldUpNet`. */
    foldUpNet: FoldUpNetParams;
    /** The operands of `fillet`. */
    fillet: FilletParams;
    /** The operands of `patch`. */
    patch: PatchParams;
}

/**
 * What {@link canRun} answers: `ok`, or the code and the sentence the
 * verb would refuse with.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type CanRunResult<C extends string = string> = {
      /** The verb would accept the operands. */
      readonly ok: true;
  } | {
      /** The verb would refuse. */
      readonly ok: false;
      /** Why: its code and the sentence a host may show. */
      readonly error: Refusal<C>;
  };

/**
 * Would `verb` accept these operands in `model`? Runs the
 * checks the verb's commit runs first, on the same code: its chunks load,
 * the ids resolve, and its operand rules apply (Revolve's profile and
 * axis, Offset's curved-push and frame-inset rules, Loft's profiles and
 * rails, a Fold's sheet, …). Nothing is built and the model, its history
 * and its ids are untouched. An amount the host has not chosen yet may be
 * left out ({@link CanRunOperands}).
 *
 * `ok` says the operands pass; the commit can still refuse for what only
 * building it finds (an amount too large, a result the postcondition gate
 * refuses). The `message` is the sentence the commit's refusal carries: a
 * host may show it as it stands.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export async function canRun<V extends KernelVerbName>(
    model: Model | MeshVerbContextImpl,
    verb: V,
    operands: CanRunOperands<V>,
): Promise<CanRunResult<RefusalCode<V>>> {
    const ctx = verbHost(model);
    const misplaced = misplacedAdjunctFault(verb, operands);
    if (misplaced) return { ok: false, ...refusalFields('invalid-operands' as RefusalCode<V>, misplaced) };
    const bad = operandFault(verb, operands, { canRun: true });
    if (bad) return { ok: false, ...refusalFields('invalid-operands' as RefusalCode<V>, operandFaultText(bad, { formatDistance: ctx.formatDistance })) };
    const check = VERB_CHECKS[verb] as (ctx: MeshVerbContextImpl, params: CanRunOperands<V>, run?: VerbRunOptions) => Promise<VerbResultImpl<unknown, string>>;
    const result = await check(ctx, operands, { checkOnly: true });
    if (result.ok || !result.error) return { ok: true };
    return { ok: false, ...refusalFields(result.error.code as RefusalCode<V>, result.error.message) };
}
