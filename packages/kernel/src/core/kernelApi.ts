/**
 * The kernel's 0.1 surface (ADR-132; plan 132 step 5): the names the
 * kernel package exports, each declared here under the name the package
 * gives it and bound to the module that implements it. The host keeps
 * its own names and imports the implementing modules directly; nothing in
 * the app loads this file.
 *
 * Naming (2026-11-13): a shape made from parameters is a member of
 * `draw` (`draw.line`, `draw.arc`, `draw.cuboid`); a verb that acts on
 * existing geometry is the bare verb (`loft`, `revolve`, `fillet`,
 * `sweep`). Everything is `@experimental` in 0.1.
 */
import type { Command as CommandImpl, CommandExecutor as CommandExecutorImpl, CommandRefusal as CommandRefusalImpl } from './commands/Command';
import { MeshHistory as MeshHistoryImpl } from './commands/MeshHistory';
export { meshVerbContext } from './commands/ModelHistory';
import { setMeshPostconditionGate as setMeshPostconditionGateImpl } from './commands/MeshPostconditionGate';
import { unfoldFaces, type Pattern as PatternImpl, type UnfoldOptions as UnfoldOptionsImpl } from './analysis/Unfolding';
import { placeFeatures, type SheetFeature } from './analysis/SheetFromPart';
import { paperModel as paperModelImpl, type PaperModel as PaperModelImpl, type PaperOptions as PaperOptionsImpl } from './analysis/PaperCraft';
import { pageSVG, pagesPDF } from './analysis/PaperOutput';
import type { Model } from './Model';
import { meshOf } from './half-edge/ModelTable';
import { kernelQuery } from './half-edge/KernelQuery';
import { kernelTessellation as kernelTessellationImpl } from './half-edge/KernelTessellation';
import type { KernelTessellation as KernelTessellationImpl, TessellationOptions as TessellationOptionsImpl } from './half-edge/KernelTessellation';
import { computeMassProperties as computeMassPropertiesImpl } from './half-edge/MassProperties';
import type { MassPropertiesResult as MassPropertiesResultImpl } from './half-edge/MassProperties';
import {
    computeEulerPoincareCounts as computeEulerPoincareCountsImpl,
    computeSignedVolume as computeSignedVolumeImpl,
    isMeshClosed as isMeshClosedImpl,
    validateMesh,
} from './half-edge/MeshValidator';
import { ToleranceContext as ToleranceContextImpl, toleranceContext as toleranceContextImpl } from './ToleranceContext';
import type { ToleranceConfig as ToleranceConfigImpl } from './ToleranceContext';
import { drawTwoPointArc } from './verbs/arcVerb';
import { intersect as intersectImpl, move as moveImpl, subtract as subtractImpl, unite as uniteImpl } from './verbs/combineVerb';
import { bicubicPatch } from './verbs/bicubicPatchVerb';
import { drawCircle, drawEllipse } from './verbs/circleVerb';
import { cuboid } from './verbs/cuboidVerb';
import { drawCurve } from './verbs/curveVerb';
import { makeDevelopable, tangentDevelopable } from './verbs/developableVerb';
import { filletCornerVerb } from './verbs/filletCornerVerb';
import { filletSolidEdgeVerb } from './verbs/filletSolidEdgeVerb';
import { checkFlatFold as checkFlatFoldImpl, type FlatFoldCheck as FlatFoldCheckImpl, type FoldVertexProblem } from './folding/FoldChecks';
import {
    foldUpNet as foldUpNetImpl, foldUpNetParams, layOutNet as layOutNetImpl, layOutNetParams,
    type FoldUpNetParams as FoldUpNetParamsImpl, type FoldUpNetValue as FoldUpNetValueImpl,
    type LayOutNetParams as LayOutNetParamsImpl, type LayOutNetValue as LayOutNetValueImpl,
} from './verbs/netVerb';
import { fold as foldImpl, foldParams, markCrease as markCreaseImpl, markCreaseParams, type FoldParams as FoldParamsImpl, type FoldValue as FoldValueImpl, type MarkCreaseParams as MarkCreaseParamsImpl, type FoldHow } from './verbs/foldVerb';
import { flipGrain, propagateGrain, rationalizeGrain } from './verbs/grainVerb';
import { imprintIntersections } from './verbs/imprintIntersectionsVerb';
import { drawPolyline } from './verbs/lineVerb';
import { eraseEntities, eraseEntitiesParams, type EraseParams, type EraseValue } from './verbs/eraseEntitiesVerb';
import { loft as loftImpl } from './verbs/loftVerb';
import { offsetParams, offsetVerb } from './verbs/offsetVerb';
import { toMatrix4 } from './math/Vec3Like';
import { mergeTriangles } from './verbs/mergeTrianglesVerb';
import { patchFill } from './verbs/patchFillVerb';
import { pathSweep } from './verbs/pathSweepVerb';
import { drawPoints } from './verbs/pointVerb';
import { drawRectangle } from './verbs/rectangleVerb';
import { revolveVerb } from './verbs/revolveVerb';
import { skin as skinImpl } from './verbs/skinVerb';
import {
    TRANSFORM_OPTION_KEYS,
    TRANSFORM_REFUSAL_CODES as TRANSFORM_REFUSAL_CODES_IMPL,
    planTransform as planTransformImpl,
    transformEntities as transformEntitiesImpl,
    type TransformOptions as TransformOptionsImpl,
    type TransformParams as TransformParamsImpl,
    type TransformPlan as TransformPlanImpl,
    type TransformSplit as TransformSplitImpl,
    type TransformValue as TransformValueImpl,
    type TransformWeld as TransformWeldImpl,
} from './verbs/transformEntitiesVerb';
import {
    type MeshVerbContext as MeshVerbContextImpl,
    type VerbError as VerbErrorImpl,
    type VerbResult as VerbResultImpl,
    type VerbRunOptions,
} from './verbs/VerbCore';
import { namedVerb, publicVerb } from './kernelDryRun';
import type {
    DevelopParams, DevelopValue, DrawArcCenterRadiusParams, DrawArcParams, DrawArcTwoPointParams, DrawArcValue, DrawCircleParams,
    DrawCircleValue, DrawCuboidParams, DrawCurveParams, DrawCurveValue, DrawEllipseParams, DrawEllipseValue, DrawLineParams,
    DrawLineValue, DrawPointsParams, DrawPointsValue, DrawRectangleParams, FilletParams, FilletValue, ImprintParams, ImprintValue,
    CombineParams, CombineValue, LoftParams, MarkCreaseValue, MergeParams, MergeValue, MoveParams, OffsetParams, OffsetValue, PatchParams, PatchValue, RegrainParams,
    RegrainValue, RevolveParams, SkinParams, SkinValue, SweepParams, TransformEntitiesParams,
} from './verbTypes';
export type { DryRunResult, DryRunValue, VerbOptions } from './kernelDryRun';

