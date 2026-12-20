/**
 * ADR-108 K9 row 3 — a fillet on an edge of a closed solid.
 *
 * ADR-034 refused a fillet on a closed shell (`manifold-edge`): the 2D
 * corner fillet (the fillet tool's two-edge gesture) trims the corner of
 * ONE face, and on a solid that leaves the faces beside the corner with
 * loops through deleted half-edges. ADR-108 ruling 6 asked for the kernel
 * answer instead, which is the solid modeler's fillet: the EDGE between
 * two faces is replaced by a rounded face.
 *
 * Given a straight edge `AB` between two flat faces `F1` and `F2`, and a
 * radius `r`:
 *
 * - The fillet's surface is the cylinder of radius `r` tangent to both
 *   faces' planes. Its axis is parallel to `AB`, at `r / sin(α/2)` from
 *   the edge along the bisector of the two faces (`α` is the angle
 *   between the faces, measured on the side the cylinder lies: inside the
 *   material for a convex edge, outside it for a concave one).
 * - `F1` and `F2` are trimmed back to the two tangent lines, each
 *   `r / tan(α/2)` from the edge.
 * - At each end of the edge the face across the end (the END face) loses
 *   its corner: the two end-face edges that met at the corner are cut at
 *   the tangent lines, and the circular arc of the cylinder's section
 *   joins the cuts.
 * - The new face is a `ruled` quad whose rails are the two end arcs and
 *   whose rulings are the two tangent lines (ADR-003: a quad with two arc
 *   rails and two straight rulings, the shape an Offset of an
 *   arc-bounded face raises).
 *
 * Topology: two vertices go (`A`, `B`), four come in (the tangent
 * points); five edges go (`AB` and the four end-face corner stubs), four
 * come in (two tangent lines, two arcs) and four are split; one face
 * comes in. `ΔV = 2, ΔE = 3, ΔF = 1` with the splits counted, so `χ` and
 * the genus are unchanged.
 *
 * **Scope (ADR-108 D9, the refusals are listed in the plan's §8).** Each
 * end of the edge must be a corner where exactly three edges meet, the
 * two end-face edges at it must be straight, and the end face must be
 * flat and square to the edge (so the section there is a circle). A
 * corner where more edges meet, or where the end face is itself curved
 * (another fillet), is refused here; the Fillet verb rounds it as the
 * ADR-125 D7 crease (`verbs/filletCrease.ts`). An end face that is not
 * square to the edge cuts the cylinder in an ellipse, which needs ADR-107
 * slice 2 (an ellipse as a rail of the rounded face). Those are refused
 * with a typed {@link SolidFilletRefusal}, as is a radius that would run
 * past the end of a face beside the edge (the message names the largest
 * radius that fits).
 *
 * Geometric self-intersection with a face that does not touch the edge
 * (a concave fillet growing into a wall across a narrow slot) is not
 * checked, as elsewhere in the kernel.
 *
 * @packageDocumentation
 */
import { collectVertexFans, edgeStoresRadialRing } from './RadialRingCore';
import { activeWeldTolerance } from './Cutter';
import { DegenerateArcBasis } from './DegeneracyErrors';
import { newEntityId } from './EntityId';
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { LINE_CURVE, normalizeArcBasis, type ArcCurve, type EllipseCurve } from './EdgeCurve';
import { hasRails, makeQuadRuledSurface } from './FaceSurface';
import { sampleHalfEdgeAtParameters } from './EdgeTessellation';
import { pointOnArc } from '../math/ArcMath';
import { pointOnEllipse, reverseEllipse } from '../math/EllipseMath';
import { TOLERANCES } from '../math/KernelTolerances';
import { collectVertexRing, writeRingAroundFaces } from './VertexRing';
import { newFace } from './KernelJournal';
import { invalidateFaceSimpleCache } from './MeshFaceSimple';
import { hypot2 } from '../math/hypot';

/**
 * Why a solid-edge fillet was refused. Each is a row of the plan's §8.
 * @internal
 */
export type SolidFilletRefusalReason =
    /** The edge is not between two faces (a wire, an open edge, a slit). */
    | 'not-a-solid-edge'
    /** The edge itself is curved. */
    | 'not-a-line'
    /** A face beside the edge is not flat. */
    | 'curved-face'
    /** The two faces are in one plane: there is no edge to round. */
    | 'flat-edge'
    /**
     * An end of the edge is a corner where more than three edges meet,
     * an end-face edge is curved, or the end face is not flat: this
     * construction does not reach it. The Fillet verb then makes the
     * ADR-125 D7 crease (`verbs/filletCrease.ts`), and the code stays the
     * verb's for the corners it refuses. (The name predates D7: the kernel
     * makes no vertex blends.)
     */
    | 'vertex-blend'
    /** An end face is not square to the edge: the section is an ellipse. */
    | 'end-face-not-square'
    /** Zero, negative or not a number. */
    | 'invalid-radius'
    /** The trim would run past the end of a face beside the edge. */
    | 'radius-too-large'
    /**
     * ADR-110 phase 3 — the edge carries another face (a fin stands on
     * it), or another face meets it at an end: the rounding would leave
     * that face on an edge or corner that is no longer there. Phase 3's
     * guard, so drawing a fin (phase 4) does not reach the surgery
     * unguarded.
     */
    | 'shared-edge';

