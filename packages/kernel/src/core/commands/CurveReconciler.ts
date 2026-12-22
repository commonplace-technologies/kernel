/**
 * CurveReconciler — a direct edit reconciles the curve it moved
 * (the first slice of ADR-091).
 *
 * ## The defect
 *
 * An arc's `center` / `radius` / `startAngle` / `sweepAngle` is a
 * DERIVATION — its points are computed from those parameters. Moving an
 * endpoint changes the geometry without touching the parameters, so the
 * description stops describing the thing. Nothing reconciled it, and
 * `validateMesh` cannot see it (the topology is untouched), so three
 * readings disagreed on one circle whose rim was dragged from r=5 to
 * r=7:
 *
 *   `arcLength`, off the stale radius   31.4159
 *   the polyline actually drawn         34.6557
 *   a true circle through the vertex    43.9823
 *
 * The measured length is what the analyze tool reports, so the measuring tool
 * disagreed with the drawing by 9.3%.
 *
 * ## The rule this implements
 *
 * ADR-091: *derivation is never the only path; a direct edit always wins
 * and breaks the link.* Applied here, an edit leaves exactly two honest
 * outcomes and forbids a third:
 *
 *   - **RE-FIT** — update the parameters so the arc passes through its
 *     endpoints where they are now.
 *   - **DEMOTE** — no arc is left to describe, so stop claiming one and
 *     fall back to `LINE_CURVE`.
 *   - **Never** keep an exact description that no longer describes the
 *     geometry. That is the bug.
 *
 * Re-fit is tried first on purpose. Dragging a point on a circle
 * outward should resize the circle — that is what a user means — and
 * demoting it to a line there would satisfy the rule while being
 * obviously wrong.
 *
 * ## Which arc (decision 2026-10-03)
 *
 * Two points admit infinitely many arcs, so the extra constraints come
 * from the description the arc already had, in this order:
 *
 *   1. **Same center.** One end stayed where it was and the other is
 *      still on the arc's circle (an end slid along it): the arc keeps
 *      its circle and its sweep is re-read. A full circle whose rim was
 *      dragged in its plane keeps its center and takes the new radius.
 *      An open arc with BOTH ends moved is never read this way: two ends
 *      that happen to land at one distance from the old center (an arc
 *      moved along its own axis of symmetry) were moved, not slid.
 *   2. **Same angle.** Otherwise the arc keeps its included angle on its
 *      new chord: it is the image of the old arc under the similarity
 *      that takes the old endpoints to the new ones with the least turn.
 *      This is the polyline bulge rule, and it is what
 *      `CarryTransform` gives when both ends take one similarity, so an
 *      arc moved at one end and an arc moved whole follow one rule. A
 *      full circle has one endpoint and no chord: it keeps its center
 *      and turns and resizes to put its rim through the vertex.
 *   3. **Demote** only when the two ends of an open arc have met. A full
 *      circle is never demoted: a straight self-loop has no length.
 *
 * ## Where it runs
 *
 * At the command manager seam, beside
 * {@link file://./ShellOrientationNormalizer.ts ShellOrientationNormalizer}
 * and before the W13 postcondition gate, so the gate judges reconciled
 * geometry. Same consequence as that pass: a read taken mid-gesture, or
 * a kernel call made outside a command, still sees the stale
 * description. The structural close is reconciling at the point of
 * mutation.
 *
 * A gizmo edit is reconciled where it is made (the host's gizmo, beside
 * `carryGeometryWithVertices`), through {@link consistentArcs} and
 * {@link reconcileArcs}: its live preview is not a command, and its mixed
 * command names no `validationTarget`.
 *
 * ## Delta form — only curves THIS command broke
 *
 * The pass is delta-form, exactly as the W13 postcondition gate is: a
 * baseline of the arcs that described their own endpoints is taken
 * before the mutation, and only arcs that became inconsistent DURING the
 * command are reconciled. A curve that was already stale on the way in
 * is left alone and is somebody else's bug.
 *
 * The baseline is keyed by half-edge id and holds the arc's VALUE. It
 * was a set of curve objects until 2026-10-03, and a command that
 * restores the mesh from a snapshot first (`mesh.fromJSON`, as every
 * gizmo command does) makes new objects, so no arc was in the baseline
 * and none was reconciled. By value, an arc is this pass's when its
 * half-edge was there before with exactly these parameters and they
 * described its ends: the command moved a vertex and left the
 * description alone. An arc the command wrote (a new edge, a carried or
 * re-authored curve) has a different value, or no entry, and is left.
 *
 * That is not defensive padding — it is load-bearing. The fillet tool
 * emits an arc whose parameters do not describe its own endpoints
 * (measured on the fixture: `radius` 0.5 against endpoints at
 * 0.4254 and 0.6124 from the stored center, both in-plane). Without the
 * delta form this pass would demote that arc to a line on the very next
 * command, silently deleting a fillet the user asked for. Filed
 * separately; reconciling it is not this pass's business.
 *
 * ## Scope
 *
 * Arcs, and since ADR-107 ellipses (D3: an ellipse with one end moved is
 * a direct edit and takes the same rules, because a similarity takes an
 * ellipse to an ellipse: the same curve when the end slid along it,
 * otherwise its image under the similarity that takes the old ends to the
 * new ones; a closed ellipse dragged by its vertex turns and resizes about
 * its center), and since 2026-10-15 every Bezier kind: a Bezier has no
 * center, so it takes rule 2 (the similarity image, its control points
 * moved and its weights kept; a closed one moves with its vertex) and
 * rule 3. Validator rule 31 reports a curve that does not end at its
 * vertices, so a Bezier left as it was would have had the W13 gate refuse
 * the Move. `uv-*` / `surface-trim` curves are not this pass's: rule 15
 * checks their ends, and `PromoteRegion` has its own demotion path.
 */
