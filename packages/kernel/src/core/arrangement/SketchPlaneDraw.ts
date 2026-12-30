/**
 * The plane route of a draw: a segment or curve drawn in one plane, synced
 * through that plane's arrangement.
 *
 * `tryArrangementDraw` (segments) and `tryArrangementDrawCurve` (curves)
 * adopt the plane, refuse geometry off it that the draw would meet, run
 * the sync and validate it.
 *
 * Split out of `ArrangementFaceSync.ts` (plan 080 A4); the sync contract
 * is described there.
 * @internal
 */
import { CHECK_LOCAL_READS, boxAround, halfEdgesNearBox } from '../half-edge/LocalReach';
import { flatFaceNormal } from '../half-edge/FaceRegion';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { activeWeldTolerance } from '../half-edge/Cutter';
import type { Face, HalfEdge, Vertex } from '../half-edge/HalfEdgeMesh';
import type { EdgeCurve } from '../half-edge/EdgeCurve';
import { curveTo2D, SKETCH_FRAME } from './CurveFrame';
import { curveBBox, isClosedCurve, projectToCurve, type Curve2D } from './Curve2D';
import { Vector3 } from '../math/linear';
import { halfEdgesOfEdge } from '../half-edge/RadialRingCore';
import { planeDistance, projectToPlane, type PlaneFrame } from './PlanarClusters';
import { faceMayContainAny } from '../half-edge/FacePrefilter';
import { intersectCurveFace } from '../math/CurveSurfaceIntersection';
import { CURVE_END_PARAM } from '../math/tolerances/other';
import { curvedStructureOk, planeTolerance, pointSegDistSq2D, ptNear2, ptSegDistSq2D, runSync, sketchValidate, SKETCH_PLAN, type Adoption } from './ArrangementSync';
import type { ArrangementStructure, CellDiff } from './Arrangement2D';
import { cellCutsThroughSolid } from './CrossSection';
import { adoptSketchPlane } from './ClusterAdoption';
import { planEntangledSync } from './EntangledSyncPlan';

// ---------------------------------------------------------------------------
// The draw route
// ---------------------------------------------------------------------------

/** @internal */
export function tryArrangementDraw(
    mesh: HalfEdgeMesh, v1: Vertex, v2: Vertex, frame: PlaneFrame = SKETCH_FRAME, entangled = false, voidForeignCells: Adoption['voidForeignCells'] = false,
): HalfEdge[] | null {
    if (v1 === v2) return null; // legacy returns [] — keep its exact semantics
    const probeTol = planeTolerance(mesh, [v1.position, v2.position]);
    if (Math.abs(planeDistance(frame, v1.position)) > probeTol || Math.abs(planeDistance(frame, v2.position)) > probeTol) return null;

    const ctx = adoptSketchPlane(mesh, [v1.position, v2.position], frame, entangled, true);
    if (!ctx) return null;
    ctx.voidForeignCells = voidForeignCells;
    if (ctx.anchors && segmentMeetsOffPlaneGeometry(mesh, ctx, v1, v2, frame)) return null;

    // Off-plane edges piercing the plane ON the drawn segment: the legacy
    // cutter pass would split them in 3D; the arrangement cannot see
    // them. Defer to legacy rather than silently missing the crossing.
    if (strayEdgePiercesSegment(mesh, ctx, v1, v2, frame)) return null;

    const a = projectToPlane(frame, v1.position);
    const b = projectToPlane(frame, v2.position);
    // A vertex or edge the kernel's cutter would weld to, and the
    // arrangement would not: the kernel splits there (D3).
    if (ctx.arr.hasUnweldedNearCoincidence(a, b, activeWeldTolerance())) return null;
    let segId = -1;
    const validate = ctx.anchors ? undefined : sketchValidate(ctx);
    const synced = runSync(
        mesh,
        ctx,
        'arrangementFaceSync/draw',
        (arr) => {
            segId = arr.insertSegment(a, b);
        },
        (after, diff) => {
            // A loop the draw closes through a solid's middle is no face
            // of it: the draw takes another route, which leaves it open.
            if (closesThroughSolid(mesh, ctx, after, diff)) return null;
            if (ctx.anchors) return curvedStructureOk(ctx.arr, after) ? planEntangledSync(ctx, after, diff, [[v1, a], [v2, b]]) : null;
            // (A line-only sketch plane has no validate step: never aborts.)
            return validate ? validate(after) : SKETCH_PLAN;
        },
    );
    if (!synced) return null;

    // Chain: the fragments covering the drawn span, ordered v1 → v2 and
    // oriented along the draw (mirrors makeFaceEdgeWithCrossings).
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    if (len2 === 0) return [];
    const entries: Array<{ t: number; he: HalfEdge }> = [];
    for (const f of ctx.arr.fragmentsOwnedBy(segId)) {
        const pa = ctx.arr.vertexPosition(f.a);
        const pb = ctx.arr.vertexPosition(f.b);
        const pair = ctx.fragToHe.get(f.id);
        if (!pa || !pb || !pair) continue;
        const ta = ((pa.x - a.x) * dx + (pa.y - a.y) * dy) / len2;
        const tb = ((pb.x - a.x) * dx + (pb.y - a.y) * dy) / len2;
        entries.push({ t: (ta + tb) / 2, he: ta <= tb ? pair : pair.twin! });
    }
    entries.sort((p, q) => p.t - q.t);
    return entries.map((e) => e.he);
}

