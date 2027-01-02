/**
 * MeshCurvedEdges — arc, Bezier and freeform edge constructors.
 *
 * Plan 122 H7: moved out of `HalfEdgeMesh.ts` unchanged, as free functions
 * over the mesh. The class keeps a delegating method for each one that
 * was public, for one release.
 */
import { Vector3 } from '../math/linear';
import type { EdgeCurve, ArcCurve, BezierCurve, RationalBezierCubic } from './EdgeCurve';
import { isArc, normalizeArcBasis } from './EdgeCurve';
import { hasRails } from './FaceSurface';
import { pointIsOnEdgeInterior, splitEdgesByCutter } from './MeshEdgeSplit';
import { pointOnArc, arcsShareCircle, pointToArcAngle, angleToParameter } from '../math/ArcMath';
import { getPlanarityRel } from './useExactTopology';
import { scaleFor, planarityBand } from '../math/ScaleRelativeTolerance';
import { sampleHalfEdgeAtParameters } from './EdgeTessellation';
import { densifyLoop, newellNormal } from './ShortCurvedLoop';
import { collectVertexFans, edgeStoresRadialRing } from './RadialRingCore';
import { ARC_PARAM_AGREEMENT, CURVE_END_PARAM_INSET } from '../math/tolerances/halfEdge';
import type { HalfEdgeMesh, Vertex, HalfEdge, Face } from './HalfEdgeMesh';
import { atFace, makeDigonArcEdge } from './MeshSurfaceTrimEdges';
import { linkEdgePairAtVertex } from './VertexFanSort';
import { arcLeavesFacePlane, arcLeavesFlatFace } from './HoleBridge';
import { splitFaceAlong } from './FlatFaceSplit';
import { chordEndOffRailSurface, pointsOffRailSurface } from './FlatFaceChord';
import { curveEndTolerance } from './CurveEndChecks';
import { pointInFaceTrimmedTriState } from './PointLocation';

// --- F5b-kernel curve validators ---
//
// Defensive validators for the general-degree Bezier `EdgeCurve`
// variants. The math substrate (`BezierGeneralMath.ts`) validates
// inside evaluation, but the kernel constructors validate at
// admission time so a malformed curve never reaches downstream
// dispatch (tessellation, BBox, JSON round-trip).

function isFiniteVec3(p: Vector3): boolean {
    return Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z);
}

function validateBezierGeneralCurve(
    curve: import('./EdgeCurve').BezierGeneralEdgeCurve,
): void {
    if (!curve.controls || curve.controls.length < 2) {
        throw new Error(
            `makeBezierGeneralEdge: degree must be ≥ 1 (controls.length must be ≥ 2; ` +
            `got ${curve.controls ? curve.controls.length : 'undefined'})`,
        );
    }
    for (let i = 0; i < curve.controls.length; i++) {
        if (!isFiniteVec3(curve.controls[i])) {
            throw new Error(
                `makeBezierGeneralEdge: control point ${i} has non-finite coordinate`,
            );
        }
    }
}

function validateRationalBezierGeneralCurve(
    curve: import('./EdgeCurve').RationalBezierGeneralEdgeCurve,
): void {
    if (!curve.controls || curve.controls.length < 2) {
        throw new Error(
            `makeRationalBezierGeneralEdge: degree must be ≥ 1 (controls.length must be ≥ 2; ` +
            `got ${curve.controls ? curve.controls.length : 'undefined'})`,
        );
    }
    if (!curve.weights || curve.weights.length !== curve.controls.length) {
        throw new Error(
            `makeRationalBezierGeneralEdge: weights.length ` +
            `(${curve.weights ? curve.weights.length : 'undefined'}) must equal ` +
            `controls.length (${curve.controls.length})`,
        );
    }
    for (let i = 0; i < curve.weights.length; i++) {
        const w = curve.weights[i];
        if (!Number.isFinite(w) || w <= 0) {
            throw new Error(
                `makeRationalBezierGeneralEdge: weight ${i} must be strictly positive (got ${w})`,
            );
        }
    }
    for (let i = 0; i < curve.controls.length; i++) {
        if (!isFiniteVec3(curve.controls[i])) {
            throw new Error(
                `makeRationalBezierGeneralEdge: control point ${i} has non-finite coordinate`,
            );
        }
    }
}

/**
 * The parameter along `arc` at which a sub-arc must end so that it ends
 * at `vertex`: the vertex's own angle on the arc, not the crossing
 * solver's parameter. The two differ by the solver's error (2.6e-8 rad
 * at a wall's corner the circle passes through, found by the tool fuzzer,
 * `circle-on-wall-arc-gap`), which left the sub-arc's end that far off a
 * vertex lying on the circle. `tSolver` is kept when the angle reads more
 * than a hair away from it (a wrap at a full circle's seam).
 */
function arcParameterOfVertex(arc: ArcCurve, vertex: Vertex, tSolver: number): number {
    const t = angleToParameter(pointToArcAngle(arc, vertex.position), arc.startAngle, arc.sweepAngle);
    return Math.abs(t - tSolver) < ARC_PARAM_AGREEMENT ? t : tSolver;
}

