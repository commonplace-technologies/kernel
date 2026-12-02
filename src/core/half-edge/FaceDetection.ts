/**
 * FaceDetection — face-loop discovery for {@link HalfEdgeMesh}.
 *
 * Stage 2 of the carve-up: a pure mechanical extraction of
 * the `detectFace` BFS loop walk and its detection-only rejection
 * cascade out of the 11k-line god-class. The class facade
 * (`HalfEdgeMesh.detectFace`) delegates here; signature and semantics
 * are byte-identical to the pre-extraction implementation.
 *
 * What lives here:
 * - {@link detectFace} — the loop walk + rejection cascade (twin-pair
 *   containment, degenerate-area Newell check, H2 inner-loop guard,
 *   outer-boundary antiphase, supergraph-cycle chord test) + face
 *   minting + consumed-face cleanup + ADR-006 H2 hole routing.
 * - `cycleEnclosesInteriorChord` / `_cycleEnclosesInteriorChordFullWalk`
 *   — the supergraph-cycle predicate; detection is its sole
 *   caller, so it moves with the family.
 *
 * What deliberately does NOT live here (the plan boundary):
 * - Face CONSTRUCTION mutations detection triggers — `punchHole`,
 *   `indexFace`, the spatial index — stay on the class; this module
 *   calls back through the mesh reference.
 * - `splitFace`, slit / inner-loop handling (ADR-058 Path Y), and the
 *   fan-sort family (ADR-053) — they ARE the topology kernel.
 * - Shared geometry helpers with non-detection callers
 *   (`calculateNewellVector`, `computePathNormal`, `canBeRuledQuad`)
 *   and the containment family (`pointInFaceTrimmed` — stage 4's
 *   `PointLocation.ts` scope) — stay on the class, reached via
 *   `@internal`-marked accessors where they were `private`.
 *
 * Bands, not signs. Every floating test
 * here is a tolerance on rounded geometry, not a sign an exact predicate
 * could decide, and each stays a band:
 * - Planarity (`OutlinePlane`, `candidateLoopIsPlanar`): a face's corners
 *   are rounded doubles, and a rotated or imported planar face is
 *   coplanar only within the kernel's planarity band at its own scale
 *   (ADR-041, ADR-083); an exact coplanarity test would refuse it.
 * - Degenerate area (`degenerateLoopAreaFloorSq`): a sliver whose area is
 *   under the scale-relative floor is no face, whether or not its exact
 *   area is zero (ADR-083).
 * - The anti-parallel and folded-back cosines (`-0.1`,
 *   {@link FOLDED_BACK_COS}): thresholds on a dihedral, by design not at
 *   zero.
 * - The chord-interior test (`cycleEnclosesInteriorChord`) projects onto
 *   a rounded frame and asks about a chord's midpoint, a coarse probe by
 *   design; the containment in the projected plane is exact
 *   (`PointInLoop2D`).
 * The decisions an exact sign can make are made exactly where they are
 * computed: point in loop (`PointInLoop2D`) and the fan order round a
 * vertex (`FanAngularOrder.ts`).
 */
import { editLane } from './EditLane';
import { newEntityId } from './EntityId';
import { Vector3 } from 'three';
import { pointInLoop2D, type Point2D } from './PointInLoop2D';
import { makeQuadRuledSurface } from './FaceSurface';
import { pointOnArc } from '../math/ArcMath';
import { sampleHalfEdgeAtParameters } from './EdgeTessellation';
import { halfEdgeDebug } from './HalfEdgeDebug';
import { faceMayContainPoint } from './FacePrefilter';
import { enclosingFaceCandidates } from './FaceBoxIndex';
import { inscribedLoopRunsWithHost } from './InscribedLoopOrientation';
import { getPlanarityRel } from './useExactTopology';
import { FACE_PLANARITY_REL, planarityBand, scaleFor } from '../math/ScaleRelativeTolerance';
import { degenerateLoopAreaFloorSq } from './DegenerateLoopFloor';
import type { HalfEdgeMesh, Vertex, HalfEdge, Face } from './HalfEdgeMesh';
import { isDetachedWire, threadVertexFromRing, threadedSuccessor } from './VertexRing';
import { collectVertexFans, edgeOf, halfEdgesOfEdge, isRingCorruption, edgeStoresRadialRing } from './RadialRingCore';
import { pinchedLoopsImplOrNull } from './PinchedLoopsCore';
import { UNIT_ZERO, UNIT_ZERO_SQ } from '../math/tolerances/basis';
import { LEGACY_LOOP_AREA_FLOOR_SQ, UNIT_NORMAL_LENGTH_SQ_BAND } from '../math/tolerances/halfEdge';
import { newFace as mintFace } from './KernelJournal';

// The loop-area floor lives in its own module so `PointLocation` can read it
// without importing this one (plan 132 W1: no runtime import cycles).
export {
    degenerateLoopAreaFloorSq,
    DETECT_FACE_AREA_CALIBRATION,
    LEGACY_PATH_NORMAL_AREA_SQ,
    PATH_NORMAL_AREA_CALIBRATION,
} from './DegenerateLoopFloor';
export type { DegenerateAreaCalibration } from './DegenerateLoopFloor';

/**
 * The historical ABSOLUTE degenerate-loop floor on `|Newell|²` (`[L⁴]`),
 * before ADR-083. `AREA_REL` is calibrated to reproduce it at unit extent.
 * @internal
 */
export const LEGACY_DEGENERATE_AREA_SQ = LEGACY_LOOP_AREA_FLOOR_SQ;

/**
 * How close to 1 a `computePathNormal` result's `lengthSq`
 * must sit before it may be read as a **cosine**.
 *
 * DIMENSIONLESS (ADR-083 D1): this compares a squared unit-vector length
 * against 1, so it is a pure float-noise band and stays ABSOLUTE — it must
 * NOT be routed through `scaleFor`. `normalize()` lands within a few ULP of
 * 1, so `1e-6` is many orders above the noise and many orders below either
 * sentinel tail (0 at the low end; ≥ 4 at the high end for a sub-floor loop
 * at site scale). It is a discriminator between "was normalized" and "was
 * not", not a tolerance on any geometric quantity.
 * @internal
 */
const UNIT_NORMAL_LENGTHSQ_BAND = UNIT_NORMAL_LENGTH_SQ_BAND;

/**
 * The cosine below which a neighbor across a candidate loop's edge faces
 * the other way flat against it (within about a degree): the loop is
 * folded back over that face (`detectFace`). A hinge of any real dihedral,
 * such as the 22° wedge in `HandDrawnSolids.test.ts`, stays above it.
 */
const FOLDED_BACK_COS = -0.9998;

/**
 * Is a `computePathNormal` result a genuine UNIT normal (and so
 * readable as a cosine), or the un-normalized sentinel it returns for a
 * sub-floor loop?
 *
 * Exported so the regression can exercise the REAL predicate rather than a
 * copy of it: an in-test reimplementation passes even when the production
 * guard is wrong, which is coverage in appearance only.
 *
 * The test is deliberately SYMMETRIC. The low tail (`lengthSq → 0`, a
 * collinear loop) collapses a dot product toward zero so an anti-parallel
 * check silently misses; the high tail (`lengthSq ≥ 4`, a thin loop at site
 * scale, reachable only since an earlier change made the floor scale-relative) AMPLIFIES
 * it so a nearly-coplanar neighbor reads as anti-parallel. Both are
 * sentinels; only a unit vector is a cosine.
 * @internal
 */
export function isUnitLengthNormal(lengthSq: number): boolean {
    return Math.abs(lengthSq - 1) <= UNIT_NORMAL_LENGTHSQ_BAND;
}

/**
 * Walk the `.next` chain from `startEdge` until it returns to `startEdge`.
 *
 * Returns the closed loop's half-edges in walk order, or `null` when the
 * chain runs into a null `.next` (an open loop) or exceeds
 * {@link HalfEdgeMesh.loopWalkBound} — the same bounded-walker discipline
 * as {@link HalfEdgeMesh.walkFaceLoop}, except that this one runs BEFORE a
 * face exists and so cannot go through the face-loop accessors.
 *
 * The bound is the mesh's half-edge count, so it never cuts a long loop
 * short. The step is not one-to-one (at a detached wire it steps over to
 * the threaded successor), so a walk can enter a circuit that misses
 * `startEdge`: past {@link SEEN_AFTER} steps it stops at the first repeat
 * (it ran to the bound: ABC 00067941, 6,232 walks of ~460k steps).
 * This walk once used a fixed 50, so no face of more than 50
 * edges could ever be detected.
 *
 * One walker, two callers: {@link detectFace} consumes it to decide what to
 * mint, and {@link detectFacePair} peeks with it to decide WHICH SIDE to
 * mint first. They must agree about what loop a half-edge sits on, so they
 * share the walk rather than each keeping a copy of it.
 * @internal
 */