// --- Verbs -------------------------------------------------------------------

/**
 * The shapes drawn from parameters. Each takes a host (`meshVerbContext(mesh)`)
 * and a parameter object, commits one undoable step through the host's
 * history, and resolves to a `VerbResult`: the value, or a coded error with
 * the model as it was.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const draw = {
    /** A polyline through points; closed, it makes a face where its loop is flat. */
    line: namedVerb<DrawLineParams, DrawLineValue, RefusalCode<'draw.line'>>('draw.line', drawPolyline),
    /** A rectangle, from four corners or from a corner, two directions and two side lengths; it makes a face. */
    rectangle: namedVerb<DrawRectangleParams, undefined, RefusalCode<'draw.rectangle'>>('draw.rectangle', drawRectangle),
    /** Free points. */
    points: namedVerb<DrawPointsParams, DrawPointsValue, RefusalCode<'draw.points'>>('draw.points', drawPoints),
    /** A circle from its center and radius; it makes a disc, or imprints on the face it is drawn on. */
    circle: namedVerb<DrawCircleParams, DrawCircleValue, RefusalCode<'draw.circle'>>('draw.circle', drawCircle),
    /** An ellipse from its center and two semi-axes; it makes a face, or imprints on the face it is drawn on. */
    ellipse: namedVerb<DrawEllipseParams, DrawEllipseValue, RefusalCode<'draw.ellipse'>>('draw.ellipse', drawEllipse),
    /** An arc: through three points (`start`, `through`, `end`), or about a `center` from `start` by `sweepDegrees`. */
    arc: namedVerb<DrawArcParams, DrawArcValue, RefusalCode<'draw.arc'>>('draw.arc', drawArcEitherShape),
    /** `draw.arc` with `through` called `bulge`. @deprecated Use `draw.arc` with `through`; this name goes in 0.5.0. */
    arcTwoPoint: namedVerb<DrawArcTwoPointParams, DrawArcValue, RefusalCode<'draw.arcTwoPoint'>>('draw.arcTwoPoint', drawTwoPointArc),
    /** `draw.arc` about a center. @deprecated Use `draw.arc` with `center`; this name goes in 0.5.0. */
    arcCenterRadius: namedVerb<DrawArcCenterRadiusParams, DrawArcValue, RefusalCode<'draw.arcCenterRadius'>>('draw.arcCenterRadius', drawArcAboutCenter),
    /** A Bézier or NURBS curve. */
    curve: namedVerb<DrawCurveParams, DrawCurveValue, RefusalCode<'draw.curve'>>('draw.curve', drawCurve),
    /** A prism on a base outline: a box, or any extruded outline. */
    cuboid: namedVerb<DrawCuboidParams, undefined, RefusalCode<'draw.cuboid'>>('draw.cuboid', cuboid),
} as const;