/** ADR-110 D4 — whether `v` has a fan besides its anchor's (an edge there has more than one use). */
function hasOtherFans(mesh: HalfEdgeMesh, v: Vertex): boolean {
    try {
        return collectVertexFans(v, mesh.loopWalkBound(), 'readSolidFilletEdge').length > 1;
    } catch {
        return true;
    }
}

/**
 * A refused solid-edge fillet. The mesh is untouched.
 * @internal
 */
export interface SolidFilletRefusal {
    ok: false;
    reason: SolidFilletRefusalReason;
    /** A sentence a user can act on (ADR-108 D9). */
    message: string;
    /** For `radius-too-large`: the supremum of the radii that fit. */
    maxRadius?: number;
}

/** An end curve: a circular arc, or an ellipse on an end face that is not square. */
type EndCurve = ArcCurve | EllipseCurve;

const pointOnEndCurve = (c: EndCurve, t: number): Vector3 =>
    c.type === 'arc' ? pointOnArc(c, t) : pointOnEllipse(c, t);

/**
 * Whether a face whose rails are ellipses is a `ruled` face the kernel's
 * readers carry (ADR-107 slice 2). Until then an end face that is not
 * square to the edge is refused: the rounded face's rails would be the
 * ellipses where the end faces cut the cylinder.
 * @internal
 */
export function ellipseRailsSupported(mesh: HalfEdgeMesh): boolean {
    const ellipse: EllipseCurve = {
        type: 'ellipse',
        center: new Vector3(),
        axisU: new Vector3(1, 0, 0),
        axisV: new Vector3(0, 2, 0),
        startAngle: 0,
        sweepAngle: 1,
    };
    const probe = [ellipse, LINE_CURVE, ellipse, LINE_CURVE].map((curve) => ({ curve }) as unknown as HalfEdge);
    return mesh.canBeRuledQuad(probe);
}

/** One end of the filleted edge. */
interface FilletEnd {
    /** The corner that goes (`A` or `B`). */
    corner: Vertex;
    /** The face across the end. */
    endFace: Face;
    /** The end-face edge on `F1`'s side, as `F1` walks it (in `F1`'s loop). */
    side1: HalfEdge;
    /** The end-face edge on `F2`'s side, as `F2` walks it (in `F2`'s loop). */
    side2: HalfEdge;
    /** The far vertex of `side1` (not the corner). */
    far1: Vertex;
    /** The far vertex of `side2`. */
    far2: Vertex;
    /** The end face's unit normal. */
    normal: Vector3;
    /** Whether the end face is square to the edge (its section is a circle). */
    square: boolean;
}

/**
 * The radius-independent reading of a filletable edge.
 * @internal
 */
export interface SolidEdgeReading {
    ok: true;
    /** The half-edge `A → B` in `F1`'s loop. */
    edge: HalfEdge;
    f1: Face;
    f2: Face;
    /** Unit direction `A → B`. */
    dir: Vector3;
    /** Unit, perpendicular to the edge, from the edge into `F1`. */
    into1: Vector3;
    /** Unit, perpendicular to the edge, from the edge into `F2`. */
    into2: Vector3;
    /** The angle between `into1` and `into2`, in `(0, π)`. */
    alpha: number;
    /** True when the material is on the cylinder's side (an outside edge). */
    convex: boolean;
    /** End `A` (the edge's origin) and end `B`. */
    ends: [FilletEnd, FilletEnd];
    /** The supremum of the radii whose trim fits on the faces' edges. */
    maxRadius: number;
}

/**
 * A planned fillet: everything {@link applySolidEdgeFillet} builds, and
 * what a preview draws.
 * @internal
 */
export interface SolidFilletPlan {
    ok: true;
    reading: SolidEdgeReading;
    radius: number;
    /** Tangent points: `[end][side]`, `side` 0 on `F1`, 1 on `F2`. */
    tangents: [[Vector3, Vector3], [Vector3, Vector3]];
    /** Axis points in each end's section plane. */
    centers: [Vector3, Vector3];
    /**
     * The end curve at each end, from the `F1` tangent to the `F2`
     * tangent: the section circle on a square end, the ellipse where an
     * end face at another angle cuts the cylinder.
     */
    arcs: [EndCurve, EndCurve];
}

/**
 * What the fillet made.
 * @internal
 */
export interface SolidFilletResult {
    /** The rounded face. */
    face: Face;
    /** The two section arcs, as the rounded face walks them. */
    arcs: [HalfEdge, HalfEdge];
    /** The tangent lines, as `F1` and `F2` walk them. */
    tangentLines: [HalfEdge, HalfEdge];
}

const refuse = (
    reason: SolidFilletRefusalReason,
    message: string,
    maxRadius?: number,
): SolidFilletRefusal => (maxRadius === undefined
    ? { ok: false, reason, message }
    : { ok: false, reason, message, maxRadius });

