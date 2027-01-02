/**
 * W1 — decline-path census (ADR-080 plan, Foundations).
 *
 * The plan's decline-path inventory is
 * prose: it enumerates every place
 * the arrangement path routes a gesture back to the legacy cascade,
 * classifies each one, and names its disposition. Prose drifts. This
 * module is that table as DATA, and a host test turns it
 * into a CI-enforced invariant: add, move, or reword a decline site
 * and the meta-test fails until the census is updated with a
 * classification.
 *
 * That is the whole point of W1. Under the near-term cut the valve
 * stays (\"decline -> legacy\" is a valid disposition), so the risk is
 * not an unhandled decline — it is an UNNOTICED one. A new bail added
 * during unrelated work silently widens the legacy surface that
 * default-ON (W21) is meant to narrow. The census makes that visible
 * at review time.
 *
 * ## Scope
 *
 * Only ROUTE-DECIDING functions are censused — the ones whose
 * `return null` sends the gesture to the legacy path. Pure geometric
 * predicates (`ptSegDistSq2D`, `cross2`, `withinClosedSpan`, ...)
 * return booleans as arithmetic, not as routing decisions, and are
 * excluded by construction. {@link DECLINE_SOURCES} pins the total
 * raw count across the whole module anyway, so a decline added to a
 * helper still trips CI.
 *
 * ## Codes
 *
 * `A*`/`B*`/`C*`/`D*`/`E*` are the plan's own row ids, cross-checked
 * against the plan document itself by the meta-test — a code that is
 * not in the plan's table fails. `PROP` is the one code that is not a
 * plan row: a decline PROPAGATED from an upstream classified site
 * (`!ctx` after an adoption declined, `!cluster` after a collect
 * declined). Those carry no independent policy — they inherit the
 * disposition of whatever declined upstream.
 *
 * @internal
 */

/** One route-deciding decline site in the arrangement path. */
export interface DeclineSite {
    /** Repo-relative source file. */
    readonly file: string;
    /** Enclosing route-deciding function. */
    readonly fn: string;
    /** Plan table row id, or `PROP` for a propagated decline. */
    readonly code: string;
    /** The source line, trimmed. */
    readonly predicate: string;
    /**
     * 0-based index among IDENTICAL predicates in the same function.
     * Identical lines in one function (a bare `return null;`) can carry
     * different plan codes, so the census key needs an ordinal to tell
     * them apart.
     */
    readonly occurrence: number;
}

/**
 * The route-deciding functions the census covers, per file. A
 * function added here without census rows fails the meta-test; a
 * function REMOVED from here while it still declines is caught by
 * {@link DECLINE_SOURCES}.
 *
 * @internal
 */
export const ROUTED_FUNCTIONS: Readonly<Record<string, readonly string[]>> = {
    'packages/kernel/src/core/arrangement/ArrangementFaceSync.ts': [
        // ADR-080 Phase 3 — the sketch route on another plane.
        'tryWirePlaneDraw',
        // ADR-080 Phase 3, step 2 — a plane that meets faces off it.
        'drawRank',
    ],
    'packages/kernel/src/core/arrangement/ArrangementErase.ts': [
        'tryArrangementErase',
        // Plan 080 P7: a line across an opening, or beside one that lines divide.
        'tryAcrossOpeningErase',
        'tryClusterErase',
    ],
    'packages/kernel/src/core/arrangement/ClusterAdoption.ts': [
        'adoptSketchPlane',
        // ADR-108 K6 — the curve route.
        'ingestCurvedEdge',
        'adoptFaceCluster',
    ],
    'packages/kernel/src/core/arrangement/SketchPlaneDraw.ts': [
        'tryArrangementDraw',
        'drawnCurve2D',
        'tryArrangementDrawCurve',
    ],
    'packages/kernel/src/core/arrangement/EntangledSyncPlan.ts': [
        'planEntangledSync',
        'planCells',
        'planEntangledSyncOn',
        'planMixedRing',
        'closedFanRing',
        'placeLoneMember',
    ],
    'packages/kernel/src/core/arrangement/ClusterSync.ts': [
        'tryClusterDrawCurve',
        'tryClusterDraw',
        'tryFaceDraw',
        'drawInCluster',
        'computeAfterVoids',
        'validateClusterSync',
    ],
    'packages/kernel/src/core/arrangement/ArrangementSync.ts': [
        'curvedStructureOk',
        'deriveConstraintSplit',
        'runSync',
    ],
    'packages/kernel/src/core/arrangement/PlanarClusters.ts': [
        'faceLiesOnPlane',
        'collectCluster',
        'findSeedFace',
    ],
};

