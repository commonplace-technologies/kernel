/**
 * The cluster route of a draw (ADR-080 Phase 2): a segment or curve drawn
 * on a coplanar face cluster of a solid.
 *
 * `tryClusterDraw` and `tryClusterDrawCurve` adopt the cluster, refuse a
 * stray edge the draw would meet, run the sync and check it with
 * `validateClusterSync`, which the cluster erase uses too.
 *
 * Split out of `ArrangementFaceSync.ts` (plan 080 A4); the sync contract
 * is described there.
 * @internal
 */
import { drawnInOpening } from './DrawnInOpening';
import { CHECK_LOCAL_READS, boxAround, halfEdgesNearBox } from '../half-edge/LocalReach';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { activeWeldTolerance } from '../half-edge/Cutter';
import type { HalfEdge, Vertex } from '../half-edge/HalfEdgeMesh';
import { cellContains, interiorPoint, type ArrangementStructure, type CellDiff, type DartRec, type FragmentRec } from './Arrangement2D';
import type { Pt } from './predicates';
import type { ArcCurve, BezierCurve, EdgeCurve } from '../half-edge/EdgeCurve';
import { intersectGeoms, projectToCurve, type Curve2D } from './Curve2D';
import { halfEdgesOfEdge } from '../half-edge/RadialRingCore';
import { collectVertexRing, isDetachedWire } from '../half-edge/VertexRing';
import { facesAroundBoth } from '../half-edge/CoincidentVertices';
import { segmentLiesInFlatFace } from '../half-edge/HoleBridge';
import { facesAroundVertexRegion, flatFaceNormal } from '../half-edge/FaceRegion';
import { collectCluster, findSeedFace, planeDistance, projectToPlane, type FaceCluster, type PlaneFrame } from './PlanarClusters';
import { refuse } from './ArrangementRejection';
import { dartKey } from './DartCycle';
import {
    curvedStructureOk,
    deriveConstraintSplit,
    planeTolerance,
    ptNear2,
    ptSegDistSq2D,
    runSync,
    segSegDistSq2D,
    type Adoption,
    type ConstraintSplit,
    type SyncPlan,
} from './ArrangementSync';
import { adoptFaceCluster } from './ClusterAdoption';
import { curveChainHalfEdges, drawnCurve2D } from './SketchPlaneDraw';
import * as libm from '../math/fdlibm';

/** @internal */
export function tryClusterDrawCurve(
    mesh: HalfEdgeMesh,
    v1: Vertex,
    v2: Vertex,
    curve: EdgeCurve,
): HalfEdge[] | null {
    const planeTol = planeTolerance(mesh, [v1.position, v2.position]);
    if (planeTol <= 0) return null;
    // Seed: a cluster face whose plane carries the curve and contains a sample of it.
    const seedCurve = curve.type === 'arc' ? curve : null;
    const samples3: Vector3[] = [];
    if (seedCurve) {
        for (const t of [0.5, 0.25, 0.75, 0.125, 0.875]) samples3.push(pointOnArcAt(seedCurve, t));
    } else if (curve.type === 'bezier-cubic') {
        for (const t of [0.5, 0.25, 0.75, 0.125, 0.875]) samples3.push(bezierAt(curve, t));
    } else {
        return null;
    }
    const seed = findSeedFace(mesh, v1.position, v2.position, planeTol, samples3);
    if (!seed) return null;
    const cluster = collectCluster(mesh, seed, planeTol);
    if (!cluster) return null;
    const c2 = drawnCurve2D(curve, v1, v2, cluster.frame, planeTol);
    if (!c2) return null;
    const ctx = adoptFaceCluster(mesh, cluster);
    if (!ctx) return null;
    {
        const tol = Math.max(ctx.planeTol, ctx.arr.weldTolerance());
        const ends: [Pt, Pt] = [projectToPlane(cluster.frame, v1.position), projectToPlane(cluster.frame, v2.position)];
        if (clusterStrayInterference(mesh, ctx, { ...curveProbe(c2, ends, tol), box: curveBox(curve, v1.position, v2.position) })) return null;
    }
    let segId = -1;
    const result = runSync(
        mesh,
        ctx,
        'arrangementFaceSync/cluster-draw-curve',
        (arr) => {
            segId = arr.insertCurve(c2, [
                projectToPlane(cluster.frame, v1.position),
                projectToPlane(cluster.frame, v2.position),
            ]);
        },
        (after, d) => (curvedStructureOk(ctx.arr, after) ? validateClusterSync(ctx, after, d) : null),
    );
    if (!result) return null;
    return curveChainHalfEdges(ctx, segId);
}