import { setEdgeCurve } from '../half-edge/RadialRingCore';
import { copyCurveRecord } from '../half-edge/EdgeCurveCopy';
import { Quaternion, Vector3, type Matrix4 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import type { HalfEdge } from '../half-edge/HalfEdgeMesh';
import { carryArc, conicImage, leastTurn, similarityAbout } from '../half-edge/ConicCarry';
import {
    LINE_CURVE,
    normalizeArcBasis,
    type ArcCurve,
    type BezierCurve,
    type BezierGeneralEdgeCurve,
    type EllipseCurve,
    type RationalBezierCubic,
    type RationalBezierGeneralEdgeCurve,
} from '../half-edge/EdgeCurve';
import { arcTangentAt, pointOnArc, pointToArcAngle } from '../math/ArcMath';
import { ellipseCoordinates, ellipseMajorRadius, ellipseNormal, pointOnEllipse } from '../math/EllipseMath';
import {
    relativeCoincidenceTolerance,
    scaleFor,
} from '../math/ScaleRelativeTolerance';
import { reconcilePoleFaces } from '../half-edge/RevolvePoleFaces';
import { JournaledHalfEdge, JournaledVertex, JournalMap, type JournalReader } from '../half-edge/KernelJournal';
import { collectVertexRing } from '../half-edge/VertexRingWalk';
import { ANGULAR_RESOLUTION, PARAM_RESOLUTION } from '../math/tolerances/basis';
import { hypot2 } from '../math/hypot';
import type { WritableRecord } from '../math/Writable';
import * as libm from '../math/fdlibm';

/**
 * What happened to one curve whose geometry moved out from under it.
 *
 * @internal
 */
export interface CurveReconciliation {
    readonly halfEdgeId: string;
    /** `pole`: a pole face's surface re-derived from its boundary
     * (ADR-028 R4 slice 2; `halfEdgeId` is the face's outer loop). */
    readonly kind: 'arc' | 'ellipse' | 'bezier' | 'pole';
    readonly action: 'refit' | 'demoted';
    /** For a re-fit, which description was kept (see the module doc; the last two are ADR-124 Q3's `Tab` rules). */
    readonly rule?: 'same-center' | 'same-angle' | 'same-radius' | 'same-tangent';
    /** For a re-fit, the radius before and after. */
    readonly radiusBefore?: number;
    readonly radiusAfter?: number;
}

type Handler = (events: readonly CurveReconciliation[]) => void;

/**
 * ADR-124 Q3 (decision 2026-10-29) — how an open arc with one end
 * moved follows it: `angle` keeps its included angle on its new chord
 * (its proportion, the default, rule 2 below); `radius` keeps its radius
 * and the side it bulges to; `tangent` keeps its direction where it
 * leaves the end that stayed. The last two are `Tab` alternatives, and an
 * arc they cannot reach takes `angle`.
 * @internal
 */
export type ArcRule = 'angle' | 'radius' | 'tangent';

let handler: Handler | null = null;

/**
 * Observe reconciliations (telemetry). A demotion is the interesting
 * event — it means a user edit destroyed an analytic description, which
 * is worth counting before deciding how hard to try re-fitting.
 *
 * @internal
 */
export function setCurveReconciliationHandler(next: Handler | null): void {
    handler = next;
}

/**
 * The arcs of a mesh that described their own endpoints at one moment:
 * half-edge id → the arc's parameters, by value (see the module doc's
 * delta-form section). Both half-edges of an edge are listed.
 *
 * @internal
 */
export type ArcBaseline = ReadonlyMap<string, ArcBaselineEntry>;

/**
 * One half-edge's entry in an {@link ArcBaseline}.
 * @internal
 */
export interface ArcBaselineEntry {
    /** The arc's parameters when the baseline was taken. */
    readonly value: Float64Array;
    /** Whether the half-edge runs the way the arc's parameter does (origin at `t = 0`). */
    readonly forward: boolean;
}

/**
 * Baselines taken at the command manager seam, per mesh. A
 * `WeakMap` so a discarded mesh is collectable, mirroring the
 * postcondition gate's baseline store.
 */
const baselines = new WeakMap<HalfEdgeMesh, ArcBaseline>();

/** A Bezier edge of any kind: its first and last control points are its ends. */
type BezierKind = BezierCurve | RationalBezierCubic | BezierGeneralEdgeCurve | RationalBezierGeneralEdgeCurve;

/** A curve this pass reconciles. */
type Reconciled = ArcCurve | EllipseCurve | BezierKind;

function isBezierKind(c: HalfEdge['curve']): c is BezierKind {
    return c.type === 'bezier-cubic' || c.type === 'rational-bezier-cubic'
        || c.type === 'bezier-general' || c.type === 'rational-bezier-general';
}

function isReconciled(c: HalfEdge['curve']): c is Reconciled {
    return c.type === 'arc' || c.type === 'ellipse' || isBezierKind(c);
}

/** The numbers that are an arc, an ellipse (ADR-107; one more for its kind) or a Bezier (its controls, then its weights). */
function arcValue(arc: Reconciled): Float64Array {
    if (isBezierKind(arc)) {
        const nums: number[] = [];
        for (const p of arc.controls) nums.push(p.x, p.y, p.z);
        if ('weights' in arc) nums.push(...arc.weights);
        nums.push(arc.controls.length, 'weights' in arc ? 3 : 2);
        return Float64Array.from(nums);
    }
    if (arc.type === 'ellipse') {
        return Float64Array.of(
            arc.center.x, arc.center.y, arc.center.z,
            arc.axisU.x, arc.axisU.y, arc.axisU.z,
            arc.axisV.x, arc.axisV.y, arc.axisV.z,
            arc.startAngle, arc.sweepAngle, 0, 1,
        );
    }
    return Float64Array.of(
        arc.center.x, arc.center.y, arc.center.z,
        arc.normal.x, arc.normal.y, arc.normal.z,
        arc.refAxis.x, arc.refAxis.y, arc.refAxis.z,
        arc.radius, arc.startAngle, arc.sweepAngle,
    );
}

/** Does `arc` still hold exactly the parameters recorded in `value`? */
function hasValue(arc: Reconciled, value: Float64Array | undefined): boolean {
    if (!value) return false;
    const now = arcValue(arc);
    if (now.length !== value.length) return false;
    for (let i = 0; i < now.length; i++) {
        if (now[i] !== value[i]) return false;
    }
    return true;
}

/**
 * How far an arc's own claim about its endpoints is from where its
 * half-edge's vertices are, read the way round that fits better.
 */
function readEnds(he: HalfEdge, dest: Vector3): { forward: boolean; gap: number; tol: number } {
    const arc = he.curve as Reconciled;
    const a = he.vertex.position;
    const [claimStart, claimEnd] = claimedEndpoints(arc);
    // Scale-relative, off the geometry actually in play — an absolute
    // epsilon would be sub-pixel at building scale and enormous at
    // detail scale (an earlier lesson). The arc's own claim is part of
    // that geometry: a vertex put on the center of its circle would
    // otherwise measure a scale of zero.
    const shape = isBezierKind(arc) ? arc.controls : [arc.center];
    const tol = relativeCoincidenceTolerance(scaleFor([a, dest, ...shape, claimStart, claimEnd]));
    const forward = claimStart.distanceTo(a) + claimEnd.distanceTo(dest);
    const reversed = claimStart.distanceTo(dest) + claimEnd.distanceTo(a);
    return { forward: forward <= reversed, gap: Math.min(forward, reversed), tol };
}

/**
 * The arcs of `mesh` that describe their own endpoints as it stands.
 * Take it before vertices move and hand it to {@link reconcileArcs}
 * afterwards. Because it holds values, it stays good across a
 * `mesh.fromJSON` of the same state: a gesture can take it once and
 * reconcile every preview frame against it.
 *
 * @internal
 */
export function consistentArcs(mesh: HalfEdgeMesh): ArcBaseline {
    const good = new Map<string, ArcBaselineEntry>();
    // A half-edge and its twin share one curve object: copy its value once.
    const values = new Map<unknown, Float64Array>();
    for (const he of mesh.curvedHalfEdges()) {
        const entry = baselineEntry(he, values);
        if (entry) good.set(he.id, entry);
    }
    return good;
}

/** `he`'s {@link ArcBaseline} entry, or `null` when its curve is not one this pass reconciles or does not meet its ends. */
function baselineEntry(he: HalfEdge, values?: Map<unknown, Float64Array>): ArcBaselineEntry | null {
    if (!isReconciled(he.curve)) return null;
    const dest = he.twin?.vertex;
    if (!dest) return null;
    const ends = readEnds(he, dest.position);
    if (ends.gap > ends.tol * 2) return null;
    let value = values?.get(he.curve);
    if (!value) {
        value = arcValue(he.curve);
        values?.set(he.curve, value);
    }
    return { value, forward: ends.forward };
}

/**
 * A mesh's baseline kept from one command to the next: `good` is the
 * {@link ArcBaseline} as of the last capture, `pending` the half-edges
 * the last reconcile read off the journal (to look at again at the next
 * capture), `null` when the next capture must take it whole.
 */
interface ArcTracker {
    readonly reader: JournalReader;
    good: Map<string, ArcBaselineEntry>;
    pending: Set<HalfEdge> | null;
}

const trackers = new WeakMap<HalfEdgeMesh, ArcTracker>();

/**
 * The half-edges whose curve or end changed since `t` last read the
 * journal: each half-edge written (and its twin), and both halves of each
 * edge at a vertex that moved. `null` when the journal cannot say, or a
 * moved vertex's ring cannot be walked.
 */
function touchedSince(mesh: HalfEdgeMesh, t: ArcTracker): Set<HalfEdge> | null {
    const read = t.reader.read();
    if (read.untracked) return null;
    const out = new Set<HalfEdge>();
    for (const e of read.entities) {
        if (e instanceof JournaledHalfEdge) {
            out.add(e);
            if (e.twin) out.add(e.twin);
        } else if (e instanceof JournaledVertex && mesh.vertices.get(e.id) === e && e.halfEdge) {
            try {
                for (const h of collectVertexRing(e, mesh.loopWalkBound(), 'touchedSince')) {
                    out.add(h);
                    if (h.twin) out.add(h.twin);
                }
            } catch {
                return null;
            }
        }
    }
    return out;
}

/**
 * Record which arcs describe their own endpoints correctly, before a
 * command mutates anything. Only those are this pass's business — see
 * the module doc's delta-form section. Called from the command manager beside
 * `ensureMeshPostconditionBaseline`. With the change journal on, the
 * baseline is kept from the last command's and only the arcs whose curve
 * or ends were written since are looked at again (a curve record is never
 * written in place, `EdgeCurveCopy.ts`); otherwise, and when the journal
 * cannot say, every curved half-edge is.
 *
 * @internal
 */
export function captureCurveBaseline(target: unknown): void {
    if (!(target instanceof HalfEdgeMesh)) return;
    const mesh = target;
    if (!(mesh.halfEdges instanceof JournalMap)) {
        baselines.set(mesh, consistentArcs(mesh));
        return;
    }
    let t = trackers.get(mesh);
    if (!t) {
        t = { reader: mesh.journal.listen(), good: new Map(), pending: null };
        trackers.set(mesh, t);
    }
    const touched = touchedSince(mesh, t);
    if (touched === null || t.pending === null) {
        t.good = consistentArcs(mesh) as Map<string, ArcBaselineEntry>;
    } else {
        for (const he of t.pending) touched.add(he);
        for (const he of touched) {
            if (mesh.halfEdges.get(he.id) === he) {
                const entry = baselineEntry(he);
                if (entry) t.good.set(he.id, entry);
                else t.good.delete(he.id);
            } else if (!mesh.halfEdges.has(he.id)) {
                // Gone (a half-edge that holds its id now was entered, so is looked at itself).
                t.good.delete(he.id);
            }
        }
    }
    t.pending = new Set();
    baselines.set(mesh, t.good);
}

/** The arc's (or ellipse's, or Bezier's) own claim about where its endpoints are. */
function claimedEndpoints(arc: Reconciled): [Vector3, Vector3] {
    if (isBezierKind(arc)) return [arc.controls[0].clone(), arc.controls[arc.controls.length - 1].clone()];
    return arc.type === 'arc'
        ? [pointOnArc(arc, 0), pointOnArc(arc, 1)]
        : [pointOnEllipse(arc, 0), pointOnEllipse(arc, 1)];
}

/** Signed distance of `p` from the arc's plane. */
function planeOffset(arc: ArcCurve, p: Vector3): number {
    return new Vector3().subVectors(p, arc.center).dot(arc.normal);
}

/**
 * Try to re-fit `arc` so it passes through `origin` and `dest`, keeping
 * its center and plane. Mutates and returns `true` on success; leaves it
 * untouched and returns `false` when no such arc exists.
 *
 * Keeping the center and plane fixed is what makes this a *re-fit* and
 * not a re-author: two points admit infinitely many arcs, so the extra
 * constraints have to come from the description we already have.
 */
function tryRefit(arc: WritableRecord<ArcCurve>, origin: Vector3, dest: Vector3, tol: number): boolean {
    const wasClosed = Math.abs(Math.abs(arc.sweepAngle) - Math.PI * 2) <= PARAM_RESOLUTION;
    if (!wasClosed) {
        // An end has to have stayed (see the module doc, rule 1).
        const [claimStart, claimEnd] = claimedEndpoints(arc);
        if (claimStart.distanceTo(origin) > tol * 2 && claimEnd.distanceTo(dest) > tol * 2) return false;
    }
    // Both endpoints must still lie in the arc's plane.
    if (Math.abs(planeOffset(arc, origin)) > tol) return false;
    if (Math.abs(planeOffset(arc, dest)) > tol) return false;

    const rOrigin = origin.distanceTo(arc.center);
    const rDest = dest.distanceTo(arc.center);
    // ...and on one circle about it.
    if (Math.abs(rOrigin - rDest) > tol) return false;
    if (rOrigin <= tol) return false; // collapsed onto the center

    const startAngle = pointToArcAngle(arc, origin);

    let sweepAngle: number;
    if (wasClosed) {
        // A full circle stays a full circle — resizing it is exactly what
        // dragging its rim means, and its endpoints coincide so the
        // angular span below would read as zero.
        sweepAngle = arc.sweepAngle;
    } else {
        const endAngle = pointToArcAngle(arc, dest);
        let delta = endAngle - startAngle;
        // Choose the branch matching the original sweep's direction, so a
        // major arc stays major rather than silently flipping to its
        // complement.
        while (delta > 0 && arc.sweepAngle < 0) delta -= Math.PI * 2;
        while (delta < 0 && arc.sweepAngle > 0) delta += Math.PI * 2;
        sweepAngle = delta;
    }

    arc.radius = rOrigin;
    arc.startAngle = startAngle;
    arc.sweepAngle = sweepAngle;
    return true;
}

/**
 * Re-fit an open `arc` through `origin` and `dest`, keeping its included
 * angle: the image of the arc under the similarity that takes the
 * endpoints it claims to the ones it has, with the least turn (rule 2 of
 * the module doc). Mutates and returns `true`; returns `false`, leaving
 * the arc untouched, when it has no chord to keep an angle on.
 */
function tryRefitKeepingAngle(arc: WritableRecord<ArcCurve>, origin: Vector3, dest: Vector3, tol: number): boolean {
    const [claimStart, claimEnd] = claimedEndpoints(arc);
    const oldChord = new Vector3().subVectors(claimEnd, claimStart);
    const newChord = new Vector3().subVectors(dest, origin);
    const oldLength = oldChord.length();
    const newLength = newChord.length();
    if (oldLength <= tol || newLength <= tol) return false;
    return carryArc(arc, similarityAbout(
        claimStart, origin, leastTurn(oldChord, newChord, arc.normal), newLength / oldLength,
    ));
}

/** Which end of an open arc stayed where it claims to be: `start`, `end`, or neither (`null`). */
function stayedEnd(arc: ArcCurve, start: Vector3, end: Vector3, tol: number): 'start' | 'end' | null {
    const [claimStart, claimEnd] = claimedEndpoints(arc);
    const atStart = claimStart.distanceTo(start) <= tol * 2;
    const atEnd = claimEnd.distanceTo(end) <= tol * 2;
    return atStart === atEnd ? null : atStart ? 'start' : 'end';
}

/**
 * The arc about `center` in the plane of unit `normal` from `from` to
 * `to`, turning the positive way about `normal` or not: its basis and
 * angles. `null` when `from` is on the center.
 */
function arcAbout(center: Vector3, normal: Vector3, from: Vector3, to: Vector3, positive: boolean, tol: number) {
    const spoke = from.clone().sub(center);
    const radius = spoke.length();
    if (!(radius > tol)) return null;
    const refAxis = spoke.divideScalar(radius);
    const binormal = new Vector3().crossVectors(normal, refAxis);
    const rel = to.clone().sub(center);
    const theta = libm.atan2(rel.dot(binormal), rel.dot(refAxis));
    const sweep = positive
        ? (theta <= PARAM_RESOLUTION ? theta + 2 * Math.PI : theta)
        : (theta >= -PARAM_RESOLUTION ? theta - 2 * Math.PI : theta);
    return { center: center.clone(), normal: normal.clone(), refAxis, radius, sweep };
}

/**
 * ADR-124 Q3, `radius`: re-fit an open arc through `start` and `end`
 * keeping its radius, the side of its chord it bulges to, and whether it
 * is more than a half circle, in the plane through the new chord nearest
 * its old one. Returns the new parameters, or `null` when the chord is
 * longer than the diameter. Pure.
 */
function arcKeepingRadius(arc: ArcCurve, start: Vector3, end: Vector3, tol: number): ArcCurve | null {
    const r = arc.radius;
    const chord = end.clone().sub(start);
    const length = chord.length();
    if (!(length > tol) || length > 2 * r + tol) return null;
    const along = chord.clone().divideScalar(length);
    const normal = arc.normal.clone().addScaledVector(along, -arc.normal.dot(along));
    if (!(normal.length() > ANGULAR_RESOLUTION)) return null;
    normal.normalize();
    const [claimStart, claimEnd] = claimedEndpoints(arc);
    const oldAlong = claimEnd.clone().sub(claimStart).normalize();
    const oldMid = claimStart.clone().add(claimEnd).multiplyScalar(0.5);
    const side = Math.sign(pointOnArc(arc, 0.5).sub(oldMid).dot(new Vector3().crossVectors(arc.normal, oldAlong)));
    if (side === 0) return null;
    const major = Math.abs(arc.sweepAngle) > Math.PI;
    const w = new Vector3().crossVectors(normal, along);
    const h = Math.sqrt(Math.max(0, r * r - (length * length) / 4));
    const mid = start.clone().add(end).multiplyScalar(0.5);
    for (const sign of [1, -1]) {
        const center = mid.clone().addScaledVector(w, sign * h);
        const fit = arcAbout(center, normal, start, end, arc.sweepAngle > 0, tol);
        if (!fit || Math.abs(fit.sweep) > Math.PI !== major) continue;
        const candidate: ArcCurve = {
            type: 'arc', center: fit.center, normal: fit.normal, refAxis: fit.refAxis,
            radius: fit.radius, startAngle: 0, sweepAngle: fit.sweep,
        };
        if (Math.sign(pointOnArc(candidate, 0.5).sub(mid).dot(w)) === side) return candidate;
    }
    return null;
}

/**
 * ADR-124 Q3, `tangent`: re-fit an open arc with one end moved so it
 * leaves the end that stayed in the direction it did. Returns the new
 * parameters, or `null` when neither end stayed or the moved end is on
 * that tangent line. Pure.
 */
function arcKeepingTangent(arc: ArcCurve, start: Vector3, end: Vector3, tol: number): ArcCurve | null {
    const stayed = stayedEnd(arc, start, end, tol);
    if (!stayed) return null;
    const [p, q] = stayed === 'start' ? [start, end] : [end, start];
    const leaving = stayed === 'start' ? arcTangentAt(arc, 0) : arcTangentAt(arc, 1).negate();
    const d = q.clone().sub(p);
    const normal = new Vector3().crossVectors(leaving, d);
    if (!(normal.length() > ANGULAR_RESOLUTION * d.length())) return null;
    normal.normalize();
    if (normal.dot(arc.normal) < 0) normal.negate();
    const m = new Vector3().crossVectors(normal, leaving);
    const rho = d.lengthSq() / (2 * d.dot(m));
    const center = p.clone().addScaledVector(m, rho);
    const positive = new Vector3().crossVectors(normal, p.clone().sub(center)).dot(leaving) > 0;
    const fit = arcAbout(center, normal, p, q, positive, tol);
    if (!fit || Math.abs(fit.sweep) >= 2 * Math.PI - PARAM_RESOLUTION) return null;
    // From the moved end back to the one that stayed, when that was the end.
    const [startAngle, sweepAngle] = stayed === 'start' ? [0, fit.sweep] : [fit.sweep, -fit.sweep];
    return { type: 'arc', center: fit.center, normal: fit.normal, refAxis: fit.refAxis, radius: fit.radius, startAngle, sweepAngle };
}

/** Put `next`'s numbers into the arc `arc`, a copy the caller assigns to the edge. */
function assignArc(arc: WritableRecord<ArcCurve>, next: ArcCurve): void {
    arc.center.copy(next.center);
    arc.normal.copy(next.normal);
    arc.refAxis.copy(next.refAxis);
    arc.radius = next.radius;
    arc.startAngle = next.startAngle;
    arc.sweepAngle = next.sweepAngle;
}

/**
 * Re-fit a full circle through its one vertex, keeping its center: it
 * turns (the least turn) and resizes about the center to put its rim
 * through `vertex`. A vertex ON the center leaves no radius to keep, and
 * the circle goes with it as it is. Mutates; a full circle is always
 * re-fitted.
 */
function refitCircleKeepingCenter(arc: WritableRecord<ArcCurve>, vertex: Vector3, tol: number): boolean {
    const [rim] = claimedEndpoints(arc);
    const oldSpoke = new Vector3().subVectors(rim, arc.center);
    const newSpoke = new Vector3().subVectors(vertex, arc.center);
    const oldRadius = oldSpoke.length();
    const newRadius = newSpoke.length();
    if (oldRadius > tol && newRadius > tol) {
        const turned = carryArc(arc, similarityAbout(
            arc.center, arc.center, leastTurn(oldSpoke, newSpoke, arc.normal), newRadius / oldRadius,
        ));
        if (turned) return true;
    }
    return carryArc(arc, similarityAbout(rim, vertex, new Quaternion(), 1));
}

/**
 * Rule 2 for a Bezier (it has no center, so there is no rule 1): the
 * image of the curve under the similarity that takes the ends it claims
 * to `start` and `end` with the least turn, every control point moved and
 * the weights kept (a similarity is affine, so a rational curve's image is
 * its controls' image). A closed one (both ends on one vertex) is moved
 * with its vertex. Writes `bz`, a copy the caller assigns. `false` when a chord is not
 * longer than `tol`.
 */
function refitBezier(bz: BezierKind, start: Vector3, end: Vector3, closed: boolean, tol: number): boolean {
    const [claimStart, claimEnd] = claimedEndpoints(bz);
    let m: Matrix4;
    if (closed) {
        m = similarityAbout(claimStart, start, new Quaternion(), 1);
    } else {
        const oldChord = new Vector3().subVectors(claimEnd, claimStart);
        const newChord = new Vector3().subVectors(end, start);
        if (oldChord.length() <= tol || newChord.length() <= tol) return false;
        // A half turn goes about the normal of the plane the curve bulges
        // into, or about any line square to the chord when it is straight.
        let about = new Vector3();
        for (const p of bz.controls) {
            about = new Vector3().crossVectors(oldChord, new Vector3().subVectors(p, claimStart));
            if (about.lengthSq() > tol * tol * oldChord.lengthSq()) break;
        }
        if (about.lengthSq() <= tol * tol * oldChord.lengthSq()) {
            about = new Vector3().crossVectors(oldChord, Math.abs(oldChord.x) < Math.abs(oldChord.y) ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0));
        }
        about.normalize();
        m = similarityAbout(claimStart, start, leastTurn(oldChord, newChord, about), newChord.length() / oldChord.length());
    }
    for (const p of bz.controls) p.applyMatrix4(m);
    // The ends are the vertices exactly, not to the last bit of the map.
    bz.controls[0].copy(start);
    bz.controls[bz.controls.length - 1].copy(closed ? start : end);
    return true;
}

