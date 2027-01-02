import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { engineTallyOn, tallyEngine } from '../arrangement/EngineTally';
import { facesShareClusterPlane } from '../arrangement/PlanarClusters';
import { TOLERANCES } from '../math/KernelTolerances';
import type { HalfEdge, Vertex, Face } from '../half-edge/HalfEdgeMesh';
import { hasRails } from '../half-edge/FaceSurface';
import { renderDeviationFor } from '../half-edge/RenderDeviation';
import { Vector3 } from '../math/linear';
import { rebuildFaceRegion } from '../half-edge/FaceRegion';
import { collectVertexFans, edgeOf, edgeStoresRadialRing, facesAroundEdge, isRingCorruption } from '../half-edge/RadialRingCore';
import { ZERO_NORMAL_LENGTH_SQ } from '../math/tolerances/other';
import { ANGULAR_RESOLUTION } from '../math/tolerances/basis';
import { boxCoincidenceTolerance, boxLinearTolerance } from '../math/ScaleRelativeTolerance';
import { faceHasDoubleSidedEdge } from '../half-edge/MeshKill';
import { joinFoldsBack } from '../half-edge/FoldedBackLoop';
import * as libm from '../math/fdlibm';

/**
 * Sag budget for coplanar-face fusion.
 *
 * `areFacesCoplanar`'s dot gate (`coplanarNormalDot = 0.999` ≈ 2.563°)
 * is a fixed ANGULAR test, but the damage a wrong merge does is a
 * DISTANCE: fusing two near-coplanar facets moves the absorbed
 * geometry off the merged plane by the fold's chordal sag, which grows
 * linearly with model scale at a fixed angle. A radius-adaptive
 * tessellation (facet angle θ(R) = 2·acos(1 − dev/R)) crosses the
 * fixed dot gate at R ≈ 20 for the default 0.005 deviation, at which
 * point the merge silently degraded a composed cylinder band ~9× past
 * its deviation contract (validator-clean — planarity isn't checked at
 * this sag scale).
 *
 * The budget is the tessellation deviation contract itself, the render
 * deviation (`RenderDeviation.renderDeviationFor`) of the fused pair's
 * own size ACROSS the fold (its extent along the direction the two
 * normals part in): a merge whose fused face keeps every
 * vertex within the deviation budget of a single plane is
 * indistinguishable from a legal, coarser tessellation of the same
 * surface — harmless by the contract's own definition. Anything past
 * it degrades fidelity the tessellation was specifically built to
 * bound. This gate is scale-honest with NO provenance needed (it
 * measures the actual world-space sag, so genuinely coplanar facets —
 * sag ≈ fp noise, orders of magnitude below the budget — merge exactly
 * as before at every scale), which is why it was chosen over a
 * curved-source run-tag gate. Plan 080 P1: it applies only to a merge
 * of facets (`MergeCoplanarOptions.facets`: faces rebuilt from a Boolean's
 * or an import's triangle soup). Any other merge asks the plane test the
 * planar arrangement and the erase's heal ask
 * (`PlanarClusters.facesShareClusterPlane`, within the coincidence
 * tolerance), so the three agree on which faces are one.
 */

/**
 * The plane a face was cut from: `normal · p = offset`, `normal` unit.
 * @internal
 */
export interface SourcePlane {
    normal: Vector3;
    offset: number;
    /** The source face it was cut from, for {@link SourcePlanes.apart}. */
    source?: number;
    /** With `source`: a face of the solid a Boolean cut, never joined to another one of them. */
    kept?: boolean;
}

/**
 * Source planes for {@link MergeController.mergeCoplanarFaces}: where a
 * caller knows the plane each face was cut from (a Boolean's fragments
 * do), two faces cut from one plane merge whatever a normal recomputed
 * from their corners says. Everything else is judged as it is without
 * them. A merged face keeps the plane of the face that survived.
 * @internal
 */
export interface SourcePlanes {
    /** Face id → its source plane. A face without one is judged by its corners, as before. */
    byFace: ReadonlyMap<string, SourcePlane>;
    /** How far a vertex may sit off a plane it belongs to (weld and way-point slack). */
    tolerance: number;
    /**
     * Are a zero-area face's corners on one line, to the caller's slack?
     * Asked of a face the Newell test calls a sliver, before it is folded
     * into a neighbor as one ({@link MergeController.isStraightSliver}).
     */
    isStraight?: (corners: readonly Vector3[]) => boolean;
    /**
     * Two faces cut from two different source faces join only when they
     * lie in one source plane, never by their corners, and two faces of
     * the solid a Boolean cut (`SourcePlane.kept`) never: it leaves the
     * faces it did not cut as they were (the live composer's host-plane step).
     */
    apart?: boolean;
}

/**
 * Each face's corners and path normal, kept until the face changes. The
 * ordered merge passes `forget` both faces of every merge.
 */
class FaceCorners {
    private readonly verts = new Map<Face, Vertex[]>();
    private readonly normals = new Map<Face, Vector3>();
    private readonly mesh: HalfEdgeMesh;
    constructor(mesh: HalfEdgeMesh) {
        this.mesh = mesh;
    }
    of(f: Face): Vertex[] {
        let v = this.verts.get(f);
        if (!v) {
            v = this.mesh.getFaceVertices(f);
            this.verts.set(f, v);
        }
        return v;
    }
    /** A copy: callers may modify it. */
    normalOf(f: Face, verts: Vertex[]): Vector3 {
        let n = this.normals.get(f);
        if (!n) {
            n = this.mesh.computePathNormal(verts);
            this.normals.set(f, n);
        }
        return n.clone();
    }
    forget(...faces: Face[]): void {
        for (const f of faces) {
            this.verts.delete(f);
            this.normals.delete(f);
        }
    }
}

/**
 * Options of {@link MergeController.mergeCoplanarFaces}.
 * @internal
 */
