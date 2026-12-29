/**
 * MeshSplitEdge — splitEdge: put a vertex on an edge at a point, curve, ring and spatial index included.
 *
 * Plan 122 H7: moved out of `HalfEdgeMesh.ts` unchanged, as free functions
 * over the mesh. The class keeps a delegating method for each one that
 * was public, for one release.
 */
import { editLane, type EditLaneOps } from './EditLane';
import { newEntityId } from './EntityId';
import { Vector3 } from '../math/linear';
import type { EdgeCurve } from './EdgeCurve';
import { LINE_CURVE, isArc, isBezierKind } from './EdgeCurve';
import { nearestPointOnEllipse, pointOnEllipse, pointToEllipseAngle, splitEllipseAtParameter } from '../math/EllipseMath';
import { newHalfEdge } from './KernelJournal';
import { hasRails } from './FaceSurface';
import { isAngleInArcSpan, pointOnArc, pointToArcAngle, angleToParameter, splitArcAtParameter } from '../math/ArcMath';
import { selfLoopArcForward } from './EdgeTessellation';
import { curvedEdgeOpsOrNull, isFreeformCurve, isSplittableFreeformCurve, splitCurveAt } from './CurvedEdgeGeometry';
import { rememberSplitDowngrade } from './SplitDescriptorMemo';
import { collectRadialRing, edgeStoresRadialRing, requireRadialEdgeOps } from './RadialRingCore';
import { isDetachedWire, writeRingFromThreading } from './VertexRing';
import { PARAM_RESOLUTION } from '../math/tolerances/basis';
import { markCarried } from './CreationTags';
import { noteHalfEdgeSplit } from './FaceLineage';
import type { HalfEdgeMesh, Vertex, HalfEdge, Face } from './HalfEdgeMesh';
import { invalidateFaceSimpleCache } from './MeshFaceSimple';
import { developedArcImplOrNull } from './DevelopedArcCore';
import { bezierKindWithEnds } from '../math/BezierKindSplit';
import { tolerateSplitOffRails } from './SplitVertexOffPatch';

/** A ruled face whose rails are trims: the side wall of an Offset bump. */
const isTrimWall = (f: Face): boolean =>
    f.surface.kind === 'ruled' && f.surface.railA.curve.type === 'surface-trim' && f.surface.railB.curve.type === 'surface-trim';

/**
 * Splits an existing edge at a specific point, creating a new vertex.
 * 
 * @param edge - The half-edge to split.
 * @param position - The position for the new vertex.
 * @returns The new Vertex.
 *
 * @internal
 */
