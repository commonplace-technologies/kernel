/**
 * The 2D corner fillet: round the corner where two
 * straight edges meet with a tangent arc of a given radius, and trim the
 * corner-side stubs ("wings") of both edges.
 *
 * The surgery is the Fillet tool's two-edge gesture, lifted out of
 * the fillet tool so the tool, the core verb
 * (`filletCornerVerb.ts`) and the L2 fuzz op run the
 * same code:
 *
 * 1. {@link filletCornerGeometry} — the arc: the two lines' corner (their
 *    closest approach, which must be a meeting), the tangent points at
 *    setback `r / tan(θ/2)` along each leg, the center on the bisector.
 * 2. {@link filletCornerRefusal} — the ADR-034 preflight
 *    (`HalfEdgeMesh.assertFilletEdgePair`): on a closed shell the wing
 *    trim would leave the wall faces' loops dangling, so it is refused
 *    before anything mutates.
 * 3. {@link applyFilletCorner} — split each edge at its tangent point,
 *    add the arc (split where it crosses other edges, ADR-108 K1), and
 *    when the corner is a real shared vertex trim the wings
 *    ({@link trimFilletWings}).
 *
 * {@link filletCorner} runs all three on edges and a radius.
 *
 * A corner of a SOLID (both edges with a face on each side) is not this
 * surgery: it is rounded by rounding the solid's third edge at the corner
 * (`SolidEdgeFillet.ts`); {@link solidEdgeAtCorner} finds that edge.
 *
 * @packageDocumentation
 */
import { say, sentences } from '../messages/say';
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { normalizeArcBasis, type ArcCurve } from './EdgeCurve';
import { NonManifoldRejection } from './NonManifoldSanitizer';
import { collectVertexFans, edgeOf, facesAroundEdge, isRingCorruption } from './RadialRingCore';
import { readSolidFilletEdge, type SolidEdgeReading, type SolidFilletRefusal } from './SolidEdgeFillet';
import { APPROXIMATION_REL, RESOLUTION_REL, UNIT_ZERO, UNIT_ZERO_SQ } from '../math/tolerances/basis';
import { toleranceContext } from '../ToleranceContext';
import { scaleFor } from '../math/ScaleRelativeTolerance';
import { loopSelfCrossing } from './SelfCrossingLoop';
import { filletArcMeetsOutline } from './FilletArcMeetsOutline';
import { filletTangentNearEdge } from './FilletTangentNearEdge';
import { pointOnArc } from '../math/ArcMath';
import { TOLERANCES } from '../math/KernelTolerances';
import { LOOP_BOX_PAD_REL, FILLET_LINES_MEET_REL, FILLET_MIN_ANGLE, FILLET_MIN_RADIUS_LINEAR, FILLET_SETBACK_SLACK_REL, FILLET_VERTEX_MATCH_REL, LINE_PARALLEL_DENOM } from '../math/tolerances/halfEdge';
import { drawFilledFromArrangement } from './FaceDetection';
import { assertFilletEdgePair, relinkVertexRotation } from './VertexFanSort';
import { rerootLoops, setHalfEdgeFace } from './LinkSplice';
import * as libm from '../math/fdlibm';

/**
 * The tangent-arc geometry of a corner fillet.
 * @internal
 */
export interface FilletCornerGeometry {
    arc: ArcCurve;
    radius: number;
    firstTangent: Vector3;
    secondTangent: Vector3;
    corner: Vector3;
    /** Points from the corner along the first leg, toward the first side point. */
    firstEdgeDir: Vector3;
    /** Points from the corner along the second leg, toward the second side point. */
    secondEdgeDir: Vector3;
}

/**
 * Why a corner fillet was refused; nothing was changed.
 * `not-a-line`: an operand is not a straight edge. `same-edge`: both
 * operands are one edge. `invalid-geometry`: the lines are parallel or
 * do not meet, the radius is not positive, it does not fit on the legs,
 * or the face's outline would be left crossing itself. `manifold-edge`: the ADR-034 preflight (the sketch trim on a
 * closed shell's face). `curved-face`: the face the corner bounds is not
 * flat (a twisted `ruled` / `ruled-chain` face): the arc lies in the
 * plane of the two edges, off that face, as the solid fillet refuses a
 * curved face beside its edge.
 * @internal
 */
export type FilletCornerRefusalReason = 'not-a-line' | 'same-edge' | 'invalid-geometry' | 'manifold-edge' | 'curved-face';

/**
 * A typed refusal of {@link filletCorner}.
 * @internal
 */
export interface FilletCornerRefusal {
    ok: false;
    reason: FilletCornerRefusalReason;
    message: string;
}

/**
 * What {@link applyFilletCorner} made.
 * @internal
 */
export interface FilletCornerResult {
    ok: true;
    /** The arc's pieces (first half-edges, from the first tangent point to the second). */
    arcPieces: HalfEdge[];
    /**
     * The ids of the arc pieces this fillet made. `makeArcEdge` hands back
     * an EXISTING half-edge when one already joins the two tangent points,
     * which is not something the fillet made.
     */
    madeArcIds: string[];
}

/**
 * The size a fillet's bands are relative to: the two edges' extent, the
 * longer edge's length (plan 041 P3).
 */
function filletExtent(e1: HalfEdge, e2: HalfEdge): number {
    const len = (e: HalfEdge) => e.twin!.vertex.position.distanceTo(e.vertex.position);
    return Math.max(len(e1), len(e2));
}

/**
 * Snap `v` to whichever of `±dir` has the larger dot product, preserving
 * length. `dir` must be unit; `zeroLength` is the length below which `v`
 * is zero and comes back unchanged.
 */
function alignToLine(v: Vector3, dir: Vector3, zeroLength: number): Vector3 {
    const len = v.length();
    if (len < zeroLength) return v.clone();
    const d = v.dot(dir);
    const signed = d >= 0 ? dir.clone() : dir.clone().multiplyScalar(-1);
    return signed.multiplyScalar(len);
}

/**
 * Project `point - base` onto `dir` (unit) and return the (signed) scalar,
 * clamped to non-negative so callers can use it as an available leg length.
 */
function projectOnDir(base: Vector3, dir: Vector3, point: Vector3): number {
    const v = new Vector3().subVectors(point, base);
    return Math.max(0, v.dot(dir));
}