export interface MergeCoplanarOptions {
    preserveIntentionalSubdivisions?: boolean;
    sourcePlanes?: SourcePlanes;
    /**
     * Keep each face's corners and normal between the edges that ask for
     * them, until the face merges. For a triangle soup (a Boolean result),
     * where every triangle on a large face's boundary asks for that face's
     * corners again. Same merges, in the same order.
     */
    memoizeCorners?: boolean;
    /**
     * Which of two merging faces keeps its id: the lower rank. Absent, or
     * equal, the face on the edge's own side does (as before). A
     * zero-area sliver is always the one absorbed. The exact Boolean
     * ranks the first operand's faces first, so a merged face keeps the
     * first operand's id.
     */
    survivorRank?: (face: Face) => number;
    /**
     * Join faces whose corners lie within the render deviation of one plane
     * (the sag budget, `mergeSagWithinBudget`): for faces rebuilt from a
     * triangle soup, a Boolean's or an import's, whose facets approximate
     * one plane. Absent, two faces join only when they lie on one plane as
     * the planar arrangement reads it (`PlanarClusters.facesShareClusterPlane`,
     * within the coincidence tolerance), which is what an edit asks: a
     * merge after an edit, the erase's heal and the arrangement's clusters
     * then agree on which faces are one.
     */
    facets?: boolean;
    /**
     * The edit that makes two faces the merge judged one into one: the face
     * they became, or `null` when nothing changed. Absent,
     * `HalfEdgeMesh.killEdge`, which keeps `h.face`. An edit
     * after which the faces derive from their plane's arrangement is
     * `ArrangementMerge.arrangementMergeKill` (plan 080 P3).
     */
    killEdge?: (h: HalfEdge) => Face | null;
    /**
     * Keep apart two faces whose join would run back along itself (rule
     * 43, `FoldedBackLoop.joinFoldsBack`): the faces either side of a
     * line where a solid touches itself. The Boolean's seam heal asks it.
     */
    keepFoldsApart?: boolean;
}

// --- Debug logging ---
//
// Mirrors `HALFEDGE_DEBUG` in HalfEdgeMesh.ts. Off by default — on a
// 60 Hz drag where `mergeCoplanarFaces` fires every frame (Phase 2c:
// polyhedral composer invokes it on every recomposition) the per-merge
// logs would flood the console. Flip on at runtime via
// `window.__MERGE_DEBUG__ = true` or at build time via
// `VITE_MERGE_DEBUG=true`.
const MERGE_DEBUG: boolean = (() => {
    try {
        if ((globalThis as { __MERGE_DEBUG__?: boolean }).__MERGE_DEBUG__) {
            return true;
        }
    } catch { /* SSR / locked-down contexts */ }
    try {
        const env = (import.meta as unknown as { env?: Record<string, string | undefined> }).env;
        if (env?.VITE_MERGE_DEBUG === 'true') return true;
    } catch { /* ignore */ }
    return false;
})();

function mergeDebug(msg: string): void {
    if (MERGE_DEBUG) console.log(msg);
}

/**
 * Do the two faces of `e` lie over one another at an end of it? Their
 * angles at that end, measured on each face's own side in the plane of
 * the mean normal, add up to more than a full turn. Two faces side by
 * side never do; a near-flat sliver along a tangent rim whose far corner
 * lies past the rim edge's end does, and merged its corner pulls the
 * flat face's outline across itself (NIST CTC 02).
 */
function foldsOver(e: HalfEdge, n1: Vector3, n2: Vector3): boolean {
    const t = e.twin;
    if (!t || !e.next || !e.prev?.prev || !t.next || !t.prev?.prev) return false;
    const n = new Vector3().addVectors(n1, n2).normalize();
    const u = new Vector3(), w = new Vector3();
    // The angle at `v` from the edge to `next`, turning about `n` to the
    // edge from `prev`: the face's own side, whichever loop it is on.
    const at = (v: Vertex, next: Vertex, prev: Vertex): number => {
        u.subVectors(next.position, v.position);
        w.subVectors(prev.position, v.position);
        const a = libm.atan2(n.dot(new Vector3().crossVectors(u, w)), u.dot(w));
        return a < 0 ? a + 2 * Math.PI : a;
    };
    const a = t.vertex, b = e.vertex;
    const turn = 2 * Math.PI + ANGULAR_RESOLUTION;
    return at(b, e.next.vertex, a) + at(b, a, t.prev.prev.vertex) > turn
        || at(a, b, e.prev.prev.vertex) + at(a, t.next.vertex, b) > turn;
}

/** @internal */
export class MergeController {
    private mesh: HalfEdgeMesh;

    constructor(mesh: HalfEdgeMesh) {
        this.mesh = mesh;
    }