/**
 * Raw `return null` / `return false` counts across the arrangement
 * module — INCLUDING the pure predicates the census scopes out. This
 * is the outer ratchet: a decline added anywhere trips CI even if it
 * lands outside a routed function.
 *
 * @internal
 */
export const DECLINE_SOURCES: Readonly<Record<string, number>> = {
    // Plan 080 A4: ArrangementFaceSync.ts's 204, split by job.
    'packages/kernel/src/core/arrangement/ArrangementFaceSync.ts': 19, // A2: 8 fewer, the copies' own declines (tried on the mesh, LiveSpeculation); one more since straight wires floating in a cluster's faces join it
    // `closesPiercedPocket` and the fill's test of it: three, not routed.
    'packages/kernel/src/core/arrangement/LoopFill.ts': 38, // two more since a line's loop over a face it lies in makes no second face (#1397); three more, not routed, in `arcSideTaken` (#1736)
    // Plan 080 P4c: an edge off the sketch plane tries its own plane's cluster (A5 gone).
    'packages/kernel/src/core/arrangement/ArrangementErase.ts': 14,
    'packages/kernel/src/core/arrangement/ArrangementSync.ts': 14, // one more since a sketch's plan keeps erased openings open (#1829)
    'packages/kernel/src/core/arrangement/ClusterAdoption.ts': 47, // one more, not routed: `outlineFace`, when an outline runs on two faces (#1705)
    'packages/kernel/src/core/arrangement/SketchPlaneDraw.ts': 18, // one fewer since the curved walls are asked after the bent quads (https://github.com/commonplace-technologies/kernel/pull/1638)
    // Plan 080 P8: the rings planned with the openings a face takes in, or without them.
    'packages/kernel/src/core/arrangement/EntangledSyncPlan.ts': 56,
    // `placeAcrossOpenings`' nothing-to-place and `carriesLoops`' test (not routed).
    'packages/kernel/src/core/arrangement/OpeningsTakenIn.ts': 3,
    // Plan 080 P4c: `onChord`'s two (the heal's on-the-line test, a pure predicate).
    'packages/kernel/src/core/arrangement/ClusterSync.ts': 31,
    // `facesShareClusterPlane`'s three (an erase heal's plane test, a pure predicate, not routed).
    'packages/kernel/src/core/arrangement/PlanarClusters.ts': 34,
    'packages/kernel/src/core/arrangement/Arrangement2D.ts': 15,
    // `intersectLines`' parallel decline, moved out of Arrangement2D.ts.
    'packages/kernel/src/core/arrangement/SegmentMeasure.ts': 1,
};

/**
 * Every route-deciding decline site, keyed by its source line.
 *
 * @internal
 */