/**
 * The fillet's geometry for two line edges:
 *   - the two line directions at the corner,
 *   - the corner intersection P,
 *   - the two tangent points on each line at setback
 *     `radius / tan(halfAngle)`,
 *   - the arc center and the full {@link ArcCurve}.
 *
 * `firstSide` / `secondSide` are points on each line on the side of the
 * corner the fillet keeps (the Fillet tool's click points). `cursorPoint`,
 * when given, defines the radius instead: the radius at which the arc
 * passes near the cursor (the tool's live preview); a cursor not on the
 * bisector's side keeps `radius`.
 *
 * Returns null if any geometric check fails (parallel lines, oversized
 * radius, non-line edges, etc.).
 * @internal
 */
export function filletCornerGeometry(
    e1: HalfEdge,
    e2: HalfEdge,
    firstSide: Vector3,
    secondSide: Vector3,
    radius: number,
    cursorPoint: Vector3 | null = null,
): FilletCornerGeometry | null {
    if (e1.curve.type !== 'line' || e2.curve.type !== 'line') return null;

    // Line endpoints
    const a1 = e1.twin!.vertex.position;
    const a2 = e1.vertex.position;
    const b1 = e2.twin!.vertex.position;
    const b2 = e2.vertex.position;

    // The bands below are relative to the two edges' extent (plan 041
    // P3): a micro-length of it is no length (was 1e-6 absolute, the same
    // at unit size).
    const extent = filletExtent(e1, e2);
    const zeroSq = (APPROXIMATION_REL * extent) ** 2;

    // Unit directions
    const dA = new Vector3().subVectors(a2, a1);
    const dB = new Vector3().subVectors(b2, b1);
    if (!(dA.lengthSq() > zeroSq) || !(dB.lengthSq() > zeroSq)) return null;
    dA.normalize();
    dB.normalize();

    // Closest approach between the two infinite lines.
    // parametric lines: A(s) = a1 + s*dA, B(t) = b1 + t*dB
    // Solve for s,t at closest approach. See
    // https://en.wikipedia.org/wiki/Skew_lines#Distance
    const w0 = new Vector3().subVectors(a1, b1);
    const a = dA.dot(dA); // = 1
    const b = dA.dot(dB);
    const c = dB.dot(dB); // = 1
    const d = dA.dot(w0);
    const e = dB.dot(w0);
    const denom = a * c - b * b;
    if (Math.abs(denom) < LINE_PARALLEL_DENOM) return null; // parallel

    const s = (b * e - c * d) / denom;
    const t = (a * e - b * d) / denom;
    const pA = a1.clone().addScaledVector(dA, s);
    const pB = b1.clone().addScaledVector(dB, t);
    // For a true fillet we need the lines to (approximately) meet, to a
    // share of the edges' extent (plan 041 P3, class 7).
    if (pA.distanceTo(pB) > FILLET_LINES_MEET_REL * extent) {
        // Not coplanar / not intersecting — bail for v1.
        return null;
    }
    const corner = new Vector3().addVectors(pA, pB).multiplyScalar(0.5);

    // Outward legs: from corner toward each side point.
    const leg1 = new Vector3().subVectors(firstSide, corner);
    const leg2 = new Vector3().subVectors(secondSide, corner);
    if (!(leg1.lengthSq() > zeroSq) || !(leg2.lengthSq() > zeroSq)) return null;
    // Snap each leg direction to the nearest line-parallel axis so the
    // click point's small perpendicular jitter doesn't skew the bisector.
    // `alignToLine` PRESERVES the input's length by contract, so its
    // result is a vector along the leg, not a direction. Everything
    // below — `cosTheta`, and through it `theta` / `halfAngle` /
    // `setback` / `centerDist`, plus `bisector` and `projectOnDir` —
    // requires unit vectors, so normalize here.
    const legDir1 = alignToLine(leg1, dA, RESOLUTION_REL * extent).normalize();
    const legDir2 = alignToLine(leg2, dB, RESOLUTION_REL * extent).normalize();

    // Corner angle θ between the two legs (as outgoing rays from
    // `corner`). The fillet sits in the 2α = θ wedge.
    const cosTheta = Math.max(-1, Math.min(1, legDir1.dot(legDir2)));
    const theta = libm.acos(cosTheta);
    if (theta < FILLET_MIN_ANGLE || Math.abs(Math.PI - theta) < FILLET_MIN_ANGLE) return null;
    const halfAngle = theta / 2;

    // Bisector: unit vector between the two legs.
    const bisector = new Vector3().addVectors(legDir1, legDir2).normalize();

    // Derive radius from cursor if provided, otherwise use `radius`.
    let r = radius;
    if (cursorPoint) {
        const toCursor = new Vector3().subVectors(cursorPoint, corner);
        // Project cursor along the bisector: distance from corner to
        // arc tangent-to-tangent midpoint ≈ center distance `r / sin(α)`.
        // We invert to get r that matches the cursor.
        const projBis = toCursor.dot(bisector);
        if (projBis > 0) {
            r = projBis * libm.sin(halfAngle);
        }
    }
    if (!(r >= toleranceContext.linearTimes(FILLET_MIN_RADIUS_LINEAR))) return null;

    // Setbacks
    const setback = r / libm.tan(halfAngle);
    const centerDist = r / libm.sin(halfAngle);

    // Are the setbacks actually within the edges?
    const e1Len = a1.distanceTo(a2);
    const e2Len = b1.distanceTo(b2);
    // Leg length from corner to the far endpoint of each edge.
    // For a line whose corner is at one end, the leg length is the edge length.
    // For a line whose corner is in the interior, the leg length is the
    // distance from corner to the far endpoint along the outward direction.
    const legAvail1 = Math.max(
        projectOnDir(corner, legDir1, a1),
        projectOnDir(corner, legDir1, a2),
    );
    const legAvail2 = Math.max(
        projectOnDir(corner, legDir2, b1),
        projectOnDir(corner, legDir2, b2),
    );
    const slack = FILLET_SETBACK_SLACK_REL * extent;
    if (setback > legAvail1 + slack || setback > legAvail2 + slack) return null;
    // Nor short of them: where a line meets the other's past its near
    // end, a tangent point nearer the corner than that end is off its
    // edge, and splitting the edge there folds it back on itself (fuzz
    // hunt bucket 0490a8b96f: a wedge's bottom edge, its line through the
    // next edge's far corner, with a radius under the gap).
    const legNear1 = Math.min(projectOnDir(corner, legDir1, a1), projectOnDir(corner, legDir1, a2));
    const legNear2 = Math.min(projectOnDir(corner, legDir2, b1), projectOnDir(corner, legDir2, b2));
    if (setback < legNear1 - slack || setback < legNear2 - slack) return null;
    // Sanity: radius shouldn't exceed the smaller edge trivially.
    if (setback > e1Len + e2Len) return null;

    const tangent1 = corner.clone().addScaledVector(legDir1, setback);
    const tangent2 = corner.clone().addScaledVector(legDir2, setback);
    const arcCenter = corner.clone().addScaledVector(bisector, centerDist);

    // Build the arc. Plane normal = legDir1 × legDir2, sign chosen so the
    // arc sweeps from tangent1 to tangent2 through the bisector side.
    const normal = new Vector3().crossVectors(legDir1, legDir2);
    if (normal.lengthSq() < UNIT_ZERO) return null;
    normal.normalize();
    // refAxis: from arcCenter toward tangent1. This is guaranteed to be
    // perpendicular to legDir1 (tangent is perpendicular to radius).
    const refAxis = new Vector3().subVectors(tangent1, arcCenter).normalize();
    const binormal = new Vector3().crossVectors(normal, refAxis);

    // End angle = angle of tangent2 in the arc's local frame.
    const toT2 = new Vector3().subVectors(tangent2, arcCenter);
    const endAngle = libm.atan2(toT2.dot(binormal), toT2.dot(refAxis));
    // We want the shorter sweep (the concave arc). `endAngle` comes out
    // in (-π, π]; take that as the sweep directly.
    let sweepAngle = endAngle;
    if (sweepAngle > Math.PI) sweepAngle -= 2 * Math.PI;
    if (sweepAngle < -Math.PI) sweepAngle += 2 * Math.PI;
    if (Math.abs(sweepAngle) < FILLET_MIN_ANGLE) return null;

    // Re-normalize the (normal, refAxis) basis on construction. The
    // upstream math guarantees orthogonality in exact arithmetic
    // (tangent is perpendicular to radius), but successive Vector3
    // normalizations + cross products can drift the invariants.
    const arc: ArcCurve = normalizeArcBasis({
        type: 'arc',
        center: arcCenter,
        normal,
        radius: r,
        startAngle: 0,
        sweepAngle,
        refAxis,
    });

    return {
        arc,
        radius: r,
        firstTangent: tangent1,
        secondTangent: tangent2,
        corner,
        firstEdgeDir: legDir1,
        secondEdgeDir: legDir2,
    };
}