/**
 * ADR-080 Phase 3, step 2 — what the entangled adoption cannot see: an
 * anchor vertex with no edge in the plane lying on the segment (the
 * arrangement would not split there), or a curved face off the plane the
 * segment may meet. A segment through a flat face off the plane passes
 * through it unsplit, as on the legacy route; one lying IN such a face (a
 * wall's edge from a corner of a ground face across it) is a free edge
 * lying on the face, as the kernel holds it (ADR-110 phase 4's control).
 */
function segmentMeetsOffPlaneGeometry(
    mesh: HalfEdgeMesh, ctx: Adoption, v1: Vertex, v2: Vertex, frame: PlaneFrame,
): boolean {
    const tol = Math.max(ctx.planeTol, ctx.arr.weldTolerance());
    const a = projectToPlane(frame, v1.position);
    const b = projectToPlane(frame, v2.position);
    for (const w of ctx.anchors ?? []) {
        if (w === v1 || w === v2 || ctx.vertexToVid.has(w.id)) continue;
        if (ptSegDistSq2D(projectToPlane(frame, w.position), a, b) <= tol * tol) return true;
    }
    const p = v1.position;
    const q = v2.position;
    // A face with an edge in the plane meets it along that edge.
    const sharing = new Set<Face>();
    for (const id of ctx.foreignHalfIds) {
        const face = mesh.halfEdges.get(id)?.face;
        if (face) sharing.add(face);
    }
    const along = [0, 0.25, 0.5, 0.75, 1].map((k) => p.clone().lerp(q, k));
    const curved: Face[] = [];
    for (const f of mesh.faces.values()) {
        if (!f.outerLoop || ctx.planeFaceIds.has(f.id) || sharing.has(f)) continue;
        // (The box first: whether a face is flat is asked of the few it leaves.)
        if (!faceMayContainAny(along, f) || flatFaceNormal(mesh, f)) continue;
        // A face bounded by straight edges alone that is not flat (a quad
        // bent out of its plane) is taken as met wherever its box is
        // reached; a curved wall, only where the segment meets it.
        if (!mesh.getFaceHalfEdges(f).some((h) => h.curve.type !== 'line')) return true;
        curved.push(f);
    }
    // (The curved walls after every bent quad: the solve is asked only
    // where no quad has answered. With the floor lifted off a tilted sheet
    // it stands on (`LiftedFeet`), a segment lying almost along a curved
    // floor face cost the solver seconds a call, again on each try.)
    return curved.some((f) => segmentMeetsCurvedFace(mesh, f, v1, v2));
}

/**
 * Whether the drawn segment `v1 → v2` meets the curved face `f`: it pierces
 * the trimmed face or runs along it, anywhere but at an end that is a
 * corner of the face. An answer the solver refuses counts as met.
 */