/**
 * A crossing the cutter found within its tolerance of the arc, not on it
 * (an arc running almost along an edge it passes near), puts its vertex on
 * that edge: the arc's pieces end at the arc's point there, off the
 * vertex. The vertex takes the gap as its tolerance (ADR-126 D4, as a
 * carried intersection's ends do in `PatchIntersectionCarry.ts`), so
 * validator rule 31 reads it as a tolerant end (fuzz hunt bucket
 * ce42e60ff1). A gap within rule 31's own band changes nothing. The
 * same holds for an arc's own end the draw resolved onto an edge it
 * passes near (`circleArcs` in `DrawCommit.ts`).
 * @internal
 */
export function toleranceForCrossingOffArc(arc: ArcCurve, vertex: Vertex, t: number): void {
    const on = pointOnArc(arc, t);
    const gap = vertex.position.distanceTo(on);
    const box = [arc.center.clone().addScalar(arc.radius), arc.center.clone().subScalar(arc.radius), vertex.position, on];
    if (gap > 2 * curveEndTolerance(box)) vertex.tol = Math.max(vertex.tol ?? 0, gap);
}

/**
 * Create one or more arc edges between two existing vertices, auto-
 * splitting any existing edge that the new arc crosses and partitioning
 * the input arc into sub-arcs at every intersection point. The arc
 * sibling of {@link makeFaceEdgeWithCrossings} — closes an earlier bug.
 *
 * For the common case of no crossings, this behaves exactly like
 * {@link makeArcEdge} (including digon support when `allowDigon` is set).
 * When crossings exist, the new arc is partitioned at each intersection
 * point using {@link splitArcAtParameter}-equivalent arithmetic on the
 * underlying `(center, normal, refAxis)` basis, and `makeArcEdge` is
 * chained through the parameter-ordered intersection vertices. The
 * intermediate vertices preclude the digon case, so `allowDigon` is
 * forced off for any chain segment between intersections.
 *
 * This is the recommended path for the three Arc tools (arc tool,
 * the two point arc tool, the center radius arc tool); it ensures user-drawn arcs
 * that visually cross existing edges produce a topologically sound mesh
 * with a vertex at each crossing point — which in turn allows
 * {@link detectFace} to discover face loops bounded by the crossing
 * pattern. Before this method existed, the Arc tools' direct
 * `makeArcEdge` call left arcs as isolated half-edge pairs even when
 * geometric crossings existed, leaving the user staring at a
 * "two arcs but no face" mesh.
 *
 * **Parameter ordering.** {@link splitEdgesByCutter} returns intersections
 * sorted by parameter along the cutter — for arcs, that's `0 at startAngle`,
 * `1 at startAngle + sweepAngle`. Sub-arcs inherit `t0` and `t1` from
 * adjacent intersections (or from the original endpoints for the first /
 * last segment), and each sub-arc's `startAngle` / `sweepAngle` is
 * derived linearly from the parent's basis.
 *
 * **Endpoint deduplication.** An intersection landing within `TOL_T` of
 * the arc parameter 0 or 1 is treated as coincident with `v1` or `v2`
 * and skipped — same convention {@link splitEdgesByCutter} uses
 * internally for cutter-endpoint snapping. Back-to-back identical
 * vertices (e.g. a Y-junction in existing geometry that the arc passes
 * through twice) are also deduped.
 *
 * @returns The list of first-half-edges produced, in order from `v1` to
 *          `v2`. Length equals `crossings + 1`. Empty only if
 *          `v1 === v2` (zero-length arc).
 *
 * @internal
 */