    /**
     * Merges collinear edges by removing redundant vertices.
     * A vertex is redundant if it has exactly 2 edges and they are collinear.
     * @param candidates - Optional set of vertex IDs to check. If not provided, checks all vertices.
     */
    mergeCollinearEdges(candidates?: Set<string>) {
        let mergedCount = 0;
        const verticesToCheck = candidates
            ? Array.from(candidates).map(id => this.mesh.vertices.get(id)).filter((v): v is Vertex => !!v)
            : Array.from(this.mesh.vertices.values());

        // Process vertices. Be careful about iterator invalidation if we start deleting things.
        // We'll process them one by one. If deleted, it's fine.

        // The model's linear tolerance, read once for the pass and kept
        // while a kill leaves the box of every vertex as it was
        // (`passTolerance`): a fresh `vertexBounds` after each kill walks
        // every vertex, and a Boolean's merge over all its vertices went
        // quadratic in the result's size.
        this.passBox = null;
        for (const v of verticesToCheck) {
            // Check existence (might have been deleted in previous iter)
            if (!this.mesh.vertices.has(v.id)) continue;

            // Check Degree 2 Collinear
            if (this.isCollinearDegree2(v)) {
                // ADR-002 ruled-face guard. `killVertex` fuses the two
                // collinear edges meeting at `v` into one. If `v` lies on
                // a rail-bearing (ruled / developable-bezier) face's
                // boundary, one of those edges may BE a rail — merging it
                // away would dangle the surface descriptor's rail
                // reference (the same corruption `mergeCoplanarFaces`
                // avoids by refusing ruled faces in `areFacesCoplanar`). A
                // genuinely-collinear point on a ruled boundary is
                // harmless; leave it. Planar faces — the overwhelming
                // common case, and every face on a planar Boolean result —
                // carry no rails, so this never fires for them.
                if (this.isIncidentToRailFace(v)) {
                    mergeDebug(
                        `MergeController: skipping collinear vertex ${v.id} — incident to a rail-bearing face`,
                    );
                    continue;
                }
                // Never reduce a loop to two edges. The third corner of a
                // thin triangle is "collinear" by the test above, and
                // killing it leaves a face (or a hole) with two straight
                // edges: no area, and no valid loop.
                if (this.wouldLeaveTwoEdgeLoop(v)) continue;
                // Merge!
                mergeDebug(`MergeController: Merging collinear vertex ${v.id}`);
                const count = this.mesh.vertices.size;
                const moves = this.mesh.journal.positionWrites;
                if (this.mesh.killVertex(v)) {
                    mergedCount++;
                    this.keepPassBox(v, count, moves);
                }
            }
        }

        this.passBox = null;
        if (mergedCount > 0) {
            mergeDebug(`MergeController: Merged ${mergedCount} collinear vertices.`);
        }
    }

    /**
     * The box of every vertex's position for one `mergeCollinearEdges`
     * pass, and the linear tolerance it gives; null until first asked and
     * after a kill that may have moved a side of it.
     */
    private passBox: { min: Vector3; max: Vector3; tol: number } | null = null;

    /** The model's linear tolerance (ADR-083) over the box of every vertex, as `vertexBounds` reads it now. */
    private passTolerance(): number {
        if (!this.passBox) {
            const b = this.mesh.vertexBounds();
            this.passBox = { min: b.min.clone(), max: b.max.clone(), tol: boxLinearTolerance(b.min, b.max) };
        }
        return this.passBox.tol;
    }

    /**
     * After `killVertex(v)`: the box of the vertices left is the one kept
     * when `v` alone went, no position was written, and `v` held no side of
     * the box. Otherwise the next ask reads the box again.
     */
    private keepPassBox(v: Vertex, count: number, moves: number): void {
        const b = this.passBox;
        if (!b) return;
        const p = v.position;
        if (this.mesh.vertices.size !== count - 1 || this.mesh.journal.positionWrites !== moves
            || p.x <= b.min.x || p.y <= b.min.y || p.z <= b.min.z
            || p.x >= b.max.x || p.y >= b.max.y || p.z >= b.max.z) this.passBox = null;
    }

    /** Is `v` on a loop of exactly three edges (on either side of its edges)? */
    private wouldLeaveTwoEdgeLoop(v: Vertex): boolean {
        const out = v.halfEdge;
        if (!out) return false;
        // ADR-110 phase 3 — on every use through `v` (each fan's halves).
        let outs: HalfEdge[] = [out];
        try {
            outs = collectVertexFans(v, this.mesh.loopWalkBound(), 'wouldLeaveTwoEdgeLoop').flat();
        } catch (e) {
            if (!isRingCorruption(e)) throw e;
        }
        for (const o of outs) {
            for (const h of [o, o.twin]) {
                if (h && h.next && h.next.next && h.next.next.next === h) return true;
            }
        }
        return false;
    }