/** Points along a half-edge, origin first, destination last. */
function edgePolyline(he: HalfEdge, samples: number): Vector3[] {
    const origin = he.twin?.vertex.position;
    if (!origin) return [he.vertex.position.clone()];
    if (he.curve.type === 'line') return [origin.clone(), he.vertex.position.clone()];
    const params: number[] = [];
    for (let i = 0; i <= samples; i++) params.push(i / samples);
    return sampleHalfEdgeAtParameters(he, params);
}

/** Every half-edge of one loop, starting at `start`, bounded. */
function loopOf(mesh: HalfEdgeMesh, start: HalfEdge): HalfEdge[] {
    const out: HalfEdge[] = [];
    const cap = mesh.halfEdges.size + 1;
    let h: HalfEdge | null = start;
    do {
        out.push(h);
        h = h.next;
    } while (h && h !== start && out.length <= cap);
    return out;
}

/** Every half-edge of every loop of `face`. */
function faceHalfEdges(mesh: HalfEdgeMesh, face: Face): HalfEdge[] {
    const out: HalfEdge[] = [];
    if (face.outerLoop) out.push(...loopOf(mesh, face.outerLoop));
    for (const inner of face.innerLoops) out.push(...loopOf(mesh, inner));
    return out;
}

const CURVE_SAMPLES = 16;

/**
 * The plane of a flat face: unit normal (the side its outer loop winds
 * counter-clockwise about) and a point on it, with the boundary's extent.
 * `null` when the face is not flat (to `facePlanarity` of its extent) or
 * its boundary has no area.
 * @internal
 */
export function facePlane(mesh: HalfEdgeMesh, face: Face): { normal: Vector3; point: Vector3; extent: number } | null {
    if (face.surface.kind !== 'planar' && face.surface.kind !== 'ruled') return null;
    if (!face.outerLoop) return null;
    const pts: Vector3[] = [];
    for (const he of loopOf(mesh, face.outerLoop)) {
        const poly = edgePolyline(he, CURVE_SAMPLES);
        for (let i = 0; i < poly.length - 1; i++) pts.push(poly[i]);
    }
    if (pts.length < 2) return null;
    const normal = new Vector3();
    for (let i = 0; i < pts.length; i++) {
        const a = pts[i];
        const b = pts[(i + 1) % pts.length];
        normal.x += (a.y - b.y) * (a.z + b.z);
        normal.y += (a.z - b.z) * (a.x + b.x);
        normal.z += (a.x - b.x) * (a.y + b.y);
    }
    let extent = 0;
    for (const p of pts) extent = Math.max(extent, p.distanceTo(pts[0]));
    if (!(extent > 0) || normal.length() <= TOLERANCES.zeroVectorLength * extent * extent) return null;
    normal.normalize();
    const point = pts[0];
    const band = TOLERANCES.facePlanarity * extent;
    for (const he of faceHalfEdges(mesh, face)) {
        for (const p of edgePolyline(he, CURVE_SAMPLES)) {
            if (Math.abs(p.clone().sub(point).dot(normal)) > band) return null;
        }
    }
    return { normal, point: point.clone(), extent };
}

/**
 * Read an edge for a solid fillet: its two faces, the angle between
 * them, and the corners at its ends. Radius-independent.
 * @internal
 */