function segmentMeetsCurvedFace(mesh: HalfEdgeMesh, f: Face, v1: Vertex, v2: Vertex): boolean {
    let res: ReturnType<typeof intersectCurveFace>;
    try {
        res = intersectCurveFace({ type: 'line', start: v1.position, end: v2.position }, f);
    } catch {
        return true;
    }
    if (res.kind === 'refused' || res.unreadableLoops > 0) return true;
    if (res.overlaps.some((o) => o.inside)) return true;
    const corners = new Set(mesh.getFaceVertices(f));
    const len = v1.position.distanceTo(v2.position);
    const weld = activeWeldTolerance();
    const atCorner = (t: number): boolean =>
        (corners.has(v1) && t * len <= weld) || (corners.has(v2) && (1 - t) * len <= weld);
    return res.points.some((pt) => pt.inside && !atCorner(pt.t));
}

/** Any off-plane edge whose piercing point of the plane lies on the drawn segment? */
function strayEdgePiercesSegment(
    mesh: HalfEdgeMesh, ctx: Adoption, v1: Vertex, v2: Vertex, frame: PlaneFrame = SKETCH_FRAME,
): boolean {
    const tol = Math.max(ctx.planeTol, ctx.arr.weldTolerance());
    // An edge piercing the segment passes within `tol` of it: the edges
    // the index places near it (`LocalReach.ts`), else every edge.
    const { min, max } = boxAround([v1.position, v2.position], tol);
    const near = halfEdgesNearBox(mesh, min, max);
    const found = strayPierceAmong(near ?? mesh.halfEdges.values(), ctx, v1, v2, frame, tol);
    if (near && CHECK_LOCAL_READS && strayPierceAmong(mesh.halfEdges.values(), ctx, v1, v2, frame, tol) !== found) {
        throw new Error('strayEdgePiercesSegment: the local read and the whole mesh disagree');
    }
    return found;
}

function strayPierceAmong(
    edges: Iterable<HalfEdge>, ctx: Adoption, v1: Vertex, v2: Vertex, frame: PlaneFrame, tol: number,
): boolean {
    const seen = new Set<string>();
    for (const he of edges) {
        if (seen.has(he.id)) continue;
        // ADR-110: each edge once; an edge the arrangement holds (any of
        // its uses ingested) is no stray.
        const halves = halfEdgesOfEdge(he);
        for (const x of halves) seen.add(x.id);
        if (!he.twin || halves.some((x) => ctx.heToFrag.has(x.id))) continue;
        const zp = planeDistance(frame, he.twin.vertex.position);
        const zq = planeDistance(frame, he.vertex.position);
        const straddles = (zp > tol && zq < -tol) || (zp < -tol && zq > tol);
        if (!straddles) continue;
        const t = zp / (zp - zq);
        if (frame === SKETCH_FRAME) {
            const px = he.twin.vertex.position.x + t * (he.vertex.position.x - he.twin.vertex.position.x);
            const py = he.twin.vertex.position.y + t * (he.vertex.position.y - he.twin.vertex.position.y);
            if (pointSegDistSq2D(px, py, v1.position, v2.position) <= tol * tol) return true;
            continue;
        }
        const pierce = projectToPlane(frame, he.twin.vertex.position.clone().lerp(he.vertex.position, t));
        const a2 = projectToPlane(frame, v1.position);
        const b2 = projectToPlane(frame, v2.position);
        if (ptSegDistSq2D(pierce, a2, b2) > tol * tol) continue;
        if (ptNear2(pierce, a2, tol) || ptNear2(pierce, b2, tol)) continue; // through an end: only touches it
        return true;
    }
    return false;
}

/** The 2D form of a drawn curve from `v1` to `v2`, or `null` (not in the plane, ends not at the vertices). 
 * @internal
 */
export function drawnCurve2D(
    curve: EdgeCurve,
    v1: Vertex,
    v2: Vertex,
    frame: PlaneFrame,
    tol: number,
): Curve2D | null {
    const c2 = curveTo2D(curve, v1.position, v2.position, frame, tol);
    if (!c2 || isClosedCurve(c2)) return null;
    // The curve must run from v1 to v2: its ends within a weld of the two
    // vertices (it is then inserted with its ends welded AT them).
    const a = projectToPlane(frame, v1.position);
    const b = projectToPlane(frame, v2.position);
    const endTol = Math.max(tol * 1e3, activeWeldTolerance());
    const s = projectToCurve(c2, a);
    const e = projectToCurve(c2, b);
    if (s.dist > endTol || e.dist > endTol || !(s.t < CURVE_END_PARAM) || !(e.t > 1 - CURVE_END_PARAM)) return null;
    return c2;
}