    private isCollinearDegree2(v: Vertex): boolean {
        // 1. Check Degree 2: two outgoing half-edges over every fan at `v`
        // (ADR-110 phase 2, D4). The walk is bounded: on a corrupt rotation
        // that never comes back to `v.halfEdge` it used to spin for ever
        // (the unbounded-walk family); a ring that does not close is
        // not a degree-2 vertex.
        if (!v.halfEdge) return false;
        let members: HalfEdge[];
        try {
            // ADR-110 phase 3 — the degree is the number of EDGES at `v`
            // (each counted once over its uses). A vertex where every use
            // of two edges passes through (a split edge with a fin on it)
            // has a fan of two per use, and is a pass-through:
            // `killVertex` rejoins every use.
            const fans = collectVertexFans(v, this.mesh.loopWalkBound(), 'isCollinearDegree2');
            if (fans.length === 0 || !fans.every((f) => f.length === 2)) return false;
            if (new Set(fans.flat().map(edgeOf)).size !== 2) return false;
            members = fans[0];
        } catch (e) {
            if (isRingCorruption(e)) return false;
            throw e;
        }
        if (members.length !== 2) return false;

        // 2. Check Collinearity
        // Edges: h_out (v -> next) and h_in (prev -> v)
        // Actually, we iterate outgoing edges usually. 
        // For degree 2, we have two outgoing edges in the "star" if we count twins?
        // No, in HalfEdge, "degree" is incoming/outgoing pairs.
        // A vertex on a wire line:
        // prev -> v -> next.
        // v has one outgoing edge (v->next).
        // It has one incoming edge (prev->v).
        // Is "degree" 2 in graph terms? Yes.
        // But in HalfEdge loop terms:
        // If it's a wire, v.halfEdge points to (v->next).
        // v.halfEdge.twin points to (next->v). 
        // v.halfEdge.twin.next points to same edge? Or null?

        // Let's use the logic from killVertex: 
        // We look for h_out (v->next) and h_in (prev->v).
        // h_in is h_out.prev.

        // ADR-109 phase 4 — the arriving half is read off the ring (the
        // other edge at `v`, reversed): a detached wire has no `prev`.
        const h_out = v.halfEdge!;
        const other = members[1];
        const h_in = other !== h_out ? other.twin : h_out.prev;
        if (!h_in) return false;

        const v_prev = h_in.twin ? h_in.twin.vertex : null;
        // If h_in has no twin, we can't reliably get the geometric "start" of h_in without searching?
        // In HalfEdgeMesh, h.vertex is dest. Start is implicit.
        // If no twin, start is... unknown unless we search.
        // But for collinearity, we need start.

        if (!v_prev) return false; // Can't determine geometry safely
        const v_next = h_out.vertex;
        // ADR-106 — the test below reads chords. Two pieces of a curve
        // two surfaces share are never "collinear", and fusing them would
        // leave one edge claiming half of each chart.
        if (h_in.curve.type === 'surface-intersection' || h_out.curve.type === 'surface-intersection'
            || h_in.curve.type === 'patch-intersection' || h_out.curve.type === 'patch-intersection'
            || h_in.curve.type === 'trim-rim' || h_out.curve.type === 'trim-rim') return false;

        // The test below reads CHORDS, and `killVertex` only joins the
        // topology: the fused edge keeps one of the two curves. Two curved
        // edges whose chords happen to line up (two arcs of an S, two
        // pieces of a Bezier) are not collinear, and fusing them would
        // leave an arc or a Bezier that ends where its curve does not.
        if (h_in.curve.type !== 'line' || h_out.curve.type !== 'line') return false;

        // `v` is a pass-through when it lies on the chord from `v_prev` to
        // `v_next`, between them, within the model's linear tolerance
        // (ADR-083): removing it then moves nothing. Directions agreeing
        // within a fixed angle are not enough, because the corner moves by
        // its distance from the chord, which grows with the edges' length:
        // two edges meeting at 2.5° on a 1000-unit sheet lost a corner
        // 21.8 units off the line that replaced them. The band is the
        // linear tolerance, not the weld: a Boolean's corners come back
        // through single-precision coordinates and sit up to a few
        // millionths of the model off their line.
        const chord = new Vector3().subVectors(v_next.position, v_prev.position);
        const toV = new Vector3().subVectors(v.position, v_prev.position);
        const len2 = chord.lengthSq();
        if (len2 === 0) return false;
        const t = toV.dot(chord) / len2;
        if (t <= 0 || t >= 1) return false;
        const tol = this.passTolerance();
        return toV.addScaledVector(chord, -t).lengthSq() <= tol * tol;
    }

    /**
     * True iff any face incident to `v` is rail-bearing (ruled /
     * developable-bezier). Walks the vertex's outgoing-edge rotation via
     * `h.twin.next` — bounded by half-edge count as defense-in-depth
     * against transient rotation corruption, cf. {@link computeVertexDegree}.
     *
     * Used by {@link mergeCollinearEdges}'s ADR-002 guard so a
     * collinear-vertex collapse never severs a ruled face's rail. Checks
     * both `h.face` and `h.twin.face` each step, so even a degree-2 vertex
     * (whose two incident faces are seen on the first iteration) is fully
     * covered.
     */
    private isIncidentToRailFace(v: Vertex): boolean {
        if (!v.halfEdge) return false;
        // ADR-110 phase 2: every fan at `v`, every face on each edge. A
        // ring that does not close reads as no rail face.
        let fans: HalfEdge[][];
        try {
            fans = collectVertexFans(v, this.mesh.loopWalkBound(), 'isIncidentToRailFace');
        } catch (e) {
            if (isRingCorruption(e)) return false;
            throw e;
        }
        // Only a rail itself: a corner on a hole's outline in a flat ruled
        // quad (or anywhere off its two rails) heals like any other
        // (kernel issue https://github.com/commonplace-technologies/kernel/issues/1797).
        for (const fan of fans) {
            for (const h of fan) {
                for (const f of facesAroundEdge(h)) {
                    if (!hasRails(f.surface)) continue;
                    const { railA, railB } = f.surface;
                    if (h === railA || h === railB || h.twin === railA || h.twin === railB) return true;
                }
            }
        }
        return false;
    }

    /**
     * Merges coplanar faces by removing redundant edges.
     * An edge is redundant if it separates two faces that are coplanar.
     * @param candidates - Optional set of edge IDs to check. If not provided, checks all edges.
     * @param absorbedToSurvivor - Optional out-param: when supplied,
     *   each successful kill records `absorbedFace.id → survivorFace.id`
     *   here. `mesh.killEdge` keeps `faceA` (the surviving face) and
     *   deletes `faceB`; the entry is `faceB.id → faceA.id`.
     *   Used by callers that need to chase a face's lineage after the
     *   merge — typically to resolve a pre-merge face reference to the
     *   post-merge survivor when the original was absorbed deeper into
     *   a chain. Pass an empty `Map` to receive the data.
     */
    mergeCoplanarFaces(
        candidates?: Set<string>,
        absorbedToSurvivor?: Map<string, string>,
        options?: MergeCoplanarOptions,
    ) {
        // The per-op postcondition runs once, when the chain of
        // merges is done and its faces are normalized below: in between, a
        // merged face can have an edge with it on both sides.
        const hook = HalfEdgeMesh.debugEdgeConstructionValidator;
        HalfEdgeMesh.debugEdgeConstructionValidator = null;
        try {
            this.mergeCoplanarFacesUnhooked(candidates, absorbedToSurvivor, options);
        } finally {
            HalfEdgeMesh.debugEdgeConstructionValidator = hook;
        }
        hook?.(this.mesh, 'mergeCoplanarFaces');
    }