export function walkCandidateLoop(
    mesh: HalfEdgeMesh,
    startEdge: HalfEdge,
): HalfEdge[] | null {
    const path: HalfEdge[] = [];
    let curr = startEdge;
    const maxSteps = mesh.loopWalkBound();
    let seen: Set<HalfEdge> | null = null; // Kept past SEEN_AFTER steps.
    for (let i = 0; i < maxSteps; i++) {
        path.push(curr);
        if (seen) seen.add(curr);
        else if (path.length === SEEN_AFTER) seen = new Set(path);
        const nxt = candidateLoopSuccessor(curr);
        if (!nxt) return null; // Open loop.
        curr = nxt;
        if (curr === startEdge) return path;
        if (seen?.has(curr)) return null; // A circuit that misses `startEdge`.
    }
    return null; // Step cap — a corrupt chain; treat as not closed.
}

/** Steps after which {@link walkCandidateLoop} keeps the half-edges walked. */
const SEEN_AFTER = 256;

/**
 * ADR-109 phase 4 — the step of a candidate-loop walk, read off the
 * stored vertex ring: the half-edge that leaves the vertex `h` arrives
 * at next after `h.twin` in that vertex's ring (`h.twin.rotationNext`),
 * the classic face traversal of an embedding.
 *
 * Wherever the ring and the threading agree this is `h.next` (the ring
 * rule is `x.rotationNext === x.twin.next`, so `h.twin.rotationNext ===
 * h.next`): every face loop, and every wire still threaded into one.
 * They differ exactly at a DETACHED wire (`isDetachedWire`), which is
 * in the ring and in no `.next` chain. A walk that arrives along a
 * half-edge with no face may turn into one, so a cycle made of detached
 * wires is found as any other cycle is. A walk along a face's loop (a
 * half-edge with a face) does not leave that loop: a detached wire at a
 * closed corner runs through a solid, between two of the corner's
 * faces, and is not part of either face's boundary (a slit or bridge
 * lying in the face is not either). There it steps over the detached
 * wires to the threaded successor, which is `h.next`.
 *
 * Exported for the tests.
 *
 * @internal
 */
export function candidateLoopSuccessor(h: HalfEdge): HalfEdge | null {
    const t = h.twin;
    if (!t) return h.next;
    const r = t.rotationNext;
    // A ring entry that was never written (a hand-wired fixture) reads
    // the threading, as the walk always did.
    if (!r) return h.next;
    if (h.face !== null && isDetachedWire(r)) return threadedSuccessor(t);
    return r;
}

/**
 * ADR-109 phase 4 — write the threading through every vertex of `loop`
 * from the stored ring, leaving the ring as it is
 * (`threadVertexFromRing`). Called once a loop found through detached
 * wires has been given a face: its half-edges are no longer detached and
 * must be in `.next` chains (the face's loop, and the boundary on the
 * other side). O(Σ degree).
 */
function threadLoopFromRing(mesh: HalfEdgeMesh, loop: readonly HalfEdge[]): void {
    const bound = mesh.loopWalkBound();
    const seen = new Set<Vertex>();
    for (const e of loop) {
        if (seen.has(e.vertex)) continue;
        seen.add(e.vertex);
        threadVertexFromRing(e.vertex, bound, 'detectFace');
    }
}

/**
 * The points of a candidate loop with each ARC edge sampled along its
 * curve (16 samples per half turn), in loop order — or `null` when no edge
 * of the loop is an arc (the corners are then the loop exactly).
 */
function arcDensifiedLoop(path: readonly HalfEdge[]): Vector3[] | null {
    if (!path.some((e) => e.curve.type === 'arc')) return null;
    const out: Vector3[] = [];
    for (const e of path) {
        const origin = e.twin?.vertex.position;
        if (e.curve.type === 'arc' && origin) {
            const arc = e.curve;
            const count = Math.max(2, Math.ceil(Math.abs(arc.sweepAngle) / (Math.PI / 16)));
            const forward = pointOnArc(arc, 0).distanceToSquared(origin) <= pointOnArc(arc, 1).distanceToSquared(origin);
            for (let j = 1; j < count; j++) out.push(pointOnArc(arc, forward ? j / count : 1 - j / count));
        }
        out.push(e.vertex.position.clone());
    }
    return out;
}

/**
 * The plane of a FLAT candidate loop, for the outer-boundary rule in
 * {@link detectFace}: `null` when the loop is not flat to within the
 * kernel's planarity band at its own scale. `holds(points)` asks whether
 * other points (a neighboring face's boundary) lie in that plane, to the
 * band of the loop and those points together.
 */
class OutlinePlane {
    private readonly origin: Vector3;
    private readonly normal: Vector3;
    private readonly points: readonly Vector3[];

    private constructor(origin: Vector3, normal: Vector3, points: readonly Vector3[]) {
        this.origin = origin;
        this.normal = normal;
        this.points = points;
    }

    static of(points: readonly Vector3[], unitNormal: Vector3): OutlinePlane | null {
        if (points.length < 3 || !isUnitLengthNormal(unitNormal.lengthSq())) return null;
        const origin = new Vector3();
        for (const p of points) origin.add(p);
        origin.multiplyScalar(1 / points.length);
        const band = planarityBand(scaleFor(points), getPlanarityRel());
        for (const p of points) {
            if (Math.abs(p.clone().sub(origin).dot(unitNormal)) > band) return null;
        }
        return new OutlinePlane(origin, unitNormal, points);
    }

    holds(others: readonly Vector3[], rel = getPlanarityRel()): boolean {
        const band = planarityBand(scaleFor([...this.points, ...others]), rel);
        return others.every((p) => Math.abs(p.clone().sub(this.origin).dot(this.normal)) <= band);
    }
}

/**
 * Does a candidate loop's boundary, its arcs sampled along their curves,
 * lie in one plane? (Corners in a plane with arcs bowing out of it bound a
 * curved face: a rail pair's wall.)
 */
function boundaryIsFlat(path: readonly HalfEdge[]): boolean {
    const dense = arcDensifiedLoop(path);
    return !dense || OutlinePlane.of(dense, newellOfPoints(dense).normalize()) !== null;
}

/**
 * Do a candidate loop's free curves (a Bézier, an ellipse) bow out of its
 * corners' plane by more than a planar face may (`FACE_PLANARITY_REL`)?
 * {@link boundaryIsFlat} holds a loop to the ranking band, under which a
 * short piece of a curve swept straight (the fin a Sweep raises on it) is
 * read as flat and left to the plane's arrangement, which cannot fill a
 * loop whose edges leave the plane (2026-11-30).
 */
function freeCurvesLeavePlane(path: readonly HalfEdge[]): boolean {
    const curves = path.filter((e) => e.curve.type !== 'line' && e.curve.type !== 'arc' && e.twin);
    if (curves.length === 0) return false;
    const corners = arcDensifiedLoop(path) ?? path.map((e) => e.vertex.position);
    const plane = OutlinePlane.of(corners, newellOfPoints(corners).normalize());
    if (!plane) return true;
    return !plane.holds(curves.flatMap((e) => sampleHalfEdgeAtParameters(e, [0.25, 0.5, 0.75])), FACE_PLANARITY_REL);
}

/** The (unnormalized) Newell vector of a closed polygon. */
function newellOfPoints(points: readonly Vector3[]): Vector3 {
    const n = new Vector3();
    for (let i = 0; i < points.length; i++) {
        const a = points[i];
        const b = points[(i + 1) % points.length];
        n.x += (a.y - b.y) * (a.z + b.z);
        n.y += (a.z - b.z) * (a.x + b.x);
        n.z += (a.x - b.x) * (a.y + b.y);
    }
    return n;
}

