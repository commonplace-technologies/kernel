// The kernel's stable words (ADR-306 `@public`, docs/kernel/STABILITY.md):
// the names a host can build on, kept by the promise on that page. Re-exports
// only @public names; check:api keeps it in step with the tags. Everything
// else the package exports is experimental (`../kernel/experimental.ts`).
export type { IGeometryKernel } from '../core/IGeometryKernel';
export { Model } from '../core/Model';
export type { BodyId, EdgeId, FaceId, VertexId } from '../core/half-edge/EntityIdTypes';
export { loadModel, query, saveModel, tessellate } from '../core/modelApi';
export { redo, undo } from '../core/commands/ModelHistory';
export type { BodyPointClass, BodyRecord, EdgeRecord, EntityKind, FacePointClass, FaceProjection, FaceRecord, KernelQuery, Point3, VertexRecord } from '../core/half-edge/KernelQuery';
export type { EdgeHit, FaceHit } from '../core/half-edge/KernelQueryPick';
export type { EdgeCrossing, EdgeIntersection, TangentPlane } from '../core/half-edge/KernelQueryGeometry';
export { MODEL_DOCUMENT_FORMAT, MODEL_FORMAT_VERSION } from '../core/half-edge/MeshDocument';
export type { LoadOptions, LoadRefusal, ModelDocument } from '../core/half-edge/MeshDocument';
export type { EdgePolyline, FaceAttributes, FaceTriangles } from '../core/half-edge/KernelTessellation';
export type { Matrix4Like, Vector3Like } from '../core/math/linear/likeTypes';
export { develop, draw, erase, imprint, intersect, loft, merge, offset, revolve, skin, subtract, sweep, unite, validate } from '../core/kernelApi';
export type { KernelTessellation, MassPropertiesResult, TessellationOptions, ValidationProblem, VerbError, VerbResult } from '../core/kernelApi';
export type { CombineParams, CombineValue, CuboidRectangleBase, CuboidSectorBase, DevelopParams, DevelopRailParams, DevelopTangentParams, DevelopValue, DrawArcParams, DrawArcValue, DrawCircleParams, DrawCircleValue, DrawCuboidParams, DrawCurveParams, DrawCurveValue, DrawEllipseParams, DrawEllipseValue, DrawLineParams, DrawLineValue, DrawPointsParams, DrawPointsValue, DrawRectangleParams, ImprintParams, ImprintValue, LoftParams, MergeParams, MergeValue, OffsetParams, OffsetValue, RevolveParams, RevolveProfile, SkinParams, SkinValue, SweepParams } from '../core/verbTypes';
export { canRun, refusalCodes } from '../core/kernelCanRun';
export type { CanRunOperands, CanRunResult, KernelVerbName, RefusalCode } from '../core/kernelCanRun';
export type { EraseParams, EraseValue } from '../core/verbs/eraseEntitiesVerb';
export type { VerbEntityIds } from '../core/verbs/VerbCore';
export type { VerbNotice } from '../core/verbs/VerbNotice';
export { refusalKind } from '../core/kernelShapes';
export type { LengthUnit, Refusal, RefusalKind } from '../core/kernelShapes';
export { loadKernel } from '../core/kernelLoad';
export type { KernelOptions } from '../core/kernelLoad';
export type { MassPropertiesOptions, MassPropertiesRecord, PrincipalMoments, Tensor3 } from '../core/half-edge/MassProperties';