export function splitEdge(mesh: HalfEdgeMesh, edge: HalfEdge, position: Vector3): Vertex {
    // Validation
    if (!edge.twin) throw new Error("Edge must have a twin to split (manifold or bi-directional wire)");
    // An arc or an ellipse is cut at the parameter of the point's angle,
    // and the new vertex goes at the curve's point there, as a freeform
    // curve's does (`freeformSplit.point`): both pieces then end at it. A
    // vertex left at a point beside the curve (fuzz hunt bucket
    // 1f6a46c440) left both pieces ending away from it. A point past the
    // curve's ends is refused here, with the mesh untouched.
    const conicSplit = conicSplitAt(edge.curve, position);
    // A curve that is neither a line nor an arc is split as the curve
    // it is: de Casteljau for a Bezier of any kind, the `(u, v)` curve
    // for a surface trim, the chart sliced at a node solved onto both
    // surfaces for a `surface-intersection` (ADR-108 K7; the new vertex
    // goes at that node, ADR-106 Phase 5). The pieces are computed here, before any
    // topology changes, so a curve that cannot be split (a developed
    // circle, an offset trim, a trim whose host is gone) is refused
    // with the mesh untouched. It used to keep the WHOLE curve on one
    // half and put a straight line on the other.
    const freeformSplit = isFreeformCurve(edge.curve) ? splitCurveAt(edge, position, mesh) : null;
    if (isFreeformCurve(edge.curve) && !freeformSplit) {
        throw new Error(
            `splitEdge: a '${edge.curve.type}' edge cannot be split here `
            + (!isSplittableFreeformCurve(edge.curve)
                ? '(mesh kind of curve has no split).'
                : curvedEdgeOpsOrNull()
                    ? '(its curve could not be evaluated).'
                    : '(the curve evaluator is still loading; await loadDevelopedArcEvaluator()).'),
        );
    }

    // ADR-110 phase 3 — every use of the edge splits at the one new
    // vertex (D6). The other uses, each running as `edge` does, and the
    // stored ring are read before anything moves.
    const otherUses = edgeStoresRadialRing(edge)
        ? requireRadialEdgeOps('splitEdge').otherUsesRunningAs(mesh, edge)
        : [];
    const ringBefore = otherUses.length > 0 ? collectRadialRing(edge, mesh.loopWalkBound(), 'splitEdge') : [];
    const otherFaces: Face[] = [];
    for (const u of otherUses) for (const f of [u.face, u.twin?.face]) if (f) otherFaces.push(f);

    // Original Geometry: A (orig) -> B (dest)
    const A = edge.twin.vertex; // origin of edge
    const B = edge.vertex;      // dest of edge
    const twin = edge.twin;
    // ADR-109 phase 4 — a detached wire splits into two detached
    // wires (see the end of this method).
    const wasDetached = isDetachedWire(edge);

    // Inserting M between A and B grows both incident
    // faces' outer loops by one edge. The simplicity check semantics
    // are unchanged (no twin pairs are added), but recompute is
    // cheaper than reasoning about which loops are affected.
    invalidateFaceSimpleCache(mesh, edge.face);
    invalidateFaceSimpleCache(mesh, twin.face);

    // Save the original curve (if any) before we mutate topology.
    // We'll split it into two sub-curves and reassign at the end.
    const originalCurve = edge.curve;

    // A curved rail-pair face whose OUTLINE holds mesh edge is about to
    // stop being bounded by the four edges its descriptor names (its
    // rail, or a ruling, becomes two edges). Its surface is read off
    // those edges, so capture it by value now, while the rail is still
    // whole, and keep the face on it as a `trimmed-rail` below. A
    // cylinder's wall whose rim is split was downgraded to `planar`,
    // which lost the surface and left the wall's loop running both ways
    // along its seam pillar: a flat face may not (validator rule 13).
    // A closed circle or ellipse (a self-loop: A === B) is walked by
    // mesh half-edge forward or backward along its curve, and its two
    // ends cannot say which (`selfLoopArcForward`, read now: the faces
    // it compares change shape below). The piece A..M is the part of
    // the curve mesh half-edge walks first. A cylinder's wall walks its
    // top rim backward; taking A..M as the curve's [0, t] there gave
    // each side of the rim the other side's piece, so the wall and the
    // cap both ran the circle the wrong way round.
    const selfLoopForward = edge.twin.vertex === edge.vertex
        && (isArc(originalCurve) || originalCurve.type === 'ellipse')
        ? selfLoopArcForward(edge)
        : null;
    const keepByValue = new Map<Face, ReturnType<EditLaneOps['surfaceAfterSplit']>>();
    // ADR-110 phase 3 — every use's faces, each kept when the edge
    // (any of its uses) is on its outline.
    const usesBefore: HalfEdge[] = [edge, twin];
    for (const u of otherUses) {
        usesBefore.push(u);
        if (u.twin) usesBefore.push(u.twin);
    }
    for (const f of [edge.face, twin.face, ...otherFaces]) {
        if (!f || keepByValue.has(f) || !hasRails(f.surface)) continue;
        const loop = mesh.getFaceHalfEdges(f);
        const split = usesBefore.find((h) => loop.includes(h));
        if (split) keepByValue.set(f, editLane().surfaceAfterSplit(mesh, f, loop, split));
    }

    // ADR-006 addendum — each half keeps its run along its face's
    // surface: the trim is cut where the new vertex goes, both pieces
    // keeping its tolerance (ADR-041, 2026-10-20). Read now, while the
    // trim's ends are still mesh edge's vertices.
    const at = freeformSplit?.point ?? conicSplit?.point ?? position;
    const trimCut = (h: HalfEdge) => (h.paramTrim && curvedEdgeOpsOrNull()?.splitParamTrim(h, at)) || null;
    const edgeTrims = trimCut(edge), twinTrims = trimCut(twin);

    // 1. Create New Vertex
    const M = mesh.addVertex(at);

    // 2. Create New HalfEdges for the "upper" segment
    // Old Edge: A -> B.   New Topology: A -> M -> B
    // edge becomes A -> M.
    // need newEdge M -> B.

    const newEdge: HalfEdge = newHalfEdge({
        id: newEntityId(),
        vertex: B,
        twin: null, // will link
        next: edge.next,
        prev: edge,
        rotationNext: null,
        radialNext: null,
        face: edge.face,
        curve: LINE_CURVE, // will be reassigned for arcs below
        // ADR-128 D2: both pieces of a split edge keep its tags.
        ...(edge.tags ? { tags: edge.tags } : {}),
        // Hide and Show: both pieces of a hidden edge stay hidden.
        ...(edge.hidden ? { hidden: true as const } : {}),
    });
    mesh.halfEdges.set(newEdge.id, newEdge);
    markCarried(newEdge); noteHalfEdgeSplit(newEdge, edge);

    // Old Twin: B -> A. New Topology: B -> M -> A
    // twin becomes B -> M.
    // need newTwin M -> A.

    const newTwin: HalfEdge = newHalfEdge({
        id: newEntityId(),
        vertex: A,
        twin: null, // will link
        next: twin.next,
        prev: twin,
        rotationNext: null,
        radialNext: null,
        face: twin.face,
        curve: LINE_CURVE, // will be reassigned for arcs below
        ...(twin.tags ? { tags: twin.tags } : {}),
        ...(twin.hidden ? { hidden: true as const } : {}),
    });
    mesh.halfEdges.set(newTwin.id, newTwin);
    markCarried(newTwin); noteHalfEdgeSplit(newTwin, twin);

    // 3. Update Original Edges
    edge.vertex = M;
    // Curve sense: two arcs with ends say their walk; the whole circle's stored one goes.
    if (selfLoopForward !== null) edge.curveForward = twin.curveForward = undefined;
    edge.next = newEdge;
    // edge.twin points to newTwin? 
    // edge (A->M). newTwin (M->A). Yes.
    edge.twin = newTwin;
    newTwin.twin = edge;

    twin.vertex = M;
    twin.next = newTwin; // Wait.
    // twin (B->M). newTwin (M->A).
    // Standard flow: B -> M -> A.
    // So twin.next should be newTwin? Yes.
    // But previously twin went B -> A. 
    // So twin ends at M. newTwin starts at M.

    // twin.twin points to newEdge?
    // twin (B->M). newEdge (M->B). Yes.
    twin.twin = newEdge;
    newEdge.twin = twin;

    // 4. Update Neighbors (Next/Prev pointers of surrounding edges)
    // newEdge.next was edge.next. We need to update that edge's prev.
    if (newEdge.next) newEdge.next.prev = newEdge;

    // newTwin.next was twin.next. We need to update that edge's prev.
    if (newTwin.next) newTwin.next.prev = newTwin;

    if (wasDetached) {
        // ADR-109 phase 4 — both pieces of a detached wire are
        // detached: threaded into nothing. `edge` stays in A's ring and
        // `twin` in B's, with their entries unchanged; M's ring is the
        // two new halves.
        edge.next = null; edge.prev = null;
        twin.next = null; twin.prev = null;
        newEdge.next = null; newEdge.prev = null;
        newTwin.next = null; newTwin.prev = null;
        newEdge.rotationNext = newTwin;
        newTwin.rotationNext = newEdge;
    } else {
        // ADR-109 phase 1: both pairs were re-twinned and re-nexted.
        writeRingFromThreading([edge, twin]);
    }

    // 5. Update Vertex Pointers
    // M.halfEdge = newEdge (M->B)
    M.halfEdge = newEdge;

    // A.halfEdge might have been edge. It remains valid (A->M).
    // B.halfEdge might have been twin. It remains valid (B->M).
    // Wait, twin is B->M. correct.

    // A trim that could not be cut is dropped: that half is placed on
    // its face's surface by projection from here on (`ParametricTrim.ts`).
    if (edgeTrims) [edge.paramTrim, newEdge.paramTrim] = edgeTrims; else edge.paramTrim = undefined;
    if (twinTrims) [twin.paramTrim, newTwin.paramTrim] = twinTrims; else twin.paramTrim = undefined;
    if (edge.tol !== undefined) newEdge.tol = newTwin.tol = edge.tol; // ADR-126 D7: both pieces keep it
    if (edge.glued !== undefined) newEdge.glued = newTwin.glued = edge.glued; // ADR-308: both pieces stay glued
    // ADR-126 D7 — on a line with a tolerant end, a ruled face beside it may stand off it by that end's tolerance: M takes the larger.
    const endTol = originalCurve.type === 'line' ? Math.max(A.tol ?? 0, B.tol ?? 0) : 0;
    if (endTol > (M.tol ?? 0)) M.tol = endTol;

    // 6. Split the arc curve (if any) and assign to the two new half-edge pairs.
    //
    // Pairs after split:
    //   Pair 1 (A <-> M): edge (A->M) + newTwin (M->A)
    //   Pair 2 (M <-> B): newEdge (M->B) + twin (B->M)
    //
    // The arc's intrinsic parameterization runs from t=0 (at startAngle) to
    // t=1 (at startAngle+sweepAngle). Which mesh vertex corresponds to t=0
    // depends on how the arc was originally constructed, so we figure it
    // out by checking which endpoint matches pointOnArc(arc, 0).
    if (isArc(originalCurve)) {
        const arc = originalCurve;
        const [subFirst, subSecond] = splitArcAtParameter(arc, conicSplit!.t);
        // subFirst spans arc parameter [0, tM]
        // subSecond spans arc parameter [tM, 1]

        const P0 = pointOnArc(arc, 0);
        const distToA = P0.distanceToSquared(A.position);
        const distToB = P0.distanceToSquared(B.position);

        let curveAM: EdgeCurve;
        let curveMB: EdgeCurve;
        if (selfLoopForward !== null ? selfLoopForward : distToA <= distToB) {
            // t=0 at A, t=1 at B  →  A..M is first half, M..B is second half
            curveAM = subFirst;
            curveMB = subSecond;
        } else {
            // t=0 at B, t=1 at A  →  A..M is second half, M..B is first half
            curveAM = subSecond;
            curveMB = subFirst;
        }

        // Share a single curve reference between each twin pair.
        edge.curve = curveAM;
        newTwin.curve = curveAM;
        newEdge.curve = curveMB;
        twin.curve = curveMB;
    } else if (originalCurve.type === 'ellipse') {
        // ADR-107 — two sub-arcs of the same `C`, `U`, `V`, the angle
        // interval cut where M is (by pull-back to the unit circle:
        // exact for a point on the curve). The same convention as
        // the arc above for which half runs A..M.
        const e = originalCurve;
        const [subFirst, subSecond] = splitEllipseAtParameter(e, conicSplit!.t);
        const P0 = pointOnEllipse(e, 0);
        const firstAtA = selfLoopForward !== null
            ? selfLoopForward
            : P0.distanceToSquared(A.position) <= P0.distanceToSquared(B.position);
        const curveAM = firstAtA ? subFirst : subSecond;
        const curveMB = firstAtA ? subSecond : subFirst;
        edge.curve = curveAM;
        newTwin.curve = curveAM;
        newEdge.curve = curveMB;
        twin.curve = curveMB;
    } else if (freeformSplit) {
        // `first` spans the curve's [0, t], `second` its [t, 1]; which
        // of them runs A..M depends on which end of the curve A is.
        let curveAM = freeformSplit.firstAtOrigin ? freeformSplit.first : freeformSplit.second;
        let curveMB = freeformSplit.firstAtOrigin ? freeformSplit.second : freeformSplit.first;
        // A Bézier may end a hair off its vertex, inside the band its
        // size allows (validator rule 31). A piece is smaller and its
        // band narrower, so each piece's outer end goes to its vertex
        // exactly; moving an end control point moves no point of the
        // curve further than that hair (fuzz hunt bucket be4ae527ce).
        if (isBezierKind(curveAM) && isBezierKind(curveMB)) {
            const fwd = freeformSplit.firstAtOrigin;
            curveAM = fwd ? bezierKindWithEnds(curveAM, A.position, M.position) : bezierKindWithEnds(curveAM, M.position, A.position);
            curveMB = fwd ? bezierKindWithEnds(curveMB, M.position, B.position) : bezierKindWithEnds(curveMB, B.position, M.position);
        }
        edge.curve = curveAM;
        newTwin.curve = curveAM;
        newEdge.curve = curveMB;
        twin.curve = curveMB;
    }

    if (otherUses.length > 0) {
        requireRadialEdgeOps('splitEdge').splitOtherUses(
            mesh, { edge, newEdge, twin, newTwin }, otherUses, M, edge.curve, newEdge.curve, ringBefore,
        );
    }

    // Post-split descriptor repair: if the split edge belongs to a
    // rail-bearing face (ruled, or developable-bezier now that a
    // Bezier rail really is split), the boundary grew from 4 to 5+
    // edges, invalidating the rail references. A face that is flat
    // goes to `planar`; a curved one keeps its surface by value as a
    // `trimmed-rail`, a twisted straight quad as a `ruled-chain`
    // (captured above, `surfaceAfterSplit`).
    //
    // Only when the edge is on the face's OUTLINE. An edge of a hole
    // (a window in a curved wall) is not one of the four: splitting
    // it leaves the rails and the rulings as they were, and
    // downgrading the wall there took its surface away from every
    // trim that lies on it.
    for (const f of [edge.face, twin.face, ...otherFaces]) {
        if (!f || !hasRails(f.surface)) continue;
        const loop = mesh.getFaceHalfEdges(f);
        // ADR-026 4c-X — a bump wall whose rim was split is cut along the
        // ruling there into walls of the same kind (`BumpWallCut.ts`).
        if (loop.length !== 4 && isTrimWall(f) && developedArcImplOrNull()?.bump.cutWallAt(mesh, f, M)) continue;
        if (loop.length !== 4) {
            // Remembered so a heal of M (the inverse of mesh split)
            // can put the descriptor back (`SplitDescriptorMemo`).
            // The loop before the split: less the halves leaving M (the
            // new halves of every use, ADR-110 phase 3).
            rememberSplitDowngrade(f, f.surface, loop.filter((h) => h.twin?.vertex !== M));
            f.surface = keepByValue.get(f) ?? { kind: 'planar' };
        }
    }
    // ADR-100 amendment — an n-sided ruled face keeps its rulings, or
    // takes new ones if a ruling was the edge split.
    for (const f of [edge.face, twin.face, ...otherFaces]) if (f) editLane().reconcileRuledChain(mesh, f);
    // A vertex split into a straight edge of a `trimmed-rail` face stands
    // off its surface as the chord does there.
    if (originalCurve?.type === 'line') for (const h of [edge, ...otherUses]) tolerateSplitOffRails(h, M);

    // Spatial-index hygiene (closes the limitation regression
    // "regression: splitEdge leaves spatial index stale"). After the topology
    // rewire above, the spatial index must reflect:
    //   - `edge` now extends A→M (was A→B): UPDATE its entry to
    //     the shorter segment so the cells past M no longer carry
    //     a stale `edge` reference.
    //   - `twin` now extends B→M (was B→A): UPDATE similarly.
    //   - `newEdge` (M→B) and `newTwin` (M→A) are freshly minted;
    //     INSERT them so spatial-index raycast / query can find
    //     them by position.
    // Pre-fix, the stale `edge` / `twin` entries happened to be a
    // superset of the post-split A→M region (they walked all cells
    // along the original A→B), so most queries still found the
    // survivor by accident. But a query at a point uniquely
    // between M and B could never find `newEdge` — only by
    // enumeration. See `KillVertex.spatialIndex.audit.test.ts` for
    // the audit notes that surfaced this gap.
    mesh.spatialIndex.update({
        id: edge.id,
        position: A.position,
        type: 'edge',
        // start/end are edge-specific fields the SpatialIndex
        // consumes via `insertEdge`'s DDA walk.
        start: A.position,
        end: M.position,
    });
    mesh.spatialIndex.update({
        id: twin.id,
        position: B.position,
        type: 'edge',
        start: B.position,
        end: M.position,
    });
    mesh.spatialIndex.insert({
        id: newEdge.id,
        position: M.position,
        type: 'edge',
        start: M.position,
        end: B.position,
    });
    mesh.spatialIndex.insert({
        id: newTwin.id,
        position: M.position,
        type: 'edge',
        start: M.position,
        end: A.position,
    });

    mesh.debugValidateAfterEdgeConstruction('splitEdge');
    return M;
}