/**
 * Are a candidate loop's vertices coplanar, to within a band proportional
 * to the loop's OWN extent?
 *
 * Deliberately scale-relative, and only ever used to RANK two
 * candidates. A world-unit band here would be the host's absolute
 * axis-gate trap again — a 0.05-style absolute gate silently stops discriminating
 * once the model is a building rather than a unit cube.
 *
 * Returns `true` for anything it cannot judge (fewer than 4 corners — a
 * triangle is always planar; a degenerate Newell normal). "Cannot judge"
 * must read as planar so an unjudgeable loop never DEMOTES its side: the
 * ordering below only ever reorders when exactly one side is non-planar,
 * so an honest abstention leaves the legacy order intact.
 * @internal
 */
export function candidateLoopIsPlanar(mesh: HalfEdgeMesh, loop: HalfEdge[]): boolean {
    if (loop.length < 4) return true;
    const vertices = loop.map((e) => e.vertex);
    const positions = vertices.map((v) => v.position);
    const normal = mesh.computePathNormal(vertices);
    if (!isUnitLengthNormal(normal.lengthSq())) return true; // Degenerate — abstain.

    const band = planarityBand(scaleFor(positions), getPlanarityRel());
    const planePoint = positions[0];
    for (let i = 1; i < positions.length; i++) {
        if (Math.abs(positions[i].clone().sub(planePoint).dot(normal)) > band) return false;
    }
    return true;
}

/**
 * Run {@link detectFace} on both half-edges of a newly created edge, in the
 * order that gives the better face.
 *
 * ## Why the order is load-bearing
 *
 * `detectFace` does not search for the minimal cycle — it follows the
 * `.next` chain it is handed. Closing a new edge can therefore offer TWO
 * different loops, one per side, and the first call to mint wins outright:
 * once it assigns a face to every half-edge of its loop, the second call
 * sees all its own twins carrying faces and rejects its loop as an outer
 * boundary ("Ignored outer boundary loop"). Whichever side ran first
 * decides the model.
 *
 * Until now that was `h1` then `h2` — i.e. the direction the user happened
 * to DRAW the edge in. Closing a wall by drawing downwards from the eaves
 * to the floor corner minted the six-edge cycle that runs the long way
 * round the outside of the box; drawing the same wall upwards minted the
 * planar quad. Same geometry, same fan order at the corner, opposite
 * result, and `validateMesh` clean either way — so nothing downstream
 * caught it.
 *
 * ## What this changes, and what it deliberately does not
 *
 * The rule is the classic planar-subdivision answer: of the two loops a
 * new edge can close, the SHORTER cycle is the face, and the longer one
 * is the boundary around it. Loop length is the primary key; planarity
 * breaks a tie, which is the only case where two loops of the same size
 * are not interchangeable. Equal length and equal planarity keeps the
 * historical `h1`-then-`h2` order, so the ordinary face split — where
 * both sides are the same size and both mint regardless of order — is
 * untouched.
 *
 * Ordering is all this does. A side whose loop is open, over the step
 * cap, or shorter than three edges is not a candidate at all and the
 * historical order stands. Neither loop is REJECTED here: a loop that
 * should not become a face is still rejected by `detectFace`'s own
 * cascade, and because both sides are always visited, a shorter loop
 * that the cascade turns down leaves the longer one free to mint.
 *
 * In particular non-planar loops are deprioritized at equal length,
 * never refused. They are legitimate output in this kernel (ADR-003: an
 * n-gon > 4 auto-folds when its corners are not coplanar), so the rule
 * is "prefer the planar one when there IS one", never "refuse the skew
 * one".
 *
 * @internal
 */
export function detectFacePair(
    mesh: HalfEdgeMesh, h1: HalfEdge, h2: HalfEdge, beforeSecond?: (second: HalfEdge) => void,
): void {
    const [first, second] = preferSecondSide(mesh, h1, h2) ? [h2, h1] : [h1, h2];
    detectFace(mesh, first);
    beforeSecond?.(second);
    detectFace(mesh, second);
}

/**
 * Should `h2`'s loop be minted before `h1`'s?
 *
 * Only when both sides close a mintable loop (closed, at least three
 * edges) and `h2`'s is the better face: strictly shorter, or the same
 * length and planar where `h1`'s is not. Anything else — including both
 * being equally good — leaves the historical order alone.
 */
function preferSecondSide(mesh: HalfEdgeMesh, h1: HalfEdge, h2: HalfEdge): boolean {
    const loop1 = walkCandidateLoop(mesh, h1);
    const loop2 = walkCandidateLoop(mesh, h2);
    if (loop1 === null || loop2 === null) return false;
    if (loop1.length < 3 || loop2.length < 3) return false;

    if (loop2.length !== loop1.length) return loop2.length < loop1.length;
    return !candidateLoopIsPlanar(mesh, loop1) && candidateLoopIsPlanar(mesh, loop2);
}

let planarDetectionOff = 0;

/**
 * Run `fn` with {@link detectFace} making no face on a flat loop (ADR-080
 * W23): the legacy cutter's line draw, whose flat loops the arrangement
 * fills after it (`ArrangementFaceSync.fillDrawnLoops`). A loop that is
 * not flat is still detected: an n-gon whose corners do not lie in one
 * plane folds (ADR-003), and no plane's arrangement holds it. `skipped`,
 * when given, collects the half-edges of the flat loops left, in the
 * order they were asked for.
 * @internal
 */
export function withoutPlanarFaceDetection<T>(fn: () => T, skipped?: HalfEdge[]): T {
    planarDetectionOff++;
    const outer = skippedDetections;
    if (skipped) skippedDetections = skipped;
    try {
        return fn();
    } finally {
        planarDetectionOff--;
        skippedDetections = outer;
    }
}

/** Where {@link detectFace} records the flat loops it was asked for and left. */
let skippedDetections: HalfEdge[] | null = null;

/** Fills the flat loops a draw closed from a plane's arrangement (`ArrangementFaceSync.fillDrawnLoops`). */
type PlanarLoopFill = (mesh: HalfEdgeMesh, drawn: readonly HalfEdge[], curved: boolean, oneSide?: boolean) => void;
let planarLoopFill: PlanarLoopFill | null = null;

/** @internal The arrangement registers its fill when it loads. */
export function registerPlanarLoopFill(fill: PlanarLoopFill | null): void {
    planarLoopFill = fill;
}

/**
 * Edges drawn with no planar face detection whose flat loops are still to
 * be filled ({@link finishArrangementFill}).
 * @internal
 */
export interface ArrangementFill {
    readonly drawn: { h: HalfEdge; curved: boolean }[];
    /** The half-edges of the flat loops detection was asked for and left. */
    readonly skipped: HalfEdge[];
}

/**
 * A fill to draw into, or `null` before the arrangement has loaded (draw
 * as before).
 * @internal
 */
export function beginArrangementFill(): ArrangementFill | null {
    return planarLoopFill ? { drawn: [], skipped: [] } : null;
}

/**
 * Run `draw` (an edge maker) with no planar face detection, its edges kept
 * in `fill`. `curved`: they are curves (the fill also takes a loop with
 * wires lying in it, or round a solid's cap).
 * @internal
 */
export function drawIntoFill(fill: ArrangementFill, draw: () => HalfEdge[], curved: boolean): HalfEdge[] {
    const drawn = withoutPlanarFaceDetection(draw, fill.skipped);
    for (const h of drawn) fill.drawn.push({ h, curved });
    return drawn;
}

/**
 * Fill the flat loops `fill`'s edges closed from the arrangement (ADR-080
 * W23); a flat loop a draw asked detection for that the fill left is
 * offered to the fill again one side at a time, as {@link detectFace}
 * does.
 * @internal
 */
export function finishArrangementFill(mesh: HalfEdgeMesh, fill: ArrangementFill): void {
    const fillLoops = planarLoopFill;
    if (!fillLoops) return;
    const alive = (curved: boolean) => fill.drawn.filter((d) => d.curved === curved && mesh.halfEdges.get(d.h.id) === d.h).map((d) => d.h);
    fillLoops(mesh, alive(false), false);
    fillLoops(mesh, alive(true), true);
    for (const h of fill.skipped) {
        if (mesh.halfEdges.get(h.id) !== h || h.face) continue;
        // (Not the other side of a face the fill made: an open sheet's outside.)
        const path = walkCandidateLoop(mesh, h);
        const back = path?.[0]?.twin?.face;
        if (back && path!.every((e) => e.twin?.face === back)) continue;
        // (A loop the plane's arrangement could not fill because its
        // curves leave the plane is detected as the curved face it is.)
        detectFace(mesh, h, path !== null && freeCurvesLeavePlane(path));
    }
}