/**
 * Loft a surface through profiles.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const loft = namedVerb<LoftParams, undefined, RefusalCode<'loft'>>('loft', loftImpl);

/**
 * Revolve a profile about an axis.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const revolve = namedVerb<RevolveParams, undefined, RefusalCode<'revolve'>>('revolve', (ctx, params, run) => revolveVerb(ctx, params, run));

/**
 * Skin a ruled surface between two rails.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const skin = namedVerb<SkinParams, SkinValue, RefusalCode<'skin'>>('skin', skinImpl);

/**
 * Sweep a profile along a path.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const sweep = namedVerb<SweepParams, undefined, RefusalCode<'sweep'>, {
    /** `'follow'` (the default) turns the profile with the path; `'keep'` keeps its orientation. */ readonly orientation?: 'follow' | 'keep';
    /** `'center'` (the default) moves the profile onto the path; `'keep'` sweeps it where it is drawn. */ readonly position?: 'center' | 'keep';
}>('sweep', pathSweep, [{ keys: ['orientation', 'position'] }]);

/**
 * Imprint the curves where faces cross onto those faces.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const imprint = namedVerb<ImprintParams, ImprintValue, RefusalCode<'imprint'>>('imprint', imprintIntersections);

/**
 * Merge triangle pairs into quads where the pair is flat or ruled.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const merge = namedVerb<MergeParams, MergeValue, RefusalCode<'merge'>>('merge', mergeTriangles);

/**
 * Erase vertices, edges and faces as one undo step, as a host's
 * Delete does: an edge between two coplanar flat faces merges them, any
 * other boundary edge takes its face with it, a straight joint heals, a
 * face goes and leaves its edges. Ids: docs/kernel/ERASE.md.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const erase = publicVerb('erase', (ctx: MeshVerbContextImpl, params: EraseParams, run?: VerbRunOptions): Promise<VerbResultImpl<EraseValue, RefusalCode<'erase'>>> => {
    const parsed = eraseEntitiesParams.safeParse(params);
    return parsed.success ? eraseEntities(ctx, parsed.data, run) : invalidOperands(parsed.error.issues);
});
export type { EraseParams, EraseValue } from './verbs/eraseEntitiesVerb';

/**
 * Replace the edited mesh with its union with another solid, or join only its bodies `bodyIds`:
 * one undoable step, or the Boolean's reason as the error code.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const unite = publicVerb<CombineParams, CombineValue, RefusalCode<'unite'>, {
    /** Refuse with `exact-refused` where the exact engine refuses, instead of the BSP fallback (default `false`). */ readonly exactOnly?: boolean;
}>('unite', uniteImpl, [{ keys: ['exactOnly'] }]);

/**
 * Replace the edited mesh, or only its bodies `bodyIds`, with itself less another solid or its own `cutterBodyIds`.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const subtract = publicVerb<CombineParams, CombineValue, RefusalCode<'subtract'>, {
    /** Refuse with `exact-refused` where the exact engine refuses, instead of the BSP fallback (default `false`). */ readonly exactOnly?: boolean;
    /** With `cutterBodyIds`: leave the cutter bodies where they were (default `false`: used up). */ readonly keepCutter?: boolean;
}>('subtract', subtractImpl, [{ keys: ['exactOnly', 'keepCutter'] }]);

/**
 * Replace the edited mesh, or only its bodies `bodyIds`, with what it shares with another solid or they share.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const intersect = publicVerb<CombineParams, CombineValue, RefusalCode<'intersect'>, {
    /** Refuse with `exact-refused` where the exact engine refuses, instead of the BSP fallback (default `false`). */ readonly exactOnly?: boolean;
}>('intersect', intersectImpl, [{ keys: ['exactOnly'] }]);