/**
 * Where `splitEdge` cuts an arc or an ellipse for a requested `position`:
 * the parameter of the point's angle, kept clear of the ends, and the
 * curve's point there, where the new vertex goes. A point whose angle is
 * past the curve's ends names no point of it: that is refused (a caller
 * cutting the wrong piece of a curve it split before), rather than put
 * at a point the caller did not ask for. `null` for any other curve.
 */
function conicSplitAt(curve: EdgeCurve, position: Vector3): { t: number; point: Vector3 } | null {
    let angle: number;
    let pointAt: (t: number) => Vector3;
    if (isArc(curve)) {
        angle = pointToArcAngle(curve, position);
        pointAt = (t) => pointOnArc(curve, t);
    } else if (curve.type === 'ellipse') {
        angle = pointToEllipseAngle(curve, position);
        pointAt = (t) => pointOnEllipse(curve, t);
    } else return null;
    if (!isAngleInArcSpan(angle, curve.startAngle, curve.sweepAngle)) {
        throw new Error(`splitEdge: the point is past the ends of the '${curve.type}' edge.`);
    }
    const read = angleToParameter(angle, curve.startAngle, curve.sweepAngle);
    // The angle is read through the affine pull-back, which loses the point on a long, nearly straight ellipse (a plane
    // almost along a cylinder's axis: a 5e6 axis, 1.3e-4 off at a weld of 2.1e-6, fuzz hunt fb9ff3ce53 run 104): the
    // nearest point of the curve, where it lands nearer the position asked for.
    const near = curve.type === 'ellipse' ? nearestPointOnEllipse(curve, position) : null;
    const nearer = near && near.distance < pointAt(read).distanceTo(position) ? near.t : read;
    // Kept off the ends by the parameter's resolution only: a caller asks for a point it has found clear of both ends
    // in length. A wider inset (1e-6 of the sweep) moved a cut 1 um along a unit quarter circle to 1.57 um, past a
    // tolerance of 0.25 um, so the piece no longer ended at the point the other solid was cut at (fuzz hunt
    // bucket 2f572970a6, run 107).
    const t = Math.max(PARAM_RESOLUTION, Math.min(1 - PARAM_RESOLUTION, nearer));
    return { t, point: pointAt(t) };
}