/**
 * {@link drawIntoFill} and {@link finishArrangementFill} for one draw;
 * before the arrangement has loaded, `draw` as it is (its flat loops get
 * no face).
 * @internal
 */
export function drawFilledFromArrangement(mesh: HalfEdgeMesh, draw: () => HalfEdge[], curved: boolean): HalfEdge[] {
    const fill = beginArrangementFill();
    if (!fill) return draw();
    const drawn = drawIntoFill(fill, draw, curved);
    finishArrangementFill(mesh, fill);
    return drawn;
}

/**
 * Run `detect` (the kernel's detection pair for a new edge) with the
 * edge's kind known to the fill (ADR-080 W23): each side's flat loop is
 * filled from the arrangement as detection reaches it, the fill told
 * whether the edge is a curve (`curved`: it then also takes a loop with
 * wires lying in it, or round a solid's cap). Inside a fill, `detect` as
 * it is.
 * @internal
 */
export function detectFromArrangement(curved: boolean, detect: () => void): void {
    if (planarDetectionOff > 0 || !planarLoopFill || fillFirst !== null) {
        detect();
        return;
    }
    fillFirst = { curved };
    try {
        detect();
    } finally {
        fillFirst = null;
    }
}

/** Inside {@link detectFromArrangement}: whether the edge being detected is a curve. */
let fillFirst: { curved: boolean } | null = null;

/**
 * Walks the next-pointer loop starting from the given half-edge to
 * detect whether a closed face boundary has formed.
 *
 * If a valid closed loop of three or more edges is found, a new Face
 * is created and assigned. Degenerate zero-area loops and outer-boundary
 * loops (detected via anti-parallel normal check) are rejected.
 *
 * @param mesh - The mesh whose topology is walked and mutated.
 * @param startEdge - The half-edge from which to begin the loop walk.
 * @param notFlat - Skip the flat-loop hand-off to the arrangement: the loop is known not to be flat ({@link freeCurvesLeavePlane}).
 * @internal
 */