export function readSolidFilletEdge(
    mesh: HalfEdgeMesh,
    edgeIn: HalfEdge,
): SolidEdgeReading | SolidFilletRefusal {
    if (!mesh.halfEdges.has(edgeIn.id) || !edgeIn.twin) {
        return refuse('not-a-solid-edge', 'Fillet rounds an edge between two faces; this edge has a face on one side only.');
    }
    if (edgeIn.curve.type !== 'line') {
        return refuse('not-a-line', 'Fillet rounds a straight edge of a solid; this edge is curved.');
    }
    const h = edgeIn;
    const f1 = h.face;
    const f2 = h.twin!.face;
    if (!f1 || !f2 || f1 === f2) {
        return refuse('not-a-solid-edge', 'Fillet rounds an edge between two faces; this edge has a face on one side only.');
    }
    if (edgeStoresRadialRing(h) || hasOtherFans(mesh, h.vertex) || hasOtherFans(mesh, h.twin!.vertex)) {
        return refuse('shared-edge', 'Fillet does not round an edge that another face stands on, or whose corner another face meets, yet.');
    }
    const plane1 = facePlane(mesh, f1);
    const plane2 = facePlane(mesh, f2);
    if (!plane1 || !plane2) {
        return refuse('curved-face', 'Fillet rounds an edge between two flat faces; a face beside this edge is curved.');
    }
    const A = h.twin!.vertex;
    const B = h.vertex;
    const dir = B.position.clone().sub(A.position);
    const len = dir.length();
    if (!(len > 0)) return refuse('not-a-solid-edge', 'Fillet cannot round an edge of no length.');
    dir.divideScalar(len);

    const into1 = plane1.normal.clone().cross(dir);
    const into2 = plane2.normal.clone().cross(dir.clone().negate());
    if (into1.lengthSq() === 0 || into2.lengthSq() === 0) {
        return refuse('curved-face', 'Fillet rounds an edge between two flat faces; a face beside this edge is curved.');
    }
    into1.normalize();
    into2.normalize();
    if (into1.clone().cross(into2).length() < TOLERANCES.tangentParallelism) {
        return refuse('flat-edge', 'The two faces at this edge are in one plane, so there is no edge to round.');
    }
    const alpha = Math.acos(Math.max(-1, Math.min(1, into1.dot(into2))));
    const convex = into1.dot(plane2.normal) < 0;

    // The corners. In F1 the edge is entered along `h.prev` (X1 → A) and
    // left along `h.next` (B → Y1); in F2 along `h.twin.prev` (Y2 → B)
    // and `h.twin.next` (A → X2). At a corner where three edges meet, the
    // two end-face half-edges are consecutive in one face's loop.
    const endA = readEnd(mesh, A, h.prev, h.twin!.next, true, f1, f2);
    if (!endA.ok) return endA.refusal;
    const endB = readEnd(mesh, B, h.next, h.twin!.prev, false, f1, f2);
    if (!endB.ok) return endB.refusal;

    // The end faces. Square: each end-face edge runs perpendicular to the
    // edge into its own face, and the section there is a circle. At
    // another angle the end face cuts the cylinder in an ellipse, and the
    // rounded face's rails are ellipses (ADR-107 slice 2).
    for (const end of [endA.end, endB.end]) {
        const plane = facePlane(mesh, end.endFace);
        if (!plane) {
            return refuse('vertex-blend', 'An end of this edge meets a curved face, so this construction cannot round it; the Fillet verb runs the round on until it meets that face (ADR-125 D7).');
        }
        end.normal = plane.normal;
        if (Math.abs(plane.normal.dot(dir)) < TOLERANCES.tangentParallelism) {
            return refuse('vertex-blend', 'An end face of this edge runs along it, so the edge has no corner there to round.');
        }
        let square = true;
        for (const [far, into] of [[end.far1, into1], [end.far2, into2]] as const) {
            const along = far.position.clone().sub(end.corner.position);
            const l = along.length();
            if (!(l > 0)) return refuse('vertex-blend', 'An edge at the end of this edge has no length.');
            along.divideScalar(l);
            // The end-face edge runs into its face, away from the edge.
            const expected = sideDirection(into, dir, plane.normal);
            if (along.dot(expected) <= 0 || along.clone().cross(expected).length() > TOLERANCES.facePlanarity) {
                return refuse('vertex-blend', 'An end of this edge is not the corner of the two faces and its end face, so this construction cannot round it; the Fillet verb runs the round on until it meets what is there (ADR-125 D7).');
            }
            if (along.clone().cross(into).length() > TOLERANCES.solidFilletSquareSin) square = false;
        }
        end.square = square;
        if (!square && !ellipseRailsSupported(mesh)) {
            return refuse(
                'end-face-not-square',
                'Fillet rounds an edge whose end faces are square to it, for now; ' +
                'an end face at another angle cuts the rounded face in an ellipse.',
            );
        }
    }

    // The largest radius whose tangent points stay strictly inside the
    // end-face edges: the setback is r / tan(α/2) on every side.
    // On a square end the tangent point is `r / tan(α/2)` along the side
    // edge; on an oblique one, that setback times the side's slant.
    const inset = 1 - TOLERANCES.curveSplitParamInset;
    let limit = Infinity;
    for (const end of [endA.end, endB.end]) {
        for (const [far, into] of [[end.far1, into1], [end.far2, into2]] as const) {
            const slant = sideDirection(into, dir, end.normal, false).length();
            limit = Math.min(limit, far.position.distanceTo(end.corner.position) / slant);
        }
    }
    const maxRadius = limit * inset * Math.tan(alpha / 2);

    return {
        ok: true,
        edge: h,
        f1,
        f2,
        dir,
        into1,
        into2,
        alpha,
        convex,
        ends: [endA.end, endB.end],
        maxRadius,
    };
}

/**
 * The direction an end-face edge runs from the corner, for a face whose
 * in-face perpendicular is `into`: `into` moved along the edge onto the
 * end plane. Unit unless `unit` is false (then its length is the slant:
 * how far along the side a setback of 1 across the face reaches).
 */
function sideDirection(into: Vector3, dir: Vector3, endNormal: Vector3, unit = true): Vector3 {
    const v = into.clone().addScaledVector(dir, -endNormal.dot(into) / endNormal.dot(dir));
    return unit ? v.normalize() : v;
}

/**
 * Read one end. `entering` is `true` at `A`: `f1Side` is the F1
 * half-edge that ARRIVES at the corner (X1 → A) and `f2Side` the F2
 * half-edge that LEAVES it (A → X2); at `B` it is the other way round.
 */