export const DECLINE_CENSUS: readonly DeclineSite[] = [
    { file: 'packages/kernel/src/core/arrangement/ArrangementErase.ts', fn: 'tryArrangementErase', code: 'A2', predicate: 'if (targets.length === 0) return null; // legacy no-ops identically', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ArrangementErase.ts', fn: 'tryArrangementErase', code: 'A6', predicate: 'if (targets.some(edgeStoresRadialRing)) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ArrangementErase.ts', fn: 'tryArrangementErase', code: 'E11', predicate: 'if (!result) return null; // a curved structure the mesh cannot carry → legacy', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ClusterAdoption.ts', fn: 'adoptSketchPlane', code: 'B3', predicate: 'if (!curvedArrangementReady()) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ClusterAdoption.ts', fn: 'adoptSketchPlane', code: 'B3', predicate: 'if (p === q || !arcLeavesPlane(he.curve, frame)) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ClusterAdoption.ts', fn: 'adoptSketchPlane', code: 'C10', predicate: 'if (!entangled) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ClusterAdoption.ts', fn: 'adoptSketchPlane', code: 'C10', predicate: 'if (!entangled) return null;', occurrence: 1 },
    { file: 'packages/kernel/src/core/arrangement/ClusterAdoption.ts', fn: 'adoptSketchPlane', code: 'C10', predicate: 'return false;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ClusterAdoption.ts', fn: 'adoptSketchPlane', code: 'C10', predicate: 'return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ClusterAdoption.ts', fn: 'adoptSketchPlane', code: 'C6', predicate: 'if (!split?.read) return false;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ClusterAdoption.ts', fn: 'adoptSketchPlane', code: 'C6', predicate: 'if (existingId !== undefined && existingId !== vid) return false;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ClusterAdoption.ts', fn: 'adoptSketchPlane', code: 'C14', predicate: 'if (!ingestCurvedEdge(arr, he, frame, planeTol, registerVid, fragToHe, heToFrag)) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ClusterAdoption.ts', fn: 'adoptSketchPlane', code: 'C1', predicate: 'if (frags.length !== 1) return null; // insertion split → mesh not noded', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ClusterAdoption.ts', fn: 'adoptSketchPlane', code: 'C2', predicate: 'if (f.ownerCount !== 1) return null; // collinear duplicate mesh edges', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ClusterAdoption.ts', fn: 'adoptSketchPlane', code: 'C4', predicate: 'if (!paIsOrigin && !pbIsOrigin) return null; // weld moved an endpoint → near-duplicate vertices', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ClusterAdoption.ts', fn: 'adoptSketchPlane', code: 'C5', predicate: 'if (paIsOrigin && pbIsOrigin) return null; // edge shorter than tol → orientation ambiguous', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ClusterAdoption.ts', fn: 'adoptSketchPlane', code: 'C6', predicate: 'if (!registerVid(f.a, paIsOrigin ? origin : dest)) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ClusterAdoption.ts', fn: 'adoptSketchPlane', code: 'C6', predicate: 'if (!registerVid(f.b, paIsOrigin ? dest : origin)) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ClusterAdoption.ts', fn: 'adoptSketchPlane', code: 'C7', predicate: 'if (!noded) return null; // a later insertion split an earlier fragment', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ClusterAdoption.ts', fn: 'adoptSketchPlane', code: 'C15', predicate: 'if (arr.failure !== null) return null; // K1 refused a pair (ADR-108 K6)', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ClusterAdoption.ts', fn: 'adoptSketchPlane', code: 'C16', predicate: 'if (!curvedStructureOk(arr, beforeStructure)) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/SketchPlaneDraw.ts', fn: 'tryArrangementDraw', code: 'A3', predicate: 'if (v1 === v2) return null; // legacy returns [] — keep its exact semantics', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/SketchPlaneDraw.ts', fn: 'tryArrangementDraw', code: 'B5', predicate: 'if (Math.abs(planeDistance(frame, v1.position)) > probeTol || Math.abs(planeDistance(frame, v2.position)) > probeTol) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/SketchPlaneDraw.ts', fn: 'tryArrangementDraw', code: 'PROP', predicate: 'if (!ctx) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/SketchPlaneDraw.ts', fn: 'tryArrangementDraw', code: 'C10', predicate: 'if (ctx.anchors && segmentMeetsOffPlaneGeometry(mesh, ctx, v1, v2, frame)) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/SketchPlaneDraw.ts', fn: 'tryArrangementDraw', code: 'D1', predicate: 'if (strayEdgePiercesSegment(mesh, ctx, v1, v2, frame)) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/SketchPlaneDraw.ts', fn: 'tryArrangementDraw', code: 'D3', predicate: 'if (ctx.arr.hasUnweldedNearCoincidence(a, b, activeWeldTolerance())) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/SketchPlaneDraw.ts', fn: 'tryArrangementDraw', code: 'E12', predicate: 'if (closesThroughSolid(mesh, ctx, after, diff)) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/SketchPlaneDraw.ts', fn: 'tryArrangementDraw', code: 'E11', predicate: 'if (!synced) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ArrangementFaceSync.ts', fn: 'tryWirePlaneDraw', code: 'A3', predicate: 'if (v1 === v2) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ArrangementFaceSync.ts', fn: 'tryWirePlaneDraw', code: 'A3', predicate: 'return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ArrangementFaceSync.ts', fn: 'tryWirePlaneDraw', code: 'C10', predicate: 'if (closing.length > 2) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ArrangementFaceSync.ts', fn: 'tryWirePlaneDraw', code: 'C10', predicate: "if (voidForeignCells !== 'besideLids' && chordOfFlatFace(mesh, v1, v2)) return null;", occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ArrangementFaceSync.ts', fn: 'tryWirePlaneDraw', code: 'C10', predicate: 'if (offPlane === \'curved\') return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ArrangementFaceSync.ts', fn: 'tryWirePlaneDraw', code: 'B5', predicate: 'return null;', occurrence: 1 },
    { file: 'packages/kernel/src/core/arrangement/ArrangementFaceSync.ts', fn: 'drawRank', code: 'C10', predicate: 'if (!ctx) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/EntangledSyncPlan.ts', fn: 'planEntangledSync', code: 'C10', predicate: 'if (he.face !== null && !ctx.foreignHalfIds.has(he.id) && halfEdgesOfEdge(he).length > 2) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/EntangledSyncPlan.ts', fn: 'planCells', code: 'C10', predicate: 'for (const [fid, he] of ctx.fragToHe) if (!frags.has(fid) && halfEdgesOfEdge(he).length > 2) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/EntangledSyncPlan.ts', fn: 'planCells', code: 'C10', predicate: 'if (ctx.foreignHalfIds.has(heP.id) && ctx.foreignHalfIds.has(heP.twin!.id)) return null; // a solid\'s edge crossed', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/EntangledSyncPlan.ts', fn: 'planCells', code: 'C10', predicate: 'if (!split) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/EntangledSyncPlan.ts', fn: 'planCells', code: 'C10', predicate: 'if (!created.has(rec.cell.id)) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/EntangledSyncPlan.ts', fn: 'planCells', code: 'C10', predicate: 'if (!grew) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/EntangledSyncPlan.ts', fn: 'planCells', code: 'C10', predicate: 'return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/EntangledSyncPlan.ts', fn: 'planEntangledSyncOn', code: 'C10', predicate: 'if (!rep) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/EntangledSyncPlan.ts', fn: 'planEntangledSyncOn', code: 'C10', predicate: "if (ctx.voidForeignCells !== 'besideLids' && (he.face!.lid || he.twin!.face!.lid) && besideNew) return null;", occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/EntangledSyncPlan.ts', fn: 'planEntangledSyncOn', code: 'C10', predicate: 'if (diff.created.some((c) => voidAfter.has(c.id) && partsOfFaces.has(c.id))) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/EntangledSyncPlan.ts', fn: 'planEntangledSyncOn', code: 'C10', predicate: 'if (free === undefined || taken === undefined) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/EntangledSyncPlan.ts', fn: 'planEntangledSyncOn', code: 'C10', predicate: 'if (cycleClass.get(free) === \'face\' || cycleClass.get(taken) === \'face\') return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/EntangledSyncPlan.ts', fn: 'planEntangledSyncOn', code: 'C10', predicate: 'if (cycleClass.get(taken) === \'face\' && !slit) return null; // a face here would take the other face\'s half', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/EntangledSyncPlan.ts', fn: 'planEntangledSyncOn', code: 'C10', predicate: 'if (slit && cycleClass.get(free) === \'face\' && splitChildren.has(fid)) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/EntangledSyncPlan.ts', fn: 'planEntangledSyncOn', code: 'C10', predicate: 'if (!ring) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/EntangledSyncPlan.ts', fn: 'planEntangledSyncOn', code: 'C10', predicate: 'if (!order) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/EntangledSyncPlan.ts', fn: 'planEntangledSyncOn', code: 'C10', predicate: 'if (!rings) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/EntangledSyncPlan.ts', fn: 'planMixedRing', code: 'C10', predicate: 'if (inGap[k].free.some((b) => b.some((h) => h.face || h.twin!.face))) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/EntangledSyncPlan.ts', fn: 'planMixedRing', code: 'C10', predicate: 'if (all.length !== outgoing.length) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/EntangledSyncPlan.ts', fn: 'planMixedRing', code: 'C10', predicate: 'return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/EntangledSyncPlan.ts', fn: 'planMixedRing', code: 'C10', predicate: 'return null;', occurrence: 1 },
    { file: 'packages/kernel/src/core/arrangement/EntangledSyncPlan.ts', fn: 'planMixedRing', code: 'C10', predicate: 'return null;', occurrence: 2 },
    { file: 'packages/kernel/src/core/arrangement/EntangledSyncPlan.ts', fn: 'planMixedRing', code: 'C10', predicate: "if (!ring) return null; // the plane's members in more than one fan", occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/EntangledSyncPlan.ts', fn: 'planMixedRing', code: 'C10', predicate: 'if (theta === null) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/EntangledSyncPlan.ts', fn: 'planMixedRing', code: 'C10', predicate: 'if (!convex || inside) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/EntangledSyncPlan.ts', fn: 'planMixedRing', code: 'C10', predicate: 'if (order.length !== iRing.length + offPlane.length) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/EntangledSyncPlan.ts', fn: 'closedFanRing', code: 'C10', predicate: 'if (faced.some((f) => f)) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/EntangledSyncPlan.ts', fn: 'closedFanRing', code: 'C10', predicate: 'if (theta === null) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/EntangledSyncPlan.ts', fn: 'closedFanRing', code: 'C10', predicate: 'if ((!convex || inside) && !isWireInFace(ctx, iRing[k], m)) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/EntangledSyncPlan.ts', fn: 'planMixedRing', code: 'C10', predicate: 'if (!f || f.curve) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/EntangledSyncPlan.ts', fn: 'planMixedRing', code: 'C10', predicate: 'if (inFaces && !blocks.every((blk) => blk.every(isDetachedWire))) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/EntangledSyncPlan.ts', fn: 'planMixedRing', code: 'C10', predicate: 'if (faced[k] || (h && !isDetachedWire(h) && !onOneFace(h))) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/EntangledSyncPlan.ts', fn: 'planMixedRing', code: 'C10', predicate: 'if (!b.every((h) => !h.face && !h.twin!.face)) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/EntangledSyncPlan.ts', fn: 'planMixedRing', code: 'C10', predicate: 'if (last === null || next === null) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/EntangledSyncPlan.ts', fn: 'planMixedRing', code: 'C10', predicate: 'if (!sheet) return null; // a wire on a plane edge', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/EntangledSyncPlan.ts', fn: 'planMixedRing', code: 'C10', predicate: 'if (hits.length !== 1 && beside.length === 0) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/EntangledSyncPlan.ts', fn: 'planMixedRing', code: 'C10', predicate: 'if (faced[gap] && !inFaces) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/EntangledSyncPlan.ts', fn: 'planMixedRing', code: 'C10', predicate: 'if (slot.start || slot.end || slot.free.length) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/EntangledSyncPlan.ts', fn: 'planMixedRing', code: 'C10', predicate: 'if (slot.start) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/EntangledSyncPlan.ts', fn: 'planMixedRing', code: 'C10', predicate: 'if (slot.end) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/EntangledSyncPlan.ts', fn: 'planMixedRing', code: 'C10', predicate: 'if (iRing.length !== 1 || faced[0]) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/EntangledSyncPlan.ts', fn: 'planMixedRing', code: 'C10', predicate: 'if (sheet && !ctx.planeFaceIds.has(n.face!.id)) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/EntangledSyncPlan.ts', fn: 'planMixedRing', code: 'C10', predicate: 'if (h && n && joined(h, n) && (slot.start || slot.end || slot.free.length)) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/EntangledSyncPlan.ts', fn: 'placeLoneMember', code: 'C10', predicate: 'if (theta === null) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/EntangledSyncPlan.ts', fn: 'placeLoneMember', code: 'C10', predicate: 'if (!normal) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/EntangledSyncPlan.ts', fn: 'placeLoneMember', code: 'C10', predicate: 'if (t.clone().addScaledVector(nn, -t.dot(nn)).length() < eps) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/EntangledSyncPlan.ts', fn: 'placeLoneMember', code: 'C10', predicate: 'if (Math.abs(ang) < eps || Math.abs(ang - span) < eps || Math.abs(ang - 2 * Math.PI) < eps) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/EntangledSyncPlan.ts', fn: 'placeLoneMember', code: 'C10', predicate: 'if (inPlane) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/EntangledSyncPlan.ts', fn: 'placeLoneMember', code: 'C10', predicate: 'if (over.length > 1) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/EntangledSyncPlan.ts', fn: 'placeLoneMember', code: 'C10', predicate: 'if (openings.length !== 1) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/EntangledSyncPlan.ts', fn: 'placeLoneMember', code: 'C10', predicate: 'if (!sideNormal) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/EntangledSyncPlan.ts', fn: 'placeLoneMember', code: 'C10', predicate: 'if (mine === null || mine < eps) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/EntangledSyncPlan.ts', fn: 'placeLoneMember', code: 'C10', predicate: 'if (a === null || Math.abs(a - mine) < eps) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ClusterAdoption.ts', fn: 'ingestCurvedEdge', code: 'B3', predicate: 'if (!c2) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ClusterAdoption.ts', fn: 'ingestCurvedEdge', code: 'C14', predicate: 'if (closed !== isClosedCurve(c2)) return null; // a closed curve between two vertices, or the reverse', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ClusterAdoption.ts', fn: 'ingestCurvedEdge', code: 'C14', predicate: 'if (closed && c2.kind === \'bezier\') return null; // a closed Bézier: the kernel gives its halves no sense', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ClusterAdoption.ts', fn: 'ingestCurvedEdge', code: 'C15', predicate: 'if (arr.failure !== null) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ClusterAdoption.ts', fn: 'ingestCurvedEdge', code: 'C1', predicate: 'if (frags.length !== 1) return null; // the mesh is not noded at a crossing', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ClusterAdoption.ts', fn: 'ingestCurvedEdge', code: 'C2', predicate: 'if (f.ownerCount !== 1) return null; // two mesh edges on one stretch of curve', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ClusterAdoption.ts', fn: 'ingestCurvedEdge', code: 'C14', predicate: 'if (f.a !== f.b || !ptNear2(pa, o2, tol)) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ClusterAdoption.ts', fn: 'ingestCurvedEdge', code: 'C6', predicate: 'if (!registerVid(f.a, origin)) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ClusterAdoption.ts', fn: 'ingestCurvedEdge', code: 'C14', predicate: 'if (f.a === f.b) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ClusterAdoption.ts', fn: 'ingestCurvedEdge', code: 'C4', predicate: 'if (!(ptNear2(pa, o2, tol) && ptNear2(pb, d2, tol))) return null; // weld moved an end', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ClusterAdoption.ts', fn: 'ingestCurvedEdge', code: 'C6', predicate: 'if (!registerVid(f.a, origin)) return null;', occurrence: 1 },
    { file: 'packages/kernel/src/core/arrangement/ClusterAdoption.ts', fn: 'ingestCurvedEdge', code: 'C6', predicate: 'if (!registerVid(f.b, dest)) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ArrangementSync.ts', fn: 'curvedStructureOk', code: 'C15', predicate: 'if (arr.failure !== null) return false;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ArrangementSync.ts', fn: 'curvedStructureOk', code: 'C16', predicate: 'for (const d of cyc) if (closed.has(d.frag)) return false;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/SketchPlaneDraw.ts', fn: 'drawnCurve2D', code: 'B3', predicate: 'if (!c2 || isClosedCurve(c2)) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/SketchPlaneDraw.ts', fn: 'drawnCurve2D', code: 'B5', predicate: 'if (s.dist > endTol || e.dist > endTol || !(s.t < CURVE_END_PARAM) || !(e.t > 1 - CURVE_END_PARAM)) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/SketchPlaneDraw.ts', fn: 'tryArrangementDrawCurve', code: 'B5', predicate: 'if (Math.abs(v1.position.z) > probeTol || Math.abs(v2.position.z) > probeTol) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/SketchPlaneDraw.ts', fn: 'tryArrangementDrawCurve', code: 'B3', predicate: 'if (!c2) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/SketchPlaneDraw.ts', fn: 'tryArrangementDrawCurve', code: 'PROP', predicate: 'if (!ctx) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/SketchPlaneDraw.ts', fn: 'tryArrangementDrawCurve', code: 'D1', predicate: 'if (strayEdgePiercesCurve(mesh, ctx, c2)) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/SketchPlaneDraw.ts', fn: 'tryArrangementDrawCurve', code: 'E11', predicate: 'if (!synced) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ClusterSync.ts', fn: 'tryClusterDrawCurve', code: 'A4', predicate: 'if (planeTol <= 0) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ClusterSync.ts', fn: 'tryClusterDrawCurve', code: 'B3', predicate: 'return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ClusterSync.ts', fn: 'tryClusterDrawCurve', code: 'B1', predicate: 'if (!seed) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ClusterSync.ts', fn: 'tryClusterDrawCurve', code: 'PROP', predicate: 'if (!cluster) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ClusterSync.ts', fn: 'tryClusterDrawCurve', code: 'B3', predicate: 'if (!c2) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ClusterSync.ts', fn: 'tryClusterDrawCurve', code: 'PROP', predicate: 'if (!ctx) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ClusterSync.ts', fn: 'tryClusterDrawCurve', code: 'D2', predicate: 'if (clusterStrayInterference(mesh, ctx, { ...curveProbe(c2, ends, tol), box: curveBox(curve, v1.position, v2.position) })) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ClusterSync.ts', fn: 'tryClusterDrawCurve', code: 'E11', predicate: 'if (!result) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ClusterSync.ts', fn: 'tryClusterDraw', code: 'A3', predicate: 'if (v1 === v2) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ClusterSync.ts', fn: 'tryClusterDraw', code: 'A4', predicate: 'if (planeTol <= 0) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ClusterSync.ts', fn: 'tryClusterDraw', code: 'B1', predicate: 'if (!seed) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ClusterSync.ts', fn: 'tryClusterDraw', code: 'PROP', predicate: 'if (!cluster) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ClusterSync.ts', fn: 'drawInCluster', code: 'B5', predicate: 'if (Math.abs(planeDistance(cluster.frame, v1.position)) > planeTol) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ClusterSync.ts', fn: 'drawInCluster', code: 'B5', predicate: 'if (Math.abs(planeDistance(cluster.frame, v2.position)) > planeTol) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ClusterSync.ts', fn: 'drawInCluster', code: 'PROP', predicate: 'if (!ctx) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ClusterSync.ts', fn: 'drawInCluster', code: 'D2', predicate: 'if (clusterStrayInterference(mesh, ctx, { ...segmentProbe(pa, pb, tol), ends: [v1, v2], onOneFace, box: boxAround([v1.position, v2.position], 0) })) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ClusterSync.ts', fn: 'drawInCluster', code: 'D3', predicate: 'if (ctx.arr.hasUnweldedNearCoincidence(a, b, activeWeldTolerance())) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ClusterSync.ts', fn: 'drawInCluster', code: 'E11', predicate: 'if (!result) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ClusterSync.ts', fn: 'tryFaceDraw', code: 'A4', predicate: 'if (v1 === v2 || planeTol <= 0) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ClusterSync.ts', fn: 'tryFaceDraw', code: 'B1', predicate: 'return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ArrangementErase.ts', fn: 'tryAcrossOpeningErase', code: 'C10', predicate: 'if (targets.some((he) => !he.face || !he.twin?.face)) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ArrangementErase.ts', fn: 'tryAcrossOpeningErase', code: 'C10', predicate: 'if (!normal) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ArrangementErase.ts', fn: 'tryAcrossOpeningErase', code: 'C10', predicate: 'if (fragIds.size !== targets.length || [...fragIds].some((id) => ctx.constraintFragIds.has(id))) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ArrangementErase.ts', fn: 'tryAcrossOpeningErase', code: 'C10', predicate: 'return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ArrangementErase.ts', fn: 'tryClusterErase', code: 'A4', predicate: 'if (planeTol <= 0) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ArrangementErase.ts', fn: 'tryClusterErase', code: 'B1', predicate: 'if (!seed) return null; // free-wire targets → legacy handles fine', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ArrangementErase.ts', fn: 'tryClusterErase', code: 'PROP', predicate: 'if (!cluster) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ArrangementErase.ts', fn: 'tryClusterErase', code: 'PROP', predicate: 'if (!ctx) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ArrangementErase.ts', fn: 'tryClusterErase', code: 'A5', predicate: 'if (fid === undefined) return null; // outside this cluster → legacy', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ArrangementErase.ts', fn: 'tryClusterErase', code: 'E10', predicate: 'if (ctx.constraintFragIds.has(fid)) return null; // boundary erase → legacy', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ArrangementErase.ts', fn: 'tryClusterErase', code: 'E11', predicate: 'if (!result) return null; // e.g. an escaping heal / non-mirrorable change → legacy', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ClusterAdoption.ts', fn: 'adoptFaceCluster', code: 'C6', predicate: 'if (existingV && existingV !== v) return false;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ClusterAdoption.ts', fn: 'adoptFaceCluster', code: 'C6', predicate: 'if (existingId !== undefined && existingId !== vid) return false;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ClusterAdoption.ts', fn: 'adoptFaceCluster', code: 'B3', predicate: 'if (!curvedArrangementReady()) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ClusterAdoption.ts', fn: 'adoptFaceCluster', code: 'C14', predicate: 'if (!f) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ClusterAdoption.ts', fn: 'adoptFaceCluster', code: 'C1', predicate: 'if (frags.length !== 1) return null; // insertion split → mesh not noded', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ClusterAdoption.ts', fn: 'adoptFaceCluster', code: 'C2', predicate: 'if (f.ownerCount !== 1) return null; // collinear duplicate mesh edges', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ClusterAdoption.ts', fn: 'adoptFaceCluster', code: 'C4', predicate: 'if (!paIsOrigin && !pbIsOrigin) return null; // weld moved an endpoint', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ClusterAdoption.ts', fn: 'adoptFaceCluster', code: 'C5', predicate: 'if (paIsOrigin && pbIsOrigin) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ClusterAdoption.ts', fn: 'adoptFaceCluster', code: 'C6', predicate: 'if (!registerVid(f.a, paIsOrigin ? origin : dest)) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ClusterAdoption.ts', fn: 'adoptFaceCluster', code: 'C6', predicate: 'if (!registerVid(f.b, paIsOrigin ? dest : origin)) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ClusterAdoption.ts', fn: 'adoptFaceCluster', code: 'C7', predicate: 'if (arr.fragmentCount !== ingest.length) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ClusterAdoption.ts', fn: 'adoptFaceCluster', code: 'C15', predicate: 'if (arr.failure !== null) return null; // K1 refused a pair (ADR-108 K6)', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ClusterAdoption.ts', fn: 'adoptFaceCluster', code: 'C16', predicate: 'if (!curvedStructureOk(arr, beforeStructure)) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ClusterAdoption.ts', fn: 'adoptFaceCluster', code: 'C13', predicate: 'return null;', occurrence: 0 },
    // A wire's corner off the cluster's loops that a face off the cluster passes through.
    { file: 'packages/kernel/src/core/arrangement/ClusterAdoption.ts', fn: 'adoptFaceCluster', code: 'C10', predicate: 'if (!oursHalfIds.has(h.id) && (h.face || h.twin?.face)) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ClusterSync.ts', fn: 'computeAfterVoids', code: 'E2', predicate: 'if (!container) return null; // outside the original cluster region', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ClusterSync.ts', fn: 'validateClusterSync', code: 'E3a', predicate: 'if (!split) return null; // vanished but not a sanctioned split → legacy', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ClusterSync.ts', fn: 'validateClusterSync', code: 'E2', predicate: 'if (!voidAfter) return null; // the draw left the cluster region (E2)', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ClusterSync.ts', fn: 'validateClusterSync', code: 'E5', predicate: 'return null; // mixed void boundary — unthreadable in 2D', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ClusterSync.ts', fn: 'validateClusterSync', code: 'E9', predicate: 'return null; // a dart escaped every threadable cycle (outside draw / attached void wire)', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ArrangementSync.ts', fn: 'deriveConstraintSplit', code: 'E3e', predicate: 'if (parentHe && parentHe.curve.type !== \'line\') return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ArrangementSync.ts', fn: 'deriveConstraintSplit', code: 'E3b', predicate: 'if (!onLine(fa) || !onLine(fb)) return false;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ArrangementSync.ts', fn: 'deriveConstraintSplit', code: 'E3a', predicate: 'if (cands.length !== 2) return null; // only a single mid-span T-split is in scope', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ArrangementSync.ts', fn: 'deriveConstraintSplit', code: 'E3c', predicate: 'if (dist2D(pa, pm) <= tol || dist2D(pm, pb) <= tol) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/ArrangementSync.ts', fn: 'runSync', code: 'E11', predicate: 'if (!validated) return null; // mesh untouched', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/PlanarClusters.ts', fn: 'faceLiesOnPlane', code: 'B2', predicate: 'if (!f.outerLoop) return false;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/PlanarClusters.ts', fn: 'faceLiesOnPlane', code: 'B2', predicate: 'if (Math.abs(planeDistance(frame, h.vertex.position)) > planeTol) return false;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/PlanarClusters.ts', fn: 'faceLiesOnPlane', code: 'B6', predicate: 'if (!h || steps >= maxSteps) return false; // broken loop', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/PlanarClusters.ts', fn: 'collectCluster', code: 'B2', predicate: 'if (outer.length < (curvedSeed ? 1 : 3)) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/PlanarClusters.ts', fn: 'collectCluster', code: 'B2', predicate: 'if (n.lengthSq() < 0.5) return null; // degenerate normal', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/PlanarClusters.ts', fn: 'collectCluster', code: 'B2', predicate: 'if (!isIncluded(seed)) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/PlanarClusters.ts', fn: 'collectCluster', code: 'B2', predicate: 'if (!f.outerLoop) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/PlanarClusters.ts', fn: 'collectCluster', code: 'B6', predicate: 'if (h.face !== f) return null; // foreign threading in the loop', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/PlanarClusters.ts', fn: 'collectCluster', code: 'B3', predicate: 'return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/PlanarClusters.ts', fn: 'collectCluster', code: 'B6', predicate: 'if (!twin) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/PlanarClusters.ts', fn: 'collectCluster', code: 'B6', predicate: 'if (!h || steps >= maxSteps) return null; // broken loop', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/PlanarClusters.ts', fn: 'collectCluster', code: 'B3', predicate: "if (w.curve.type !== 'line' && w.curve.type !== 'arc' && w.curve.type !== 'ellipse' && !isPlanarBezierKind(w.curve.type)) return null;", occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/PlanarClusters.ts', fn: 'collectCluster', code: 'B3', predicate: '|| Math.abs(planeDistance(frame, w.twin!.vertex.position)) > planeTol) return null;', occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/PlanarClusters.ts', fn: 'collectCluster', code: 'B6', predicate: 'if (edges.length === 0) return null;', occurrence: 0 },
    // A constraint edge with both sides in the cluster and a third face (a wall) standing on it.
    { file: 'packages/kernel/src/core/arrangement/PlanarClusters.ts', fn: 'collectCluster', code: 'C10', predicate: "if (rec.kind === 'constraint' && rec.he.twin?.face && faceIds.has(rec.he.twin.face.id)) return null;", occurrence: 0 },
    { file: 'packages/kernel/src/core/arrangement/PlanarClusters.ts', fn: 'findSeedFace', code: 'B1', predicate: 'return null;', occurrence: 0 },
];
