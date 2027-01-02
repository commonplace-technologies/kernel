// The kernel package's experimental names (ADR-306 `@experimental`): offered,
// and free to change in any release. The stable ones are in
// `packages/kernel/src/api/kernel.ts` (docs/kernel/STABILITY.md). The
// package's entries (`packages/kernel/src/kernel/index.ts` and its lane-free
// twin `packages/kernel/src/kernel/core.ts`) carry both lists, and
// `npm run check:api` keeps each equal to the tags;
// `tests/core/kernelPackage.guard.test.ts` checks this list. It registers
// nothing: the package's main entry (`packages/kernel/src/kernel/index.ts`)
// registers the lazily loaded lanes, its `./core` entry
// (`packages/kernel/src/kernel/core.ts`) does not.
export { decomposeNurbsSurfaceToRationalBezierPatches } from '../core/math/NurbsSurfaceMath';
export type { NurbsSurfaceBicubic } from '../core/math/NurbsSurfaceMath';
export { diff, extract } from '../core/modelApi';
export { reconcile } from '../core/kernelMerge';
export type { MergeOptions, MergePick, MergeRegion, MergeResult } from '../core/kernelMerge';
export type { FaceDomain, RingMemberRecord } from '../core/half-edge/KernelQueryRecords';
export type { FaceSource } from '../core/half-edge/FaceSource';
export type {
    CurveDef,
    EdgeFaceIntersection,
    EdgeFacePoint,
    SurfaceDef,
} from '../core/half-edge/KernelQueryGeometry';
export { History } from '../core/historyApi';
export { MESH_DOCUMENT_FORMAT, MESH_FORMAT_VERSION } from '../core/half-edge/MeshDocument';
export { KERNEL_VERSION } from '../core/kernelVersion';
export type { MergeConflict, MergeConflictKind, MergePicked, MeshDocument, MeshEdit, MeshLoadOptions, MeshLoadRefusal, MeshMerged, MeshSince, MeshTolerances } from '../core/half-edge/MeshDocument';
export type {
    FrameSplice,
    IdPoints,
    TessellationFrame,
} from '../core/half-edge/KernelTessellation';
export type { Mat4Like, Vec3Like } from '../core/math/Vec3Like';
export {
    MeshHistory,
    ToleranceContext,
    checkFlatFold,
    computeEulerPoincareCounts,
    computeSignedVolume,
    fillet,
    fold,
    foldUpNet,
    isMeshClosed,
    layOutNet,
    markCrease,
    move,
    paperModel,
    paperPageSvg,
    paperPdf,
    patch,
    regrain,
    toleranceContext,
    TRANSFORM_REFUSAL_CODES,
    planTransform,
    transformEntities,
    unfold,
} from '../core/kernelApi';
export { serveVerbs } from '../core/serveVerbs';
export type { WorkerLike, WorkerScope, Workers } from '../core/workerApi';
export type {
    Command,
    CommandExecutor,
    CommandRefusal,
    FlatFoldCheck,
    FlatFoldProblem,
    FoldParams,
    FoldUpNetParams,
    FoldUpNetValue,
    FoldValue,
    LayOutNetParams,
    LayOutNetValue,
    MarkCreaseParams,
    MeshVerbContext,
    PaperModel,
    PaperOptions,
    Pattern,
    TransformOptions,
    TransformParams,
    TransformPlan,
    TransformSplit,
    TransformValue,
    TransformWeld,
    ToleranceConfig,
    UnfoldOptions,
} from '../core/kernelApi';
export type {
    DrawArcCenterRadiusParams,
    DrawArcTwoPointParams,
    FilletCornerParams,
    FilletEdgeParams,
    FilletParams,
    FilletValue,
    MarkCreaseValue,
    MoveParams,
    InsertParams,
    MirrorParams,
    MirrorValue,
    PatchBicubicParams,
    PatchFrameParams,
    PatchFrameValue,
    PatchParams,
    PatchValue,
    RegrainAllValue,
    RegrainFlipValue,
    RegrainParams,
    RegrainPropagateValue,
    RegrainValue,
    TransformEntitiesParams,
} from '../core/verbTypes';
export { foldMechanism } from '../core/foldApi';
export type { FoldClosureLoop, FoldMechanism, FoldMechanismCrease, FoldMechanismOptions } from '../core/foldApi';
export { section } from '../core/sectionApi';
export type { Section, SectionFrame, SectionLoop, SectionOptions, SectionPiece, SectionPlane, SectionRegion, SectionStrip, SectionTrace } from '../core/sectionApi';
export { paperPagesPdf, view, viewDrawing, viewStyles } from '../core/viewApi';
export type { View, ViewFrame, ViewLine, ViewLineBase, ViewOptions, ViewUnchecked, VisibleFace } from '../core/viewApi';
// Earlier spellings of the paper writers, deprecated (scripts/kernel/deprecations.json).
export type { PageDrawing, ViewBody, ViewDrawing, ViewDrawingOptions, ViewFace, ViewStyle, ViewStyleName } from '../core/viewApi';
export { annotate } from '../core/kernelAnnotate';
export { insert } from '../core/kernelInsert';
export { mirror } from '../core/kernelMirror';
export type { VerbParamsMap } from '../core/kernelCanRun';
export type { DryRunResult, DryRunValue, Verb, VerbOptions } from '../core/kernelDryRun';
export type { AnnotateParams } from '../core/verbs/annotateVerb';
export type { PageBezier, PageCurve, PageCurveReading } from '../core/analysis/PageCurves';
export type { PageFill, PageLine, PagePen, PageText, PaperFlapOptions, PaperLayer } from '../core/analysis/PaperCraft';
export type { FlapSide, PaperFlap, PaperFlaps } from '../core/analysis/PaperFlaps';
export type { FixedPlacement, PageTile, PaperLayout, PaperPage, PaperSpec, PartPlacement } from '../core/analysis/PaperLayout';
export type { EdgeRef, PaperNumbering, PaperSeam, PreviousNumbering } from '../core/analysis/PaperSeams';
// Materials and sheet stock as data, and the checks that read them (ADR-303).
export type {
    PatternEdge,
    PatternIsland,
    PatternMethod,
    PatternPiece,
    PatternRefusal,
    PatternRefusalCode,
    Point2,
} from '../core/analysis/Unfolding';
export type { SheetFeature } from '../core/analysis/SheetFromPart';
export type { ViewPens, ViewWobble } from '../core/analysis/ViewStyles';
export type { MeshHistoryEditGuard } from '../core/commands/MeshHistory';
export type { SheetSide } from '../core/folding/BendAllowance';
export type { GlobalFlatFold } from '../core/folding/FoldChecks';
export type { CreaseKind } from '../core/folding/CreaseMark';
export type { FoldSheetRefusal } from '../core/folding/FoldSheet';
export type { FoldDriveOutcome } from '../core/folding/RigidFoldSolver';
export type { MinFoldRadius, PlainSheetMaterial } from '../core/folding/SheetPlate';
export type { TightFold } from '../core/folding/TightFolds';
export type { BendTableRow } from '../core/folding/BendAllowance';
export type { OpenSeam } from '../core/half-edge/JoinSeams';
export type { VisibilityContext } from '../core/half-edge/KernelVisibility';
export type { EulerPoincareCounts } from '../core/half-edge/MeshValidator';
export type { VerbDefinition, VerbDocument } from '../core/verbs/VerbCore';
export type { BodyBecame, FaceBecame, FaceBecameKind, HalfEdgeBecame, VerbBecame, VertexBecame } from '../core/verbs/VerbBecame';
export type { NetCrease } from '../core/verbs/netVerb';
export { LENGTH_UNITS, METERS_PER_LENGTH_UNIT, REFUSAL_KINDS } from '../core/kernelShapes';
export type { PlacedModel } from '../core/kernelShapes';
// Host hooks and tolerance settings (docs/kernel/LOADING.md). The
// per-capability loaders are on `./core` only (`packages/kernel/src/kernel/loaders.ts`).
export { KERNEL_TOLERANCES, configureTolerances, toleranceSettings } from '../core/toleranceSettings';
export type { KernelToleranceDefaults, ToleranceSettings } from '../core/toleranceSettings';
export { contextLinearTolerance, scaleFor } from '../core/math/ScaleRelativeTolerance';
export { foldCurvedCrease } from '../core/kernelCurvedFold';
export type { FoldCurvedCreaseParams, FoldCurvedCreaseValue } from '../core/kernelCurvedFold';
export { foldLayers } from '../core/kernelLayerFold';
export type { FoldLayersParams, FoldLayersValue } from '../core/kernelLayerFold';