/**
 * Move the whole edited mesh by a rotation and a translation. A scale, a
 * mirror, a projective bottom row or an entry that is not finite is
 * refused with `not-rigid`.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const move = namedVerb<MoveParams, undefined, RefusalCode<'move'>>('move', (ctx, params, run) => moveImpl(ctx, { matrix: toMatrix4(params.matrix) }, run));

/**
 * Move, rotate or scale corners, edges and faces of the edited mesh by an
 * affine map, as one undo step: the neighbors re-solve as the bend
 * option says (twist, keep flat, fold), an edge the map closes up welds,
 * a corner that cannot stay one point splits, and after a translation
 * collinear edges and coplanar faces merge. Makes exactly what
 * {@link planTransform} plans for the same mesh and operands. A
 * reflection is refused (`reflects`); every refusal leaves the mesh
 * untouched. Ids: docs/kernel/TRANSFORM.md.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const transformEntities = namedVerb<TransformEntitiesParams, TransformValue, RefusalCode<'transformEntities'>, TransformOptionsImpl & {
    /** Whether what moved imprints where it now crosses other faces. Default `true`. */ readonly imprint?: boolean;
}>('transformEntities', transformEntitiesImpl, [{ keys: ['imprint'] }, { keys: TRANSFORM_OPTION_KEYS, under: 'options' }]);

/**
 * What {@link transformEntities} would make, with the mesh untouched: where
 * every moved vertex goes, the welds, splits and creases, the ids the
 * commit removes, and a detached preview mesh to draw (welds left open,
 * so the corner under the cursor stays). A pure function of the mesh and
 * the operands: rebuild it from the gesture's start every frame. A plan
 * has `ok` true; the commit's refusal comes back instead as a `VerbError`
 * with `ok` false.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function planTransform(model: Model, params: TransformParamsImpl, options?: TransformOptionsImpl): ReturnType<typeof planTransformImpl> { return planTransformImpl(meshOf(model), params, options); }

/**
 * The refusal codes of {@link transformEntities} and {@link planTransform}.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const TRANSFORM_REFUSAL_CODES = TRANSFORM_REFUSAL_CODES_IMPL;

/**
 * The operands of {@link transformEntities} and {@link planTransform}.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type TransformParams = TransformParamsImpl;

/**
 * How a transform answers a bend, a cylinder, an arc and a curved wall.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type TransformOptions = TransformOptionsImpl;

/**
 * What {@link planTransform} answers.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type TransformPlan = TransformPlanImpl;

/**
 * An edge a transform closes up, and which of its corners survives.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type TransformWeld = TransformWeldImpl;

/**
 * A corner a transform splits in two.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type TransformSplit = TransformSplitImpl;

/**
 * What {@link transformEntities} did.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type TransformValue = TransformValueImpl;

/**
 * Offset geometry of the edited mesh, by `mode`. `push` moves one face along
 * its normal (`distance`, and `shear` to slant it), carving or extending the
 * solid; `move` moves a face set in place; `wall` gives a face set a wall of
 * one thickness; `inset` frames a flat face's outline; `chain` offsets an open
 * planar chain of lines and arcs; `group` and `ladder` move loose edges or
 * vertices by a `vector`. The result is exact or refused with a coded error.
 *
 * Where a face beside a pushed one leans, the push can go two ways, and the
 * option `sides` picks one: `'follow'` keeps that face in its plane, and
 * `'straight'` sweeps the pushed face straight along the push.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const offset = publicVerb<OffsetParams, OffsetValue, RefusalCode<'offset'>, {
    /** `push` only, beside a face that leans: `'follow'`, that face holds its plane; `'straight'`, the push goes straight. Left out, a whole face's sides follow, but beside a face that slopes from it by a degree or less they go straight, as a part's do. */ readonly sides?: 'straight' | 'follow';
    /** `inset` only: `false` leaves out the edges from each corner to its inset corner, so the frame is one ring. Left out, the frame is mitered. */ readonly miters?: boolean;
}>('offset', (ctx, params, run) => {
    const parsed = offsetParams.safeParse(params);
    return parsed.success ? offsetVerb(ctx, parsed.data, run) : invalidOperands(parsed.error.issues);
}, [{ keys: ['sides', 'miters'] }]);