/** Order the spans of an inserted curve into the drawn chain. 
 * @internal
 */
export function curveChainHalfEdges(ctx: Adoption, segId: number): HalfEdge[] {
    const out: HalfEdge[] = [];
    for (const span of ctx.arr.curveChain(segId)) {
        const pair = ctx.fragToHe.get(span.frag);
        if (!pair || !pair.twin) continue;
        out.push(span.forward ? pair : pair.twin);
    }
    return out;
}

/** @internal */
export function tryArrangementDrawCurve(
    mesh: HalfEdgeMesh,
    v1: Vertex,
    v2: Vertex,
    curve: EdgeCurve,
): HalfEdge[] | null {
    const probeTol = planeTolerance(mesh, [v1.position, v2.position]);
    if (Math.abs(v1.position.z) > probeTol || Math.abs(v2.position.z) > probeTol) return null;
    const c2 = drawnCurve2D(curve, v1, v2, SKETCH_FRAME, probeTol);
    if (!c2) return null;
    // A local adoption, as a straight draw's: the part of the plane the
    // curve's box reaches. Adopting the whole plane for every curve made
    // drawing n curves cost n² and more (https://github.com/commonplace-technologies/kernel/issues/348).
    const b = curveBBox(c2);
    const reach = [new Vector3(b.minX, b.minY, 0), new Vector3(b.maxX, b.maxY, 0)];
    const ctx = adoptSketchPlane(mesh, [v1.position, v2.position], SKETCH_FRAME, false, true, false, reach);
    if (!ctx) return null;
    if (strayEdgePiercesCurve(mesh, ctx, c2)) return null;
    let segId = -1;
    const synced = runSync(
        mesh,
        ctx,
        'arrangementFaceSync/draw-curve',
        (arr) => {
            segId = arr.insertCurve(c2, [
                { x: v1.position.x, y: v1.position.y },
                { x: v2.position.x, y: v2.position.y },
            ]);
        },
        sketchValidate(ctx),
    );
    if (!synced) return null;
    return curveChainHalfEdges(ctx, segId);
}

/** Any off-plane edge piercing z = 0 on the drawn curve? (The curve sibling of {@link strayEdgePiercesSegment}.) */
function strayEdgePiercesCurve(mesh: HalfEdgeMesh, ctx: Adoption, c2: Curve2D): boolean {
    const tol = Math.max(ctx.planeTol, ctx.arr.weldTolerance());
    const seen = new Set<string>();
    for (const he of mesh.halfEdges.values()) {
        if (seen.has(he.id)) continue;
        // ADR-110: each edge once; an edge the arrangement holds (any of
        // its uses ingested) is no stray.
        const halves = halfEdgesOfEdge(he);
        for (const x of halves) seen.add(x.id);
        if (!he.twin || halves.some((x) => ctx.heToFrag.has(x.id))) continue;
        const zp = he.twin.vertex.position.z;
        const zq = he.vertex.position.z;
        const straddles = (zp > tol && zq < -tol) || (zp < -tol && zq > tol);
        if (!straddles) continue;
        const t = zp / (zp - zq);
        const px = he.twin.vertex.position.x + t * (he.vertex.position.x - he.twin.vertex.position.x);
        const py = he.twin.vertex.position.y + t * (he.vertex.position.y - he.twin.vertex.position.y);
        if (projectToCurve(c2, { x: px, y: py }).dist <= tol) return true;
    }
    return false;
}

/** Does a cell the draw creates close through a solid's middle ({@link cellCutsThroughSolid})? */
function closesThroughSolid(mesh: HalfEdgeMesh, ctx: Adoption, after: ArrangementStructure, diff: CellDiff): boolean {
    const created = new Set(diff.created.map((c) => c.id));
    for (const rec of after.cells) {
        if (!created.has(rec.cell.id)) continue;
        const corners: Vertex[] = [];
        for (const d of after.cycles[rec.outerCycle]) {
            const v = ctx.vidToVertex.get(d.from);
            if (v) corners.push(v);
        }
        if (cellCutsThroughSolid(mesh, ctx.frame ?? SKETCH_FRAME, rec.cell, corners, ctx.planeTol)) return true;
    }
    return false;
}