/**
 * The side points a headless fillet keeps when none are given: on each
 * edge, the endpoint farther from the other edge's line. Where the two
 * edges share a corner vertex that is the far end of each (the corner the
 * edges make); for two lines that cross, it is each line's longer arm.
 * @internal
 */
export function defaultFilletSides(e1: HalfEdge, e2: HalfEdge): { firstSide: Vector3; secondSide: Vector3 } {
    const farther = (e: HalfEdge, other: HalfEdge): Vector3 => {
        const o1 = other.twin!.vertex.position;
        const dir = new Vector3().subVectors(other.vertex.position, o1);
        const lenSq = dir.lengthSq();
        const off = (p: Vector3): number => {
            const w = new Vector3().subVectors(p, o1);
            if (lenSq < UNIT_ZERO_SQ) return w.length();
            return w.addScaledVector(dir, -w.dot(dir) / lenSq).length();
        };
        const p = e.twin!.vertex.position;
        const q = e.vertex.position;
        return (off(q) >= off(p) ? q : p).clone();
    };
    return { firstSide: farther(e1, e2), secondSide: farther(e2, e1) };
}

/**
 * The ADR-034 preflight of the sketch corner surgery, as a typed refusal:
 * `null` when the pair may be filleted, else why not (the
 * `NonManifoldRejection` of `HalfEdgeMesh.assertFilletEdgePair`, reason
 * `manifold-edge`). Other errors are rethrown.
 * @internal
 */
export function filletCornerRefusal(mesh: HalfEdgeMesh, edgeA: HalfEdge, edgeB: HalfEdge): FilletCornerRefusal | null {
    // The arc is drawn in the plane of the two edges. On a face that is
    // not flat (a twisted quad's `ruled` surface, an n-gon's
    // `ruled-chain`) that plane only touches the face at the corner, so
    // the arc would bound a region it is not on: the cut-off part is
    // re-derived `planar` with an outline that is not flat (fuzz hunt
    // bucket c2e9847aaa). Refused, as the solid fillet refuses a curved
    // face beside its edge.
    const bFaces = [edgeB.face, edgeB.twin?.face];
    for (const face of [edgeA.face, edgeA.twin?.face]) {
        if (!face || !bFaces.includes(face) || face.surface.kind === 'planar') continue;
        if (!mesh.isFaceOuterLoopPlanar(face, TOLERANCES.facePlanarity)) {
            return { ok: false, reason: 'curved-face', message: sentences(say('curved-face#fillet-rounds-corner')) };
        }
    }
    try {
        assertFilletEdgePair(mesh, edgeA, edgeB);
        return null;
    } catch (e) {
        if (e instanceof NonManifoldRejection) return { ok: false, reason: 'manifold-edge', message: e.message };
        throw e;
    }
}

/**
 * Whether rounding the corner of `edgeA` and `edgeB` with `geometry`
 * leaves the outline of the flat face they bound crossing itself, as
 * validator rule 8g will read it. The rule reads a loop with a band
 * relative to the loop's extent (`SelfCrossingLoop.ts`), so a corner
 * lying past a side by a hair under the band is a touch; the fillet
 * takes a corner off the loop, the extent and the band shrink with it,
 * and the same corner, unmoved, becomes a figure eight (fuzz hunt bucket
 * ae8f02fc17: a spike's tip 8.9e-5 past the far side of a face 89 across).
 * So the loop is read now with the band of the loop the fillet leaves:
 * its corners but this one, the tangent points and the arc's middle.
 */