/**
 * Make a developable face. With `rail`, the face one rail and its ruling
 * family make; with `directrix`, the tangent developable of that curve.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const develop = namedVerb<DevelopParams, DevelopValue, RefusalCode<'develop'>>('develop', (ctx, params, run) => {
    return 'directrix' in params ? tangentDevelopable(ctx, params, run) : makeDevelopable(ctx, params, run);
});

/**
 * Change which way faces are ruled. With `faceIds`, flip those faces; with
 * `faceId`, carry that face's direction across its neighbors; with
 * `heldFaceIds`, make the whole mesh agree with the faces held.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const regrain = namedVerb<RegrainParams, RegrainValue, RefusalCode<'regrain'>>('regrain', (ctx, params, run): Promise<VerbResultImpl<RegrainValue, RefusalCode<'regrain'>>> => {
    if ('faceIds' in params) return flipGrain(ctx, params, run);
    return 'faceId' in params ? propagateGrain(ctx, params, run) : rationalizeGrain(ctx, params, run);
});

/**
 * Mark the creases among `edgeIds` mountain or valley, with the fold angle
 * each asks for, or clear them (`kind: 'none'`). A mark is intent, never
 * geometry: {@link fold} reads it to choose the branch as a sheet leaves
 * flat.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const markCrease = publicVerb('markCrease', (ctx: MeshVerbContextImpl, params: MarkCreaseParamsImpl, run?: VerbRunOptions): Promise<VerbResultImpl<MarkCreaseValue, RefusalCode<'markCrease'>>> => {
    const parsed = markCreaseParams.safeParse(params);
    return parsed.success ? markCreaseImpl(ctx, parsed.data, run) : invalidOperands(parsed.error.issues);
});

/**
 * The operands of {@link markCrease}.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type MarkCreaseParams = MarkCreaseParamsImpl;

/**
 * Fold a flat sheet rigidly about its creases (ADR-123): drive creases to
 * fold angles (`angles`), or every marked crease part of the way to its
 * mark (`progress`). The panels stay rigid, or with `bend` a panel of four
 * corners or more bends along a diagonal, which becomes an edge. Stops
 * short where panels would meet (`contact: 'stop'`) and commits where it
 * stopped; refuses with a code, the mesh untouched.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const fold = publicVerb<FoldParamsImpl, FoldValueImpl, RefusalCode<'fold'>, {
    /** With `angles`: whether marked creases choose the branch as the sheet leaves flat (default `true`). */ readonly followMarks?: boolean;
    /** With `angles`: they are a whole state of the sheet, every crease listed reaching its angle (default `false`). */ readonly whole?: boolean;
    /** With `whole`: which faces end on top where the state stacks panels, `{ over, under }` pairs, or `'random'` drawn from `seed`. */ readonly layers?: 'random' | readonly {
        /** A face of the sheet that ends above `under`. */ readonly over: string;
        /** A face of the sheet that ends below `over`. */ readonly under: string;
    }[];
    /** With `layers: 'random'`: the seed its order is drawn from (default 0). */ readonly seed?: number;
    /** Panels that would pass through each other: `'stop'` short of them (default), `'pass'` through, or (with `allowedStrain`) `'slip'` along each other and fold on. */ readonly contact?: 'stop' | 'pass' | 'slip';
    /** Let panels of four corners or more bend along their diagonals (default `false`: every panel rigid). */ readonly bend?: boolean;
    /** How far the sheet may stretch or squeeze as it folds, one fraction or a material's limits (default 0: rigid). */ readonly allowedStrain?: FoldHow['allowedStrain'];
}>('fold', (ctx: MeshVerbContextImpl, params: FoldParamsImpl, run?: VerbRunOptions): Promise<VerbResultImpl<FoldValueImpl, RefusalCode<'fold'>>> => {
    const parsed = foldParams.safeParse(params);
    return parsed.success ? foldImpl(ctx, parsed.data, run) : invalidOperands(parsed.error.issues);
}, [{ keys: ['followMarks', 'whole', 'layers', 'seed', 'contact', 'bend', 'allowedStrain'] }]);