function readEnd(
    mesh: HalfEdgeMesh,
    corner: Vertex,
    f1Side: HalfEdge | null,
    f2Side: HalfEdge | null,
    entering: boolean,
    f1: Face,
    f2: Face,
): { ok: true; end: FilletEnd } | { ok: false; refusal: SolidFilletRefusal } {
    const blend = (): { ok: false; refusal: SolidFilletRefusal } => ({
        ok: false,
        refusal: refuse(
            'vertex-blend',
            'An end of this edge is a corner where more than three edges meet, or where an edge is curved, so this ' +
            'construction cannot round it; the Fillet verb runs the round on until it meets what is there (ADR-125 D7).',
        ),
    });
    if (!f1Side || !f2Side || !f1Side.twin || !f2Side.twin) return blend();
    if (f1Side.face !== f1 || f2Side.face !== f2) return blend();
    if (f1Side.curve.type !== 'line' || f2Side.curve.type !== 'line') return blend();
    // The end face holds both twins, consecutively.
    const t1 = f1Side.twin;
    const t2 = f2Side.twin;
    const endFace = t1.face;
    if (!endFace || endFace !== t2.face || endFace === f1 || endFace === f2) return blend();
    // At A the end face walks X2 → A (t2) then A → X1 (t1); at B it walks
    // Y1 → B (t1) then B → Y2 (t2).
    if (entering ? t2.next !== t1 : t1.next !== t2) return blend();
    const far1 = entering ? f1Side.twin.vertex : f1Side.vertex;
    const far2 = entering ? f2Side.vertex : f2Side.twin.vertex;
    if (far1 === corner || far2 === corner || far1 === far2) return blend();
    // Three edges and no more: a wire at the corner (detached, so in no
    // face's loop, ADR-109) would be left on a vertex the fillet removes.
    if (collectVertexRing(corner, mesh.loopWalkBound(), 'readSolidFilletEdge').length !== 3) return blend();
    return {
        ok: true,
        end: { corner, endFace, side1: f1Side, side2: f2Side, far1, far2, normal: new Vector3(), square: true },
    };
}

/**
 * Plan the fillet of a read edge at radius `r`: tangent points, axis and
 * section arcs, with the radius checked against the faces beside the
 * edge.
 * @internal
 */
export function planSolidEdgeFillet(
    mesh: HalfEdgeMesh,
    reading: SolidEdgeReading,
    radius: number,
): SolidFilletPlan | SolidFilletRefusal {
    if (!(radius > 0) || !Number.isFinite(radius)) {
        return refuse('invalid-radius', 'The fillet radius must be a positive length.');
    }
    // A setback within the weld puts the rounded face's tangent lines on
    // the edge: an arc of no size whose ends a later move cannot follow
    // (fuzz hunt 34fae581e3: a radius of 3e-15 left by a first fillet's
    // full width).
    if (radius / Math.tan(reading.alpha / 2) <= activeWeldTolerance()) {
        return refuse('invalid-radius', 'This radius is too small to round the edge.');
    }
    let plan: SolidFilletPlan;
    try {
        plan = geometryAt(reading, radius);
    } catch (err) {
        // A radius so small that a section arc's start lands on its
        // center, to rounding: the arc has no frame.
        if (err instanceof DegenerateArcBasis) {
            return refuse('invalid-radius', 'This radius is too small to round the edge.');
        }
        throw err;
    }
    if (radius >= reading.maxRadius || !trimFits(mesh, plan)) {
        const fit = largestFittingRadius(mesh, reading);
        return refuse(
            'radius-too-large',
            'This radius is too large: the rounded face would run past the end of a face beside the edge.',
            fit,
        );
    }
    return plan;
}

/** The fillet's points at radius `r`, unchecked. */
function geometryAt(reading: SolidEdgeReading, r: number): SolidFilletPlan {
    const { into1, into2, alpha, dir } = reading;
    const setback = r / Math.tan(alpha / 2);
    const toAxis = r / Math.sin(alpha / 2);
    const bisector = into1.clone().add(into2).normalize();
    const tangents = [] as unknown as [[Vector3, Vector3], [Vector3, Vector3]];
    const centers = [] as unknown as [Vector3, Vector3];
    const arcs = [] as unknown as [EndCurve, EndCurve];
    for (const end of reading.ends) {
        const c = end.corner.position;
        const center0 = c.clone().addScaledVector(bisector, toAxis);
        if (end.square) {
            const p1 = c.clone().addScaledVector(into1, setback);
            const p2 = c.clone().addScaledVector(into2, setback);
            tangents.push([p1, p2]);
            centers.push(center0);
            arcs.push(sectionArc(center0, dir, r, p1, p2));
            continue;
        }
        // The end plane cuts the axis at `center` and each tangent line at
        // the side edge; the cylinder's section there is the ellipse
        // `center + r·cos θ·U' + r·sin θ·V'`, with `U'`, `V'` the section's
        // radial directions slid along the axis onto the plane.
        const n = end.normal;
        const nd = n.dot(dir);
        const onPlane = (p: Vector3) => p.clone().addScaledVector(dir, -n.dot(p.clone().sub(c)) / nd);
        const center = onPlane(center0);
        const p1 = onPlane(c.clone().addScaledVector(into1, setback));
        const p2 = onPlane(c.clone().addScaledVector(into2, setback));
        const u1 = c.clone().addScaledVector(into1, setback).sub(center0).divideScalar(r);
        const u2 = c.clone().addScaledVector(into2, setback).sub(center0).divideScalar(r);
        const w = dir.clone().cross(u1);
        const sweep = Math.atan2(w.dot(u2), u1.dot(u2));
        const slide = (v: Vector3) => v.clone().addScaledVector(dir, -n.dot(v) / nd).multiplyScalar(r);
        tangents.push([p1, p2]);
        centers.push(center);
        arcs.push({ type: 'ellipse', center: center, axisU: slide(u1), axisV: slide(w), startAngle: 0, sweepAngle: sweep });
    }
    return { ok: true, reading, radius: r, tangents, centers: centers, arcs };
}