export function detectFace(mesh: HalfEdgeMesh, startEdge: HalfEdge, notFlat = false): void {
    // Walk the loop from startEdge
    // If we close the loop, create a face.

    const path = walkCandidateLoop(mesh, startEdge);
    // ADR-080 W23: a flat loop is the arrangement's to fill, never this
    // cascade's. Under `withoutPlanarFaceDetection` the draw fills it
    // once it is made; otherwise this side is filled now, in the order
    // detection takes the sides. (Not a walk out along wires and back,
    // which has no area; nor the other side of one face, a sheet's
    // outside: nothing to fill.)
    if (!notFlat && path !== null && path.length >= 3 && candidateLoopIsPlanar(mesh, path) && boundaryIsFlat(path)) {
        if (loopIsDegenerate(mesh, path)) return;
        if (planarDetectionOff > 0) {
            skippedDetections?.push(startEdge);
            return;
        }
        if (planarLoopFill && startEdge.face === null
            && !(path[0].twin?.face && path.every((e) => e.twin?.face === path[0].twin!.face))) {
            planarLoopFill(mesh, [startEdge], fillFirst?.curved ?? path.some((e) => e.curve.type !== 'line'), true);
        }
        return;
    }
    const oldFaces = new Set<string>();
    if (path) for (const e of path) { if (e.face) oldFaces.add(e.face.id); }

    if (path !== null && path.length >= 3) {
        // Reject loops that traverse both sides of any edge.
        //
        // A valid simple face boundary never contains both a
        // half-edge AND its twin. If it does, the loop has taken
        // a U-turn through a wire stub or self-touching edge —
        // topologically a closed cycle, but geometrically a
        // pinched region with a spurious boundary.
        //
        // Concrete case: after `makeFaceEdgeWithCrossings` draws
        // a line across a triangle (wires at both endpoints +
        // crossing segments inside), `makeFaceEdge(lastCrossing,
        // vR)` fires `detectFace` and can find a large closed
        // loop that walks the outer boundary of the triangle +
        // both wire edges (going out via one wire half-edge and
        // back via its twin). That loop has twin-pairs and is
        // NOT a meaningful face — it's the ambient boundary
        // detouring through the dangling wires. Reject it.
        //
        // NOTE (2026-05-20, investigation): the review
        // diagnosed missing minimal regions in dense arc tangles
        // as living inside slit-containing cycles that this
        // check rejects. Two repair attempts (balanced-bracket
        // relaxation here, and post-`splitFace` sub-splice +
        // face reassignment) both regressed `Pentagram.test.ts`
        // / `SortEdgesAtVertex.sectorCycle.test.ts` respectively
        // because the kernel's mid-construction state legitimately
        // contains twin-pair patterns that are indistinguishable
        // from the pathological arc-tangle pattern by the local twin-pair
        // signature alone. A geometric discriminator (positive
        // interior-cycle area + face-bound non-promoted interior
        // edges) is the right direction for a follow-up.
        const pathEdgeSet = new Set<HalfEdge>();
        for (const e of path) pathEdgeSet.add(e);
        for (const e of path) {
            if (e.twin && pathEdgeSet.has(e.twin)) {
                halfEdgeDebug(
                    `Ignored loop containing edge ${e.id} and its twin ${e.twin.id} ` +
                    `(self-traversing boundary via wire U-turn)`
                );
                return;
            }
        }

        // Check for Degenerate Area (Zero Area Loops)
        // A closed loop that backtracks (e.g. A->B->C->B->A) will have near-zero area.
        // We use Newell's method vector magnitude as a proxy for area (Area = magnitude/2).
        const vertices = path.map(e => e.vertex);
        // A loop with an arc in it is measured along the arc, not across
        // its chord: the band between an arc and its concentric copy
        // (an Offset of a half-circle) has all four corners on one line
        // and zero corner area, yet a real face (2026-10-04).
        const dense = path.length >= 3 ? arcDensifiedLoop(path) : null;
        const newellVector = dense ? newellOfPoints(dense) : newellOfPoints(vertices.map((v) => v.position));
        const areaSq = newellVector.lengthSq(); // Actually proportional to area^2 * 4

        // ADR-083: the floor is scale-relative. `areaSq` carries [L⁴] (it is
        // `|Newell|² = (2·A)²`), so the dimensionally honest floor is
        // `(AREA_REL · L²)²` with `L` the LOOP's OWN AABB diagonal
        // (operand-first, ADR-083 D2) — see `AREA_REL`'s calibration note:
        // it reproduces this absolute `1e-10` exactly at unit loop extent.
        // A zero-extent loop (`L = 0` — every vertex coincident) is
        // degenerate by construction, so its floor is `+Infinity`, which
        // reproduces the historical verdict (`0 < 1e-10`).
        const areaFloorSq = degenerateLoopAreaFloorSq(dense ?? vertices.map(v => v.position));

        if (areaSq < areaFloorSq) { // Epsilon check
            halfEdgeDebug(
                `Ignored degenerate face loop(AreaSq: ${areaSq}, floor: ${areaFloorSq})`,
            );
            return;
        }

        // A loop through a vertex twice is closed only as an outline with
        // holes touching it (validator rule 32, `PinchedLoops.ts`). Two
        // regions joined at a corner, or one folded through a corner (an
        // opening that runs from a top face down a tunnel wall), are not a
        // face (ADR-110 ruling 5): the closing edge stays a wire. (The
        // reading is lazy; before it has loaded, the loop is closed.)
        const pinch = pinchedLoopsImplOrNull()?.candidateLoopPinch(path) ?? null;
        if (pinch) {
            halfEdgeDebug(`Ignored pinched loop (${path.length} edges, ${pinch})`);
            return;
        }

        // H2 guard (ADR-006): `makeFaceEdge` fires `detectFace` on
        // both sides of a newly closed loop. If the first call routed
        // this loop as an inner hole of an enclosing face (punchHole
        // assigns `face = enclosing` on the twin chain), the companion
        // call on the twin side would otherwise:
        //   - see all path edges assigned to the enclosing face,
        //   - add that face to `oldFaces`,
        //   - create a new face for this direction,
        //   - delete the enclosing face that just absorbed the hole.
        // Skip the redetection: if any existing face already lists an
        // edge from this path as one of its inner loops, bail out.
        //
        // The companion call can also land on the side that already IS a
        // face: when H2 routing below mints the pane on the twin cycle
        // (so it winds like its host), the drawn cycle becomes the hole
        // and the twin side's call walks the pane's own outer loop.
        // Re-minting that would only swap the pane for an identical face
        // under a new id, so skip a path that already IS one face's outer
        // loop, every edge labeled with it. (Not merely a path through a
        // face's `outerLoop`: mid-construction, e.g. an arc chain, a stale
        // face's loop can carry other faces' labels, and re-minting is
        // what repairs them — an earlier fixture.)
        const pathSet = new Set(path);
        for (const oldId of oldFaces) {
            const oldFace = mesh.faces.get(oldId);
            if (!oldFace) continue;
            if (
                oldFace.innerLoops.some(h => pathSet.has(h))
                || (oldFace.outerLoop && pathSet.has(oldFace.outerLoop) && path.every(e => e.face === oldFace))
            ) {
                halfEdgeDebug(`detectFace: path is already a loop of face ${oldId}, skipping`);
                return;
            }
        }

        // Outer Boundary Rejection
        // The outer boundary of a flat mesh has a normal anti-parallel to the inner faces.
        // Key insight: a TRUE outer boundary has ALL twin edges facing existing faces
        // (it wraps around the entire mesh). A face-split loop has at least one edge
        // whose twin has no face (the newly-created edge). We use this to distinguish.
        //
        // The last face of a closed shell has a face across every edge
        // too, so the rule tests it, and a neighbor across an acute
        // dihedral (under ~84°) faces more than ~96° away from it: a
        // tetrahedron's fourth face was refused in every draw order.
        // What tells the two apart is that a flat mesh's outline lies IN
        // the plane of the faces inside it. So when the candidate is flat,
        // an anti-parallel neighbor is evidence of an outline only when
        // it lies in the candidate's plane (`OutlinePlane`). A candidate
        // that is not flat keeps the angle test alone: the boundary of a
        // folded sheet (two triangles on a hinge) is a skew loop around
        // faces that are not in its plane, and is still an outline.
        const newFaceNormal = newellVector.clone().normalize();
        // A face with a face across every edge may close a shell.
        let closesEveryEdge = false;
        // ... and one the angle test alone would have refused is a lid.
        let angleOnlyAntiParallel = 0;

        if (oldFaces.size === 0) {
            let antiParallelCount = 0;
            // Neighbors in the loop's plane facing exactly away from it.
            let foldedBackCount = 0;
            let neighborsWithFace = 0;
            const outline = OutlinePlane.of(dense ?? vertices.map(v => v.position), newFaceNormal);
            const inOutlinePlane = new Map<Face, boolean>();
            const neighbourInOutlinePlane = (face: Face): boolean => {
                if (outline === null) return true;
                let inside = inOutlinePlane.get(face);
                if (inside === undefined) {
                    const loop = mesh.getFaceEdges(face, 'outer');
                    const points = (loop.length >= 3 ? arcDensifiedLoop(loop) : null)
                        ?? mesh.getFaceVertices(face).map(v => v.position);
                    inside = outline.holds(points);
                    inOutlinePlane.set(face, inside);
                }
                return inside;
            };
            // One normal per neighboring FACE, not per
            // edge. The outer side of a freshly-closed N-gon has all N
            // twins on the SAME face, so recomputing its normal per edge
            // is O(N²); with the loop no longer capped at 50 edges that
            // is the difference between linear and quadratic closure.
            // `null` records a neighbor with fewer than 3 vertices.
            const neighborNormals = new Map<Face, Vector3 | null>();
            const neighborNormalOf = (face: Face): Vector3 | null => {
                let n = neighborNormals.get(face);
                if (n === undefined) {
                    const neighborVertices = mesh.getFaceVertices(face);
                    // A neighbor with an arc is measured along it, as the
                    // candidate loop is (see `arcDensifiedLoop`).
                    const neighborLoop = neighborVertices.length >= 3 ? mesh.getFaceEdges(face, 'outer') : [];
                    const denseNeighbor = neighborLoop.length >= 3 ? arcDensifiedLoop(neighborLoop) : null;
                    if (denseNeighbor) {
                        const raw = newellOfPoints(denseNeighbor);
                        n = raw.lengthSq() < degenerateLoopAreaFloorSq(denseNeighbor) ? raw : raw.normalize();
                    } else {
                        n = neighborVertices.length >= 3 ? mesh.computePathNormal(neighborVertices) : null;
                    }
                    neighborNormals.set(face, n);
                }
                return n;
            };

            for (const edge of path) {
                if (edge.twin && edge.twin.face) {
                    neighborsWithFace++;
                    const neighborNormal = neighborNormalOf(edge.twin.face);
                    if (neighborNormal !== null) {
                        // `computePathNormal` returns the RAW un-normalized
                        // Newell vector when the loop's area is below its
                        // degeneracy floor, so `neighborNormal` is only a unit
                        // vector when the neighbor has real area. The
                        // `length >= 3` precheck above is a VERTEX COUNT and
                        // does not imply that: a 3+ vertex collinear (zero-area)
                        // loop passes it at any scale. Dotting the sentinel collapses
                        // the product toward 0, the `< -0.1` anti-parallel test
                        // silently misses, the outer-boundary rejection below
                        // does not fire, and a SPURIOUS second face is minted on
                        // the back of the loop — surfacing far away as the throw from `addCuboidShell`. An earlier change made
                        // the floor scale-relative, which moved the trigger but
                        // left this check unguarded. Skip a degenerate neighbor
                        // rather than reading a direction it does not carry: it
                        // contributes no evidence either way, and `neighborsWithFace`
                        // deliberately still counts it, so an inconclusive
                        // neighbor cannot turn into a false *rejection* either.
                        //
                        // The test is "was this actually normalized", and it is
                        // deliberately SYMMETRIC rather than `< 1`. Since
                        // the floor is scale-relative, so a sub-floor raw vector
                        // at site scale can have |N|² well ABOVE 1 (floor
                        // (AREA_REL·L²)² is ~100 at L≈1e3) — dotting that would
                        // AMPLIFY the product and could trip `< -0.1` on a
                        // neighbor that is not anti-parallel at all, i.e. a
                        // false rejection of a legitimate face. Both tails are
                        // sentinels; only a genuine unit vector is a cosine.
                        if (!isUnitLengthNormal(neighborNormal.lengthSq())) {
                            continue;
                        }
                        const cos = newFaceNormal.dot(neighborNormal);
                        if (cos < -0.1) {
                            angleOnlyAntiParallel++;
                            if (neighbourInOutlinePlane(edge.twin.face)) {
                                antiParallelCount++;
                                if (cos < FOLDED_BACK_COS) foldedBackCount++;
                            }
                        }
                    }
                }
            }

            // Only reject if EVERY edge has a twin with a face AND at least one is anti-parallel.
            // This catches true outer boundaries while allowing face-split loops through.
            if (neighborsWithFace === path.length && antiParallelCount > 0) {
                halfEdgeDebug(`Ignored outer boundary loop (all ${path.length} twins have faces, ${antiParallelCount} anti-parallel)`);
                return;
            }
            closesEveryEdge = neighborsWithFace === path.length;
            // Fuzz pin `circle-after-vertex-erase-null-label`: a loop with
            // a face across one of its edges that lies flat in the loop's
            // plane and faces the other way is that face's own region
            // walked from the other side (a lens through a disc's long arc,
            // whose other side is open). It is not a face: minting it
            // stacks a second, opposed face on the first.
            if (foldedBackCount > 0) {
                halfEdgeDebug(`Ignored loop folded back over a face in its plane (${foldedBackCount} opposed)`);
                return;
            }
        }

        // Supergraph-cycle rejection for self-intersecting
        // line authorings. The existing "Outer Boundary Rejection" above
        // catches the case where a candidate cycle is the outer hull of
        // an already-built planar mesh (all twins point inward toward
        // existing faces). It misses the dual case: a self-intersecting
        // input (e.g. a 5-segment pentagram) whose cycle finder lands on
        // the SILHOUETTE of the planar subdivision before / instead of
        // the minimal tip-triangle cycle. There the silhouette path's
        // twins point OUTWARD (face=null on the unbounded-exterior
        // side), so `neighborsWithFace === 0` and the anti-parallel
        // check never fires — yet the cycle wraps around the other
        // minimal faces of the subdivision.
        //
        // The geometrically robust signature of such a supergraph cycle
        // is: **another half-edge in the mesh has both endpoints on the
        // candidate cycle's vertex set and its midpoint strictly inside
        // the cycle's tangent-plane polygon**, while not being part of
        // the cycle's path. For a true minimal face this never holds —
        // a minimal face's boundary is closed off from its interior; no
        // other mesh edge can connect two of its boundary vertices and
        // pass through its interior.
        //
        // Reference: de Berg et al., *Computational Geometry: Algorithms
        // and Applications*, §2.4 — the DCEL induced by a set of
        // segments contains exactly the minimal planar regions; the
        // unbounded face and any non-minimal silhouettes are suppressed.
        if (cycleEnclosesInteriorChord(mesh, path, newFaceNormal)) {
            halfEdgeDebug(
                `Ignored supergraph cycle (${path.length} edges) — interior contains an unrelated chord`,
            );
            return;
        }

        // ADR-006 H2: decide hole routing BEFORE minting, because it
        // decides which side of the loop the new face goes on (see
        // `findHoleRoutingHost`).
        let faceLoop = path;
        let holeStart: HalfEdge | null = null;
        const holeHost = findHoleRoutingHost(mesh, path, vertices, oldFaces);

        // A loop whose corners are off one plane is no face here, unless it
        // is a quad that can be ruled (ADR-003: an n-gon is `planar` only
        // while it is coplanar; a quad that is not ruled has no other
        // kind). The legacy cutter closed such loops across two planes (a
        // rectangle stood up across a ground face, its far side joined to
        // the ground face's split edge) into one "planar" face that only
        // validator rule 24 sees: the closing edge stays a
        // wire, as a corner-only contact does. A loop routed as a hole lies
        // on its host and is judged by the host's surface (an inner loop on
        // a ruled patch follows its twist). The arcs count too, not only
        // the corners: a closed arc at one corner of a flat loop (a circle
        // standing up from the corner of a rectangle drawn from it) is off
        // the loop's plane though every corner is on it.
        if (!holeHost && !(path.length === 4 && mesh.canBeRuledQuad(path))
            && ((path.length >= 4 && !candidateLoopIsPlanar(mesh, path)) || !boundaryIsFlat(path))) {
            halfEdgeDebug(`Ignored non-coplanar loop (${path.length} edges)`);
            return;
        }

        if (holeHost) {
            holeStart = path[0].twin!;
            // The pane must wind like its host so the host's inner loop
            // winds against it (ADR-006). The drawn direction decides
            // nothing: a loop running against its host puts the pane on
            // the twin cycle and the drawn cycle becomes the hole.
            if (inscribedLoopRunsWithHost(mesh, holeHost, path) === false) {
                // Only when the twin cycle is exactly the twins of `path`
                // (no wire hanging off it would be walked into).
                const twinLoop = walkCandidateLoop(mesh, holeStart);
                if (twinLoop && twinLoop.length === path.length
                    && twinLoop.every(e => e.twin !== null && pathSet.has(e.twin))) {
                    faceLoop = twinLoop;
                    holeStart = path[0];
                }
            }
        }

        // Create Face. ADR-003: quads with 4 straight edges, OR
        // with exactly 2 straight rulings opposite a pair of
        // curved rails, can be ruled. Mixed loops with curved
        // edges in non-rail positions must be planar — the
        // validator's rule 7 rejects ruled surfaces whose rulings
        // are themselves curved. Mirrors the same
        // guard in `splitFace` (lines 3041, 3058) so both face-
        // construction paths share the same polarity.
        const newFace: Face = mintFace({
            id: newEntityId(),
            outerLoop: faceLoop[0],
            innerLoops: [], surface: faceLoop.length === 4 && mesh.canBeRuledQuad(faceLoop)
                ? makeQuadRuledSurface(faceLoop)
                : { kind: 'planar' },
        });
        mesh.faces.set(newFace.id, newFace);

        // Assign face to all edges.
        // ADR-109 phase 4: a loop the ring walk found through detached
        // wires (in no `.next` chain) is threaded now that it bounds a
        // face. Recorded before the labels change what is detached.
        const wasDetached = faceLoop.some(isDetachedWire);
        for (const e of faceLoop) {
            e.face = newFace;
        }
        if (wasDetached) threadLoopFromRing(mesh, faceLoop);
        // Indexed once the loop is threaded: before, a loop found through
        // detached wires has no `.next` chain to walk.
        mesh.indexFace(newFace);
        if (closesEveryEdge) {
            if (angleOnlyAntiParallel > 0) newFace.lid = true;
            editLane().noteClosingFace(mesh, newFace);
        }

        // Remove old faces that were consumed
        for (const oldId of oldFaces) {
            if (mesh.faces.has(oldId)) {
                mesh.spatialIndex.remove(oldId);
                mesh.faces.delete(oldId);
            }
        }

        if (holeHost && holeStart) {
            // Reassign the hole side from boundary to the enclosing face
            // and register it as an inner loop.
            mesh.punchHole(holeHost, holeStart);
            halfEdgeDebug(
                `Routed loop as inner hole of face ${holeHost.id} (new face ${newFace.id}).`
            );
        }

        halfEdgeDebug(`Detected generic face ${newFace.id} with ${path.length} edges. Removed ${oldFaces.size} old faces.`);
    }
}