/**
 * The operands of {@link fold}.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type FoldParams = FoldParamsImpl;

/**
 * What {@link fold} did: why it stopped, every crease's angle after it, the
 * vertices moved, the edges a bend made.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type FoldValue = FoldValueImpl;

/**
 * Unfold faces into one net and draw it flat in the mesh,
 * beside them: a face per face, a crease wherever the net is hinged,
 * each crease marked with the dihedral it had. Flat,
 * straight-edged faces without holes; refuses with a code, the mesh
 * untouched.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const layOutNet = publicVerb('layOutNet', (ctx: MeshVerbContextImpl, params: LayOutNetParamsImpl, run?: VerbRunOptions): Promise<VerbResultImpl<LayOutNetValueImpl, RefusalCode<'layOutNet'>>> => {
    const parsed = layOutNetParams.safeParse(params);
    return parsed.success ? layOutNetImpl(ctx, parsed.data, run) : invalidOperands(parsed.error.issues);
});

/**
 * The operands of {@link layOutNet}.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type LayOutNetParams = LayOutNetParamsImpl;

/**
 * What {@link layOutNet} made: the net's faces, which face each unfolded
 * face became, and its creases with the angles they fold back to.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type LayOutNetValue = LayOutNetValueImpl;

/**
 * Fold a flat net up to its crease marks (or to `angles`) and join every
 * seam whose two edges meet, closing the shell. Refuses
 * with a code, the mesh untouched: the fold's reasons, `seam-gap` (a
 * seam's edges apart, named), `not-closed` (unless `requireClosed` is
 * false).
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const foldUpNet = publicVerb<FoldUpNetParamsImpl, FoldUpNetValueImpl, RefusalCode<'foldUpNet'>, {
    /** Panels that would pass through each other on the way: `'stop'` (default; refused as `contact`) or `'pass'` through. */
    readonly contact?: 'stop' | 'pass';
}>('foldUpNet', (ctx: MeshVerbContextImpl, params: FoldUpNetParamsImpl, run?: VerbRunOptions): Promise<VerbResultImpl<FoldUpNetValueImpl, RefusalCode<'foldUpNet'>>> => {
    const parsed = foldUpNetParams.safeParse(params);
    return parsed.success ? foldUpNetImpl(ctx, parsed.data, run) : invalidOperands(parsed.error.issues);
}, [{ keys: ['contact'] }]);

/**
 * The operands of {@link foldUpNet}.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type FoldUpNetParams = FoldUpNetParamsImpl;

/**
 * What {@link foldUpNet} did: the fold's outcome and angles, the seams
 * joined, whether the shell closed, and any edge left open.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type FoldUpNetValue = FoldUpNetValueImpl;

/**
 * Check the crease pattern of the sheet the faces `faceIds` make, flat or
 * folded: each vertex inside it against Kawasaki (alternate sector angles
 * sum to 180°), Maekawa (mountains and valleys differ by two, where every
 * crease at it is marked) and developability (sectors sum to 360°). Advice
 * only: a sheet that fails still folds rigidly as far as its creases let
 * it. With every crease marked, `layers` says whether the sheet folded
 * flat by its marks has an order of its layers in which none passes
 * through another (the global check, which a pattern can fail while
 * passing every local one). Refuses with the sheet's reason when the faces
 * are not one sheet. Reads the mesh; changes nothing.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function checkFlatFold(model: Model, faceIds: readonly string[]): FlatFoldCheckImpl {
    return checkFlatFoldImpl(kernelQuery(model)!, faceIds);
}

/**
 * What {@link checkFlatFold} found: the vertices that cannot fold flat,
 * each with the check it fails and by how much (degrees, or a count for
 * Maekawa), or why the faces are not a sheet.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type FlatFoldCheck = FlatFoldCheckImpl;

/**
 * One vertex that cannot fold flat, in a {@link FlatFoldCheck}.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type FlatFoldProblem = FoldVertexProblem;

/**
 * Unfold faces (every face when `faceIds` is omitted) into nets on the
 * page: flat and developable faces exactly, the rest by the approximate
 * routes unless `exactOnly`, adjacent faces hinged along shared edges
 * where they do not overlap, each edge reported as a fold, a touch or a
 * cut with the half-edge it came from. On exact pieces each edge also
 * carries its curve on the page: a line, arc, ellipse or Bézier that is
 * the edge's own, or a cubic Bézier spline fitted within a micron per
 * meter of the part, with its stated error (`curves: false` skips them).
 * Curved edges are also given as chords within 1e-4 of the part's size.
 * With `connect: false` each face is its own island. Reads the mesh;
 * changes nothing.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function unfold(model: Model, faceIds?: readonly string[], options: UnfoldOptionsImpl & {
    /** When `false`, each face is its own island. Defaults to `true`. */
    readonly connect?: boolean;
    /**
     * A sheet's features (`StepSheet.features`), laid on the pattern as
     * `features`, each at its place on its face's piece.
     */
    readonly features?: readonly SheetFeature[];
} = {}): PatternImpl {
    checkFaceIdsArgument('unfold', faceIds);
    const mesh = meshOf(model);
    const { features, ...rest } = options;
    const pattern = unfoldFaces(mesh, faceIds, rest);
    return features ? { ...pattern, features: placeFeatures(mesh, pattern, features) } : pattern;
}