/** Put `next`'s numbers into the ellipse `e`, a copy the caller assigns to the edge. */
function assignEllipse(e: WritableRecord<EllipseCurve>, next: EllipseCurve): void {
    e.center.copy(next.center);
    e.axisU.copy(next.axisU);
    e.axisV.copy(next.axisV);
    e.startAngle = next.startAngle;
    e.sweepAngle = next.sweepAngle;
}

/** Apply a similarity to the ellipse in place; `false` when it would not stay an ellipse. */
function carryEllipse(e: WritableRecord<EllipseCurve>, m: Matrix4): boolean {
    const image = conicImage(e, m);
    if (!image || image.type !== 'ellipse') return false;
    assignEllipse(e, image);
    return true;
}

/**
 * ADR-107 D3, rule 1 for an ellipse: one end stayed and the other is
 * still on the curve (it slid along it), so the curve keeps its `C`, `U`,
 * `V` and only its angles are re-read. In place; `false` when the ends do
 * not both lie on the curve.
 */
function tryRefitEllipseSameCurve(e: WritableRecord<EllipseCurve>, origin: Vector3, dest: Vector3, tol: number): boolean {
    const [claimStart, claimEnd] = claimedEndpoints(e);
    if (claimStart.distanceTo(origin) > tol * 2 && claimEnd.distanceTo(dest) > tol * 2) return false;
    const a = ellipseMajorRadius(e);
    for (const p of [origin, dest]) {
        const c = ellipseCoordinates(e, p);
        if (!c || Math.abs(c.h) > tol) return false;
        // Off the curve by about `a·|r − 1|` (the pull-back's radial gap).
        if (Math.abs(hypot2(c.x, c.y) - 1) * a > tol) return false;
    }
    const co = ellipseCoordinates(e, origin)!;
    const cd = ellipseCoordinates(e, dest)!;
    const startAngle = libm.atan2(co.y, co.x);
    let delta = libm.atan2(cd.y, cd.x) - startAngle;
    while (delta > 0 && e.sweepAngle < 0) delta -= Math.PI * 2;
    while (delta < 0 && e.sweepAngle > 0) delta += Math.PI * 2;
    e.startAngle = startAngle;
    e.sweepAngle = delta;
    return true;
}