export function makeArcEdgeWithCrossings(
    mesh: HalfEdgeMesh,
    v1: Vertex,
    v2: Vertex,
    arc: ArcCurve,
    allowDigon: boolean = false,
): HalfEdge[] {
    if (v1 === v2) return [];

    // Find every intersection of mesh arc with existing edges. Sorted
    // by parameter along the arc (0 at startAngle, 1 at
    // startAngle + sweepAngle).
    const intersections = splitEdgesByCutter(mesh, { type: 'arc', arc });

    // Build the parameter-ordered chain of vertices the arc passes
    // through. Filter intersections that coincide with v1 / v2 (either
    // by vertex identity or by parameter within TOL_T of the endpoints)
    // so we don't produce degenerate zero-length sub-arcs. Back-to-back
    // duplicates from a Y-junction are also deduped.
    const TOL_T = CURVE_END_PARAM_INSET;
    const chain: { vertex: Vertex; t: number }[] = [{ vertex: v1, t: 0 }];
    for (const hit of intersections) {
        if (hit.vertex === v1 || hit.vertex === v2) continue;
        if (hit.tCutter < TOL_T || hit.tCutter > 1 - TOL_T) continue;
        // A crossing of the foot of faces standing on the arc's plane (a
        // wall's base lying on the ground) splits the foot, and the arc
        // passes it, as a straight draw passes it: chained through it, a
        // face the arc divides was threaded round the wall (tool soak seed
        // 23, 2026-12-20).
        if (onFootOnly(mesh, hit.vertex, arc)) continue;
        const last = chain[chain.length - 1];
        if (last.vertex === hit.vertex) continue;
        const t = arcParameterOfVertex(arc, hit.vertex, hit.tCutter);
        // (Farther off the arc than it is from an end of it along the arc:
        // a corner beside that end, not on the way. The piece between the
        // two would miss the corner by more than its own length.)
        const along = Math.min(t, 1 - t) * Math.abs(arc.sweepAngle) * arc.radius;
        if (along < pointOnArc(arc, t).distanceTo(hit.vertex.position)) continue;
        chain.push({ vertex: hit.vertex, t });
        toleranceForCrossingOffArc(arc, hit.vertex, t);
    }
    chain.push({ vertex: v2, t: 1 });

    if (chain.length === 2) {
        // No crossings — preserve the original makeArcEdge behavior,
        // including digon support for chord + arc lenses.
        return [coincidentArcEdge(mesh, v1, v2, arc) ?? mesh.makeArcEdge(v1, v2, arc, false, allowDigon)];
    }

    // Build a sub-arc for each adjacent pair in the chain and create
    // the edges. `allowDigon` propagates to every sub-arc — the
    // lens scenario (two arcs crossing at 2 points) needs the middle
    // sub-arc of the second arc to form a digon with the middle
    // sub-arc of the first, otherwise the lens face never appears.
    // Spurious digons from unintended endpoint coincidence are no more
    // likely here than in the no-crossings path, where the same
    // `allowDigon` flag governs the same digon-on-existing-wire
    // decision.
    const buildSubArc = (i: number): ArcCurve => {
        const t0 = chain[i - 1].t;
        const t1 = chain[i].t;
        return normalizeArcBasis({
            type: 'arc',
            center: arc.center.clone(),
            normal: arc.normal.clone(),
            radius: arc.radius,
            startAngle: arc.startAngle + t0 * arc.sweepAngle,
            sweepAngle: (t1 - t0) * arc.sweepAngle,
            refAxis: arc.refAxis.clone(),
        });
    };

    // Build DIGON sub-arcs LAST. A sub-arc whose two
    // chain vertices are already joined by a wire becomes a digon
    // (lens) via `makeDigonArcEdge`'s manual 2-cycle splice. That
    // 2-cycle is fragile: any *later* `sortEdgesAtVertex` at one of
    // its shared vertices (e.g. when a subsequent end sub-arc is
    // added) re-threads the fan and can merge the digon into the
    // surrounding loop. Constructing the non-digon sub-arcs first and
    // the digon(s) last guarantees no fan re-sort runs at the digon
    // vertices after the splice, so the 2-cycle survives. Geometry is
    // independent of build order (each sub-arc is fixed by its chain
    // parameters), and the returned array stays in chain order.
    //
    // Classify up front (before any creation) so the partition can't
    // shift as edges are added.
    const order: number[] = [];
    const deferred: number[] = [];
    for (let i = 1; i < chain.length; i++) {
        if (allowDigon && mesh.findHalfEdge(chain[i - 1].vertex, chain[i].vertex)) {
            deferred.push(i);
        } else {
            order.push(i);
        }
    }

    const segments: HalfEdge[] = new Array(chain.length - 1);
    for (const i of [...order, ...deferred]) {
        const sub = buildSubArc(i);
        segments[i - 1] = coincidentArcEdge(mesh, chain[i - 1].vertex, chain[i].vertex, sub)
            ?? mesh.makeArcEdge(chain[i - 1].vertex, chain[i].vertex, sub, false, allowDigon);
    }
    return segments;
}

/**
 * Whether `v` is a point of the foot of faces standing on `arc`'s plane,
 * and nothing else: every edge at `v` has a face, none of those faces lies
 * in the plane, two of the edges run in it (the foot through `v`), and a
 * flat face of the plane covers `v` (the floor the foot lies on). A
 * crossing there splits the foot and the arc passes it, as a straight
 * draw passes a crossing on no face its ends share
 * (`crossingsOnSharedFace`). The faces of the plane the arc divides then
 * meet only the plane's own edges, and the foot lies on them as it lay on
 * the face before.
 */
function onFootOnly(mesh: HalfEdgeMesh, v: Vertex, arc: ArcCurve): boolean {
    const ring = collectVertexFans(v, mesh.loopWalkBound(), 'makeArcEdgeWithCrossings/foot').flat();
    if (ring.length === 0) return false;
    const n = arc.normal.clone().normalize();
    const band = planarityBand(scaleFor([arc.center, v.position]), getPlanarityRel());
    const inPlane = (p: Vector3): boolean => Math.abs(p.clone().sub(arc.center).dot(n)) <= band;
    let alongFoot = 0;
    for (const h of ring) {
        const faces = [h.face, h.twin?.face ?? null].filter((f): f is Face => f !== null);
        if (faces.length === 0) return false;
        if (faces.some((f) => mesh.getFaceVertices(f).every((w) => inPlane(w.position)))) return false;
        if (h.curve.type === 'line' && inPlane(h.vertex.position)) alongFoot++;
    }
    if (alongFoot < 2) return false;
    // The foot lies on a face of the plane (the floor): where nothing of
    // the plane covers the crossing, the arc bounds a region the plane's
    // later lines close, and passing the crossing leaves that region open.
    for (const f of mesh.faces.values()) {
        if (f.surface.kind !== 'planar') continue;
        if (!mesh.getFaceVertices(f).every((w) => inPlane(w.position))) continue;
        if (pointInFaceTrimmedTriState(mesh, v.position, f) === 'inside') return true;
    }
    return false;
}

/**
 * ADR-108 K1 — the existing arc edge `v1 → v2` when it IS `arc` (the
 * same circle, the same stretch of it), else `null`. The cutter splits
 * an arc the new one runs along at the ends of the shared stretch; the
 * stretch itself is then this edge, and a second arc laid over it (a
 * zero-area digon) would duplicate it. An arc on the same circle that
 * goes the other way round (the other half of a full circle) is not
 * the same stretch and still makes its lens.
 *
 * @internal
 */