/**
 * What {@link unfold} returns: its islands of pieces, and the faces it
 * left off with the reason.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type Pattern = PatternImpl;

/**
 * The options of {@link unfold}.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type UnfoldOptions = UnfoldOptionsImpl;

/**
 * A paper model of faces (every face when `faceIds` is omitted), ADR-112:
 * the faces unfolded into parts, each seam numbered on both sides, glue
 * flaps on straight seams, the parts laid out on pages of real paper at a
 * real scale (`scale: 'fit'` by default: the largest standard scale at
 * which every part fits a page), and each page drawn as lines and text in
 * millimeters. Write the pages with {@link paperPageSvg} and
 * {@link paperPdf}. Pass `previous` (a model's `numbering.seamIds` and
 * `partIds`) to keep numbers across a re-derivation. Reads the mesh;
 * changes nothing.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function paperModel(model: Model, faceIds?: readonly string[], options: PaperOptionsImpl = {}): PaperModelImpl {
    checkFaceIdsArgument('paperModel', faceIds);
    return paperModelImpl(meshOf(model), faceIds, options);
}

/**
 * Plain JavaScript can pass the options where the face ids go
 * (`paperModel(model, { paper })`), which TypeScript catches: say which
 * argument is which instead of failing inside the kernel (#1554).
 */
function checkFaceIdsArgument(name: string, faceIds: unknown): void {
    if (faceIds === undefined || Array.isArray(faceIds)) return;
    throw new TypeError(`${name}: the second argument is the face ids (an array, or undefined for every face), and the third the options.`);
}

/**
 * What {@link paperModel} returns.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type PaperModel = PaperModelImpl;

/**
 * The options of {@link paperModel}.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type PaperOptions = PaperOptionsImpl;

/**
 * One page of a {@link paperModel} as SVG, sized in millimeters, one
 * layer per line type (cut, mountain, valley, flat, fold, score, guide)
 * and one for text, as cutting machines read them.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function paperPageSvg(page: PaperModelImpl['pages'][number]): string {
    return pageSVG(page);
}

/**
 * Every page of a {@link paperModel} as one PDF, returned as a string of
 * single-byte characters (write it as Latin-1).
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function paperPdf(model: PaperModelImpl, title?: string): string {
    return pagesPDF(model.pages, title);
}

/**
 * Round a corner. With `edgeId`, the edge between two flat faces of a solid;
 * with `firstEdgeId` and `secondEdgeId`, the corner two straight edges make.
 *
 * Where rounded edges of a solid meet at a corner, each round's surface runs
 * on until it meets the others', and they meet in creases along their exact
 * intersection curves; there is no smooth corner patch. Rounding all twelve
 * edges of a box to one radius gives each corner the shape of a corner of the
 * Steinmetz tricylinder, not the eighth of a sphere a rolling ball would
 * leave (ADR-125 D7).
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const fillet = namedVerb<FilletParams, FilletValue, RefusalCode<'fillet'>>('fillet', (ctx, params, run): Promise<VerbResultImpl<FilletValue, RefusalCode<'fillet'>>> => {
    return 'edgeId' in params ? filletSolidEdgeVerb(ctx, params, run) : filletCornerVerb(ctx, params, run);
});

/**
 * Make a patch face. With `edgeIds`, fill the frame those edges make; with
 * `controls`, a bicubic patch from its sixteen control points.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const patch = namedVerb<PatchParams, PatchValue, RefusalCode<'patch'>>('patch', (ctx, params, run): Promise<VerbResultImpl<PatchValue, RefusalCode<'patch'>>> => {
    return 'edgeIds' in params ? patchFill(ctx, params, run) : bicubicPatch(ctx, params, run);
});

/**
 * What a verb resolves to: `ok` with its value, or an error with a code.
 * `C` is the codes the verb may refuse with ({@link RefusalCode}); a
 * verb's own signature names them.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type VerbResult<T = undefined, C extends string = string> = VerbResultImpl<T, C>;

/**
 * A verb's refusal: a stable `code` (one of the verb's
 * {@link RefusalCode}s), a sentence a host can show as it stands, for
 * a refused postcondition the validator rules broken, and for `too-far`
 * every amount the call can stop at (`stops`).
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type VerbError<C extends string = string> = VerbErrorImpl<C>;

// --- Refusals and canRun (`kernelCanRun.ts`) ----------

import { drawArcAboutCenter, drawArcEitherShape, invalidOperands, type RefusalCode } from './kernelCanRun';
import { say, sentences } from './messages/say';
export { canRun, refusalCodes, type CanRunOperands, type CanRunResult, type KernelVerbName, type RefusalCode } from './kernelCanRun';

/**
 * The host a verb runs in: a document and the history its steps go to.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type MeshVerbContext = MeshVerbContextImpl;

// --- Edit history ------------------------------------------------------------

/**
 * The earlier name of `History`, kept until 0.5.0.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const MeshHistory = MeshHistoryImpl;

/**
 * The earlier name of `History`, as a type, kept until 0.5.0.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type MeshHistory = MeshHistoryImpl;

/**
 * Turn the postcondition gate on or off. On, a step that leaves a new
 * validator error is refused and rolled back.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const setMeshPostconditionGate = setMeshPostconditionGateImpl;

/**
 * One undoable step.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type Command = CommandImpl;

/**
 * What runs steps: `History`, or a host's own.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type CommandExecutor = CommandExecutorImpl;

/**
 * Why the executor did not keep a step.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type CommandRefusal = CommandRefusalImpl;

// --- Query -------------------------------------------------------------------

/**
 * One thing the validator found.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface ValidationProblem {
    /** The entity the problem is on, when the validator names one. */
    readonly entity?: {
        /** What kind of entity it is. */
        readonly kind: 'vertex' | 'half-edge' | 'face';
        /** The entity's id. */
        readonly id: string;
    };
    /** What is wrong, in a sentence. */
    readonly message: string;
}