function pointOnArcAt(arc: ArcCurve, t: number): Vector3 {
    const th = arc.startAngle + t * arc.sweepAngle;
    const b = new Vector3().crossVectors(arc.normal, arc.refAxis);
    return arc.center.clone()
        .addScaledVector(arc.refAxis, arc.radius * libm.cos(th))
        .addScaledVector(b, arc.radius * libm.sin(th));
}

function bezierAt(c: BezierCurve, t: number): Vector3 {
    const s = 1 - t;
    const [p0, p1, p2, p3] = c.controls;
    return new Vector3()
        .addScaledVector(p0, s * s * s)
        .addScaledVector(p1, 3 * s * s * t)
        .addScaledVector(p2, 3 * s * t * t)
        .addScaledVector(p3, t * t * t);
}

/** The {@link StrayProbe} of a drawn curve: nearness on the curve itself (K1 for a crossing). */
/** A world box holding an arc (its circle's box) or a cubic Bézier (its hull) and its ends. */
function curveBox(curve: EdgeCurve, a: Vector3, b: Vector3): { min: Vector3; max: Vector3 } | undefined {
    if (curve.type === 'arc') return boxAround([curve.center.clone().subScalar(curve.radius), curve.center.clone().addScalar(curve.radius), a, b], 0);
    if (curve.type === 'bezier-cubic') return boxAround([...curve.controls, a, b], 0);
    return undefined;
}

function curveProbe(c2: Curve2D, ends: readonly [Pt, Pt], tol: number): StrayProbe {
    const g = { a: ends[0], b: ends[1], curve: c2 };
    return {
        near: (p) => projectToCurve(c2, p).dist <= tol,
        segNear: (p, q) => {
            if (projectToCurve(c2, p).dist <= tol || projectToCurve(c2, q).dist <= tol) return true;
            const hits = intersectGeoms({ a: p, b: q, curve: null }, g, tol);
            return hits === null || hits.length > 0;
        },
    };
}

// ---------------------------------------------------------------------------
// ADR-080 Phase 2 (first slice) — coplanar face clusters on solids
// ---------------------------------------------------------------------------
//
// The Phase 1 sync generalized from "the z=0 sketch plane" to "a
// coplanar face cluster on a shell". The cluster's boundary edges
// (shared with non-coplanar side faces, or with wire/open geometry)
// enter the arrangement as FIXED CONSTRAINT segments: they are never
// split, erased, or re-threaded, and their foreign (non-cluster)
// halves are never touched — the solid's 3D structure is invariant
// under the sync by construction. Only mutations whose effect is
// confined to the cluster's interior route here; everything else
// falls back to the legacy path via the validate step (which runs
// BEFORE the mesh is touched — the stateless arrangement makes
// aborting free).
//
// In-scope gestures (everything else → legacy, flag notwithstanding):
//  - draw between two points strictly inside one cluster (endpoints
//    may be cluster vertices, including boundary corners; the classic
//    split-a-solid-face gesture, with boundary endpoints pre-split by
//    the tool via `splitEdge`);
//  - erase of interior cluster edges — including a mid-boundary-footed
//    chord whose removal heals a boundary T-split point (THIRD slice):
//    the arrangement is told to protect constraint endpoints from its
//    own collinear heal, so the boundary children stay live and the
//    merge is mirrored on the 3D mesh by reconcile's legacy KVE
//    (`mergeCollinearEdges`) — the mirror-in-time of a boundary T-split;
//  - draws that T-SPLIT a cluster-boundary (constraint) edge mid-span
//    (THIRD slice): the split constraint's lineage (parent → collinear
//    children) is reconstructed in the SyncPlan and validated
//    pre-mutation, and the paired 3D `splitEdge` runs in reconcile's
//    constraint-surgery section (splitting the foreign side-wall twin in
//    lockstep) — so the rectangle tool / imported / programmatic gesture
//    that arrives without a pre-split routes instead of aborting;
//  - second slice (void-carrying clusters): clusters whose region has
//    genuine voids (annulus over a through-hole tunnel) adopt; the
//    hole's disk is a VOID cell, and void-ness is DIFF-PROPAGATED —
//    a cell created inside a former void is itself void, so no face
//    is ever fabricated over a hole (the tunnel-capping
//    danger). Draws fully inside a
//    void become plain wires; a draw attached to the hole rim (needs
//    a 3D fan re-splice) aborts to legacy.
//
// Deferred out of the slices to date (TODO): arc
// boundary edges; opposite-orientation coplanar shells; persistent
// per-plane arrangements + grid index (perf); rim-ATTACHED void-wire
// re-splice (a chord footed on a hole rim, which needs a 3D fan
// re-splice at the rim vertex — still aborts to legacy); SAME-EDGE
// multi-T-split in ONE gesture (a single insert that plants two feet on
// one boundary constraint — e.g. a segment collinear-overlapping a
// boundary edge — splits it into ≥3 children; `deriveConstraintSplit`
// requires exactly two, so the whole sync aborts to legacy; on a
// HOLED face that legacy path is the corruption. Two T-splits on
// DIFFERENT boundary edges in one gesture ARE handled; two SEPARATE
// draws that each split the same edge once are also handled — only the
// single-insert same-edge double-split defers.

