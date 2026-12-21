/**
 * The edit lane's operations (`EditLane.ts`): loaded by `loadEditLane`,
 * or imported statically by the kernel entry, never by a hub. Each name
 * is re-exported from the module that owns it, so the owners keep their
 * own callers and tests. The command passes that run after each edit are
 * the lane's other half (`commands/CommandPassLane.ts`), outside the
 * kernel (ADR-037).
 * @internal
 */
export { checkManifoldInput } from './NonManifoldSanitizer';
export { chordEndOffRailSurface, chordFoldsFlatFace, chordLeavesFlatFace, chordLeavesTwistedRailFace } from './FlatFaceChord';
export { chordLeavesCurvedRailFace, chordLeavesTrimmedRailSurface } from './TrimmedRailChord';
export { duplicateEntitiesMapped } from './DuplicateEntities';
export { reorientSheetsToClose, orientSheetsAlongSkewLoop } from './SheetReorientation';
export { imprintMonogon } from './ImprintMonogon';
export {
    bridgeHole, dividedFaceAt, dividedVertexWireInNoFace, joinLoops, planDividedVertexWire, planHoleBridge, planLoopJoin,
    segmentLeavesFlatFace, segmentCrossesFlatFaceLoop, flatFaceHoldingSegment, threadDividedVertexWire,
} from './HoleBridge';
export { noteClosingFace } from './ShellClosure';
export { planFlatRegions } from './FlatRegionMerge';
export { MergeController } from '../controller/MergeController';
export { addCuboidShell } from './CuboidBuilder';
export { validateMesh } from './MeshValidator';
// The curved-geometry kinds' math (ruled, Bezier, NURBS, developable
// faces; revolution, loft and sweep records): no empty document calls it.
export { carryArc, cloneArc, conicImage } from './ConicCarry';
export { curvedFaceNormalAt, curvedFanOrder, isCurvedFaceForFanSort } from './CurvedFanSort';
export { captureLoftRails, captureLoftResamples, loftRailsFromJSON, loftResamplesFromJSON, loftResamplesToJSON, reconcileLoftRails, reconcileLoftResamples } from './LoftResample';
export { captureRevolutions, reconcileRevolutions, revolutionsFromJSON, revolutionsToJSON } from './RevolutionRecord';
export { reconcileRuledChain, surfaceAfterSplit } from './RuledChain';
export { isEffectivelyPlanar, meshAwaitsTwistGrid, raycastFace, tessellateNurbsSurfaceBicubicFace, tessellateRationalBezierBicubicPatchFace, tessellateRuledFace, tessellateTangentDevelopableFace } from './RuledSurface';
export { captureSweeps, reconcileSweeps, sweepsFromJSON, sweepsToJSON } from './SweepRecord';
export { pointOnBezierGeneral, pointOnRationalBezierGeneral, tessellateBezierGeneral, tessellateRationalBezierGeneral } from '../math/BezierGeneralMath';
export { bezierBoundingBox, pointOnBezier, tessellateBezierAdaptive } from '../math/BezierMath';
export { moveTrimRimInPlace } from '../math/RailPairEval';
export { railPairScale, railPoint, trimRimImageOrNull } from '../math/RailPairScale';
export { pointOnRationalBezier, tessellateRationalBezierAdaptive } from '../math/RationalBezierMath';
export { COLUMN_CROSSING_EPS, columnTaperOf, ruledGridOrNull, triangulateTrimmedPreferred } from '../math/RuledStripTrim';
export { carryGeometryWithVertices, carryWouldStretch } from './CarryTransform';
export { findSolidShells, meshUnionOfParts, sketchPartOf, solidPartOf, solidShellsKeepingIds, solidShellsOverlap, splitDisjointShells } from './DisjointShells';
export { CHECK_MESH_CLONE, cloneMeshInto } from './MeshClone';
export { makeArcEdge, makeArcEdgeWithCrossings, makeBezierEdge, makeBezierGeneralEdge, makeRationalBezierEdge, makeRationalBezierGeneralEdge } from './MeshCurvedEdges';
export { findVertexAt, splitEdgesByCutter, splitEdgesBySegment } from './MeshEdgeSplit';
export { halfEdgeToMeshGL } from './MeshGLConverter';
export { faceHasDoubleSidedEdge, killEdge, killVertex } from './MeshKill';
export { makeFaceEdge } from './MeshMakeFaceEdge';
export { reverseFaceWinding, reverseFreeSheet } from './MeshReverse';
export { splitEdge } from './MeshSplitEdge';
export { makeCircleEdge, retagEdgeAsSurfaceTrim, surfaceTrimForChord, surfaceTrimHostScale, surfaceTrimRulingTolerance } from './MeshSurfaceTrimEdges';
export { canMirror, reversesOrientation, rewindForMirror } from './MirrorPlacement';
// The carriers' sync after each step (`commands/MeshStep.ts`): with the
// flat-face test it reads, it would put the ruled-surface math on first paint.
export { syncCarriers, watchCarriers } from './CarrierSync';