/** The short arc about `center` (normal `axis`) from `from` to `to`. */
function sectionArc(center: Vector3, axis: Vector3, r: number, from: Vector3, to: Vector3): ArcCurve {
    const refAxis = from.clone().sub(center).normalize();
    const binormal = axis.clone().cross(refAxis);
    const t = to.clone().sub(center);
    const sweep = Math.atan2(t.dot(binormal), t.dot(refAxis));
    return normalizeArcBasis({
        type: 'arc',
        center: center.clone(),
        normal: axis.clone(),
        radius: r,
        startAngle: 0,
        sweepAngle: sweep,
        refAxis,
    });
}

/**
 * The end curve reversed: the same points, walked from its end to its
 * start. The kernel reads an edge's curve from the origin of the
 * half-edge it was created on, so a curve is built in the direction its
 * pair is.
 */
function reversedCurve(c: EndCurve): EndCurve {
    if (c.type === 'ellipse') return reverseEllipse(c);
    const end = pointOnArc(c, 1);
    return sectionArc(c.center, c.normal.clone().negate(), c.radius, end, pointOnArc(c, 0));
}

/**
 * The largest radius that fits, by bisection on the region checks below
 * the split-edge bound (the checks only get harder as the radius grows).
 */
function largestFittingRadius(mesh: HalfEdgeMesh, reading: SolidEdgeReading): number {
    // A radius too small to give a section arc a frame does not fit;
    // the bisection walks down toward 0.
    const fitsAt = (r: number): boolean => {
        try {
            return trimFits(mesh, geometryAt(reading, r));
        } catch (err) {
            if (err instanceof DegenerateArcBasis) return false;
            throw err;
        }
    };
    const hi0 = reading.maxRadius;
    if (fitsAt(hi0 * (1 - TOLERANCES.curveSplitParamInset))) return hi0;
    let lo = 0;
    let hi = hi0;
    for (let i = 0; i < 48; i++) {
        const mid = (lo + hi) / 2;
        if (fitsAt(mid)) lo = mid;
        else hi = mid;
    }
    return lo;
}

/**
 * Whether the regions the fillet trims off (or adds to) each face beside
 * the edge are clear of that face's other edges: the strip between the
 * edge and the tangent line on `F1` and `F2`, and the corner between the
 * two cuts and the arc on each end face.
 */
function trimFits(mesh: HalfEdgeMesh, plan: SolidFilletPlan): boolean {
    const { reading, tangents, arcs } = plan;
    const [endA, endB] = reading.ends;
    const A = endA.corner.position;
    const B = endB.corner.position;
    const strip1 = [A, B, tangents[1][0], tangents[0][0]];
    const strip2 = [B, A, tangents[0][1], tangents[1][1]];
    const skip1 = new Set([reading.edge, endA.side1, endB.side1].flatMap((h) => [h, h.twin!]));
    const skip2 = new Set([reading.edge, endA.side2, endB.side2].flatMap((h) => [h, h.twin!]));
    if (!regionClear(mesh, reading.f1, strip1, skip1)) return false;
    if (!regionClear(mesh, reading.f2, strip2, skip2)) return false;
    for (let i = 0; i < 2; i++) {
        const end = reading.ends[i];
        const arcPts: Vector3[] = [];
        for (let k = 0; k <= CURVE_SAMPLES; k++) arcPts.push(pointOnEndCurve(arcs[i], k / CURVE_SAMPLES));
        const corner = [end.corner.position, ...arcPts];
        const skip = new Set([end.side1, end.side2].flatMap((h) => [h, h.twin!]));
        if (!regionClear(mesh, end.endFace, corner, skip)) return false;
    }
    return true;
}

/**
 * Whether no edge of `face` (other than `skip`) meets the polygon
 * `region` (in the face's plane): no vertex inside it and no crossing.
 */