/**
 * Do `v1` and `v2` lie in one face of the cluster, reading a vertex that
 * ends a loose line in a face as lying in that face (ADR-109)? A frame
 * inset draws its spokes one by one: the second spoke runs from a corner
 * to the end of the first, which lies in the face and is on no face's loop
 * (fuzz hunt bucket 7d1ad5a6a1, second cause).
 */
function inOneClusterFace(mesh: HalfEdgeMesh, v1: Vertex, v2: Vertex, faceIds: ReadonlySet<string>): boolean {
    const site = 'tryClusterDraw';
    const around1 = new Set(facesAroundVertexRegion(mesh, v1, site).filter((f) => faceIds.has(f.id)));
    return around1.size > 0 && facesAroundVertexRegion(mesh, v2, site).some((f) => around1.has(f));
}

/** @internal */
export function tryClusterDraw(mesh: HalfEdgeMesh, v1: Vertex, v2: Vertex): HalfEdge[] | null {
    if (v1 === v2) return null;
    const planeTol = planeTolerance(mesh, [v1.position, v2.position]);
    if (planeTol <= 0) return null;
    const seed = findSeedFace(mesh, v1.position, v2.position, planeTol, undefined, [v1, v2]);
    if (!seed) return null;
    const cluster = collectCluster(mesh, seed, planeTol);
    if (!cluster) return null;
    return drawInCluster(mesh, cluster, planeTol, v1, v2);
}

/**
 * A line inside one flat face, divided by the arrangement of that face
 * alone, its outline and holes held fixed. The last route: the plane's
 * faces around it could not be read as one cluster (a third sheet stands
 * on an edge between two of them), which this line does not touch.
 * @internal
 */
export function tryFaceDraw(mesh: HalfEdgeMesh, v1: Vertex, v2: Vertex): HalfEdge[] | null {
    const planeTol = planeTolerance(mesh, [v1.position, v2.position]);
    if (v1 === v2 || planeTol <= 0) return null;
    for (const face of mesh.facesContainingBoth(v1, v2)) {
        if (flatFaceNormal(mesh, face) === null || !segmentLiesInFlatFace(mesh, face, v1, v2)) continue;
        const cluster = collectCluster(mesh, face, planeTol, true);
        const drawn = cluster && drawInCluster(mesh, cluster, planeTol, v1, v2);
        if (drawn) return drawn;
    }
    return null;
}