/** ADR-107 D3, rule 2: the image under the similarity that takes the claimed ends to the new ones. */
function tryRefitEllipseKeepingAngle(e: EllipseCurve, origin: Vector3, dest: Vector3, tol: number): boolean {
    const [claimStart, claimEnd] = claimedEndpoints(e);
    const oldChord = new Vector3().subVectors(claimEnd, claimStart);
    const newChord = new Vector3().subVectors(dest, origin);
    const oldLength = oldChord.length();
    const newLength = newChord.length();
    const n = ellipseNormal(e);
    if (!n || oldLength <= tol || newLength <= tol) return false;
    return carryEllipse(e, similarityAbout(claimStart, origin, leastTurn(oldChord, newChord, n), newLength / oldLength));
}

/** A closed ellipse turns and resizes about its center to put its rim through `vertex`. */
function refitEllipseKeepingCenter(e: EllipseCurve, vertex: Vector3, tol: number): boolean {
    const [rim] = claimedEndpoints(e);
    const oldSpoke = new Vector3().subVectors(rim, e.center);
    const newSpoke = new Vector3().subVectors(vertex, e.center);
    const n = ellipseNormal(e);
    if (n && oldSpoke.length() > tol && newSpoke.length() > tol) {
        if (carryEllipse(e, similarityAbout(e.center, e.center, leastTurn(oldSpoke, newSpoke, n), newSpoke.length() / oldSpoke.length()))) {
            return true;
        }
    }
    return carryEllipse(e, similarityAbout(rim, vertex, new Quaternion(), 1));
}