export function coincidentArcEdge(mesh: HalfEdgeMesh, v1: Vertex, v2: Vertex, arc: ArcCurve): HalfEdge | null {
    const existing = mesh.findHalfEdge(v1, v2);
    if (!existing || !isArc(existing.curve)) return null;
    if (!arcsShareCircle(existing.curve, arc)) return null;
    return pointIsOnEdgeInterior(mesh, existing, pointOnArc(arc, 0.5)) ? existing : null;
}

/**
 * Creates an arc edge between two existing vertices.
 *
 * Similar to {@link makeFaceEdge} but attaches an {@link EdgeCurve} to the
 * half-edge pair so renderers and downstream tools know the edge is curved.
 *
 * When {@link allowDigon} is true and a wire edge already connects v1
 * and v2 (no face on either side), this builds a *parallel* edge pair
 * and explicitly forms the resulting 2-cycle as a digon face. This is
 * how chord+arc half-disks and arc+arc lenses are constructed.
 *
 * @param v1 - The first (origin) vertex.
 * @param v2 - The second (destination) vertex.
 * @param curve - The arc curve definition for this edge.
 * @param skipFaceDetection - When true, creates topology only without
 *        checking for closed loops.
 * @param allowDigon - When true, build a digon face if a wire edge
 *        already exists between v1 and v2. Default false.
 * @returns The half-edge directed from v1 to v2.
 */
/**
 * Create a cubic Bezier edge pair between `v1` and `v2`, attaching
 * the same {@link BezierCurve} object reference to both halves
 * (twin-sharing, per ADR-009 F1 / ADR-008 Phase 3 precedent).
 *
 * Between two vertices of a face it lies in, the curve splits the
 * face; anywhere else it is a wire (ADR-108 K7; see
 * {@link makeFreeformEdge} for the rules, shared by the four Bézier
 * makers). A curve that crosses edges between its ends is split at
 * each crossing by `makeBezierEdgeWithCrossings` (`BezierCrossings.ts`,
 * lazy), the drawing entry, which calls this for each piece.
 *
 * If an edge between `v1` and `v2` already exists, this method
 * returns it without modifying its curve, unless `allowDigon`.
 *
 * @param v1 - Origin vertex (will be P0 on the canonical forward half).
 * @param v2 - Destination vertex (will be P3 on the canonical forward half).
 * @param curve - The cubic Bezier curve. Caller is responsible for
 *   ensuring `curve.controls[0]` is close to `v1.position` and
 *   `curve.controls[3]` close to `v2.position` (not enforced here).
 * @param skipFaceDetection - Lay the curve as a wire even between two
 *   vertices of a face it lies in (a strip's rail).
 * @param allowDigon - Make the curve beside an existing edge between
 *   `v1` and `v2` instead of returning that edge.
 * @throws If the curve lies in a face's plane and crosses its edge
 *   between its ends, or lies on a curved face.
 *
 * @internal
 */
export function makeBezierEdge(
    mesh: HalfEdgeMesh,
    v1: Vertex,
    v2: Vertex,
    curve: BezierCurve,
    skipFaceDetection: boolean = false,
    allowDigon: boolean = false,
): HalfEdge {
    return makeFreeformEdge(mesh, 'makeBezierEdge', v1, v2, curve, skipFaceDetection, allowDigon);
}

/**
 * F5a Phase 2a — create a rational cubic Bezier wire edge between
 * two existing vertices. Mirrors `makeBezierEdge` for the
 * `RationalBezierCubic` variant of `EdgeCurve`.
 *
 * Faces and wires: as {@link makeBezierEdge} (ADR-108 K7).
 *
 * **Twin sharing.** Both half-edges in the returned pair share the
 * SAME `RationalBezierCubic` object reference, identical to the
 * existing arc + non-rational-Bezier conventions. Tessellation and
 * sampling resolve direction via the origin/destination endpoint
 * heuristic in `EdgeTessellation.ts`.
 *
 * @param v1 - Origin vertex (curve P0).
 * @param v2 - Destination vertex (curve P3).
 * @param curve - The rational Bezier curve. `curve.controls[0]` /
 *        `[3]` should be close to `v1` / `v2` positions; not
 *        enforced here.
 * @param skipFaceDetection - As {@link makeBezierEdge}.
 * @param allowDigon - As {@link makeBezierEdge}.
 * @throws If the curve is malformed, or as {@link makeBezierEdge}.
 *
 * @internal
 */
export function makeRationalBezierEdge(
    mesh: HalfEdgeMesh,
    v1: Vertex,
    v2: Vertex,
    curve: import('./EdgeCurve').RationalBezierCubic,
    skipFaceDetection: boolean = false,
    allowDigon: boolean = false,
): HalfEdge {
    return makeFreeformEdge(mesh, 'makeRationalBezierEdge', v1, v2, curve, skipFaceDetection, allowDigon);
}

