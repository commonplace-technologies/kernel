// The kernel package's 0.1 surface beyond the host's kernel sub-barrel
// (ADR-132; plan 132 step 4): the @experimental names whose modules are
// kernel-package members. The package's entries (`packages/kernel/src/kernel/index.ts` and
// its lane-free twin `packages/kernel/src/kernel/core.ts`) carry them; there is no separate
// experimental entry, because every name
// is experimental in 0.1. Each is
// also in host code, which `npm run check:api` keeps equal to
// the tags; `tests/core/kernelPackage.guard.test.ts` checks this list is a
// part of that one. It registers nothing: the package's main entry
// (`packages/kernel/src/kernel/index.ts`) registers the lazily loaded lanes, its `./core`
// entry (`packages/kernel/src/kernel/core.ts`) does not.
export { decomposeNurbsSurfaceToRationalBezierPatches } from '../core/math/NurbsSurfaceMath';
export type { NurbsSurfaceBicubic } from '../core/math/NurbsSurfaceMath';
export { Model } from '../core/Model';
export type { BodyId, EdgeId, FaceId, VertexId } from '../core/half-edge/EntityIdTypes';
export { diff, extract, loadModel, query, saveModel, tessellate } from '../core/modelApi';
export { reconcile } from '../core/kernelMerge';
export type { MergeOptions, MergePick, MergeRegion, MergeResult } from '../core/kernelMerge';
export { redo, undo } from '../core/commands/ModelHistory';
export type {
    BodyPointClass,
    BodyRecord,
    EdgeRecord,
    EntityKind,
    FaceDomain,
    FacePointClass,
    FaceProjection,
    FaceRecord,
    KernelQuery,
    Point3,
    RingMemberRecord,
    VertexRecord,
} from '../core/half-edge/KernelQuery';
export type { EdgeHit, FaceHit } from '../core/half-edge/KernelQueryPick';
export type { FaceSource } from '../core/half-edge/FaceSource';
export type {
    CurveDef,
    EdgeCrossing,
    EdgeFaceIntersection,
    EdgeFacePoint,
    EdgeIntersection,
   
    SurfaceDef,
    TangentPlane,
} from '../core/half-edge/KernelQueryGeometry';
export { History } from '../core/historyApi';
export { MESH_DOCUMENT_FORMAT, MESH_FORMAT_VERSION, MODEL_DOCUMENT_FORMAT, MODEL_FORMAT_VERSION } from '../core/half-edge/MeshDocument';
export type { LoadOptions, LoadRefusal, MergeConflict, MergeConflictKind, MergePicked, MeshDocument, MeshEdit, MeshLoadOptions, MeshLoadRefusal, MeshMerged, MeshSince, MeshTolerances, ModelDocument } from '../core/half-edge/MeshDocument';
export type {
    EdgePolyline,
    FaceAttributes,
    FaceTriangles,
    FrameSplice,
    IdPoints,
    TessellationFrame,
} from '../core/half-edge/KernelTessellation';
export type { Mat4Like, Vec3Like } from '../core/math/Vec3Like';
export type { Matrix4Like, Vector3Like } from '../core/math/linear/likeTypes';
export {
    MeshHistory,
    ToleranceContext,
    checkFlatFold,
    computeEulerPoincareCounts,
    computeSignedVolume,
    develop,
    draw,
    fillet,
    fold,
    foldUpNet,
    imprint,
    intersect,
    isMeshClosed,
    layOutNet,
    loft,
    markCrease,
    merge,
    erase,
    move,
    offset,
    paperModel,
    paperPageSvg,
    paperPdf,
    patch,
    regrain,
    revolve,
    skin,
    subtract,
    sweep,
    toleranceContext,
    TRANSFORM_REFUSAL_CODES,
    planTransform,
    transformEntities,
    unfold,
    unite,
    validate,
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
    KernelTessellation,
    LayOutNetParams,
    LayOutNetValue,
    MarkCreaseParams,
    MassPropertiesResult,
    MeshVerbContext,
    PaperModel,
    PaperOptions,
    Pattern,
    TessellationOptions,
    TransformOptions,
    TransformParams,
    TransformPlan,
    TransformSplit,
    TransformValue,
    TransformWeld,
    ToleranceConfig,
    UnfoldOptions,
    ValidationProblem,
    VerbError,
    VerbResult,
} from '../core/kernelApi';
export type {
    CombineParams,
    CombineValue,
    CuboidRectangleBase,
    CuboidSectorBase,
    DevelopParams,
    DevelopRailParams,
    DevelopTangentParams,
    DevelopValue,
    DrawArcCenterRadiusParams,
    DrawArcParams,
    DrawArcTwoPointParams,
    DrawArcValue,
    DrawCircleParams,
    DrawCircleValue,
    DrawCuboidParams,
    DrawCurveParams,
    DrawCurveValue,
    DrawEllipseParams,
    DrawEllipseValue,
    DrawLineParams,
    DrawLineValue,
    DrawPointsParams,
    DrawPointsValue,
    DrawRectangleParams,
    FilletCornerParams,
    FilletEdgeParams,
    FilletParams,
    FilletValue,
    ImprintParams,
    ImprintValue,
    LoftParams,
    MarkCreaseValue,
    MergeParams,
    MergeValue,
    MoveParams,
    InsertParams,
    MirrorParams,
    MirrorValue,
    OffsetParams,
    OffsetValue,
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
    RevolveParams,
    RevolveProfile,
    SkinParams,
    SkinValue,
    SweepParams,
    TransformEntitiesParams,
} from '../core/verbTypes';
export { foldMechanism } from '../core/foldApi';
export type { FoldClosureLoop, FoldMechanism, FoldMechanismCrease, FoldMechanismOptions } from '../core/foldApi';
export { section } from '../core/sectionApi';
export type { Section, SectionFrame, SectionLoop, SectionOptions, SectionPiece, SectionPlane, SectionRegion, SectionStrip, SectionTrace } from '../core/sectionApi';
export { paperPagesPdf, viewDrawing, viewStyles } from '../core/viewApi';
// Earlier spellings of the paper writers, deprecated (scripts/kernel/deprecations.json).
export type { PageDrawing, ViewBody, ViewDrawing, ViewDrawingOptions, ViewFace, ViewStyle, ViewStyleName } from '../core/viewApi';
export { canRun, refusalCodes } from '../core/kernelCanRun';
export { annotate } from '../core/kernelAnnotate';
export { insert } from '../core/kernelInsert';
export { mirror } from '../core/kernelMirror';
export type { CanRunOperands, CanRunResult, KernelVerbName, RefusalCode, VerbParamsMap } from '../core/kernelCanRun';
export type { DryRunResult, DryRunValue, Verb, VerbOptions } from '../core/kernelDryRun';
export type { EraseParams, EraseValue } from '../core/verbs/eraseEntitiesVerb';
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
export type { MassPropertiesOptions, MassPropertiesRecord, PrincipalMoments, Tensor3 } from '../core/half-edge/MassProperties';
export type { EulerPoincareCounts } from '../core/half-edge/MeshValidator';
export type { VerbDefinition, VerbDocument, VerbEntityIds } from '../core/verbs/VerbCore';
export type { BodyBecame, FaceBecame, FaceBecameKind, HalfEdgeBecame, VerbBecame } from '../core/verbs/VerbBecame';
export type { VerbNotice } from '../core/verbs/VerbNotice';
export type { NetCrease } from '../core/verbs/netVerb';
export { LENGTH_UNITS, METERS_PER_LENGTH_UNIT, REFUSAL_KINDS, refusalKind } from '../core/kernelShapes';
export type { LengthUnit, PlacedModel, Refusal, RefusalKind } from '../core/kernelShapes';
export { loadKernel } from '../core/kernelLoad';
export type { KernelOptions } from '../core/kernelLoad';
// Host hooks and tolerance settings (docs/kernel/LOADING.md). The
// per-capability loaders are on `./core` only (`packages/kernel/src/kernel/loaders.ts`).
export { KERNEL_TOLERANCES, configureTolerances, toleranceSettings } from '../core/toleranceSettings';
export type { KernelToleranceDefaults, ToleranceSettings } from '../core/toleranceSettings';
export { contextLinearTolerance, scaleFor } from '../core/math/ScaleRelativeTolerance';
export { foldCurvedCrease } from '../core/kernelCurvedFold';
export type { FoldCurvedCreaseParams, FoldCurvedCreaseValue } from '../core/kernelCurvedFold';
export { foldLayers } from '../core/kernelLayerFold';
export type { FoldLayersParams, FoldLayersValue } from '../core/kernelLayerFold';