function regionClear(mesh: HalfEdgeMesh, face: Face, region: Vector3[], skip: Set<HalfEdge>): boolean {
    const plane = facePlane(mesh, face);
    if (!plane) return false;
    const u = new Vector3();
    const n = plane.normal;
    u.copy(Math.abs(n.x) < 0.9 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0)).cross(n).normalize();
    const v = n.clone().cross(u);
    const o = plane.point;
    const to2 = (p: Vector3): [number, number] => {
        const d = p.clone().sub(o);
        return [d.dot(u), d.dot(v)];
    };
    const poly = region.map(to2);
    const scale = plane.extent;
    const tol = TOLERANCES.facePlanarity * scale;
    for (const he of faceHalfEdges(mesh, face)) {
        if (skip.has(he)) continue;
        const pts = edgePolyline(he, CURVE_SAMPLES).map(to2);
        for (const p of pts) if (insidePolygon(p, poly, tol)) return false;
        for (let i = 0; i < pts.length - 1; i++) {
            for (let j = 0; j < poly.length; j++) {
                if (segmentsMeet(pts[i], pts[i + 1], poly[j], poly[(j + 1) % poly.length], tol)) return false;
            }
        }
    }
    return true;
}

type P2 = [number, number];

/** Even-odd containment, with points within `tol` of the boundary counted inside. */
function insidePolygon(p: P2, poly: P2[], tol: number): boolean {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const a = poly[i];
        const b = poly[j];
        if (pointSegmentDistance(p, a, b) <= tol) return true;
        if ((a[1] > p[1]) !== (b[1] > p[1])) {
            const x = a[0] + ((p[1] - a[1]) / (b[1] - a[1])) * (b[0] - a[0]);
            if (p[0] < x) inside = !inside;
        }
    }
    return inside;
}