/**
 * Check a mesh against the kernel's invariants. `expectClosed` also requires
 * every edge with a face on one side to have one on the other (a free line
 * is allowed) and the shells to count as closed surfaces. A closed solid is
 * checked as one without asking, and is expected to face outward; `sign`
 * `'-1'` says it is a void (no `interior` face, wound inward).
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function validate(model: Model, options: {
    /** Also require every shell to be closed. */
    readonly expectClosed?: boolean;
    /** `'-1'` checks a void, wound inward; `'+1'` (the default) a solid, facing outward. */
    readonly sign?: '+1' | '-1';
} = {}): {
    /** Whether every check ran and the mesh passed it. */
    readonly ok: boolean;
    /** What the checks found; empty when `ok`. */
    readonly problems: readonly ValidationProblem[];
    /** The checks that did not run because they had not loaded, a sentence each; none after `loadKernel()`. */
    readonly unchecked: readonly string[];
} {
    const KINDS = { Vertex: 'vertex', HalfEdge: 'half-edge', Face: 'face' } as const;
    // Verbs orient what they give out: a closed solid is checked as facing outward unless the caller says it is a void.
    const unchecked: string[] = [], onNotChecked = (rule: 32 | 36) => { unchecked.push(sentences(say('validate.unchecked', { rule: String(rule) }))); };
    const problems = validateMesh(meshOf(model), options.sign ?? '+1', { expectClosed: options.expectClosed, onNotChecked }).map((message): ValidationProblem => {
        const m = /^(Vertex|HalfEdge|Face) ([^\s:]+):/.exec(message);
        return m ? { entity: { kind: KINDS[m[1] as keyof typeof KINDS], id: m[2] }, message } : { message };
    });
    return { ok: problems.length === 0 && unchecked.length === 0, problems, unchecked };
}

/**
 * Whether every edge has a face on both sides.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function isMeshClosed(model: Model): boolean { return isMeshClosedImpl(meshOf(model)); }

/**
 * V, E, F, H, shells and genus, for the Euler-Poincaré check.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function computeEulerPoincareCounts(model: Model): ReturnType<typeof computeEulerPoincareCountsImpl> { return computeEulerPoincareCountsImpl(meshOf(model)); }

/**
 * The signed volume a closed mesh encloses.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function computeSignedVolume(model: Model): number { return computeSignedVolumeImpl(meshOf(model)); }

/**
 * Volume, area, centroid and inertia.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function computeMassProperties(model: Model, options?: Parameters<typeof computeMassPropertiesImpl>[1]): MassPropertiesResultImpl { return computeMassPropertiesImpl(meshOf(model), options); }

/**
 * What `computeMassProperties` returns.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type MassPropertiesResult = MassPropertiesResultImpl;

// --- Tessellation ------------------------------------------------------------

/**
 * The tessellation of a mesh: triangles per face and polylines per edge.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const kernelTessellation = kernelTessellationImpl;

/**
 * What `kernelTessellation` returns.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type KernelTessellation = KernelTessellationImpl;

/**
 * Options for tessellating.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type TessellationOptions = TessellationOptionsImpl;

// --- Tolerance ---------------------------------------------------------------

/**
 * The tolerances operations run under, scaled to the model.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const ToleranceContext = ToleranceContextImpl;

/**
 * An instance of `ToleranceContext`.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type ToleranceContext = ToleranceContextImpl;

/**
 * The context the kernel reads.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const toleranceContext = toleranceContextImpl;

/**
 * The tolerances a context holds.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type ToleranceConfig = ToleranceConfigImpl;