    private mergeCoplanarFacesUnhooked(
        candidates?: Set<string>,
        absorbedToSurvivor?: Map<string, string>,
        options?: MergeCoplanarOptions,
    ) {
        let mergedCount = 0;
        const survivors = new Set<string>();
        const processed = new Set<string>();
        const preserveIntentional = options?.preserveIntentionalSubdivisions ?? false;

        const edgesToCheck = candidates
            ? Array.from(candidates).map(id => this.mesh.halfEdges.get(id)).filter((e): e is HalfEdge => !!e)
            : Array.from(this.mesh.halfEdges.values());

        // A soup's merge asks the same large face for its corners and normal
        // once per edge on its boundary; they change only when it merges.
        const corners = options?.memoizeCorners ? new FaceCorners(this.mesh) : undefined;

        // Pass 1 folds a zero-area sliver only across the edge that spans
        // it; an edge refused for that reason alone is tried again in pass
        // 2, where a sliver nothing spanning could take folds as it always
        // did (so no needle survives that used not to).
        const deferred: HalfEdge[] = [];
        const passes: Array<{ edges: HalfEdge[]; spanningOnly: boolean }> = [
            { edges: edgesToCheck, spanningOnly: true },
            { edges: deferred, spanningOnly: false },
        ];
        for (const pass of passes) for (const e of pass.edges) {
            if (!this.mesh.halfEdges.has(e.id)) continue; // killed since it was deferred
            if (pass.spanningOnly) {
                if (processed.has(e.id)) continue;
                if (e.twin) processed.add(e.twin.id);
            }

            // Must have two distinct faces
            const faceA = e.face;
            const faceB = e.twin?.face;

            if (!faceA || !faceB || faceA === faceB) continue;

            // ADR-110 Q3 — an edge that carries another face (a fin, a wall
            // standing on the line between two floor faces) holds it: the
            // two faces either side are not merged while it is there.
            if (edgeStoresRadialRing(e)) continue;

            // Check Coplanarity
            const verdict = this.areFacesCoplanar(faceA, faceB, e, options?.sourcePlanes, corners, pass.spanningOnly, options?.facets);
            if (engineTallyOn()) tallyPlaneTests(this.mesh, faceA, faceB, verdict === true, !!options?.facets);
            if (verdict === 'not-spanning') {
                deferred.push(e);
                continue;
            }
            if (verdict && options?.keepFoldsApart && joinFoldsBack(this.mesh, faceA, faceB)) continue;
            if (verdict) {
                // When called from user-transform paths
                // (a committed Move, etc.), preserve INTENTIONAL coplanar
                // subdivisions. A drawn pentagram has 5 lines that
                // cross at degree-4 intersection vertices, producing
                // 6 coplanar faces the user explicitly authored.
                // Killing a pentagon-wing boundary edge leaves the
                // endpoints at degree ≥ 3 — still genuine line
                // intersections, NOT redundant subdivision. Skip
                // such kills when the caller opts in.
                //
                // Boolean-composition callers (polyhedral composer,
                // MeshGLConverter) leave the flag OFF — those paths
                // need aggressive merging because the composition
                // produces redundant sub-faces with arbitrary
                // endpoint degrees that should always merge.
                if (preserveIntentional) {
                    const vDest = e.vertex;
                    const vOrig = e.twin?.vertex;
                    if (vDest && vOrig) {
                        const degDest = this.computeVertexDegree(vDest);
                        const degOrig = this.computeVertexDegree(vOrig);
                        if (degDest >= 4 && degOrig >= 4) {
                            mergeDebug(
                                `MergeController: skipping kill of edge ${e.id} — both endpoints have degree ≥ 4 (intentional subdivision; user-transform caller)`,
                            );
                            continue;
                        }
                    }
                }

                mergeDebug(`MergeController: Merging coplanar edge ${e.id}`);
                // `killEdge(h)` keeps `h.face` and deletes `h.twin.face`.
                // When one side is a zero-area sliver we must delete the
                // SLIVER, never the real neighbor — so kill from the
                // half-edge whose face is the survivor. (For two real
                // coplanar faces either direction is fine; keep faceA.)
                const rank = options?.survivorRank;
                const killHE = this.isStraightSliver(faceA, options?.sourcePlanes) ? e.twin!
                    : this.isStraightSliver(faceB, options?.sourcePlanes) || !rank ? e
                    : rank(faceB) < rank(faceA) ? e.twin! : e;
                const pair = [killHE.face!, killHE.twin!.face!];
                const survivor = options?.killEdge ? options.killEdge(killHE) : this.mesh.killEdge(killHE) ? pair[0] : null;
                const absorbed = pair[0] === survivor ? pair[1] : pair[0];
                if (survivor) {
                    corners?.forget(survivor, absorbed);
                    mergedCount++;
                    survivors.add(survivor.id);
                    if (absorbedToSurvivor) {
                        absorbedToSurvivor.set(absorbed.id, survivor.id);
                    }
                }
            }
        }

        if (mergedCount > 0) {
            mergeDebug(`MergeController: Merged ${mergedCount} coplanar faces.`);
            // ADR-109 phase 4 — a merged face left with an edge that has it on
            // both sides (a chain of edges two faces shared, a bridge the
            // triangles went round) is re-derived from its region: an edge
            // that bounds nothing becomes a wire, detached.
            for (const id of survivors) {
                const f = this.mesh.faces.get(id);
                if (!f || !faceHasDoubleSidedEdge(this.mesh, f)) continue;
                // A face the caller judged flat on its own plane, within the caller's tolerance
                // (`sourcePlanes`), is flat to the rebuild as well: an edge it now has on both
                // sides is a wire, though its corners lie apart by more than the planarity band
                // (ADR-309 D5: the merge decided they are one plane; https://github.com/commonplace-technologies/kernel/issues/679).
                const flatByCaller = options?.sourcePlanes?.byFace.has(id) ?? false;
                rebuildFaceRegion(this.mesh, f, flatByCaller ? { wires: doubleSidedHalves(this.mesh, f) } : {});
            }
        }
    }