function filletCrossesOutline(mesh: HalfEdgeMesh, edgeA: HalfEdge, edgeB: HalfEdge, geometry: FilletCornerGeometry): boolean {
    const face = commonFace(edgeA, edgeB);
    // Rule 8g reads a `planar` face without holes (rule 8e reads the rest).
    if (!face || face.surface.kind !== 'planar' || face.innerLoops.length > 0 || !face.outerLoop) return false;
    const aEnds = [edgeA.twin?.vertex, edgeA.vertex], bEnds = [edgeB.twin?.vertex, edgeB.vertex];
    const corner = aEnds.find((v) => v && bEnds.includes(v));
    const loop = mesh.getFaceHalfEdges(face, 'outer');
    return loopSelfCrossing(mesh, loop, false, filletLoopBand(loop, corner, geometry)) !== null;
}

/** Rule 8g's band for the loop the fillet leaves: its corners but `corner`, the tangent points and the arc's middle. */
function filletLoopBand(loop: readonly HalfEdge[], corner: Vertex | undefined, geometry: FilletCornerGeometry): number {
    const pts = loop.map((h) => h.vertex).filter((v) => v !== corner).map((v) => v.position);
    pts.push(geometry.firstTangent, geometry.secondTangent, pointOnArc(geometry.arc, 0.5));
    return LOOP_BOX_PAD_REL * scaleFor(pts);
}

/**
 * Whether a tangent point lands, within `tol`, on a vertex that is not an
 * end of either operand edge: a corner of another part lying in the
 * sketch's plane, not joined to it (fuzz nightly seed 23: a sketch
 * triangle 5e-9 off a hexagonal prism's bottom, a tangent point 1e-8 from
 * the prism's corner). The edge would be split beside that vertex and the
 * arc drawn from there would meet it at once, a piece 1e-8 long that
 * threads the sketch's face loop through the other part's corner.
 */
function tangentOnForeignVertex(
    mesh: HalfEdgeMesh, edgeA: HalfEdge, edgeB: HalfEdge, geometry: FilletCornerGeometry, tol: number,
): boolean {
    const own = new Set([edgeA.vertex, edgeA.twin?.vertex, edgeB.vertex, edgeB.twin?.vertex]);
    return [geometry.firstTangent, geometry.secondTangent].some((p) => {
        const hit = mesh.findVertexAt(p, tol);
        return hit !== null && !own.has(hit);
    });
}

/** The face both edges bound (either half of each), or `null`. */
function commonFace(edgeA: HalfEdge, edgeB: HalfEdge): Face | null {
    const bFaces = [edgeB.face, edgeB.twin?.face];
    return [edgeA.face, edgeA.twin?.face].find((f) => f && bFaces.includes(f)) ?? null;
}

/**
 * The end of `edge` a tangent point at `position` lands on: an end within
 * `tol` of it, or, with `pastEnds` (a refit tangent point,
 * {@link applyFilletCorner}, which may pass the end by up to the match
 * band and the setback slack), the end of the segment it passed; else
 * `null` (the edge is split there).
 */
function endAt(edge: HalfEdge, position: Vector3, tol: number, pastEnds: boolean): Vertex | null {
    const a = edge.twin!.vertex;
    const b = edge.vertex;
    if (a.position.distanceTo(position) < tol) return a;
    if (b.position.distanceTo(position) < tol) return b;
    if (!pastEnds) return null;
    const ab = new Vector3().subVectors(b.position, a.position);
    const u = new Vector3().subVectors(position, a.position).dot(ab) / ab.lengthSq();
    if (u <= 0) return a;
    if (u >= 1) return b;
    return null;
}

/**
 * The fillet arc through `p1` on the first leg and `p2` on the second:
 * center on the corner's bisector, equidistant from both. With equal
 * setbacks `s1 = s2` (`(p − corner) · legDir`) it is the exact tangent arc
 * of radius `s · tan(θ/2)`, the arc of {@link filletCornerGeometry}. With
 * unequal ones no circle is tangent to both lines at both points; this one
 * is tangent at the mean setback and meets each leg at an angle of
 * `asin(|s1 − s2| / 2ρ)` at its ends, split evenly between them.
 */
function filletArcThrough(geometry: FilletCornerGeometry, p1: Vector3, p2: Vector3): ArcCurve | null {
    const { corner, firstEdgeDir: d1, secondEdgeDir: d2 } = geometry;
    const s1 = new Vector3().subVectors(p1, corner).dot(d1);
    const s2 = new Vector3().subVectors(p2, corner).dot(d2);
    const bisector = new Vector3().addVectors(d1, d2).normalize();
    // The angle between the bisector and each leg is θ/2.
    const cosHalf = bisector.dot(d1);
    if (!(cosHalf > 0)) return null;
    const center = corner.clone().addScaledVector(bisector, (s1 + s2) / (2 * cosHalf));
    // That center is equidistant from `p1` and `p2` only while both lie on
    // their legs' lines. A reused end vertex need not: where the two
    // lines meet at a shallow angle their computed corner lies off the
    // authored corner, and the vertex lies beside the leg by about as
    // much (fuzz hunt bucket ce42e60ff1), so a circle of `p1`'s radius
    // missed it. Move the center onto the plane of points equidistant from
    // both, and the plane onto the chord, so the arc runs through both.
    const chord = new Vector3().subVectors(p2, p1);
    const chordLen = chord.length();
    if (!(chordLen > 0)) return null;
    chord.divideScalar(chordLen);
    const normal = geometry.arc.normal.clone().addScaledVector(chord, -geometry.arc.normal.dot(chord));
    if (!(normal.lengthSq() > UNIT_ZERO_SQ)) return null;
    normal.normalize();
    const mid = new Vector3().addVectors(p1, p2).multiplyScalar(0.5);
    center.addScaledVector(chord, -new Vector3().subVectors(center, mid).dot(chord));
    center.addScaledVector(normal, -new Vector3().subVectors(center, mid).dot(normal));
    const toP1 = new Vector3().subVectors(p1, center);
    const radius = toP1.length();
    if (!(radius > 0)) return null;
    const refAxis = toP1.divideScalar(radius);
    const binormal = new Vector3().crossVectors(normal, refAxis);
    const toP2 = new Vector3().subVectors(p2, center);
    const sweepAngle = libm.atan2(toP2.dot(binormal), toP2.dot(refAxis));
    if (Math.abs(sweepAngle) < FILLET_MIN_ANGLE) return null;
    return normalizeArcBasis({ type: 'arc', center, normal, radius, startAngle: 0, sweepAngle, refAxis });
}