/**
 * Whether `loop` (a face loop in order) encloses too little area to be a
 * face, by face detection's own floor (an arc measured along it).
 * @internal
 */
export function loopIsDegenerate(_mesh: HalfEdgeMesh, loop: readonly HalfEdge[]): boolean {
    const dense = loop.length >= 3 ? arcDensifiedLoop(loop) : null;
    const vertices = loop.map((e) => e.vertex);
    const newell = newellOfPoints(dense ?? vertices.map((v) => v.position));
    return newell.lengthSq() < degenerateLoopAreaFloorSq(dense ?? vertices.map((v) => v.position));
}

/**
 * The face a free loop (`loop`, a face loop in order, no face on either
 * side) lies inside and is a hole of, as face detection routes it
 * (ADR-006 H2), or `null`. With the host, whether the loop winds with it
 * (`false`: the pane belongs on the other halves).
 * @internal
 */
export function holeRoutingHostOf(mesh: HalfEdgeMesh, loop: readonly HalfEdge[]): { host: Face; runsWithHost: boolean } | null {
    const host = findHoleRoutingHost(mesh, loop, loop.map((e) => e.vertex), new Set());
    return host ? { host, runsWithHost: inscribedLoopRunsWithHost(mesh, host, loop) !== false } : null;
}

/**
 * ADR-006 H2: the face a newly closed loop should be routed into as a
 * hole, or `null`. A loop is routed when it is geometrically inside an
 * existing face's outer loop AND topologically disconnected from it (all
 * path twins are currently boundary — `face === null` — i.e., the drawn
 * loop hasn't touched any existing face's boundary). The result is:
 *   - a new face on one side of the loop (the drawn rectangle, which the
 *     user can click / extrude / materialize),
 *   - the enclosing face's active region trimmed to an annulus with the
 *     loop as a hole.
 * Which side becomes the face is decided by the caller, from the host's
 * orientation (`inscribedLoopRunsWithHost`), not from the draw direction.
 */