/** The line drawn in one plane's cluster of faces, or `null` where the cluster declines it. */
function drawInCluster(mesh: HalfEdgeMesh, cluster: FaceCluster, planeTol: number, v1: Vertex, v2: Vertex): HalfEdge[] | null {
    if (Math.abs(planeDistance(cluster.frame, v1.position)) > planeTol) return null;
    if (Math.abs(planeDistance(cluster.frame, v2.position)) > planeTol) return null;

    const ctx = adoptFaceCluster(mesh, cluster);
    if (!ctx) return null;
    {
        const tol = Math.max(ctx.planeTol, ctx.arr.weldTolerance());
        const pa = projectToPlane(cluster.frame, v1.position);
        const pb = projectToPlane(cluster.frame, v2.position);
        const onOneFace = [...facesAroundBoth(mesh, v1, v2)].some((f) => cluster.faceIds.has(f.id)) || inOneClusterFace(mesh, v1, v2, cluster.faceIds);
        if (clusterStrayInterference(mesh, ctx, { ...segmentProbe(pa, pb, tol), ends: [v1, v2], onOneFace, box: boxAround([v1.position, v2.position], 0) })) return null;
    }

    const a = projectToPlane(cluster.frame, v1.position);
    const b = projectToPlane(cluster.frame, v2.position);
    // A vertex or edge the kernel's cutter would weld to, and the
    // arrangement would not (a line along a mouth's rim the compositor
    // left in float32): the kernel splits there (D3).
    if (ctx.arr.hasUnweldedNearCoincidence(a, b, activeWeldTolerance())) return null;
    let segId = -1;
    const result = runSync(
        mesh,
        ctx,
        'arrangementFaceSync/cluster-draw',
        (arr) => {
            segId = arr.insertSegment(a, b);
        },
        (after, d) => validateClusterSync(ctx, after, d),
    );
    if (!result) return null;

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
 * Diff-propagated void inheritance (ADR-080 Phase 2, second slice —
 * THE load-bearing rule): an after-cell
 * is void iff it SURVIVED from a void before-cell, or it was CREATED
 * with its representative point inside a former void cell. A cell
 * created inside a former FACE cell mints a face; a cell created
 * inside a former void stays void — no face is ever fabricated over a
 * through-hole, so a chord drawn across a hole can never cap a genus-1
 * tunnel; a shape drawn inside an opening in a sheet, clear of its edge,
 * gets a face ({@link drawnInOpening}). Face and void regions cannot merge across one mutation (the
 * separating hole rim is constraint-protected, rule 1 of
 * `validateClusterSync`), so the containment lookup is unambiguous.
 *
 * Returns `null` — abort to legacy — when a created cell's containing
 * before-cell cannot be determined (a draw escaping the original
 * cluster region).
 */
function computeAfterVoids(
    ctx: Adoption,
    after: ArrangementStructure,
    diff: CellDiff,
): Set<string> | null {
    const voids = new Set<string>();
    for (const s of diff.survived) {
        if (ctx.voidCellIds.has(s.before.id)) voids.add(s.after.id);
    }
    for (const c of diff.created) {
        const rep = interiorPoint(c);
        if (!rep) return refuse('E1');
        const container = ctx.beforeStructure.cells.find((r) => cellContains(r.cell, rep));
        if (!container) return null; // outside the original cluster region
        if (ctx.voidCellIds.has(container.cell.id) && !drawnInOpening(ctx, after, c, container)) voids.add(c.id);
    }
    return voids;
}

/**
 * The Phase 2 pre-reconcile gate, run on the mutated arrangement
 * BEFORE the mesh is touched. Returns the validated {@link SyncPlan}
 * or `null` (→ untouched mesh, legacy path):
 *
 *  1. every constraint fragment survives unsplit/unmerged (its id is
 *     stable across mutations that do not touch it);
 *  2. void classification: after-cell void-ness is diff-propagated
 *     from the before-cells ({@link computeAfterVoids}) — this also
 *     proves every created cell lies inside the original cluster
 *     region;
 *  3. cycle partition: FACE cells thread all their cycles and may
 *     never recruit a foreign dart; VOID cells thread only their
 *     all-interior wire cycles — a void cycle that is entirely
 *     foreign constraint darts (the hole rim, owned by the tunnel
 *     walls) is left untouched, and a MIXED void cycle (wire attached
 *     to the rim — would need a 3D fan re-splice) aborts;
 *  4. fragment accounting against the threaded set: every constraint
 *     contributes precisely its cluster-side dart, every interior
 *     fragment (face edge or void wire) has both darts threaded.
 * @internal
 */
export function validateClusterSync(
    ctx: Adoption,
    after: ArrangementStructure,
    diff: CellDiff,
): SyncPlan | null {
    const liveFrags = ctx.arr.allFragments();
    const liveIds = new Set(liveFrags.map((f) => f.id));

    // --- Fragment-lineage map (slice-3 guardrail (a)) ------------------
    // A boundary T-split makes a parent constraint fragment vanish
    // (`insertSegment` split it into collinear children). Rule 1 can no
    // longer read "constraint id survives ⇒ boundary untouched" directly;
    // it reconstructs the lineage (parent → two collinear children) from
    // the captured endpoints and schedules the paired 3D `splitEdge`. Any
    // vanished constraint that is NOT a clean single T-split → legacy.
    const constraintSplits: ConstraintSplit[] = [];
    const childFrags = new Set<number>();
    for (const cf of ctx.constraintFragIds) {
        if (liveIds.has(cf)) continue; // survived unsplit
        const split = deriveConstraintSplit(ctx, cf, liveFrags);
        if (!split) return null; // vanished but not a sanctioned split → legacy
        constraintSplits.push(split);
        childFrags.add(split.childNear);
        childFrags.add(split.childFar);
    }

    const voidAfter = computeAfterVoids(ctx, after, diff);
    if (!voidAfter) return null; // the draw left the cluster region (E2)

    const threadCycles: number[] = [];
    const threaded = new Set<string>();
    for (const rec of after.cells) {
        const isVoid = voidAfter.has(rec.cell.id);
        for (const ci of [rec.outerCycle, ...rec.holeCycles]) {
            const cyc = after.cycles[ci];
            if (isVoid) {
                // Only constraint fragments can carry a foreign half;
                // interior fragments (existing or freshly minted by the
                // mutation — those have no fragToHe entry yet) are
                // cluster-owned wires by construction.
                let constraintDarts = 0;
                let foreignDarts = 0;
                for (const d of cyc) {
                    if (ctx.constraintFragIds.has(d.frag)) {
                        constraintDarts++;
                        if (!isClusterDirection(ctx, d)) foreignDarts++;
                    }
                }
                if (constraintDarts === 0) {
                    // Void-interior wire structure: threadable.
                    threadCycles.push(ci);
                    for (const d of cyc) threaded.add(dartKey(d));
                } else if (
                    constraintDarts !== cyc.length ||
                    foreignDarts !== cyc.length
                ) {
                    return null; // mixed void boundary — unthreadable in 2D
                }
                // else: pure hole-rim contour (all foreign constraint
                // darts) — belongs to the tunnel walls, left untouched.
            } else {
                threadCycles.push(ci);
                for (const d of cyc) {
                    threaded.add(dartKey(d));
                    if (ctx.constraintFragIds.has(d.frag) && !isClusterDirection(ctx, d)) {
                        return refuse('E6'); // a face cell recruited a foreign dart
                    }
                }
            }
        }
    }
    for (const f of liveFrags) {
        const fwd = `${f.id}:1`;
        const rev = `${f.id}:0`;
        if (ctx.constraintFragIds.has(f.id)) {
            const pair = ctx.fragToHe.get(f.id);
            if (!pair) return refuse('E7');
            const fwdIsCluster = !ctx.foreignHalfIds.has(pair.id);
            if (!threaded.has(fwdIsCluster ? fwd : rev)) return refuse('E7');
            if (threaded.has(fwdIsCluster ? rev : fwd)) return refuse('E7');
        } else if (childFrags.has(f.id)) {
            // A T-split child is a constraint-in-waiting: its cluster-side
            // dart bounds a face cell (threaded), its foreign side-wall
            // dart bounds no cluster cell (never threaded). The 3D
            // `splitEdge` that mints the mesh halves runs in reconcile, so
            // there is no `fragToHe` entry to name the cluster side yet —
            // the exactly-ONE-threaded-dart invariant is the extension of
            // the constraint accounting to children (slice-3 guardrail (a)).
            const both = (threaded.has(fwd) ? 1 : 0) + (threaded.has(rev) ? 1 : 0);
            if (both !== 1) return refuse('E8');
        } else if (!threaded.has(fwd) || !threaded.has(rev)) {
            return null; // a dart escaped every threadable cycle (outside draw / attached void wire)
        }
    }

    // --- Heal section (the T-split mirrored in time; slice-3) ----------
    // An erase that removed the interior chord footing on a boundary
    // T-split point M leaves M a degree-2 collinear pass-through between
    // two constraint children. The arrangement is told NOT to heal
    // constraint endpoints (`removeFragments`' protected set), so the two
    // children stay live here (rule 1 passes) and M persists for
    // detection; the merge is performed on the MESH by reconcile via the
    // legacy KVE. Guardrail (b): a T-split on a HOLE RIM changes the void
    // cell's boundary-edge multiset, so void survival already fell to
    // containment (`computeAfterVoids`) — the heal accounting here is
    // face/void-agnostic (pure boundary-graph degree + collinearity).
    const healVids = deriveHealVids(ctx, liveFrags);

    return { voidAfter, threadCycles, constraintSplits, healVids };
}

/**
 * Constraint endpoints an erase stranded as degree-2 collinear boundary
 * pass-throughs — the mesh vertices reconcile heals via the legacy KVE.
 * Detected purely from the mutated boundary graph: a constraint vid with
 * exactly two incident LIVE constraint fragments that are collinear
 * across it, but which is NOT an original cluster corner (a corner has an
 * out-of-line neighbor, so its two constraints are never collinear). This
 * is the arrangement-side witness; the mesh degree/collinearity is
 * re-checked by `mergeCollinearEdges` itself (it self-filters), so a
 * false positive here is a harmless no-op there.
 */
function deriveHealVids(
    ctx: Adoption,
    liveFrags: readonly FragmentRec[],
): number[] {
    // `byId` avoids an O(n²) `liveFrags.find` inside the vid loop (review).
    const byId = new Map(liveFrags.map((f) => [f.id, f]));
    const incident = new Map<number, number[]>();
    for (const f of liveFrags) {
        if (!ctx.constraintFragIds.has(f.id)) continue;
        (incident.get(f.a) ?? incident.set(f.a, []).get(f.a)!).push(f.id);
        (incident.get(f.b) ?? incident.set(f.b, []).get(f.b)!).push(f.id);
    }
    const heals: number[] = [];
    for (const vid of ctx.constraintVids) {
        if (ctx.prePassThroughVids.has(vid)) continue; // not stranded by this change
        const inc = incident.get(vid);
        if (!inc || inc.length !== 2) continue;
        const p = ctx.arr.vertexPosition(vid);
        if (!p) continue;
        const [g, h] = inc;
        const gf = byId.get(g)!;
        const hf = byId.get(h)!;
        if (gf.curve || hf.curve) continue; // ADR-108 K6: a curved boundary is never healed here
        const other = (f: { a: number; b: number }) => (f.a === vid ? f.b : f.a);
        const pg = ctx.arr.vertexPosition(other(gf));
        const ph = ctx.arr.vertexPosition(other(hf));
        if (!pg || !ph) continue;
        // A real corner bend is never healed. The corners are projected
        // into the plane's frame, so ones in a line in 3D come out off it
        // by rounding: the test is the vertex's distance from the chord,
        // between its ends, within the plane's tolerance (plan 080 P4).
        if (!onChord(pg, p, ph, Math.max(ctx.arr.weldTolerance(), ctx.planeTol))) continue;
        heals.push(vid);
    }
    return heals;
}

/** Whether `p` lies on the segment from `a` to `b`, strictly between them, within `tol`. */
function onChord(a: Pt, p: Pt, b: Pt, tol: number): boolean {
    const cx = b.x - a.x, cy = b.y - a.y;
    const len2 = cx * cx + cy * cy;
    if (len2 === 0) return false;
    const t = ((p.x - a.x) * cx + (p.y - a.y) * cy) / len2;
    if (t <= 0 || t >= 1) return false;
    const dx = p.x - a.x - t * cx, dy = p.y - a.y - t * cy;
    return dx * dx + dy * dy <= tol * tol;
}

/** Is dart `d`'s mesh half a cluster-side (non-foreign) half? */
function isClusterDirection(ctx: Adoption, d: DartRec): boolean {
    const pair = ctx.fragToHe.get(d.frag);
    if (!pair || !pair.twin) return false;
    const half = d.forward ? pair : pair.twin;
    return !ctx.foreignHalfIds.has(half.id);
}

/**
 * Non-ingested geometry that could interact with the drawn segment —
 * foreign coplanar edges (another shell on the same plane), off-plane
 * edges piercing the plane on the segment, or an off-plane edge's
 * unmapped endpoint landing on the segment. Any hit → legacy path
 * (the legacy cutter knows how to split in 3D; the arrangement cannot
 * see this geometry).
 */
function clusterStrayInterference(mesh: HalfEdgeMesh, ctx: Adoption, probe: StrayProbe): boolean {
    const frame = ctx.frame;
    if (!frame) return true;
    const tol = Math.max(ctx.planeTol, ctx.arr.weldTolerance());
    // Every edge that interferes has a point within `tol` of the drawn
    // geometry, so lies in its box: read that part of the mesh through the
    // index, and the half-open edges (refused wherever they are) from the
    // set the mesh keeps.
    const near = probe.box ? halfEdgesNearBox(mesh, probe.box.min.clone().subScalar(2 * tol), probe.box.max.clone().addScalar(2 * tol)) : null;
    if (!near) return strayAmong(mesh, mesh.halfEdges.values(), ctx, probe, frame, tol);
    let found = strayAmong(mesh, near, ctx, probe, frame, tol);
    if (!found) {
        for (const he of mesh.openHalfEdges()) if (!ctx.heToFrag.has(he.id)) { found = true; break; }
    }
    if (CHECK_LOCAL_READS && strayAmong(mesh, mesh.halfEdges.values(), ctx, probe, frame, tol) !== found) {
        throw new Error(`clusterStrayInterference: the local read answered ${found}, the whole mesh ${!found}`);
    }
    return found;
}

function strayAmong(mesh: HalfEdgeMesh, edges: Iterable<HalfEdge>, ctx: Adoption, probe: StrayProbe, frame: PlaneFrame, tol: number): boolean {
    const seen = new Set<string>();
    // Another shell's edge at a drawn end that has a vertex of the cluster
    // (two boxes stacked corner on corner, a sheet along a solid's edge):
    // the line starts from the cluster's own vertex, and the shells stay
    // apart.
    const ends = (probe.ends ?? []).map((v) => ({ v, at: projectToPlane(frame, v.position), mapped: ctx.vertexToVid.has(v.id) }));
    /** The point `w`, of an edge ending or passing there and not at the cluster's own vertex, is at a drawn end. */
    const besideEnd = (w: Pt, he: HalfEdge) => ends.some((e) => e.mapped && he.vertex !== e.v && he.twin!.vertex !== e.v && ptNear2(w, e.at, tol));
    /** The edge `p q` of the plane meets the line at one drawn end only. */
    const meetsAtEnd = (p: Pt, q: Pt, he: HalfEdge) => {
        const met = ends.filter((e) => ptSegDistSq2D(e.at, p, q) <= tol * tol);
        if (met.length !== 1 || !met[0].mapped) return false;
        // At the cluster's own vertex only a loose line, lying outside it,
        // or a line of a sheet standing there (the panes of a divided
        // opening), whose fan the cluster's edges are not in.
        const out = he.vertex === met[0].v ? he.twin! : he.twin!.vertex === met[0].v ? he : null;
        if (out && !isDetachedWire(he) && collectVertexRing(met[0].v, 4 * ctx.arr.fragmentCount + 4096, 'strayAmong', out).some((x) => ctx.heToFrag.has(x.id))) return false;
        return [p, q].every((x) => !probe.near(x) || ptNear2(x, met[0].at, tol));
    };
    for (const he of edges) {
        if (seen.has(he.id)) continue;
        const halves = halfEdgesOfEdge(he); // ADR-110: each edge once, every use
        for (const x of halves) seen.add(x.id);
        if (halves.some((x) => ctx.heToFrag.has(x.id))) continue; // ingested cluster edge
        if (!he.twin) return true; // half-open edge: corrupt input — never route
        // The boundary of a face off the cluster, where the line's ends share
        // a face of the cluster: the line passes over it (another shell lying
        // against this one) and does not cut it, as `crossingsOnSharedFace`
        // has it. Not the foot of a face joined to the cluster along an edge,
        // or of a sheet standing on the plane, lying along the line from a
        // vertex of the cluster (a face hinged on the plane at the line's
        // end): the line runs on it.
        const mappedEnds = [he.vertex, he.twin.vertex].filter((v) => ctx.vertexToVid.has(v.id)).length;
        if (probe.onOneFace && halves.some((x) => x.face) && mappedEnds < 2
            && !(mappedEnds === 1 && liesAlong(he, probe, frame, tol) && (hingedOnCluster(mesh, ctx, halves) || !liesAgainst(mesh, halves, frame, tol)))) continue;
        const p = he.twin.vertex.position;
        const q = he.vertex.position;
        const dp = planeDistance(frame, p);
        const dq = planeDistance(frame, q);
        const pOn = Math.abs(dp) <= tol;
        const qOn = Math.abs(dq) <= tol;
        if (pOn && qOn) {
            // Foreign coplanar edge near the drawn segment?
            const p2 = projectToPlane(frame, p);
            const q2 = projectToPlane(frame, q);
            if (probe.segNear(p2, q2) && !meetsAtEnd(p2, q2, he)) return true;
        } else if (pOn || qOn) {
            // Off-plane edge touching the plane at one endpoint: fine at
            // mapped cluster vertices (corners carry side edges by
            // definition); anything else on the segment → legacy.
            const vtx = pOn ? he.twin.vertex : he.vertex;
            if (!ctx.vertexToVid.has(vtx.id)) {
                const w = projectToPlane(frame, vtx.position);
                if (probe.near(w) && !besideEnd(w, he)) return true;
            }
        } else if ((dp > tol && dq < -tol) || (dp < -tol && dq > tol)) {
            const t = dp / (dp - dq);
            const w = projectToPlane(
                frame,
                new Vector3(
                    p.x + t * (q.x - p.x),
                    p.y + t * (q.y - p.y),
                    p.z + t * (q.z - p.z),
                ),
            );
            if (probe.near(w) && !besideEnd(w, he)) return true;
        }
    }
    return false;
}

/** Whether a face on one of `halves` shares an edge with the cluster. */
function hingedOnCluster(mesh: HalfEdgeMesh, ctx: Adoption, halves: readonly HalfEdge[]): boolean {
    return halves.some((x) => x.face && mesh.getFaceHalfEdges(x.face).some((h) => ctx.heToFrag.has(h.id) || (!!h.twin && ctx.heToFrag.has(h.twin.id))));
}

/**
 * Whether a face along the edge `halves` lies in the plane (another shell
 * lying against the cluster), not only its foot (a sheet standing on the
 * plane, which the line runs on: fuzz hunt bucket f7d1c1655c).
 */
function liesAgainst(mesh: HalfEdgeMesh, halves: readonly HalfEdge[], frame: PlaneFrame, tol: number): boolean {
    return halves.some((x) => x.face && mesh.getFaceVertices(x.face).every((v) => Math.abs(planeDistance(frame, v.position)) <= tol));
}

/** Whether the edge of `he` lies in the plane on the drawn geometry, end to end. */
function liesAlong(he: HalfEdge, probe: StrayProbe, frame: PlaneFrame, tol: number): boolean {
    const ends = [he.twin!.vertex.position, he.vertex.position];
    return ends.every((p) => Math.abs(planeDistance(frame, p)) <= tol && probe.near(projectToPlane(frame, p)));
}

/**
 * What {@link clusterStrayInterference} asks of the drawn geometry: is a
 * point near it, does a segment come near it.
 */
interface StrayProbe {
    near(p: Pt): boolean;
    segNear(p: Pt, q: Pt): boolean;
    /** The drawn ends, when a line is drawn. */
    ends?: readonly [Vertex, Vertex];
    /** The drawn ends share a face of the cluster. */
    onOneFace?: boolean;
    /** A world box holding the drawn geometry, when known: the edges read are those near it. */
    box?: { min: Vector3; max: Vector3 };
}

/** The {@link StrayProbe} of a drawn segment (the Phase 2 arithmetic, unchanged). */
function segmentProbe(a: Pt, b: Pt, tol: number): StrayProbe {
    return {
        near: (p) => ptSegDistSq2D(p, a, b) <= tol * tol,
        segNear: (p, q) => segSegDistSq2D(p, q, a, b) <= tol * tol,
    };
}