/**
 * F5b-kernel — create a general-degree non-rational Bezier wire edge
 * between two existing vertices. Mirrors {@link makeBezierEdge} for
 * the new `BezierGeneralEdgeCurve` variant of {@link EdgeCurve} (any
 * degree `n ≥ 1`).
 *
 * Faces and wires: as {@link makeBezierEdge} (ADR-108 K7).
 *
 * **Twin sharing.** Both half-edges in the returned pair share the
 * SAME `BezierGeneralEdgeCurve` object reference — identical to the
 * cubic Bezier convention. Tessellation and sampling resolve
 * direction via the existing P0-vs-origin proximity heuristic in
 * `EdgeTessellation.ts`.
 *
 * **Validation.**
 *  - `curve.controls.length ≥ 2` (degree `n ≥ 1`).
 *  - Every control point is a finite `Vector3` (NaN / Infinity
 *    coords are rejected).
 *
 * @param v1 - Origin vertex (curve P0).
 * @param v2 - Destination vertex (curve Pn).
 * @param curve - The general-degree Bezier curve. `curve.controls[0]`
 *        / `[n]` should be close to `v1` / `v2` positions; not
 *        enforced here.
 * @param skipFaceDetection - As {@link makeBezierEdge}.
 * @param allowDigon - As {@link makeBezierEdge}.
 * @throws If the curve is malformed, or as {@link makeBezierEdge}.
 *
 * @internal
 */
export function makeBezierGeneralEdge(
    mesh: HalfEdgeMesh,
    v1: Vertex,
    v2: Vertex,
    curve: import('./EdgeCurve').BezierGeneralEdgeCurve,
    skipFaceDetection: boolean = false,
    allowDigon: boolean = false,
): HalfEdge {
    validateBezierGeneralCurve(curve);
    return makeFreeformEdge(mesh, 'makeBezierGeneralEdge', v1, v2, curve, skipFaceDetection, allowDigon);
}

/**
 * F5b-kernel — create a general-degree rational Bezier wire edge
 * between two existing vertices. Mirrors {@link makeRationalBezierEdge}
 * for the new `RationalBezierGeneralEdgeCurve` variant of
 * {@link EdgeCurve} (any degree `n ≥ 1`).
 *
 * Faces and wires: as {@link makeBezierEdge} (ADR-108 K7).
 *
 * **Twin sharing.** Both half-edges in the returned pair share the
 * SAME `RationalBezierGeneralEdgeCurve` object reference.
 *
 * **Validation.**
 *  - `curve.controls.length ≥ 2` (degree `n ≥ 1`).
 *  - `curve.weights.length === curve.controls.length`.
 *  - Every weight is strictly positive and finite.
 *  - Every control point is a finite `Vector3`.
 *
 * @param v1 - Origin vertex (curve P0).
 * @param v2 - Destination vertex (curve Pn).
 * @param curve - The rational general-degree Bezier curve.
 * @param skipFaceDetection - As {@link makeBezierEdge}.
 * @param allowDigon - As {@link makeBezierEdge}.
 * @throws If the curve is malformed, or as {@link makeBezierEdge}.
 *
 * @internal
 */
export function makeRationalBezierGeneralEdge(
    mesh: HalfEdgeMesh,
    v1: Vertex,
    v2: Vertex,
    curve: import('./EdgeCurve').RationalBezierGeneralEdgeCurve,
    skipFaceDetection: boolean = false,
    allowDigon: boolean = false,
): HalfEdge {
    validateRationalBezierGeneralCurve(curve);
    return makeFreeformEdge(mesh, 'makeRationalBezierGeneralEdge', v1, v2, curve, skipFaceDetection, allowDigon);
}

/**
 * ADR-108 K7 (lifts ADR-009 F2's refusal) — the one body of the four
 * Bézier makers. A curve between two vertices:
 *
 * - **Lying in a face both ends are in** (the face is flat, every
 *   control point is within the planarity band of its plane, so the
 *   curve is too, and the curve's interior is inside the trimmed face):
 *   the face is split along it, as a straight chord splits it; a piece
 *   that is not four straight edges is `planar`. An end may be on the
 *   rim of a hole (the curve is then a bridge, `rebuildFaceRegion`).
 *   Where several faces hold both ends, the one the curve lies in.
 * - **Not lying in any face both ends are in** (it leaves the plane, or
 *   runs outside the face, or leaves a curved face's surface): a wire,
 *   detached (ADR-109: in both vertex rings, in no face loop). So is
 *   every curve when `layAsWire` is set (a rail a strip will be built
 *   on must not divide the face its ends are on).
 * - **Ends that share no face**: a wire, placed by the vertex sort.
 *
 * Still refused (thrown, with nothing changed; plan §8): a curve in a
 * flat face's plane that crosses the face's boundary between its ends
 * (`makeBezierEdgeWithCrossings` in `BezierCrossings.ts` splits it at
 * each crossing first), and one lying on a curved face.
 *
 * An existing edge between the two vertices is returned, unless
 * `allowDigon` (the curve is then a second edge beside it).
 *
 * @internal
 */