/**
 * Reconcile every arc of `mesh` that is in `baseline` and whose
 * endpoints no longer match its parameters: re-fit it through them
 * (same center, else same angle), or demote it to a line when the ends
 * of an open arc have met. An arc that is not in the baseline, or whose
 * parameters are not the ones recorded there, is left alone. With no
 * baseline every inconsistent arc is reconciled.
 *
 * Returns what changed, or an empty array when everything already
 * agreed. Idempotent.
 *
 * @param options.notify - Report to the handler set by
 *   {@link setCurveReconciliationHandler} (default `true`). A live
 *   preview passes `false`: it runs every frame and commits nothing.
 * @internal
 */
export function reconcileArcs(
    mesh: HalfEdgeMesh,
    baseline: ArcBaseline | undefined,
    options: { notify?: boolean; arcRule?: ArcRule } = {},
    only?: Iterable<HalfEdge>,
): CurveReconciliation[] {
    const rule = options.arcRule ?? 'angle';
    const events: CurveReconciliation[] = [];
    // A half-edge and its twin SHARE one curve object — verified, not
    // assumed — so the pair describes one logical edge and must be
    // reconciled once. Reading it from the twin also walks it backwards,
    // which is why the endpoint match below is unordered: an arc
    // describes its edge regardless of which half you read it from.
    // (Getting this wrong demoted a perfectly good fillet arc, caught by
    // a host test's regression rather than by reading.)
    const seen = new Set<unknown>();

    for (const he of only ?? mesh.curvedHalfEdges()) {
        if (!isReconciled(he.curve)) continue;
        if (seen.has(he.curve)) continue;
        if (only && mesh.halfEdges.get(he.id) !== he) continue;
        const dest = he.twin?.vertex;
        if (!dest) continue;
        seen.add(he.curve);

        const ends = readEnds(he, dest.position);
        if (ends.gap <= ends.tol * 2) continue; // already agrees

        if (isBezierKind(he.curve)) {
            // A copy to re-fit: a curve record is never written in place
            // (`EdgeCurveCopy.ts`); a re-fitted one is assigned to the edge.
            const bz = copyCurveRecord(he.curve);
            const was = baseline?.get(he.id);
            if (baseline && !hasValue(bz, was?.value)) continue;
            const forward = was ? was.forward : ends.forward;
            const [start, end] = forward ? [he.vertex.position, dest.position] : [dest.position, he.vertex.position];
            const closed = dest === he.vertex;
            const met = !closed && start.distanceTo(end) <= ends.tol;
            if (!met && refitBezier(bz, start, end, closed, ends.tol)) {
                setEdgeCurve(he, bz);
                seen.add(bz);
                events.push({ halfEdgeId: he.id, kind: 'bezier', action: 'refit', rule: 'same-angle' });
            } else {
                he.curve = LINE_CURVE;
                if (he.twin) he.twin.curve = LINE_CURVE;
                events.push({ halfEdgeId: he.id, kind: 'bezier', action: 'demoted' });
            }
            continue;
        }
        if (he.curve.type === 'ellipse') {
            const e = copyCurveRecord(he.curve);
            const was = baseline?.get(he.id);
            if (baseline && !hasValue(e, was?.value)) continue;
            const forward = was ? was.forward : ends.forward;
            const [start, end] = forward ? [he.vertex.position, dest.position] : [dest.position, he.vertex.position];
            const closed = dest === he.vertex;
            const met = !closed && start.distanceTo(end) <= ends.tol;
            if (!met && !closed && tryRefitEllipseSameCurve(e, start, end, ends.tol)) {
                setEdgeCurve(he, e);
                seen.add(e);
                events.push({ halfEdgeId: he.id, kind: 'ellipse', action: 'refit', rule: 'same-center' });
            } else if (!met && (closed
                ? refitEllipseKeepingCenter(e, start, ends.tol)
                : tryRefitEllipseKeepingAngle(e, start, end, ends.tol))) {
                setEdgeCurve(he, e);
                seen.add(e);
                events.push({ halfEdgeId: he.id, kind: 'ellipse', action: 'refit', rule: closed ? 'same-center' : 'same-angle' });
            } else {
                setEdgeCurve(he, LINE_CURVE);
                events.push({ halfEdgeId: he.id, kind: 'ellipse', action: 'demoted' });
            }
            continue;
        }
        const arc = copyCurveRecord(he.curve as ArcCurve);

        // Delta form: reconcile only an arc that was HERE and CORRECT
        // before this command ran, with the parameters it still has, so
        // the command is what moved its ends. An arc the command wrote (a
        // fillet's arc) or one already stale on the way in is not this
        // pass's to touch.
        const was = baseline?.get(he.id);
        if (baseline && !hasValue(arc, was?.value)) continue;

        // Which way round the half-edge runs along the arc: as recorded
        // when both agreed, since an end may now be far from its claim.
        const forward = was ? was.forward : ends.forward;
        const [start, end] = forward ? [he.vertex.position, dest.position] : [dest.position, he.vertex.position];

        const radiusBefore = arc.radius;
        // A full circle is one edge on one vertex.
        const circle = dest === he.vertex;
        // The two ends of an open arc on one point leave no arc to
        // describe: neither a full turn nor none is what was drawn.
        const met = !circle && start.distanceTo(end) <= ends.tol;
        if (!met && tryRefit(arc, start, end, ends.tol)) {
            setEdgeCurve(he, arc);
            seen.add(arc);
            events.push({
                halfEdgeId: he.id, kind: 'arc', action: 'refit', rule: 'same-center',
                radiusBefore, radiusAfter: arc.radius,
            });
        } else if (!met && !circle && rule !== 'angle' && assignByRule(arc, rule, start, end, ends.tol)) {
            // ADR-124 Q3: the `Tab` rule, when it reaches this arc.
            setEdgeCurve(he, arc);
            seen.add(arc);
            events.push({
                halfEdgeId: he.id, kind: 'arc', action: 'refit', rule: rule === 'radius' ? 'same-radius' : 'same-tangent',
                radiusBefore, radiusAfter: arc.radius,
            });
        } else if (!met && (circle
            ? refitCircleKeepingCenter(arc, start, ends.tol)
            : tryRefitKeepingAngle(arc, start, end, ends.tol))) {
            setEdgeCurve(he, arc);
            seen.add(arc);
            events.push({
                halfEdgeId: he.id, kind: 'arc', action: 'refit', rule: circle ? 'same-center' : 'same-angle',
                radiusBefore, radiusAfter: arc.radius,
            });
        } else {
            setEdgeCurve(he, LINE_CURVE);
            events.push({ halfEdgeId: he.id, kind: 'arc', action: 'demoted' });
        }
    }

    // ADR-028 R4 slice 2 — a cone tip's surface is read off its rim and
    // apex, so it follows them once the rim is re-fitted.
    for (const f of reconcilePoleFaces(mesh)) {
        if (f.outerLoop) events.push({ halfEdgeId: f.outerLoop.id, kind: 'pole', action: 'refit' });
    }

    if (events.length > 0 && options.notify !== false) {
        try {
            handler?.(events);
        } catch {
            /* telemetry must never break a gesture */
        }
    }
    return events;
}