function findHoleRoutingHost(
    mesh: HalfEdgeMesh,
    path: readonly HalfEdge[],
    vertices: readonly Vertex[],
    oldFaces: ReadonlySet<string>,
): Face | null {
    if (!mesh.config.routeInscribedLoopsAsHoles) return null;
    // ADR-110 (plan 110 §0.2.2) — a use whose edge has another use is not
    // a sketch boundary: the loop is not a free sketch, nor is a face
    // with such an edge (an attached fin) a free sketch to route into.
    const allTwinsBoundary = path.every(
        e => e.twin !== null && e.twin.face === null && !edgeStoresRadialRing(e)
    );
    if (allTwinsBoundary && oldFaces.size === 0) {
        // Use `vertices[0].position` — a vertex guaranteed to
        // lie *on* the new loop — as the containment sample
        // point. The new loop is topologically disconnected
        // from the enclosing face's boundary (twins are all
        // face=null), so no vertex of the new loop can be on
        // the enclosing face's outer boundary: it is either
        // strictly inside or strictly outside. The
        // vertex-average centroid would fail this property for
        // non-convex new loops whose centroid can fall outside
        // the loop (and then outside a non-convex enclosing).
        const samplePoint = vertices[0].position;

        let enclosing: Face | null = null;
        holeRoutingScanStats.scans++;
        // The faces whose box may hold the point, kept between scans
        // (`FaceBoxIndex.ts`), in the map's order; or every face. Then a
        // cheap conservative box reject: it only drops faces the
        // containment test provably cannot accept, so the order and the
        // first match are unchanged. Without the two this scan is O(F)
        // loop walks per closed loop: O(N²) to author N separate faces.
        for (const f of enclosingFaceCandidates(mesh, samplePoint) ?? mesh.faces.values()) {
            if (!f.outerLoop) continue;
            holeRoutingScanStats.boxTests++;
            if (!faceMayContainPoint(samplePoint, f)) continue;
            holeRoutingScanStats.containmentTests++;
            // pointInFaceTrimmed handles both planar faces
            // (including arc edges in the 2D ray cast) and
            // ruled non-planar faces via UV-space inversion —
            // see ADR-008.
            if (mesh.pointInFaceTrimmed(samplePoint, f)) {
                enclosing = f;
                break;
            }
        }

        // A loop that shares a vertex with the outline of the face it lies
        // in touches that face's boundary there: it is a face beside the
        // face (two sheets meeting at a corner, a pinch the stored ring
        // holds), not a hole in it. The sample point is then on the
        // boundary, which `pointInFaceTrimmed` counts as inside. A loop
        // that touches one of the face's HOLES at a vertex is still a hole
        // (the two meet at a corner, one ring through it twice, validator
        // rule 32): declining it left its ring threaded into the hole with
        // no face.
        if (enclosing && loopSharesVertexWith(mesh, enclosing, vertices)) enclosing = null;

        if (enclosing) {
            // When the enclosing face is part
            // of a 3D solid (its outer-loop twins are
            // face-bound, not boundary), the new loop *might*
            // be either:
            //
            //   (a) An **inscribed loop** authored on the
            //       face's plane (Line-tool "draw a window on
            //       a wall"). Should hole-route as inner loop.
            //
            //   (b) A **disjoint shell base** that happens to
            //       overlap the enclosing face's plane (e.g.
            //       a second cuboid tool drag on the ground
            //       plane that overlaps the first cube's
            //       bottom by half). Should NOT hole-route —
            //       the caller's `closeBottomFromNullFaceLoop`
            //       expects the loop's twins to be boundary,
            //       not already-assigned to an enclosing face.
            //
            // Discriminator: an inscribed loop has **every**
            // vertex strictly inside the enclosing face's
            // outer boundary. A disjoint-shell base typically
            // has *some* vertices outside (e.g. (3,0) is
            // outside cube 1's (0,0)-(2,2) bottom even when
            // (1,0) is inside). The single-sample
            // `pointInFaceTrimmed(vertices[0], enclosing)`
            // above only confirms that *some* vertex is
            // inside; the full all-vertices check is what
            // distinguishes (a) from (b).
            //
            // Free-sketch faces (no twins face-bound) bypass
            // the discriminator — original H2 path applies
            // directly because there's no shell-construction
            // counterpart to confuse with.
            let enclosingIsFreeSketch = true;
            if (enclosing.outerLoop) {
                let h: HalfEdge | null = enclosing.outerLoop;
                const start = h;
                // Step-cap guard. A corrupted `.next`
                // chain on the enclosing face that cycles without
                // returning to `start` (rho-shaped) would hang this
                // walk forever. A valid loop visits each half-edge
                // at most once, so `halfEdges.size + 1` steps can
                // only be exceeded on corruption; bail conservatively
                // (treat as non-free-sketch, which routes through
                // the bounded all-vertices-contained discriminator).
                const maxSteps = mesh.loopWalkBound();
                let steps = 0;
                do {
                    if (h && ((h.twin && h.twin.face) || edgeStoresRadialRing(h))) {
                        enclosingIsFreeSketch = false;
                        break;
                    }
                    h = h ? h.next : null;
                    if (!h) {
                        enclosingIsFreeSketch = false;
                        break;
                    }
                    if (++steps > maxSteps) {
                        enclosingIsFreeSketch = false;
                        const msg =
                            `detectFace: enclosing face ${enclosing.id} outer loop ` +
                            `walk exceeded ${maxSteps} steps without closing — ` +
                            `corrupted topology chain; treating as non-free-sketch ` +
                            `(step-cap guard).`;
                        if (mesh.onWarning) mesh.onWarning(msg);
                        else console.warn(msg);
                        break;
                    }
                } while (h !== start);
            }

            let allVerticesContained = true;
            if (!enclosingIsFreeSketch) {
                // Promote (a) over (b): require every new-loop
                // vertex to be inside the enclosing face.
                for (const v of vertices) {
                    if (!mesh.pointInFaceTrimmed(v.position, enclosing)) {
                        allVerticesContained = false;
                        break;
                    }
                }
            }

            const shouldHoleRoute =
                enclosingIsFreeSketch || allVerticesContained;

            if (shouldHoleRoute) return enclosing;
            halfEdgeDebug(
                `Skipped H2 hole-routing: enclosing face ${enclosing.id} is part of a 3D solid ` +
                `and not all new-loop vertices are inside; treating new loop as ` +
                `disjoint shell authoring (inscribed-loop discriminator).`
            );
        }
    }
    return null;
}

/** Whether any of `vertices` is a vertex of `face`'s outer loop. */
function loopSharesVertexWith(mesh: HalfEdgeMesh, face: Face, vertices: readonly Vertex[]): boolean {
    const mine = new Set<Vertex>();
    try {
        for (const v of mesh.getFaceVertices(face, 'outer')) mine.add(v);
    } catch {
        return false;
    }
    return vertices.some((v) => mine.has(v));
}

// Removed calculateTurningNumber as it was ineffective without a reference normal.

/**
 * Work counters for `detectFace`'s ADR-006 H2 enclosing-face scan.
 *
 * The regression in `FaceDetection.holeRoutingScan.test.ts` asserts on these
 * instead of wall-clock time (the count-gate precedent): with the
 * {@link faceMayContainPoint} prefilter the containment tests per scan stay
 * bounded by the faces actually near the sample point; without it they grow
 * with the face count. Increments only; production never reads them.
 * @internal
 */
export interface HoleRoutingScanStats {
    /** Enclosing-face scans run (one per qualifying closed loop). */
    scans: number;
    /** `faceMayContainPoint` calls made by those scans (each walks a face's loop). */
    boxTests: number;
    /** `pointInFaceTrimmed` calls made by those scans. */
    containmentTests: number;
}

const holeRoutingScanStats: HoleRoutingScanStats = { scans: 0, boxTests: 0, containmentTests: 0 };

/**
 * Snapshot of {@link HoleRoutingScanStats} since the last reset.
 * @internal
 */
export function getHoleRoutingScanStats(): Readonly<HoleRoutingScanStats> {
    return { ...holeRoutingScanStats };
}

/**
 * Zero the {@link HoleRoutingScanStats} counters.
 * @internal
 */
export function _resetHoleRoutingScanStats(): void {
    holeRoutingScanStats.scans = 0;
    holeRoutingScanStats.containmentTests = 0;
    holeRoutingScanStats.boxTests = 0;
}

/**
 * Work counters for {@link cycleEnclosesInteriorChord}.
 *
 * The bulk-authoring perf gate (`HalfEdgeMesh.bulkPerf.test.ts`) asserts
 * on these instead of wall-clock time: a count is deterministic, so it
 * cannot flake on a loaded runner, and it isolates the narrowing it
 * guards from every other cost in `detectFace`. The narrowed scan visits
 * `O(|cycleVertices| · degree)` half-edges per call; a reversion to the
 * global walk visits `O(|halfEdges|)` — the per-call count then grows
 * with the mesh. Increments only; production never reads them.
 * @internal
 */
export interface ChordScanStats {
    /** `cycleEnclosesInteriorChord` invocations that reached the scan. */
    calls: number;
    /** Half-edges examined across both the narrowed and full-walk scans. */
    halfEdgesVisited: number;
    /** Times the narrowed scan fell back to the global half-edge walk. */
    fullWalks: number;
}