function makeFreeformEdge(
    mesh: HalfEdgeMesh,
    op: string,
    v1: Vertex,
    v2: Vertex,
    curve: BezierCurve | RationalBezierCubic | import('./EdgeCurve').BezierGeneralEdgeCurve
        | import('./EdgeCurve').RationalBezierGeneralEdgeCurve,
    layAsWire: boolean,
    allowDigon = false,
): HalfEdge {
    const existing = mesh.findHalfEdge(v1, v2);
    if (existing && !allowDigon) return existing;
    const faces = mesh.facesContainingBoth(v1, v2);
    let detach = false;
    if (faces.length > 0) {
        const refuse = (why: string): never => { throw new Error(`${op}: ${why}`); };
        const band0 = planarityBand(scaleFor([v1.position, v2.position, ...curve.controls]), getPlanarityRel());
        const c0 = curve.controls[0], cn = curve.controls[curve.controls.length - 1];
        const runs = (a: Vector3, b: Vector3): boolean =>
            a.distanceTo(v1.position) <= band0 && b.distanceTo(v2.position) <= band0;
        if (!runs(c0, cn) && !runs(cn, c0)) {
            refuse(/* internal */ 'the curve does not run between the two points it was given; its ends must be those points.');
        }
        detach = true;
        const probe = { id: 'probe', vertex: v2, twin: null, next: null, prev: null, face: null, curve } as unknown as HalfEdge;
        probe.twin = { id: 'probe-twin', vertex: v1, twin: probe, next: null, prev: null, face: null, curve } as unknown as HalfEdge;
        const pts = sampleHalfEdgeAtParameters(probe, Array.from({ length: 15 }, (_, i) => (i + 1) / 16));
        let refusal: string | null = null;
        for (const face of layAsWire ? [] : faces) {
            const where = pts.map((p) => mesh.pointInFaceTrimmedTriState(p, face));
            const ring = densifyLoop(mesh.getFaceHalfEdges(face));
            const normal = newellNormal(ring);
            const origin = ring[0];
            const extent = ring.reduce((m, p) => Math.max(m, p.distanceTo(origin)), 0);
            const band = planarityBand(Math.max(extent, scaleFor([v1.position, v2.position])), getPlanarityRel());
            const off = (p: Vector3): boolean => Math.abs(normal.dot(p.clone().sub(origin))) > band;
            const nonzero = normal.lengthSq() > 0;
            if (nonzero) normal.normalize();
            const flat = (face.surface.kind === 'planar' || hasRails(face.surface)) && nonzero && !ring.some(off);
            if (!flat) {
                // A curved face: the curve is in it only if all of it is.
                if (where.every((w) => w === 'inside')) {
                    refusal ??= 'the curve lies on a curved face, and cannot be kept as an edge there yet. Draw it off the face, or use Imprint Intersections.';
                }
                continue;
            }
            // Out of the face's plane: not in mesh face.
            if (curve.controls.some(off)) continue;
            if (where.every((w) => w === 'inside')) {
                const he = splitFaceAlong(mesh, face, v1, v2, curve);
                for (const f of [he.face, he.twin?.face]) {
                    if (!f) continue;
                    const edges = mesh.getFaceHalfEdges(f);
                    if (!(edges.length === 4 && edges.every((h) => h.curve.type === 'line'))) f.surface = { kind: 'planar' };
                }
                return he;
            }
            if (where.some((w) => w === 'inside')) {
                refusal ??= 'the curve crosses the edge of the face its two ends share. Draw it in pieces that end where it crosses, or keep it inside the face.';
            }
        }
        if (refusal) refuse(refusal);
    }
    const { h1, h2 } = mesh.createHalfEdgePair(v1, v2, curve);
    linkEdgePairAtVertex(mesh, v1, h1, h2, true);
    linkEdgePairAtVertex(mesh, v2, h2, h1, true);
    if (!detach) mesh.detachIfFree(h1); // ADR-109 phase 4
    return h1;
}

/**
 * Is `face` bent (not `planar`, not on a rail pair) with a corner of its
 * outline off the plane of `arc` by more than the planarity band? Such a
 * face has straight sides and no circle on it, so the arc is no chord of it.
 */
function arcOffBentFace(mesh: HalfEdgeMesh, face: Face, arc: ArcCurve): boolean {
    const s = face.surface;
    if (s.kind === 'planar' || s.kind === 'trimmed-rail' || hasRails(s)) return false;
    const pts = mesh.getFaceVertices(face, 'outer').map((v) => v.position);
    if (pts.length < 3) return false;
    const band = planarityBand(scaleFor([...pts, arc.center]), getPlanarityRel());
    return pts.some((p) => Math.abs(p.clone().sub(arc.center).dot(arc.normal)) > band);
}