function pointSegmentDistance(p: P2, a: P2, b: P2): number {
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const l2 = dx * dx + dy * dy;
    const t = l2 > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2)) : 0;
    return hypot2(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

/** Whether two closed segments come within `tol` of each other. */
function segmentsMeet(a: P2, b: P2, c: P2, d: P2, tol: number): boolean {
    const cross = (o: P2, p: P2, q: P2) => (p[0] - o[0]) * (q[1] - o[1]) - (p[1] - o[1]) * (q[0] - o[0]);
    const d1 = cross(c, d, a);
    const d2 = cross(c, d, b);
    const d3 = cross(a, b, c);
    const d4 = cross(a, b, d);
    if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return true;
    return pointSegmentDistance(a, c, d) <= tol || pointSegmentDistance(b, c, d) <= tol
        || pointSegmentDistance(c, a, b) <= tol || pointSegmentDistance(d, a, b) <= tol;
}

/**
 * Read, plan and check in one call.
 * @internal
 */
export function planSolidEdgeFilletFor(
    mesh: HalfEdgeMesh,
    edge: HalfEdge,
    radius: number,
): SolidFilletPlan | SolidFilletRefusal {
    const reading = readSolidFilletEdge(mesh, edge);
    if (!reading.ok) return reading;
    return planSolidEdgeFillet(mesh, reading, radius);
}

/**
 * Build a planned fillet. The plan must have been made on this mesh as
 * it is (no edit between plan and apply).
 * @internal
 */
export function applySolidEdgeFillet(mesh: HalfEdgeMesh, plan: SolidFilletPlan): SolidFilletResult {
    const { reading, tangents, arcs } = plan;
    const { f1, f2 } = reading;
    const [endA, endB] = reading.ends;
    const A = endA.corner;
    const B = endB.corner;
    const h = reading.edge;
    const ht = h.twin!;
    const endFaces = [endA.endFace, endB.endFace];

    // 1. Split the four end-face edges at the tangent points.
    const p1A = mesh.splitEdge(endA.side1, tangents[0][0]);
    const p2A = mesh.splitEdge(endA.side2, tangents[0][1]);
    const p1B = mesh.splitEdge(endB.side1, tangents[1][0]);
    const p2B = mesh.splitEdge(endB.side2, tangents[1][1]);

    const find = (from: Vertex, to: Vertex): HalfEdge => {
        const he = mesh.findHalfEdge(from, to);
        if (!he) throw new Error('applySolidEdgeFillet: a split edge is missing');
        return he;
    };
    // The stubs from each tangent point to its corner, in F1 / F2 order.
    const f1In = find(p1A, A); // F1
    const f1Out = find(B, p1B); // F1
    const f2In = find(p2B, B); // F2
    const f2Out = find(A, p2A); // F2
    const eAIn = find(p2A, A); // end face A
    const eAOut = find(A, p1A); // end face A
    const eBIn = find(p1B, B); // end face B
    const eBOut = find(B, p2B); // end face B
    if (f1In.face !== f1 || f1Out.face !== f1 || f2In.face !== f2 || f2Out.face !== f2
        || eAIn.face !== endA.endFace || eAOut.face !== endA.endFace
        || eBIn.face !== endB.endFace || eBOut.face !== endB.endFace) {
        throw new Error('applySolidEdgeFillet: the corner is not as read');
    }

    // 2. New edges. Each pair is created in the direction its curve runs.
    const line1 = mesh.createHalfEdgePair(p1A, p1B, LINE_CURVE); // h1 in F1
    const line2 = mesh.createHalfEdgePair(p2B, p2A, LINE_CURVE); // h1 in F2
    const arcA = mesh.createHalfEdgePair(p1A, p2A, arcs[0]); // h1 in the fillet, h2 in end face A
    const arcB = mesh.createHalfEdgePair(p2B, p1B, reversedCurve(arcs[1])); // h1 in the fillet, h2 in end face B

    const fillet: Face = newFace({ id: newEntityId(), outerLoop: arcA.h1, innerLoops: [], surface: { kind: 'planar' } });

    // 3. Splice each face's loop past the corner.
    const splice = (prevOf: HalfEdge, nextOf: HalfEdge, by: HalfEdge, face: Face) => {
        const p = prevOf.prev!;
        const q = nextOf.next!;
        p.next = by;
        by.prev = p;
        by.next = q;
        q.prev = by;
        by.face = face;
    };
    splice(f1In, f1Out, line1.h1, f1); // X1 → P1A → P1B → Y1
    splice(f2In, f2Out, line2.h1, f2); // Y2 → P2B → P2A → X2
    splice(eAIn, eAOut, arcA.h2, endA.endFace); // X2 → P2A → P1A → X1
    splice(eBIn, eBOut, arcB.h2, endB.endFace); // Y1 → P1B → P2B → Y2

    // 4. The rounded face: P1A → P2A → P2B → P1B.
    const loop = [arcA.h1, line2.h2, arcB.h1, line1.h2];
    for (let i = 0; i < 4; i++) {
        loop[i].next = loop[(i + 1) % 4];
        loop[(i + 1) % 4].prev = loop[i];
        loop[i].face = fillet;
    }
    mesh.faces.set(fillet.id, fillet);

    // 5. Remove the corners and their five edges.
    const gone = [h, ht, f1In, eAOut, f1Out, eBIn, f2In, eBOut, f2Out, eAIn];
    const goneSet = new Set(gone);
    for (const face of [f1, f2, ...endFaces]) {
        if (face.outerLoop && goneSet.has(face.outerLoop)) {
            face.outerLoop = face === f1 ? line1.h1 : face === f2 ? line2.h1
                : face === endA.endFace ? arcA.h2 : arcB.h2;
        }
        face.innerLoops = face.innerLoops.map((start) => {
            if (!goneSet.has(start)) return start;
            if (face === f1) return line1.h1;
            if (face === f2) return line2.h1;
            return face === endA.endFace ? arcA.h2 : arcB.h2;
        });
    }
    for (const he of gone) {
        mesh.spatialIndex.remove(he.id);
        mesh.halfEdges.delete(he.id);
    }
    for (const v of [A, B]) {
        mesh.spatialIndex.remove(v.id);
        mesh.vertices.delete(v.id);
    }
    p1A.halfEdge = line1.h1;
    p1B.halfEdge = line1.h2;
    p2A.halfEdge = line2.h2;
    p2B.halfEdge = line2.h1;
    // ADR-109: the ring follows the threading of every loop spliced above.
    writeRingAroundFaces([f1, f2, ...endFaces, fillet], mesh.loopWalkBound());

    // 6. Surfaces: the rounded face is ruled on its two arcs; each face
    // whose loop changed gets its descriptor re-derived from the loop.
    fillet.surface = makeQuadRuledSurface(loop);
    if (f1.color !== undefined && f1.color === f2.color) fillet.color = f1.color;
    for (const face of new Set([f1, f2, ...endFaces])) {
        rederiveSurface(mesh, face);
    }
    for (const face of new Set([f1, f2, ...endFaces, fillet])) {
        invalidateFaceSimpleCache(mesh, face);
        mesh.reindexFace(face);
    }
    return { face: fillet, arcs: [arcA.h1, arcB.h1], tangentLines: [line1.h1, line2.h1] };
}

/** `splitFace`'s descriptor rule for a face whose outer loop changed. */
function rederiveSurface(mesh: HalfEdgeMesh, face: Face): void {
    if (!face.outerLoop) return;
    const edges = loopOf(mesh, face.outerLoop);
    const canRule = edges.length === 4 && mesh.canBeRuledQuad(edges);
    const railsStale = hasRails(face.surface)
        && (face.surface.railA.face !== face || face.surface.railB.face !== face
            || !mesh.halfEdges.has(face.surface.railA.id) || !mesh.halfEdges.has(face.surface.railB.id));
    if (canRule && (face.surface.kind === 'planar' || (railsStale && face.surface.kind === 'ruled'))) {
        face.surface = makeQuadRuledSurface(edges);
    } else if (railsStale || (!canRule && face.surface.kind === 'ruled')) {
        face.surface = { kind: 'planar' };
    }
}

/**
 * Fillet an edge of a solid, or say why not. One call for the tool and
 * the tests: read, plan, check, build.
 * @internal
 */
export function filletSolidEdge(
    mesh: HalfEdgeMesh,
    edge: HalfEdge,
    radius: number,
): SolidFilletResult | SolidFilletRefusal {
    const plan = planSolidEdgeFilletFor(mesh, edge, radius);
    if (!plan.ok) return plan;
    return applySolidEdgeFillet(mesh, plan);
}