/** Re-fit `arc` by an ADR-124 Q3 rule, in place; `false` (untouched) when the rule cannot reach it. */
function assignByRule(arc: ArcCurve, rule: Exclude<ArcRule, 'angle'>, start: Vector3, end: Vector3, tol: number): boolean {
    const next = rule === 'radius' ? arcKeepingRadius(arc, start, end, tol) : arcKeepingTangent(arc, start, end, tol);
    if (!next) return false;
    // An orthonormal basis, so a reload reads back the same numbers.
    assignArc(arc, normalizeArcBasis(next));
    return true;
}

/**
 * ADR-124 Q3 and Q4 — which `Tab` arc rules reach every open arc of
 * `mesh` that {@link reconcileArcs} would re-fit by its angle now (one end
 * moved off it, the other where it was), or `null` when there is no such
 * arc. Read on the mesh with its vertices moved and its curves not yet
 * reconciled; changes nothing.
 * @internal
 */
export function arcRuleOffers(mesh: HalfEdgeMesh, baseline: ArcBaseline): { radius: boolean; tangent: boolean } | null {
    let any = false;
    let radius = true;
    let tangent = true;
    const seen = new Set<unknown>();
    for (const he of mesh.curvedHalfEdges()) {
        if (he.curve.type !== 'arc' || seen.has(he.curve)) continue;
        const dest = he.twin?.vertex;
        if (!dest || dest === he.vertex) continue;
        seen.add(he.curve);
        const was = baseline.get(he.id);
        if (!was || !hasValue(he.curve, was.value)) continue;
        const ends = readEnds(he, dest.position);
        if (ends.gap <= ends.tol * 2) continue;
        const [start, end] = was.forward ? [he.vertex.position, dest.position] : [dest.position, he.vertex.position];
        if (start.distanceTo(end) <= ends.tol) continue;
        const arc = he.curve;
        // An end slid along its circle keeps the circle (rule 1): no choice.
        if (tryRefit({ ...arc, center: arc.center.clone(), normal: arc.normal.clone(), refAxis: arc.refAxis.clone() }, start, end, ends.tol)) continue;
        if (!stayedEnd(arc, start, end, ends.tol)) continue;
        any = true;
        if (radius && !arcKeepingRadius(arc, start, end, ends.tol)) radius = false;
        if (tangent && !arcKeepingTangent(arc, start, end, ends.tol)) tangent = false;
    }
    return any ? { radius, tangent } : null;
}