/**
 * Where the fillet's arc goes on `first` / `second` ({@link applyFilletCorner}):
 * the two tangent points, the edge ends reused for them (within
 * `matchTol`), and the arc fitted through the points its vertices take.
 * `null` when no arc fits. Reads the mesh, does not change it.
 */
function placeFilletArc(
    first: HalfEdge, second: HalfEdge, geometry: FilletCornerGeometry, matchTol: number,
): { points: Vector3[]; ends: (Vertex | null)[]; arc: ArcCurve } | null {
    // A tangent point within the match band of an edge's end reuses that
    // end instead of leaving a sliver stub. The arc must then end at the
    // reused vertex, not at its computed tangent point: when one end is
    // reused, the other tangent point moves to the same setback (the
    // tangent arc through the reused vertex, of radius `s · tan(θ/2)`),
    // which may land it on its own edge's end in turn; when both are
    // reused the arc runs through both ({@link filletArcThrough}).
    const dirs = [geometry.firstEdgeDir, geometry.secondEdgeDir];
    const edges = [first, second];
    const points = [geometry.firstTangent.clone(), geometry.secondTangent.clone()];
    const ends = [endAt(first, points[0], matchTol, false), endAt(second, points[1], matchTol, false)];
    for (const [i, j] of [[0, 1], [1, 0]]) {
        const reused = ends[i];
        if (!reused || ends[j]) continue;
        const setback = new Vector3().subVectors(reused.position, geometry.corner).dot(dirs[i]);
        points[j] = geometry.corner.clone().addScaledVector(dirs[j], setback);
        ends[j] = endAt(edges[j], points[j], matchTol, true);
    }
    // The arc is always fitted through the two points its vertices take,
    // reused or split there: `geometry.arc`, built from a corner that may
    // lie far off (a shallow corner), can miss its own tangent points by
    // more than the band rule 31 allows at the arc's small size (fuzz hunt
    // bucket ce42e60ff1). With no end reused the fit is that arc.
    const arc = filletArcThrough(geometry, ends[0]?.position ?? points[0], ends[1]?.position ?? points[1]);
    return arc ? { points, ends, arc } : null;
}

/**
 * The corner fillet's surgery on edges `firstEdgeId` / `secondEdgeId`
 * with `geometry` ({@link filletCornerGeometry}). Run it inside an undo
 * step, after the preflight ({@link filletCornerRefusal}). Returns `null`
 * when an edge is gone or both tangent points land on one vertex (nothing
 * is made); the edges may then have been split.
 * @internal
 */
export function applyFilletCorner(
    mesh: HalfEdgeMesh,
    firstEdgeId: string,
    secondEdgeId: string,
    geometry: FilletCornerGeometry,
): FilletCornerResult | null {
    // Identify the corner vertex (if any) BEFORE splitting — once
    // splitEdge runs, vertex IDs change but positions don't, so a
    // position lookup against the freshly-split mesh would still
    // find the same vertex. Doing it up-front is just clearer.
    // Uses the spatial-index-accelerated `mesh.findVertexAt`
    // rather than a file-local linear scan (review).
    const first = mesh.halfEdges.get(firstEdgeId);
    const second = mesh.halfEdges.get(secondEdgeId);
    if (!first || !second) return null;
    // Relative to the two edges' extent, measured before the splits (plan
    // 041 P3; 1e-4 at unit size, as before).
    const matchTol = FILLET_VERTEX_MATCH_REL * filletExtent(first, second);
    const cornerVertex = mesh.findVertexAt(geometry.corner, matchTol);

    const placed = placeFilletArc(first, second, geometry, matchTol);
    if (!placed) return null;
    const { points, ends, arc } = placed;
    // Split each edge at its tangent point where no end is reused.
    if (ends[0] && ends[0] === ends[1]) return null;
    const v1 = ends[0] ?? mesh.splitEdge(first, points[0]);
    const secondNow = mesh.halfEdges.get(secondEdgeId);
    if (!secondNow) return null;
    const v2 = ends[1] ?? mesh.splitEdge(secondNow, points[1]);
    if (v1.id === v2.id) return null;
    const edgesBefore = new Set(mesh.halfEdges.keys());
    const facesBefore = new Set(mesh.faces.keys());
    // ADR-108 K1 — the arc is split wherever it crosses another
    // edge, of any kind (a Bézier or a trim included), at the true
    // crossing, as the Arc tools' arcs are; the pieces are its
    // edges. With no crossing it is the one arc `makeArcEdge`
    // makes (a digon with an existing chord included). A loop it closes
    // is filled from the arrangement (ADR-080 W23).
    const arcPieces = drawFilledFromArrangement(mesh, () => mesh.makeArcEdgeWithCrossings(v1, v2, arc, true), true);
    const madeArcIds = arcPieces.filter((h) => !edgesBefore.has(h.id)).map((h) => h.id);

    // Trim the wings (the corner-side stubs of each operand edge)
    // when the corner is at a real, shared mesh vertex. When the
    // operand lines crossed in space without an authored shared
    // vertex, `cornerVertex` is null and trim is skipped — the
    // arc lands but the original edges stay intact, since
    // removing a segment of a through-line would cut topology
    // the user didn't author.
    if (cornerVertex) {
        trimFilletWings(mesh, v1, v2, cornerVertex, arcPieces, facesBefore);
    }
    return { ok: true, arcPieces, madeArcIds };
}

/**
 * Fillet the corner of line edges `edgeA` and `edgeB` at `radius`: the
 * geometry ({@link filletCornerGeometry}, keeping `sides` or
 * {@link defaultFilletSides}), the ADR-034 preflight, then the surgery
 * ({@link applyFilletCorner}). A refusal comes back typed with the mesh
 * untouched. Does not route a solid's corner to the solid-edge fillet
 * ({@link solidEdgeAtCorner}); on a solid's face the preflight refuses.
 * @internal
 */