    private areFacesCoplanar(
        f1: Face,
        f2: Face,
        shared?: HalfEdge,
        sourcePlanes?: SourcePlanes,
        corners?: FaceCorners,
        spanningOnly = true,
        facets = false,
    ): boolean | 'not-spanning' {
        // ADR-002 / ADR-009: rail-bearing faces (ruled or developable-
        // bezier) have a varying surface normal — no single chord-plane
        // normal meaningfully participates in a coplanarity test, and
        // merging one would corrupt rail membership / surface
        // descriptors. (Formerly enforced inside `getFaceNormal`;
        // hoisted here so the vertex lists can be computed once and
        // shared with the sag gate below.)
        if (hasRails(f1.surface) || hasRails(f2.surface)) return false;
        // A face on any other curved surface (a trimmed band, a patch) is
        // curved between its corners: corners on one plane say nothing of
        // the face. A hole wall cut level with a floor (DeepCAD 0060's
        // pushed top face: the groove left under it has all four corners
        // on the floor's plane) was merged into the floor and the floor
        // took the band's surface.
        if (!flatBetweenCorners(f1) || !flatBetweenCorners(f2)) return false;

        const verts1 = corners ? corners.of(f1) : this.mesh.getFaceVertices(f1);
        const verts2 = corners ? corners.of(f2) : this.mesh.getFaceVertices(f2);
        if (verts1.length < 3 || verts2.length < 3) return false;

        // Lineage first. Two faces cut from one plane are coplanar,
        // whatever their corners say: a thin fragment's recomputed normal
        // is rounding noise, and fails the filter below against the very
        // face it belongs to. Two faces cut from DIFFERENT planes are
        // judged by their corners, as they are without source planes.
        const p1 = sourcePlanes?.byFace.get(f1.id);
        const p2 = sourcePlanes?.byFace.get(f2.id);
        if (sourcePlanes && p1 && p2) {
            const apart = !!sourcePlanes.apart && p1.source !== undefined && p2.source !== undefined && p1.source !== p2.source;
            // A needle (straight sides, corners on one line) encloses nothing
            // to keep apart: whatever face it was cut from, it folds across
            // the edge that spans it, below (Thingi10K 108322: a needle on a
            // corner of a self-crossing solid, cut from a third face, was
            // left as a face with no area; validator rule 34).
            const needle = apart && (this.isStraightSliver(f1, sourcePlanes) || this.isStraightSliver(f2, sourcePlanes));
            if (apart && !needle && p1.kept && p2.kept) return false;
            if (!needle && this.onSameSourcePlane(p1, p2, verts1, verts2, sourcePlanes.tolerance)) return true;
            if (apart && !needle) return false;
        }

        const n1 = corners ? corners.normalOf(f1, verts1) : this.mesh.computePathNormal(verts1);
        const n2 = corners ? corners.normalOf(f2, verts2) : this.mesh.computePathNormal(verts2);

        // Common case: both faces have a well-defined (unit) corner-plane
        // normal — compare directly. `computePathNormal` returns the
        // un-normalized ZERO vector when a face's straight-line corners
        // are collinear, so a vanishing length flags that face for the
        // sliver disambiguation below.
        const z1 = n1.lengthSq() < ZERO_NORMAL_LENGTH_SQ;
        const z2 = n2.lengthSq() < ZERO_NORMAL_LENGTH_SQ;
        if (!z1 && !z2) {
            // Two faces cut from DIFFERENT known planes keep their own
            // planes. The sag budget below judges a fold between facets
            // whose planes nobody recorded; a fold between two recorded
            // planes is a real edge, and fusing it moves geometry by up to
            // the budget (DeepCAD 0057: a rectangle's wall and a triangle's
            // wall 0.28° apart fused, the corner between them went, and
            // the union grew a 9.7e-6 sliver, +0.23% volume).
            if (p1 && p2) return false;
            if (!facets) {
                const box = this.mesh.vertexBounds();
                const tol = boxCoincidenceTolerance(box.min, box.max);
                // ADR-126 D4: across a tolerant edge the two faces are one
                // plane when one plane lies within the edge's tolerance of
                // both.
                const one = shared?.tol && shared.tol > tol
                    ? n1.dot(n2) > TOLERANCES.coplanarNormalDot && this.mergeSagWithinBudget(verts1, verts2, n1, n2, 0, shared.tol)
                    : facesShareClusterPlane(this.mesh, f1, f2, tol);
                return one && !(shared && foldsOver(shared, n1, n2));
            }
            // Orientation filter (cheap, coarse — see the
            // `coplanarNormalDot` doc: the load-bearing coplanarity
            // verdict is a distance test, which follows).
            if (n1.dot(n2) <= TOLERANCES.coplanarNormalDot) return false;
            // The distance verdict: refuse
            // any fusion whose merged face would deviate from a single
            // plane by more than the tessellation deviation contract.
            return this.mergeSagWithinBudget(verts1, verts2, n1, n2, shared?.tol)
                && !(shared && foldsOver(shared, n1, n2));
        }

        // At least one face has a vanishing corner-normal. That is EITHER
        // a genuine zero-area sliver — a "needle" with all-straight,
        // collinear edges (fold it into its real neighbor) — OR a planar
        // face whose few straight corners happen to be collinear but which
        // bows out along a CURVED edge (e.g. a half-disk cap: real area,
        // must NOT be merged away). `isStraightSliver` disambiguates.
        //
        // Folding slivers in matters for ADR-036 Boolean results: the
        // T-junction reconciliation fan-triangulates reconciled polygons,
        // and a way-point collinear with the fan apex yields a zero-area
        // needle face. Without this it survives into the output. The
        // kill-direction guard in `mergeCoplanarFaces` always deletes the
        // sliver, never the real face it folds into.
        // (No sag gate on the sliver-fold path below: a genuine
        // straight sliver's vertices are collinear along the shared
        // edge's line, which lies IN the survivor's plane — the fold
        // introduces exactly zero off-plane deviation.)
        const d1 = z1 && this.isStraightSliver(f1, sourcePlanes);
        const d2 = z2 && this.isStraightSliver(f2, sourcePlanes);
        // Two adjacent slivers: neither side has a real plane to fold into.
        // Defer — once either folds into a real neighbor across one of its
        // other edges it stops being one side of this pair. Avoids picking
        // a meaningless survivor.
        if (d1 && d2) return false;
        if (d1 || d2) {
            // A sliver folds only across an edge that SPANS it. A needle
            // lies on one line, which is in the plane of every face it
            // touches — so "coplanar" says nothing about which neighbor
            // it belongs to. Folded across a shorter edge, the survivor's
            // loop runs out to the needle's far vertex and back: a
            // zero-area spur, reaching across whatever face really owns
            // that stretch (a wall facet picking up a spur across the
            // annulus beside it). Across the spanning edge the needle's
            // other vertices land ON the survivor's edge as collinear
            // way-points, which is what the fold is for.
            return !shared || !spanningOnly || this.sliverSpannedBy(d1 ? f1 : f2, shared) ? true : 'not-spanning';
        }

        // One or both faces have a vanishing corner-normal but a curved
        // boundary edge (a cap) — not a sliver, and not coplanar-comparable
        // by a chord-plane normal. Leave it unmerged (prior behavior: a
        // zero normal failed the `> 0.999` dot test).
        return false;
    }