/**
 * {@link reconcileArcs} for the curves of `halfEdgeIds` only, against the
 * baseline {@link captureCurveBaseline} took before the command ran: the
 * same rules, run early on the curves a band-4 re-fit reads (ADR-028 R4
 * slice 5: the edited profile's meridians, before the other rings are
 * derived from them). Reports nothing; its pole-face pass runs again at
 * the seam after the re-fit, where it counts. A curve it re-fits then
 * agrees with its ends, so the seam's pass leaves it. Nothing for a mesh
 * with no baseline. The command manager hands it to the record, which may
 * not import this module (ADR-037).
 * @internal
 */
export function reconcileCurvesOf(mesh: HalfEdgeMesh, halfEdgeIds: ReadonlySet<string>): void {
    const all = baselines.get(mesh);
    const some = new Map<string, ArcBaselineEntry>();
    for (const id of halfEdgeIds) {
        const entry = all?.get(id);
        if (entry) some.set(id, entry);
    }
    if (some.size > 0) reconcileArcs(mesh, some, { notify: false });
}

/**
 * {@link reconcileArcs} at the command manager seam, against the
 * baseline {@link captureCurveBaseline} took before the command ran.
 *
 * Safe on the redo edge: a reconciled mesh reconciles to no further
 * changes.
 *
 * @internal
 */
export function reconcileDerivedCurves(target: unknown): CurveReconciliation[] {
    if (!(target instanceof HalfEdgeMesh)) return [];
    const mesh = target;
    if (mesh.halfEdges.size === 0) return [];
    // It reads only the curved half-edges, so it runs at any size (it was
    // shed above the gate's vertex cap while it swept every half-edge).
    // With the baseline kept from the journal, only those the command
    // wrote or moved an end of: an arc in the baseline that agreed with
    // its ends can disagree now only if one of them was.
    const baseline = baselines.get(mesh);
    const t = trackers.get(mesh);
    if (t && baseline === t.good && t.pending !== null) {
        const touched = touchedSince(mesh, t);
        if (touched !== null) {
            for (const he of touched) t.pending.add(he);
            return reconcileArcs(mesh, baseline, {}, touched);
        }
        t.pending = null;
    }
    return reconcileArcs(mesh, baseline);
}
