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
export { chordEndOffRailSurface, chordEndOnStraightSide, chordFoldsFlatFace, chordLeavesFlatFace, chordLeavesTwistedRailFace } from './FlatFaceChord';
export { chordLeavesCurvedRailFace, chordLeavesTrimmedRailSurface } from './TrimmedRailChord';
export { chordMeetsLooseLines, wireRunCrossesFlatFaceLoop } from './WireRunCrossing';
export { duplicateEntitiesMapped } from './DuplicateEntities';
export { reorientSheetsToClose, orientSheetsAlongSkewLoop } from './SheetReorientation';
export { imprintMonogon } from './ImprintMonogon';
export {
    dividedFaceAt, dividedVertexWireInNoFace,     segmentLeavesFlatFace, segmentCrossesFlatFaceLoop, flatFaceHoldingSegment, } from './HoleBridge';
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
export { isEffectivelyPlanar, meshAwaitsTwistGrid, raycastFace, tessellateRuledFace } from './RuledSurface';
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
// flat-face test it reads, it would put the ruled-surface math on first paint.
export { syncCarriers, watchCarriers } from './CarrierSync';
export { cloneCreaseMark, parseCreaseMark, parseFoldSteps, parseFoldStrain } from '../folding/CreaseMark';
export { forgetCellSize, keepCellSize, keptCellSize } from './CellSizeKeeper';
export { chordIsDrawn } from './ChordPath';
export { cloneCurvedFoldRecord, parseCurvedFoldRecord } from './CurvedFoldRecord';
export { clampLoadedTolerances, hasToleranceOverCap, parseTolerance } from './EntityTolerance';
export { enclosingFaceCandidates } from './FaceBoxIndex';
export { faceMayContainPoint } from './FacePrefilter';
export { facesAroundVertexRegion, flatFaceNormal, rebuildFaceRegion, traceRegionCycle } from './FaceRegion';
export { arcLeavesPlane } from './FaceRegionLoop';
export { faceSourceToJSON, parseFaceSource } from './FaceSource';
export { orientFreeWireCornersForClosure } from './FreeWireCorner';
export { gluedToJSON, parseGlued } from './GluedSeam';
export { meshIndexOrder } from './IndexOrder';
export { markSettled, readSettleWrites, refileWrites, touchedHalfEdges } from './IndexRefile';
export { inscribedLoopRunsWithHost } from './InscribedLoopOrientation';
export { loopThreadsIntoOtherFaces, takeLoop } from './LoopThreading';
export { countConnectedComponents, getConnectedComponent } from './MeshConnectivity';
export { deleteEntitiesFrom } from './MeshDelete';
export { findEdgeAtPoint, nearestPointOnEdge } from './MeshEdgePick';
export { invalidateFaceSimpleCacheAtVertex, isFaceOuterLoopSimple, isLoopSimple } from './MeshFaceSimple';
export { fillHole, punchHole } from './MeshHoles';
export { computePathNormal } from './MeshNormals';
export { paramTrimFromJSON, paramTrimToJSON } from './ParametricTrim';
export { patchFillsFromJSON, patchFillsToJSON } from './PatchFillRecord';
export { pointInLoop2D } from './PointInLoop2D';
export { isFaceOuterLoopPlanar, pointInFaceTrimmedTriState, projectPointToRuledUV } from './PointLocation';
export { parseRecognized, recognizedToJSON } from './RecognizedSurface';
export { readSettleFacts, rememberSettleFacts, settleWrites } from './SettleScope';
export { linkEdgePairAtVertex, resortVertexRingByScan } from './VertexFanSort';
export { LANG_ROSCHEL_TOLERANCE, isLangRoschelDevelopable } from '../math/LangRoschel';
export { newellVector } from '../math/PlanarPolygon';
export { ComposeInputRejection } from './ComposeErrors';
export { aabbOverlap } from './VolumeClassifier';
export { isMeshClosed } from './MeshClosure';
export { pruneDanglingTags } from './TagPrune';