/** @internal */
export function makeArcEdge(
    mesh: HalfEdgeMesh,
    v1: Vertex,
    v2: Vertex,
    curve: EdgeCurve,
    skipFaceDetection: boolean = false,
    allowDigon: boolean = false,
): HalfEdge {
    // 1. Check if edge exists
    const existing = mesh.findHalfEdge(v1, v2);
    if (existing) {
        // An edge of another shape that bounds a face already joins
        // the two vertices (a straight face edge under an arch, an arc
        // of another radius): the arc is drawn beside it.
        const beside = arcBesideJoiningEdge(mesh, v1, v2, curve, skipFaceDetection);
        if (beside) return beside;
        if (!allowDigon) return existing;
        // Digon path: build a parallel arc edge atop an existing
        // wire edge and form a face from the resulting 2-cycle.
        // Only safe if the existing edge is a true wire (no face on
        // either half) — otherwise we'd disturb a real face loop.
        if (existing.face || (existing.twin && existing.twin.face)) {
            return existing;
        }
        // A wire lying in a face (a line drawn into it, ADR-109): the arc
        // divides that face, as below (fuzz hunt bucket 8c3d4ee269). A
        // face of its own on the digon would lie over the face.
        if (skipFaceDetection || !mesh.findCommonFace(v1, v2)) {
            // Two curves in different planes bound no flat face.
            if ((isArc(curve) && !edgeInArcPlane(existing, curve)) || [v1, v2].some((v) => atFace(mesh, v))) return arcBesideWire(mesh, v1, v2, curve);
            return makeDigonArcEdge(mesh, v1, v2, existing, curve);
        }
    }

    // 2. Check if v1 and v2 share a common face — if so, do a proper DCEL face split
    if (!skipFaceDetection) {
        // Not a face the arc runs outside of on both sides (an arc of a
        // circle drawn past the face's edge, between its two crossings):
        // it is no chord of that face. Split another both ends are in that
        // holds it, else draw a wire (face detection fills the loop it
        // closes outside the face).
        // Nor a curved face an end of the arc is off (an arc drawn in a
        // ring cap's plane, across the cap's edge, held both ends with the
        // wall below the cap: nightly soak seed 6, 2026-11-30), nor one the
        // arc itself runs off, both ends on its outline. (Read at more than
        // its middle, which can be where the arc passes back through the
        // face: kernel issue https://github.com/commonplace-technologies/kernel/issues/1912.)
        const offCurved = (f: Face): boolean => f.surface.kind !== 'planar'
            && (f.surface.kind === 'trimmed-rail' || hasRails(f.surface))
            && (chordEndOffRailSurface(mesh, f, v1, v2) || (isArc(curve) && pointsOffRailSurface(mesh, f, [0.25, 0.5, 0.75].map((t) => pointOnArc(curve, t)))));
        // Nor a bent face of straight sides (a ruled quad or chain) whose
        // outline is off the arc's plane: no circle lies on it (fuzz hunt
        // bucket 8c3d4ee269, an arc along two edges of a bent face).
        const leaves = (f: Face): boolean => isArc(curve)
            && (offCurved(f) || arcOffBentFace(mesh, f, curve) || arcLeavesFacePlane(mesh, f, curve) || arcLeavesFlatFace(mesh, f, v1, v2, curve));
        const first = mesh.findCommonFace(v1, v2);
        const commonFace = first && leaves(first)
            ? mesh.facesContainingBoth(v1, v2).find((f) => !leaves(f)) ?? null
            : first;
        if (commonFace) {
            // The curve goes IN to `splitFace`, not onto
            // the chord afterwards. `splitFace` derives both sub-faces'
            // surface descriptors from their loops' curve types
            // (`canBeRuledQuad` → `makeQuadRuledSurface`, else
            // `planar`); stamping the arc on after it returned
            // re-typed a loop the classification had already read as
            // straight, so a `line, arc, line, arc` quad tagged
            // `ruled` became `arc, arc, line, arc` with an ARC in a
            // ruling slot ("rulings must be straight"). The curve is
            // twin-shared (same object reference) by
            // `createHalfEdgePair`.
            const he = splitFaceAlong(mesh, commonFace, v1, v2, curve);
            mesh.debugValidateAfterEdgeConstruction('makeArcEdge/splitFace');
            return he;
        }
    }

    // 3. Create Edge Pair with curve
    const { h1, h2 } = mesh.createHalfEdgePair(v1, v2, curve);

    // 4. Link into Vertex Cycles, detached as in `makeFaceEdge`.
    linkEdgePairAtVertex(mesh, v1, h1, h2, true);
    linkEdgePairAtVertex(mesh, v2, h2, h1, true);
    mesh.detachIfFree(h1); // ADR-109 phase 4

    // 5. Face Detection
    if (!skipFaceDetection) {
        mesh.detectFacePair(h1, h2);
    }

    mesh.debugValidateAfterEdgeConstruction('makeArcEdge');
    return h1;
}

/**
 * For {@link makeArcEdge}: an arc (or elliptic arc) between two
 * vertices that an edge of another shape already joins, where at least
 * one of those edges bounds a face. Before this, the edge already there
 * was returned as if it were the arc, so a half-circle struck between
 * two points of a face's edge (an arch on a wall's edge) was not drawn.
 *
 * - **The same curve is already there:** that edge.
 * - **The arc lies in a flat face both ends are in** (in its plane,
 *   its interior inside the trimmed face): the face is split along it,
 *   so the arc and the edge beside it bound a lens (`splitFace`).
 * - **The arc lies in the plane of the face on one side of the joining
 *   edge, outside that face, and nothing is on the edge's other side:**
 *   the arc and that edge bound a new two-edge face there, wound like
 *   the face across the edge.
 * - **Otherwise** (out of every such face's plane, or beside an edge
 *   between two faces it lies in neither of, or `skipFaceDetection`):
 *   a wire beside the edge.
 *
 * Returns `null` when no edge between the two vertices bounds a face:
 * the historical wire answers of {@link makeArcEdge} apply there.
 *
 * @internal
 */