export function filletCorner(
    mesh: HalfEdgeMesh,
    edgeA: HalfEdge,
    edgeB: HalfEdge,
    radius: number,
    sides?: { firstSide: Vector3; secondSide: Vector3 },
): FilletCornerResult | FilletCornerRefusal {
    const plan = planFilletCorner(mesh, edgeA, edgeB, radius, sides);
    if (!plan.ok) return plan;
    return applyFilletCorner(mesh, edgeA.id, edgeB.id, plan.geometry)
        ?? { ok: false, reason: 'invalid-geometry', message: sentences(say('invalid-geometry#fillet-both-tangent')) };
}

/**
 * The checks of {@link filletCorner} without the surgery: the geometry,
 * or why there is none. The mesh is not changed.
 * @internal
 */
export function planFilletCorner(
    mesh: HalfEdgeMesh,
    edgeA: HalfEdge,
    edgeB: HalfEdge,
    radius: number,
    sides?: { firstSide: Vector3; secondSide: Vector3 },
): { ok: true; geometry: FilletCornerGeometry } | FilletCornerRefusal {
    if (edgeA.curve.type !== 'line' || edgeB.curve.type !== 'line') {
        return { ok: false, reason: 'not-a-line', message: sentences(say('not-a-line#fillet-rounds-corner')) };
    }
    if (edgeA === edgeB || edgeA.twin === edgeB) {
        return { ok: false, reason: 'same-edge', message: sentences(say('same-edge#fillet-needs-two')) };
    }
    const { firstSide, secondSide } = sides ?? defaultFilletSides(edgeA, edgeB);
    const geometry = filletCornerGeometry(edgeA, edgeB, firstSide, secondSide, radius);
    if (!geometry) return { ok: false, reason: 'invalid-geometry', message: sentences(say('invalid-geometry#fillet-geometry-invalid')) };
    const refusal = filletCornerRefusal(mesh, edgeA, edgeB);
    if (refusal) return refusal;
    if (filletCrossesOutline(mesh, edgeA, edgeB, geometry)) {
        return { ok: false, reason: 'invalid-geometry', message: sentences(say('invalid-geometry#fillet-rounding-corner')) };
    }
    // The arc against the face's free sides (rule 8g reads the loop's own
    // edges above; the arc is not in it yet): a crossing farther than the
    // band from the arc's ends.
    const face = commonFace(edgeA, edgeB);
    const matchTol = FILLET_VERTEX_MATCH_REL * filletExtent(edgeA, edgeB);
    if (tangentOnForeignVertex(mesh, edgeA, edgeB, geometry, matchTol)
        || filletTangentNearEdge(mesh, [edgeA, edgeB], [geometry.firstTangent, geometry.secondTangent], matchTol)) {
        return { ok: false, reason: 'invalid-geometry', message: sentences(say('invalid-geometry#fillet-geometry-invalid')) };
    }
    const placed = face && placeFilletArc(edgeA, edgeB, geometry, matchTol);
    const corner = sharedCorner(edgeA, edgeB) ?? undefined;
    if (face && face.outerLoop && placed
        && filletArcMeetsOutline(mesh, face, [edgeA, edgeB], placed.arc, filletLoopBand(mesh.getFaceHalfEdges(face, 'outer'), corner, geometry))) {
        return { ok: false, reason: 'invalid-geometry', message: sentences(say('invalid-geometry#fillet-arc-cross')) };
    }
    return { ok: true, geometry };
}

/**
 * Remove the corner-side stubs ("wings") left over after a fillet inserts
 * tangent vertices on each operand edge.
 *
 * The pre-fillet mesh has a corner vertex `cornerVertex` shared between
 * the two operand edges. After `splitEdge` runs at each tangent point,
 * `v1` (tangent on edge 1) and `v2` (tangent on edge 2) each have a
 * direct edge back to `cornerVertex` — the stubs that, in the direct-modeling
 * model, get trimmed when the fillet commits.
 *
 * This helper:
 *   - Locates the half-edge pair `v1 ↔ cornerVertex` (wing on edge 1)
 *     via `mesh.findHalfEdge`.
 *   - Locates the half-edge pair `v2 ↔ cornerVertex` (wing on edge 2).
 *   - Adds both pairs to a deletion set.
 *   - If, after deleting both wings, `cornerVertex` would have no
 *     remaining incident half-edges (the typical L-corner case), adds
 *     it to the deletion set as well so the user doesn't see an
 *     orphaned vertex floating in space.
 *   - Calls `mesh.deleteEntities` once with the full set.
 *
 * Uses the canonical `mesh.findHalfEdge` (vertex-rotation circulation,
 * accelerated by the spatial index for the corner-vertex lookup that
 * {@link applyFilletCorner} does up front). The earlier file-local
 * linear-scan helpers were removed per review feedback.
 *
 * Bails silently if either wing can't be located — the alternative
 * (asserting) would crash a user-driven gesture for what's effectively
 * a no-op trim.
 * @internal
 */
