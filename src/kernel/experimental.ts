// The kernel package's 0.1 surface beyond the host's kernel sub-barrel
// (ADR-132; plan 132 step 4): the @experimental names whose modules are
// kernel-package members. The package's entries (`src/kernel/index.ts` and
// its lane-free twin `src/kernel/core.ts`) carry them; there is no separate
// experimental entry, because every name
// is experimental in 0.1. Each is
// also in host code, which `npm run check:api` keeps equal to
// the tags; `src/core/kernelPackage.guard.test.ts` checks this list is a
// part of that one. It registers nothing: the package's main entry
// (`src/kernel/index.ts`) registers the lazily loaded lanes, its `./core`
// entry (`src/kernel/core.ts`) does not.
export {
    detectSubRegionDispatch,
} from '../core/half-edge/SubRegionDispatch';
export type { SubRegionDispatch } from '../core/half-edge/SubRegionDispatch';
export {
    carveSubRegionThroughHost,
    extrudeFaceSubRegionBump,
    measureSubRegionWallDepth,
    subRegionOffset,
} from '../core/half-edge/SubRegionExtrude';
export type { SubRegionWallDepth } from '../core/half-edge/SubRegionExtrude';
export { decomposeNurbsSurfaceToRationalBezierPatches } from '../core/math/NurbsSurfaceMath';
export type { NurbsSurfaceBicubic } from '../core/math/NurbsSurfaceMath';
export type { KernelBoundingBox, Vec3Target } from '../core/IGeometryKernel';
export { Model } from '../core/Model';
export type { BodyId, EdgeId, FaceId, VertexId } from '../core/half-edge/EntityIdTypes';
export { loadModel, query, saveModel, tessellate } from '../core/modelApi';
export { meshVerbContext, redo, undo } from '../core/commands/ModelHistory';
export { kernelQuery } from '../core/half-edge/KernelQuery';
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
export { MESH_DOCUMENT_FORMAT, MESH_FORMAT_VERSION, loadMesh, saveMesh } from '../core/half-edge/MeshDocument';
export type { MeshDocument, MeshLoadOptions, MeshLoadRefusal, MeshLoadResult, MeshTolerances } from '../core/half-edge/MeshDocument';
export type {
    EdgePolyline,
    FaceAttributes,
    FaceTriangles,
    FrameSplice,
    IdPoints,
    TessellationFrame,
} from '../core/half-edge/KernelTessellation';
export type { Mat4Like, Vec3Like } from '../core/math/Vec3Like';
export { Box3 } from '../core/math/linear/Box3';
export { Euler } from '../core/math/linear/Euler';
export { Line3 } from '../core/math/linear/Line3';
export { Matrix3 } from '../core/math/linear/Matrix3';
export { Matrix4 } from '../core/math/linear/Matrix4';
export { Plane } from '../core/math/linear/Plane';
export { Quaternion } from '../core/math/linear/Quaternion';
export { Ray } from '../core/math/linear/Ray';
export { Sphere } from '../core/math/linear/Sphere';
export { Vector2 } from '../core/math/linear/Vector2';
export { Vector3 } from '../core/math/linear/Vector3';
export {
    MeshHistory,
    ToleranceContext,
    checkFlatFold,
    computeEulerPoincareCounts,
    computeMassProperties,
    computeSignedVolume,
    develop,
    draw,
    fillet,
    fold,
    foldUpNet,
    imprint,
    intersect,
    isMeshClosed,
    kernelTessellation,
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
    setMeshPostconditionGate,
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
export { meshDifference, meshIntersection, meshUnion } from '../core/kernelBooleans';
export type {
    BooleanOptions,
    BooleanResult,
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
    OffsetOperands,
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
export { paperPagesPdf, viewDrawing, viewStyles } from '../core/viewApi';
// Earlier spellings of the paper writers, deprecated (scripts/kernel/deprecations.json).
export { paperPagesPDF } from '../core/viewApi';
export { paperPageSVG, paperPDF } from '../core/kernelApi';
export type { PageDrawing, ViewBody, ViewDrawing, ViewDrawingOptions, ViewFace, ViewStyle, ViewStyleName } from '../core/viewApi';
export { canRun, refusalCodes } from '../core/kernelCanRun';
export type { CanRunOperands, CanRunResult, KernelVerbName, RefusalCode, VerbParamsMap } from '../core/kernelCanRun';
export type { DryRunResult, DryRunValue, Verb, VerbOptions } from '../core/kernelDryRun';
export type { EraseParams, EraseValue } from '../core/verbs/eraseEntitiesVerb';
export type { PageBezier, PageCurve, PageCurveReading } from '../core/analysis/PageCurves';
export type { PageFill, PageLine, PagePen, PageText, PaperFlapOptions, PaperLayer } from '../core/analysis/PaperCraft';
export type { FlapSide, PaperFlap, PaperFlaps } from '../core/analysis/PaperFlaps';
export type { FixedPlacement, PageTile, PaperLayout, PaperPage, PaperSpec, PartPlacement } from '../core/analysis/PaperLayout';
export type { EdgeRef, PaperNumbering, PaperSeam, PreviousNumbering } from '../core/analysis/PaperSeams';
export { thickenPattern } from '../core/analysis/ThickPattern';
export type { FoldDeduction, PatternMaterial, ThickPatternResult } from '../core/analysis/ThickPattern';
// Materials and sheet stock as data, and the checks that read them (ADR-303).
export {
    bendRadiusAt,
    materialFromSheetStock,
    readMaterialLibrary,
    sheetStockFromMaterial,
    strainLimitAt,
    validateMaterial,
} from '../core/analysis/Material';
export type { MaterialSpec, SeamSpec, SeamType, StockForm, StrainLimit } from '../core/analysis/Material';
export { bendMargin, requiredBendRadius, validateSheetStock } from '../core/analysis/SheetStock';
export {
    checkFaceBend,
    checkFaceTwist,
    checkMaterialBend,
    checkMaterialBuild,
    checkMaterialTwist,
    checkSheetBuild,
} from '../core/kernelFaceChecks';
export type {
    BendMargin,
    FaceBendCheck,
    FaceBendOptions,
    FaceTwistCheck,
    SheetBuildCheck,
    SheetStock,
} from '../core/analysis/SheetStock';
export type { BuildClass } from '../core/analysis/Buildability';
export type {
    PatternEdge,
    PatternIsland,
    PatternMethod,
    PatternPiece,
    PatternRefusal,
    PatternRefusalCode,
    Point2,
} from '../core/analysis/Unfolding';
export type { ViewPens, ViewWobble } from '../core/analysis/ViewStyles';
export type { MeshHistoryEditGuard, MeshHostContext } from '../core/commands/MeshHistory';
export type { SheetSide } from '../core/folding/BendAllowance';
export type { GlobalFlatFold } from '../core/folding/FoldChecks';
export type { FoldSheetRefusal } from '../core/folding/FoldSheet';
export type { FoldDriveOutcome } from '../core/folding/RigidFoldSolver';
export type { PlainSheetMaterial } from '../core/folding/SheetPlate';
export type { OpenSeam } from '../core/half-edge/JoinSeams';
export type { VisibilityContext } from '../core/half-edge/KernelVisibility';
export type { MassPropertiesOptions, MassPropertiesRecord, PrincipalMoments, Tensor3 } from '../core/half-edge/MassProperties';
export type { EulerPoincareCounts } from '../core/half-edge/MeshValidator';
export type { VerbDefinition, VerbDocument, VerbEntityIds } from '../core/verbs/VerbCore';
export type { BodyBecame, FaceBecame, FaceBecameKind, HalfEdgeBecame, VerbBecame } from '../core/verbs/VerbBecame';
export type { VerbNotice } from '../core/verbs/VerbNotice';
export type { NetCrease } from '../core/verbs/netVerb';
export { LENGTH_UNITS, METERS_PER_LENGTH_UNIT, REFUSAL_KINDS, refusalKind } from '../core/kernelShapes';
export type { Body, LengthUnit, PlacedModel, Refusal, RefusalKind } from '../core/kernelShapes';
export { loadKernel } from '../core/kernelLoad';
// Per-capability loaders, host hooks and tolerance settings
// (docs/kernel/LOADING.md).
export { EditLaneNotLoaded, editLaneLoaded, loadEditLane } from '../core/half-edge/EditLane';
export { loadMassProperties } from '../core/half-edge/MassPropertiesCore';
export { loadUnfolding } from '../core/analysis/UnfoldingCore';
export { loadReplayStep } from '../core/commands/MeshCommands';
export { loadRadialRing } from '../core/half-edge/RadialRingCore';
export { geometryClassLoaded, loadGeometryClass } from '../core/half-edge/KernelTessellation';
export { faceSurfaceAreaOrNull } from '../core/half-edge/FaceAreaCore';
export {
    curveEvaluatorLoaded,
    curvedOffsetHeld,
    curvedOffsetLoaded,
    imprintLoaded,
    loadCurveEvaluator,
    loadCurvedOffset,
    loadImprint,
    loadSurfaceArea,
    loadSweepAlongPath,
    surfaceAreaLoaded,
    sweepAlongPathLoaded,
} from '../core/kernelLoaders';
export { setMeshPostconditionRefusalHandler, setMeshPostconditionSkipHandler } from '../core/commands/MeshPostconditionGate';
export type {
    MeshPostconditionRefusal,
    MeshPostconditionSkip,
    MeshPostconditionSkipReason,
} from '../core/commands/MeshPostconditionGate';
export { KERNEL_TOLERANCES, configureTolerances, toleranceSettings } from '../core/toleranceSettings';
export type { KernelToleranceDefaults, ToleranceSettings } from '../core/toleranceSettings';
export { contextLinearTolerance, scaleFor } from '../core/math/ScaleRelativeTolerance';
export { foldCurvedCrease } from '../core/kernelCurvedFold';
export type { FoldCurvedCreaseParams, FoldCurvedCreaseValue } from '../core/kernelCurvedFold';
export { foldLayers } from '../core/kernelLayerFold';
export type { FoldLayersParams, FoldLayersValue } from '../core/kernelLayerFold';