    /**
     * Were two faces cut from one plane? Their source planes face the
     * same way, and every vertex of both faces lies within `tolerance`
     * of both planes. The vertices of the larger face are what tell a
     * needle on the line two planes share from a face of either.
     */
    private onSameSourcePlane(
        p1: SourcePlane,
        p2: SourcePlane,
        verts1: Vertex[],
        verts2: Vertex[],
        tolerance: number,
    ): boolean {
        if (p1.normal.dot(p2.normal) <= TOLERANCES.coplanarNormalDot) return false;
        for (const verts of [verts1, verts2]) {
            for (const v of verts) {
                if (Math.abs(p1.normal.dot(v.position) - p1.offset) > tolerance) return false;
                if (Math.abs(p2.normal.dot(v.position) - p2.offset) > tolerance) return false;
            }
        }
        return true;
    }

    /**
     * True iff `face` is a genuine zero-area sliver: every boundary edge
     * is straight AND its corner vertices are collinear (vanishing Newell
     * normal). These appear as needle faces in ADR-036 Boolean results —
     * a fan-triangulation way-point collinear with the fan apex.
     *
     * A curved boundary edge (arc / bezier) gives the face real area even
     * when its straight-line corners are few or collinear — a half-disk
     * cap has only two corner vertices but a curved arc edge — so any
     * non-`line` edge disqualifies the face. Rail-bearing faces are
     * likewise never slivers.
     *
     * The Newell test is an AREA floor: a thin triangle a millimeter long
     * passes it with a corner a tenth of a millimeter off the line, and
     * folded into a face across its long edge that corner is a spike in
     * the face, back along its own boundary, which then does not
     * triangulate. A Boolean's soup holds the corners to its own slack as
     * well (`sources.isStraight`; ADR-028 R4, a slab across a revolved
     * patch beside a flat cap).
     */
    private isStraightSliver(face: Face, sources?: SourcePlanes): boolean {
        if (hasRails(face.surface)) return false;
        for (const he of this.mesh.getFaceHalfEdges(face)) {
            if (he.curve.type !== 'line') return false;
        }
        const vertices = this.mesh.getFaceVertices(face);
        if (vertices.length < 3) return true; // straight-edge bigon ⇒ no area
        // `computePathNormal` returns the raw (un-normalized) zero vector
        // for collinear geometry and a unit vector otherwise.
        return this.mesh.computePathNormal(vertices).lengthSq() < ZERO_NORMAL_LENGTH_SQ
            && (!sources?.isStraight || sources.isStraight(vertices.map((v) => v.position)));
    }

    /**
     * Does the edge of `shared` span the zero-area `sliver` — is every
     * vertex of the sliver between the edge's two ends along its line?
     * `true` too when NO edge of the sliver spans it (a needle whose long
     * side is already split into several edges): it then folds as before,
     * rather than survive as a face.
     */
    private sliverSpannedBy(sliver: Face, shared: HalfEdge): boolean {
        const verts = this.mesh.getFaceVertices(sliver).map((v) => v.position);
        const spans = (a: Vector3, b: Vector3): boolean => {
            const ab = new Vector3().subVectors(b, a);
            const len2 = ab.lengthSq();
            if (len2 === 0) return false;
            // Dimensionless parameter along the edge; the slack admits a
            // vertex at an end.
            const slack = TOLERANCES.railSurfaceParam;
            for (const p of verts) {
                const t = new Vector3().subVectors(p, a).dot(ab) / len2;
                if (t < -slack || t > 1 + slack) return false;
            }
            return true;
        };
        const ends = (h: HalfEdge): [Vector3, Vector3] | null =>
            (h.twin ? [h.twin.vertex.position, h.vertex.position] : null);
        const mine = ends(shared);
        if (mine && spans(mine[0], mine[1])) return true;
        for (const h of this.mesh.getFaceHalfEdges(sliver)) {
            const e = ends(h);
            if (e && spans(e[0], e[1])) return false; // another edge does: fold there
        }
        return true;
    }