export function trimFilletWings(
    mesh: HalfEdgeMesh,
    v1: Vertex,
    v2: Vertex,
    cornerVertex: Vertex,
    arcPieces: readonly HalfEdge[],
    facesBefore?: ReadonlySet<string>,
): void {
    // `findHalfEdge(from, to)` returns the half-edge from→to. Try both
    // orientations because we don't know which side of each pair is
    // currently the "outgoing" edge from each vertex's halfEdge slot.
    const wing1 = mesh.findHalfEdge(v1, cornerVertex)
        ?? mesh.findHalfEdge(cornerVertex, v1);
    const wing2 = mesh.findHalfEdge(v2, cornerVertex)
        ?? mesh.findHalfEdge(cornerVertex, v2);
    if (!wing1 || !wing2) return;

    const idsToDelete = new Set<string>();
    idsToDelete.add(wing1.id);
    if (wing1.twin) idsToDelete.add(wing1.twin.id);
    idsToDelete.add(wing2.id);
    if (wing2.twin) idsToDelete.add(wing2.twin.id);

    // If the arc took the `splitFace` path — which fires whenever v1 and
    // v2 already share a face, i.e. the operands are part of a closed face
    // boundary — it cut off a "corner" face whose outer loop runs through
    // both wings and the arc: {wing1.twin, arc, wing2} for a plain fillet,
    // longer when the arc was split where it crosses another edge
    // (ADR-108 K1) and that edge's pieces bound the corner too. With the
    // wings about to be deleted, that loop would collapse to dangling
    // edges: a phantom face that pollutes `relinkVertexRotation`'s sector
    // accounting and breaks neighboring face loops. Detect
    // it — a closed loop holding both wings AND a piece of the arc — and
    // queue it for deletion. The arc half-edge on that side then becomes a
    // boundary half-edge and the `relinkVertexRotation` calls below splice
    // it into the surviving perimeter cleanly.
    //
    // The corner face can land on EITHER side of the arc depending on
    // where the corner sits in the original face's loop direction, so the
    // faces on both sides of every arc piece are candidates. A face that
    // holds both wings but no piece of the arc (the operand face itself,
    // when the arc lies outside it) is never one.
    const arcIds = new Set<string>();
    for (const h of arcPieces) { arcIds.add(h.id); if (h.twin) arcIds.add(h.twin.id); }
    const triangleCandidates: Face[] = [];
    for (const h of arcPieces) {
        if (h.face) triangleCandidates.push(h.face);
        if (h.twin?.face) triangleCandidates.push(h.twin.face);
    }
    const wings = [wing1, wing2].map((w) => (w.twin ? [w.id, w.twin.id] : [w.id]));
    for (const triangleFace of triangleCandidates) {
        if (!triangleFace || idsToDelete.has(triangleFace.id)) continue;
        const region = cornerRegion(triangleFace, arcIds, wings, false) ?? cornerRegion(triangleFace, arcIds, wings, true);
        if (region) for (const f of region) idsToDelete.add(f.id);
    }

    // If `cornerVertex` has no remaining incident half-edges after the
    // wings are removed, drop the vertex too. In the simple shared-corner
    // case this is always true (the vertex existed only as the meeting
    // point of e1 and e2, both of which are now disconnected from it).
    // If a third edge happens to meet at the corner, leave the vertex in
    // place — it's still meaningful to that other edge.
    // Faces the arc's draw filled (a corner of a hole fills the hole on
    // both sides of the arc) count as going too.
    const filled = new Set(idsToDelete);
    if (facesBefore) for (const id of mesh.faces.keys()) if (!facesBefore.has(id)) filled.add(id);
    const widened = arcOutsideFace(mesh, v1, v2, cornerVertex, arcPieces, filled);
    if (widened) {
        for (const h of arcPieces) for (const f of [h.face, h.twin?.face]) if (f && filled.has(f.id)) idsToDelete.add(f.id);
        // A reflex corner: the arc lies outside the face the wings bound
        // (the corner face, if the arrangement filled one, is outside it
        // too, and goes). The face takes the arc in place of the wings: it
        // grows by the corner's sliver.
        setHalfEdgeFace(widened.arc, widened.face);
        rerootLoops(widened.face, new Set([widened.wingBefore, widened.wingAfter]), widened.arc[0]);
    }

    let remainingRefs = 0;
    for (const he of mesh.halfEdges.values()) {
        if (idsToDelete.has(he.id)) continue;
        if (he.vertex === cornerVertex) {
            remainingRefs++;
            break;
        }
        if (he.twin?.vertex === cornerVertex) {
            remainingRefs++;
            break;
        }
    }
    if (remainingRefs === 0) {
        idsToDelete.add(cornerVertex.id);
    }

    mesh.deleteEntities(idsToDelete);

    // `deleteEntities` patches face-cycle next/prev for the surviving
    // half-edges, but the vertex rotation around `v1` and `v2` is
    // ordered by angle (set up via `linkEdgePairAtVertex` at split
    // time). After the wings disappear the rotation needs to be
    // re-sorted from the surviving edges, otherwise downstream
    // rotation-walking queries (`findHalfEdge`, `findCommonFace`)
    // can fail to find an edge that exists in the mesh — the
    // half-edge would be in `mesh.halfEdges` but no longer reachable
    // via `v1.halfEdge → twin.next → ...`. (review.)
    relinkVertexRotation(mesh, v1);
    relinkVertexRotation(mesh, v2);
    if (widened) for (const h of widened.arc.slice(1)) relinkVertexRotation(mesh, h.twin!.vertex);
}

/**
 * The faces of the corner the fillet cuts off, from `seed`, a face on one
 * side of the arc: the faces reached from `seed` across edges that are
 * neither a wing nor an arc piece, when they are closed by the two wings
 * and the arc alone. A wire or edge drawn from the corner to the arc
 * (a slit from the corner the arc crosses) divides the corner into
 * more than one face, none holding both wings (fuzz hunt bucket
 * 3a1558905d); each would be left with a wing gone from its loop.
 * `null` when `seed` is not in the corner: its faces reach an edge with no
 * face of theirs on the other side (the outline beyond the corner, the
 * part the fillet keeps), or they do not hold both wings and a piece of
 * the arc (the face the wings bound at a reflex corner). Without `spread`,
 * the test is of `seed` alone, whatever else bounds it (the corner face
 * of a plain fillet, or one an edge the arc crosses also bounds).
 */
function cornerRegion(seed: Face, arcIds: ReadonlySet<string>, wings: readonly string[][], spread: boolean): Face[] | null {
    const wingIds = new Set(wings.flat());
    const region = new Set<Face>([seed]);
    const queue = [seed];
    const seen = new Set<string>();
    let arc = false;
    for (let face = queue.pop(); face; face = queue.pop()) {
        for (const start of [face.outerLoop, ...face.innerLoops]) {
            if (!start) return null;
            let h: HalfEdge | null = start;
            for (let safety = 0; h && safety < 64; safety++) {
                seen.add(h.id);
                if (arcIds.has(h.id)) arc = true;
                else if (spread && !wingIds.has(h.id)) {
                    const other = h.twin?.face ?? null;
                    if (!other) return null;
                    if (!region.has(other)) { region.add(other); queue.push(other); }
                }
                h = h.next;
                if (h === start) break;
                if (safety === 63 || !h) return null;
            }
        }
    }
    return arc && wings.every((w) => w.some((id) => seen.has(id))) ? [...region] : null;
}

/**
 * At a reflex corner of a face the fillet arc lies outside it: the arc is
 * a chain from `v1` to `v2` bounding no face but ones the fillet made
 * (`dying`: the corner face, and what the arc's draw filled) on either side, and the wings are consecutive on
 * one of the face's loops (`v1 → corner → v2` or the reverse). Returns
 * that face, its two wing halves, and the arc's halves in the loop's
 * direction; `null` when the arc bounds a face that stays (the convex
 * case: the corner face cut off) or the wings are not one face's corner.
 */
