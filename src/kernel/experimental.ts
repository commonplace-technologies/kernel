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
export type { MeshDocument, MeshLoadRefusal, MeshLoadResult } from '../core/half-edge/MeshDocument';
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
    meshVerbContext,
    move,
    offset,
    paperModel,
    paperPageSVG,
    paperPDF,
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
    OffsetOperands,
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
export { paperPagesPDF, viewDrawing, viewStyles } from '../core/viewApi';
export type { PageDrawing, ViewBody, ViewDrawing, ViewDrawingOptions, ViewFace, ViewStyle, ViewStyleName } from '../core/viewApi';
export { canRun, refusalCodes } from '../core/kernelCanRun';
export type { CanRunOperands, CanRunResult, KernelVerbName, RefusalCode } from '../core/kernelCanRun';
export type { DryRunResult, DryRunValue, VerbOptions } from '../core/kernelDryRun';
export type { EraseParams, EraseValue } from '../core/verbs/eraseEntitiesVerb';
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