    /**
     * Count outgoing half-edges at a vertex by walking the rotation
     * via `h.twin.next`. Bounded by total half-edge count as a
     * defense-in-depth against transient corruption.
     * Used by `mergeCoplanarFaces`'s subdivision-discriminator.
     */
    private computeVertexDegree(v: Vertex): number {
        if (!v.halfEdge) return 0;
        // ADR-110 phase 2: every fan at `v`. A ring that does not close
        // reads as more edges than the mesh has (the walk's old answer on
        // a rotation that never returns), which keeps the vertex.
        const maxSteps = this.mesh.loopWalkBound();
        try {
            let degree = 0;
            for (const fan of collectVertexFans(v, maxSteps, 'computeVertexDegree')) degree += fan.length;
            return degree;
        } catch (e) {
            if (isRingCorruption(e)) return maxSteps + 1;
            throw e;
        }
    }

    /**
     * The distance half of the coplanarity
     * verdict. Estimates the off-plane deviation ("sag") the fused
     * face would carry: signed distances of BOTH faces' vertices along
     * the pair's mean normal, with the centered spread
     * `(max − min) / 2` as the deviation from the best parallel plane
     * (anchor-free, translation-invariant). Genuinely coplanar facets
     * measure fp/quantization noise (≪ budget) and merge as before;
     * a fold between two contract-tight curved-band facets measures
     * ≈ 2× the deviation contract at EVERY radius (the tessellation
     * runs at the budget by construction), so band fusion is refused
     * at every scale — not just the R ≈ 20 sliver where the dot gate
     * happens to cross today.
     *
     * O(|verts1| + |verts2|) per candidate that already passed the dot
     * gate, reusing the caller's vertex lists and normals — no extra
     * loop walks (perf-CI count discipline).
     */
    private mergeSagWithinBudget(
        verts1: Vertex[],
        verts2: Vertex[],
        n1: Vector3,
        n2: Vector3,
        tol = 0,
        budget?: number,
    ): boolean {
        // Mean direction of the two (near-parallel, dot > 0.999 —
        // guaranteed by the caller) unit normals; cannot vanish.
        let nx = n1.x + n2.x;
        let ny = n1.y + n2.y;
        let nz = n1.z + n2.z;
        const len = Math.sqrt(nx * nx + ny * ny + nz * nz);
        nx /= len; ny /= len; nz /= len;

        // The pair's extent across the fold: along `n1 − n2`, in the plane.
        // Two facets of a band chorded at its own deviation `d = REL·R`
        // span about `0.18·R` across and fold by about `2·d`, so their
        // budget (`REL` of their span) refuses them at every radius.
        let ux = n1.x - n2.x, uy = n1.y - n2.y, uz = n1.z - n2.z;
        const along = ux * nx + uy * ny + uz * nz;
        ux -= along * nx; uy -= along * ny; uz -= along * nz;
        if (ux * ux + uy * uy + uz * uz === 0) {
            // Equal normals: no fold direction; any in-plane direction.
            const ax = Math.abs(nx) < 0.5 ? 1 : 0, ay = 1 - ax;
            ux = ay * nz; uy = -ax * nz; uz = ax * ny - ay * nx;
        }
        const ul = Math.sqrt(ux * ux + uy * uy + uz * uz);
        ux /= ul; uy /= ul; uz /= ul;

        let min = Infinity, max = -Infinity, lo = Infinity, hi = -Infinity;
        for (const vs of [verts1, verts2]) {
            for (const { position: p } of vs) {
                const d = p.x * nx + p.y * ny + p.z * nz;
                const e = p.x * ux + p.y * uy + p.z * uz;
                min = Math.min(min, d); max = Math.max(max, d);
                lo = Math.min(lo, e); hi = Math.max(hi, e);
            }
        }
        // ADR-126 D4: across a tolerant edge the two faces are one plane
        // within its tolerance, which a small pair's budget may be under.
        return (max - min) * 0.5 <= (budget ?? Math.max(renderDeviationFor(hi - lo), tol));
    }
}

/**
 * Can a corner-plane test judge `f`: is it flat wherever its corners are?
 * A planar face and a `ruled-chain` (straight edges only) are; a face on a
 * band or patch surface is not, whatever its corners.
 */
function flatBetweenCorners(f: Face): boolean {
    const kind = f.surface?.kind;
    return kind === undefined || kind === 'planar' || kind === 'ruled-chain';
}

/** The halves of `face`'s loops whose twin is on `face` too. */
function doubleSidedHalves(mesh: HalfEdgeMesh, face: Face): Set<HalfEdge> {
    const out = new Set<HalfEdge>();
    const bound = mesh.loopWalkBound();
    for (const root of [face.outerLoop, ...face.innerLoops]) {
        let h: HalfEdge | null = root;
        for (let k = 0; h && k <= bound; k++) {
            if (h.twin?.face === face) out.add(h);
            h = h.next;
            if (h === root) break;
        }
    }
    return out;
}

/**
 * Plan 080 P0: the merge's verdict on two flat faces beside the cluster
 * plane test's, tallied as `plane:<merge>-<cluster>`, or
 * `plane-facets:<merge>-<cluster>` for a merge of facets (`EngineTally.ts`).
 * Faces the cluster test cannot judge (a curved surface, fewer than
 * three corners) are left out.
 */
function tallyPlaneTests(mesh: HalfEdgeMesh, a: Face, b: Face, merged: boolean, facets: boolean): void {
    if (!flatBetweenCorners(a) || !flatBetweenCorners(b)) return;
    if (mesh.getFaceVertices(a).length < 3 || mesh.getFaceVertices(b).length < 3) return;
    const box = mesh.vertexBounds();
    const tol = boxCoincidenceTolerance(box.min, box.max);
    const cluster = tol > 0 && facesShareClusterPlane(mesh, a, b, tol);
    tallyEngine(`plane${facets ? '-facets' : ''}:${merged ? 'yes' : 'no'}-${cluster ? 'yes' : 'no'}`);
}