function arcOutsideFace(
    mesh: HalfEdgeMesh,
    v1: Vertex,
    v2: Vertex,
    cornerVertex: Vertex,
    arcPieces: readonly HalfEdge[],
    dying: ReadonlySet<string>,
): { face: Face; wingBefore: HalfEdge; wingAfter: HalfEdge; arc: HalfEdge[] } | null {
    const gone = (f: Face | null) => !f || dying.has(f.id);
    if (arcPieces.length === 0 || !arcPieces.every((h) => gone(h.face) && gone(h.twin?.face ?? null))) return null;
    for (const [from, to] of [[v1, v2], [v2, v1]]) {
        const wingBefore = mesh.findHalfEdge(from, cornerVertex);
        const wingAfter = mesh.findHalfEdge(cornerVertex, to);
        if (!wingBefore?.face || gone(wingBefore.face) || !wingAfter || wingBefore.next !== wingAfter || wingAfter.face !== wingBefore.face) continue;
        const arc = arcChain(arcPieces, from, to);
        if (arc) return { face: wingBefore.face, wingBefore, wingAfter, arc };
    }
    return null;
}

/** The halves of `pieces` (or their twins) that run as one chain from `from` to `to`; `null` if they do not. */
function arcChain(pieces: readonly HalfEdge[], from: Vertex, to: Vertex): HalfEdge[] | null {
    const halves = pieces.flatMap((h) => (h.twin ? [h, h.twin] : [h]));
    const chain: HalfEdge[] = [];
    let at = from;
    while (at !== to) {
        const step = halves.find((h) => h.twin?.vertex === at && !chain.includes(h) && !chain.includes(h.twin!));
        if (!step || chain.length >= pieces.length) return null;
        chain.push(step);
        at = step.vertex;
    }
    return chain.length === pieces.length ? chain : null;
}

/**
 * The vertex two line edges share — their corner — or `null` when they do
 * not meet at a mesh vertex. Two edges that merely cross in space (no
 * authored intersection) have no corner in this sense; the click path
 * still fillets those (trim skipped), the selection path does not name
 * them (ADR-095 D3: "2 line edges sharing a vertex").
 * @internal
 */
export function sharedCorner(edgeA: HalfEdge, edgeB: HalfEdge): Vertex | null {
    const aEnds = [edgeA.vertex, edgeA.twin?.vertex];
    const bEnds = [edgeB.vertex, edgeB.twin?.vertex];
    for (const v of aEnds) {
        if (v && bEnds.includes(v)) return v;
    }
    return null;
}

/**
 * One key per undirected edge: the id of its canonical half (`edgeOf`,
 * ADR-110 phase 2).
 * @internal
 */
export function undirectedEdgeKey(he: HalfEdge): string {
    return edgeOf(he).id;
}

/**
 * Every DISTINCT undirected edge incident to `vertex`, one half-edge per
 * edge, in rotation order, over every fan at the vertex (ADR-110 phase 2,
 * D4). A ring that does not close gives no edges.
 * @internal
 */
export function distinctEdgesAtVertex(mesh: HalfEdgeMesh, vertex: Vertex): HalfEdge[] {
    const out: HalfEdge[] = [];
    if (!vertex.halfEdge) return out;
    let fans: HalfEdge[][];
    try {
        fans = collectVertexFans(vertex, mesh.loopWalkBound(), 'filletCorner.edgesAtVertex');
    } catch (e) {
        if (isRingCorruption(e)) return out;
        throw e;
    }
    const seen = new Set<string>();
    for (const fan of fans) {
        const inFan = new Set<string>();
        for (const h of fan) {
            const key = undirectedEdgeKey(h);
            if (inFan.has(key)) break; // the rotation re-entered an edge: stop
            inFan.add(key);
            if (seen.has(key)) continue; // another use of an edge already met
            seen.add(key);
            out.push(h);
        }
    }
    return out;
}

/**
 * ADR-108 K9 row 3 — two edges of one face of a solid, meeting at a
 * corner: on a solid the corner is rounded by rounding the solid's edge
 * there, the third edge at the corner. When that edge is square to the
 * face, its fillet cuts the face in exactly the arc the corner fillet
 * would draw. Returns `null` when the pair is not on a solid (the corner
 * fillet of a sketch), else the third edge's reading or why it cannot be
 * used.
 * @internal
 */
export function solidEdgeAtCorner(
    mesh: HalfEdgeMesh,
    edgeA: HalfEdge,
    edgeB: HalfEdge,
): SolidEdgeReading | SolidFilletRefusal | null {
    const onSolid = (e: HalfEdge) => !!e.face && !!e.twin?.face;
    if (!onSolid(edgeA) || !onSolid(edgeB)) return null;
    const corner = sharedCorner(edgeA, edgeB);
    const pickSolidEdge: SolidFilletRefusal = {
        ok: false,
        reason: 'vertex-blend',
        message: sentences(say('vertex-blend#solid-fillet-rounds')),
    };
    if (!corner) return pickSolidEdge;
    const fan = distinctEdgesAtVertex(mesh, corner);
    const keyA = undirectedEdgeKey(edgeA);
    const keyB = undirectedEdgeKey(edgeB);
    const others = fan.filter((h) => undirectedEdgeKey(h) !== keyA && undirectedEdgeKey(h) !== keyB);
    if (fan.length !== 3 || others.length !== 1) return pickSolidEdge;
    const third = others[0];
    const reading = readSolidFilletEdge(mesh, third);
    if (!reading.ok) {
        return {
            ...reading,
            message: reading.reason === 'end-face-not-square'
                ? sentences(say('end-face-not-square#corner'))
                : reading.message,
        };
    }
    // Square at the picked corner: the end face there holds both legs.
    const end = reading.ends.find((e) => e.corner === corner);
    const holds = (f: Face, e: HalfEdge) => facesAroundEdge(e).includes(f); // every face on it (ADR-110 phase 2)
    if (!end || !holds(end.endFace, edgeA) || !holds(end.endFace, edgeB)) return pickSolidEdge;
    return reading;
}