function arcBesideJoiningEdge(
    mesh: HalfEdgeMesh,
    v1: Vertex,
    v2: Vertex,
    curve: EdgeCurve,
    skipFaceDetection: boolean,
): HalfEdge | null {
    if (!isArc(curve) && curve.type !== 'ellipse') return null;
    const between: HalfEdge[] = [];
    for (const fan of collectVertexFans(v1, mesh.loopWalkBound(), 'arcBesideJoiningEdge')) {
        for (const h of fan) if (h.vertex === v2 && !between.includes(h)) between.push(h);
    }
    const probe = { id: 'probe', vertex: v2, twin: null, next: null, prev: null, face: null, curve } as unknown as HalfEdge;
    probe.twin = { id: 'probe-twin', vertex: v1, twin: probe, next: null, prev: null, face: null, curve } as unknown as HalfEdge;
    const ts = Array.from({ length: 15 }, (_, i) => (i + 1) / 16);
    const pts = sampleHalfEdgeAtParameters(probe, ts);
    const same = between.find((h) => pts.every((p) => pointIsOnEdgeInterior(mesh, h, p)));
    if (same) return same;
    if (!between.some((h) => h.face || h.twin?.face)) return null;

    if (!skipFaceDetection) {
        /** Whether `face` is flat and the arc lies in its plane. */
        const holdsPlane = (face: Face): boolean => {
            if (face.surface.kind !== 'planar' && !hasRails(face.surface)) return false;
            const ring = densifyLoop(mesh.getFaceHalfEdges(face));
            const normal = newellNormal(ring);
            if (!(normal.lengthSq() > 0)) return false;
            normal.normalize();
            const origin = ring[0];
            const extent = ring.reduce((m, p) => Math.max(m, p.distanceTo(origin)), 0);
            const band = planarityBand(Math.max(extent, scaleFor([v1.position, v2.position])), getPlanarityRel());
            const off = (p: Vector3): boolean => Math.abs(normal.dot(p.clone().sub(origin))) > band;
            return !ring.some(off) && !pts.some(off);
        };
        /** Whether the loop `ring` lies in one plane, read at its own size. */
        const flatDigon = (ring: Vector3[]): boolean => {
            const normal = newellNormal(ring);
            if (!(normal.lengthSq() > 0)) return false;
            normal.normalize();
            const c = ring.reduce((m, p) => m.add(p), new Vector3()).divideScalar(ring.length);
            const band = planarityBand(scaleFor(ring), getPlanarityRel());
            return ring.every((p) => Math.abs(normal.dot(p.clone().sub(c))) <= band);
        };
        for (const face of mesh.facesContainingBoth(v1, v2)) {
            if (!holdsPlane(face)) continue;
            if (pts.every((p) => mesh.pointInFaceTrimmedTriState(p, face) === 'inside')) {
                const he = splitFaceAlong(mesh, face, v1, v2, curve);
                mesh.debugValidateAfterEdgeConstruction('makeArcEdge/beside');
                return he;
            }
        }
        for (const h of between) {
            // (An edge other faces share too takes its next face from the
            // fill, which keeps their order round it.)
            if (edgeStoresRadialRing(h)) continue;
            for (const open of [h, h.twin!]) {
                const across = open.twin?.face;
                if (open.face || !across || !holdsPlane(across)) continue;
                if (!pts.every((p) => mesh.pointInFaceTrimmedTriState(p, across) === 'outside')) continue;
                // Between the arc and the edge is outside the face too,
                // close to either as well: the arc is on the open side,
                // not round the face.
                const along = sampleHalfEdgeAtParameters(h, ts);
                if (along.length !== pts.length
                    || !pts.every((p, i) => [0.1, 0.5, 0.9].every((t) => mesh.pointInFaceTrimmedTriState(p.clone().lerp(along[i], t), across) === 'outside'))) continue;
                // The two-edge face is flat by its own measure: an arc near
                // the face's plane, read at the face's size, can still be
                // off a plane with the edge it runs beside (two arcs of
                // circles in two planes).
                if (!flatDigon([v1.position, ...pts, v2.position, ...along.slice().reverse()])) continue;
                // The two-edge face goes on the open half's side: the
                // digon builder folds the twin of the edge it is given.
                const faced = open.twin!;
                const a1 = makeDigonArcEdge(mesh, faced.twin!.vertex, faced.vertex, faced, curve);
                mesh.debugValidateAfterEdgeConstruction('makeArcEdge/beside-open');
                return a1.twin!.vertex === v1 ? a1 : a1.twin!;
            }
        }
    }

    // A wire, detached as it is linked (ADR-109 phase 4): it lies in no
    // face its ends share, and the joining edge bounds one or two
    // faces, so threading it first would splice it into a sector at
    // each end the vertex sort chooses, which at a solid's corner can
    // join the loops of the faces either side of the joining edge
    // (tool fuzzer pin `circle-wider-than-box-face`).
    return arcBesideWire(mesh, v1, v2, curve);
}

/**
 * A detached wire along `curve`, beside the edge already joining `v1` and `v2`.
 * @internal
 */
export function arcBesideWire(mesh: HalfEdgeMesh, v1: Vertex, v2: Vertex, curve: EdgeCurve): HalfEdge {
    const { h1, h2 } = mesh.createHalfEdgePair(v1, v2, curve);
    linkEdgePairAtVertex(mesh, v1, h1, h2, true);
    linkEdgePairAtVertex(mesh, v2, h2, h1, true);
    mesh.debugValidateAfterEdgeConstruction('makeArcEdge/beside-wire');
    return h1;
}

/**
 * Whether the edge `h` lies in the plane of `arc`. A short arc stays near
 * a plane it only crosses, so of an arc its whole circle must lie there.
 */
function edgeInArcPlane(h: HalfEdge, arc: ArcCurve): boolean {
    const n = arc.normal.clone().normalize();
    if (isArc(h.curve)) {
        const tilt = h.curve.normal.clone().normalize().cross(n).length();
        const band = planarityBand(2 * Math.max(arc.radius, h.curve.radius), getPlanarityRel());
        return Math.abs(h.curve.center.clone().sub(arc.center).dot(n)) + h.curve.radius * tilt <= band;
    }
    const pts = sampleHalfEdgeAtParameters(h, [0.25, 0.5, 0.75]);
    const band = planarityBand(Math.max(2 * arc.radius, scaleFor(pts)), getPlanarityRel());
    return pts.every((p) => Math.abs(p.clone().sub(arc.center).dot(n)) <= band);
}