const chordScanStats: ChordScanStats = { calls: 0, halfEdgesVisited: 0, fullWalks: 0 };

/**
 * Snapshot of {@link ChordScanStats} since the last reset.
 * @internal
 */
export function getChordScanStats(): Readonly<ChordScanStats> {
    return { ...chordScanStats };
}

/**
 * Zero the {@link ChordScanStats} counters.
 * @internal
 */
export function _resetChordScanStats(): void {
    chordScanStats.calls = 0;
    chordScanStats.halfEdgesVisited = 0;
    chordScanStats.fullWalks = 0;
}

/**
 * Non-minimal supergraph cycle predicate for self-
 * intersecting planar subdivisions.
 *
 * Given a closed cycle (the `path` half-edges, in walk order) and the
 * cycle's tangent-plane normal, return `true` iff some half-edge in
 * the mesh —
 *   1. is not in `path` (and its twin is not in `path`),
 *   2. has both endpoints in the cycle's vertex set, and
 *   3. has its midpoint strictly inside the cycle's polygon
 *      projected to the tangent plane.
 *
 * That signature isolates the de Berg §2.4 "non-minimal envelope"
 * case: a candidate cycle whose interior is already partitioned by
 * other mesh edges into smaller regions. A minimal face (per the
 * canonical DCEL) cannot have a non-boundary chord between two of
 * its boundary vertices passing through its own interior.
 *
 * Robustness notes:
 * - Pure 2D containment on a projected polygon — independent of
 *   winding direction (the predicate uses `pointInLoop2D`'s even-odd
 *   rule which is winding-agnostic).
 * - A fast path narrows the candidate scan to
 *   half-edges incident to one of the cycle's vertices (walked via
 *   per-vertex rotation `h → h.twin.next`). Cost drops from
 *   `O(|halfEdges|)` to `O(|cycleVertices| · avg_degree)` — which
 *   for typical authoring meshes is `O(|cycleVertices|)` because
 *   vertex degree is bounded. Falls back to the full walk if any
 *   rotation chain is unnavigable, so correctness is preserved.
 */
function cycleEnclosesInteriorChord(
    mesh: HalfEdgeMesh,
    path: HalfEdge[],
    cycleNormal: Vector3,
): boolean {
    if (path.length < 3) return false;
    if (cycleNormal.lengthSq() < UNIT_ZERO) return false;

    // Collect the cycle's vertex set and edge set for O(1) membership.
    // `cycleEdges` holds every half of each cycle edge (ADR-110 phase 2:
    // of every use), so one membership test asks "is this edge on the
    // cycle".
    const cycleVertices = new Set<Vertex>();
    const cycleEdges = new Set<HalfEdge>();
    for (const e of path) {
        for (const x of halfEdgesOfEdge(e)) cycleEdges.add(x);
        cycleVertices.add(e.vertex);
        if (e.twin) cycleVertices.add(e.twin.vertex);
    }

    // Build a 2D tangent frame on the cycle's plane, anchored at the
    // first path vertex. The u-basis prefers the first edge direction
    // (matches `pointInFaceTrimmed` conventions); v-basis = n × u.
    const planePoint =
        path[0].twin ? path[0].twin.vertex.position : path[0].vertex.position;
    const normalN = cycleNormal.clone().normalize();

    // Pick a u-basis from the first non-degenerate path edge direction.
    let uBasis = new Vector3();
    for (const e of path) {
        const a = e.twin ? e.twin.vertex.position : null;
        const b = e.vertex.position;
        if (!a) continue;
        const dir = new Vector3().subVectors(b, a);
        // ADR-083: zero sentinel — any non-zero direction serves as the basis.
        if (dir.lengthSq() > UNIT_ZERO_SQ) {
            uBasis = dir.normalize();
            break;
        }
    }
    if (uBasis.lengthSq() < UNIT_ZERO) return false;
    // Re-orthogonalize: subtract any component of uBasis along the normal.
    uBasis.sub(normalN.clone().multiplyScalar(uBasis.dot(normalN))).normalize();
    const vBasis = new Vector3().crossVectors(normalN, uBasis);
    if (vBasis.lengthSq() < UNIT_ZERO) return false;
    vBasis.normalize();

    const project = (p: Vector3): Point2D => {
        const rx = p.x - planePoint.x;
        const ry = p.y - planePoint.y;
        const rz = p.z - planePoint.z;
        return [
            rx * uBasis.x + ry * uBasis.y + rz * uBasis.z,
            rx * vBasis.x + ry * vBasis.y + rz * vBasis.z,
        ];
    };

    // Project the cycle's vertex sequence in walk order. The polygon
    // closes implicitly via the last-to-first edge.
    const poly2D: Point2D[] = path.map(e => project(e.vertex.position));
    if (poly2D.length < 3) return false;

    // Test whether the chord's midpoint lands strictly inside the
    // projected polygon. Line-edge midpoint is a coarse
    // approximation for arc edges but stays within the chord's
    // bounding hull — the predicate's purpose is to detect any
    // interior crossing, not measure curvature.
    const isChordInterior = (he: HalfEdge): boolean => {
        const origin = he.twin ? he.twin.vertex : null;
        const dest = he.vertex;
        if (!origin) return false;
        const mx = (origin.position.x + dest.position.x) * 0.5;
        const my = (origin.position.y + dest.position.y) * 0.5;
        const mz = (origin.position.z + dest.position.z) * 0.5;
        const [px, py] = project(new Vector3(mx, my, mz));
        return pointInLoop2D(px, py, poly2D);
    };

    chordScanStats.calls++;

    // Narrowed candidate scan. A chord
    // qualifies only if both endpoints sit in `cycleVertices`, so
    // it must appear in the rotation umbrella of at least one of
    // those vertices. Walk each cycle vertex's outgoing rotation
    // via `h → h.twin.next` (bounded, as `findHalfEdge` is), test
    // canonical halves (smaller id wins) so each chord is checked
    // at most once.
    //
    // If any rotation is unnavigable (broken twin/next chain — the
    // kernel maintains valid rotations in practice but the
    // fallback exists for robustness), abandon the narrowed scan
    // and use the original full walk. Correctness preserved.
    //
    // ADR-110 phase 2: every fan at each cycle vertex; a ring that does
    // not close is the unnavigable case.
    const maxRotation = mesh.loopWalkBound();
    for (const v of cycleVertices) {
        if (!v.halfEdge) continue;
        let fans: HalfEdge[][];
        try {
            fans = collectVertexFans(v, maxRotation, 'cycleEnclosesInteriorChord');
        } catch (e) {
            if (!isRingCorruption(e)) throw e;
            return _cycleEnclosesInteriorChordFullWalk(
                mesh, cycleVertices, cycleEdges, isChordInterior,
            );
        }
        for (const fan of fans) {
            for (const h of fan) {
                chordScanStats.halfEdgesVisited++;
                // Pure dedup: the scan ORs `isChordInterior`, which reads
                // the chord's midpoint — the same from either half — so
                // which half is canonical is immaterial.
                if (
                    edgeOf(h) === h
                    && !cycleEdges.has(h)
                    && cycleVertices.has(h.vertex)
                ) {
                    if (isChordInterior(h)) return true;
                }
            }
        }
    }
    return false;
}

/** Fallback for the narrowed
 * `cycleEnclosesInteriorChord` scan. Preserves the original
 * `O(|halfEdges|)` walk's correctness exactly, used only when a
 * vertex rotation in the cycle is unnavigable. */
function _cycleEnclosesInteriorChordFullWalk(
    mesh: HalfEdgeMesh,
    cycleVertices: Set<Vertex>,
    cycleEdges: Set<HalfEdge>,
    isChordInterior: (he: HalfEdge) => boolean,
): boolean {
    chordScanStats.fullWalks++;
    for (const he of mesh.halfEdges.values()) {
        chordScanStats.halfEdgesVisited++;
        // Pure dedup (boolean OR of a half-symmetric test) — which half
        // is canonical is immaterial. `cycleEdges` holds every
        // half of each cycle edge.
        if (edgeOf(he) !== he) continue;
        if (cycleEdges.has(he)) continue;
        const origin = he.twin ? he.twin.vertex : null;
        const dest = he.vertex;
        if (!origin) continue;
        if (!cycleVertices.has(origin) || !cycleVertices.has(dest)) continue;
        if (isChordInterior(he)) return true;
    }
    return false;
}
