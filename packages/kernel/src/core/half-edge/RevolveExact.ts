import { Vector3 } from '../math/linear';
import { TOLERANCES } from '../math/KernelTolerances';
import { toleranceContext } from '../ToleranceContext';
import { LINE_CURVE, normalizeArcBasis, type ArcCurve, type EdgeCurve } from './EdgeCurve';
import { makeQuadRuledSurface } from './FaceSurface';
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { sampleHalfEdgeUniform } from './EdgeTessellation';
import { trimmedRailImplOrNull } from './TrimmedRailCore';
import type { RevolveAcrossAxisPlan } from './RevolveAcrossAxis';
import type { RationalBezierBicubicPatchFaceSurface } from './FaceSurface';
import { poleFaceSurface } from './RevolvePoleFaces';
export { poleFaceSurface, reconcilePoleFaces } from './RevolvePoleFaces';
import {
    isConicCurve,
    isCubicProfileCurve,
    isProfileCurve,
    patchMidNormal,
    pointOnProfileCurve,
    profileCurveChords,
    profileCurvePieces,
    reversePatchU,
    revolvedProfilePatch,
    turnProfileCurve,
    type ConicCurve,
    type ProfileCurve,
    type ProfileSegment,
} from './RevolvePatch';
import { hypot2 } from '../math/hypot';
import { RESOLUTION_REL } from '../math/tolerances/basis';
import { scaleFor } from '../math/ScaleRelativeTolerance';
import * as libm from '../math/fdlibm';

/**
 * ADR-028 R4, slice 1 — a revolve's walls are surfaces of revolution, not
 * flat strips (decision 2026-10-16: full R4).
 *
 * A straight profile edge turned about an axis sweeps a cylinder, a cone or
 * a flat ring. Each wall quad of a revolve has two straight sides (the
 * profile edge at two stations) and two sides that run round the axis.
 * This pass makes each of those an arc about the axis and re-tags the quad
 * as a `ruled` face with the arcs as its rails: two coaxial arcs over the
 * same angle, joined by straight rulings, are exactly the surface the
 * profile edge sweeps. No new face kind is needed (the circle-and-extrude
 * cylinder is built the same way).
 *
 * `step` is the turn between stations; an edge is a round side when it
 * joins two points on one circle about the axis that far apart. Two
 * coaxial arcs over the same turn joined at matching angles are exact for
 * any straight profile edge, even one skew to the axis (the rotated line
 * at each angle is the ruling there).
 *
 * The arcs must each turn less than a half-turn for the ruled read to be
 * unambiguous; {@link revolveStations} gives a station count that keeps them
 * at most a quarter-turn.
 *
 * **Poles (slice 2).** Where the profile ends on the axis the band is a
 * fan of triangles about one apex vertex. Each triangle's one round side
 * becomes an arc too, and the triangle is the cone its straight profile
 * edge sweeps: a `trimmed-rail` face whose second rail is the apex, one
 * point ({@link poleFaceSurface}), or `planar` when the edge is square to
 * the axis (a sector of a flat disc). A cone tip needs the lazy
 * `trimmed-rail` implementation; until it has loaded (the call starts the
 * load) the fan, and every band joined to it, stays faceted.
 *
 * Only wall quads and pole triangles are touched, and only those whose
 * round sides border other such faces or nothing; anything else beside a
 * round side keeps its band faceted. Returns the number of edges made
 * arcs.
 * @internal
 */
export function exactRevolutionWalls(
    mesh: HalfEdgeMesh,
    walls: readonly Face[],
    axis: { origin: Vector3; direction: Vector3 },
    step: number,
    profile?: readonly ProfileSegment[],
): number {
    const dir = axis.direction.clone().normalize();
    const quads = new Set<Face>();
    let extent = 0;
    for (const f of walls) {
        if (!mesh.faces.has(f.id) || f.innerLoops.length > 0) continue;
        const hes = mesh.getFaceHalfEdges(f, 'outer');
        if (hes.length !== 4 && hes.length !== 3) continue;
        quads.add(f);
        for (const h of hes) extent = Math.max(extent, h.vertex.position.distanceTo(axis.origin));
    }
    const tol = Math.max(TOLERANCES.derivedLookupFloor, TOLERANCES.derivedFollowRel * extent);
    const foot = (p: Vector3) => axis.origin.clone().addScaledVector(dir, new Vector3().subVectors(p, axis.origin).dot(dir));
    const onAxis = (p: Vector3) => foot(p).distanceTo(p) <= tol;
    // A cone tip is a `trimmed-rail`; without its implementation a fan
    // stays faceted (the lookup starts the load).
    const coneTips = trimmedRailImplOrNull() !== null;

    // Slice 3: which profile edge each straight side of a wall is, at
    // which station, and the curve it carries there.
    const meridian = profile && profile.some((sg) => sg.curve) ? meridianReader(profile, axis.origin, dir, tol) : null;
    // A wall whose straight sides are a curved profile edge (an arc, an
    // ellipse, slice 4 a cubic Bézier): the patch it becomes, and the
    // curve of each of those sides.
    const patches = new Map<Face, { surface: RationalBezierBicubicPatchFaceSurface; sides: { h: HalfEdge; curve: ProfileCurve }[] }>();

    // Each face's round sides, as the arcs they would become: two on a
    // quad, one on a pole triangle (its other two sides run to the apex).
    const round = new Map<Face, { h: HalfEdge; arc: ArcCurve }[]>();
    for (const f of quads) {
        const sides: { h: HalfEdge; arc: ArcCurve }[] = [];
        for (const h of mesh.getFaceHalfEdges(f, 'outer')) {
            if (h.curve.type !== 'line' || !h.twin) continue;
            const arc = arcAboutAxis(h.twin.vertex.position, h.vertex.position, foot, dir, tol);
            // A profile edge can have both ends on one circle too (a
            // profile not in a plane through the axis); a round side
            // turns by the station step.
            if (arc && Math.abs(arc.sweepAngle - Math.abs(step)) <= TOLERANCES.derivedFollowRel * Math.PI * 2) sides.push({ h, arc });
        }
        const hes = mesh.getFaceHalfEdges(f, 'outer');
        const curved = meridian ? curvedWall(hes, sides.map(({ h }) => h), meridian, axis, onAxis, tol) : null;
        if (curved === 'refused') continue;
        if (curved) patches.set(f, curved);
        else if (hes.length === 3) {
            // A pole triangle: one vertex on the axis, the side across
            // from it round. A slanted side makes a cone tip.
            const apex = hes.filter((h) => onAxis(h.vertex.position));
            if (apex.length !== 1 || sides.length !== 1) continue;
            const { arc } = sides[0];
            const flat = Math.abs(new Vector3().subVectors(apex[0].vertex.position, arc.center).dot(arc.normal)) <= tol;
            if (!flat && !coneTips) continue;
        }
        round.set(f, sides);
    }
    // A quad is made exact only if every face across its round sides is
    // made exact too (or there is none): a band beside a pole fan, and so
    // every band joined to it, stays faceted rather than half-curved.
    let changed = true;
    while (changed) {
        changed = false;
        for (const [f, sides] of round) {
            const need = mesh.getFaceHalfEdges(f, 'outer').length === 3 ? 1 : 2;
            if (sides.length === need && sides.every(({ h }) => !h.twin!.face || round.has(h.twin!.face))) continue;
            round.delete(f);
            changed = true;
        }
    }
    // A wall of an arc or ellipse profile edge left out would be the chord
    // of its curve: refuse the revolve rather than build it.
    for (const f of patches.keys()) {
        if (!round.has(f)) {
            throw new Error('Revolve: a curved profile edge could not be revolved exact (the wall beside it is not a surface of revolution).');
        }
    }
    let made = 0;
    for (const [f, sides] of round) {
        for (const { h, arc } of sides) {
            if (h.curve.type !== 'line') continue; // already set from the face across
            h.curve = arc;
            h.twin!.curve = arc;
            made++;
        }
        for (const { h, curve } of patches.get(f)?.sides ?? []) {
            if (h.curve.type !== 'line') continue;
            h.curve = curve;
            h.twin!.curve = curve;
            made++;
        }
    }
    // A partial sweep's end caps lie in a meridian plane and now carry the
    // profile's arcs: a cap built as a quad was tagged `ruled` (ADR-002),
    // which may not have curved rulings. It is the flat face it is.
    for (const { sides } of patches.values()) {
        for (const { h } of sides) {
            for (const cap of [h.face, h.twin?.face]) {
                if (!cap || round.has(cap) || cap.surface.kind === 'planar') continue;
                if (!loopIsFlat(mesh.getFaceHalfEdges(cap, 'outer').map((x) => x.vertex.position), tol)) continue;
                cap.surface = { kind: 'planar' };
                mesh.reindexFace(cap);
            }
        }
    }
    for (const f of round.keys()) {
        const hes = mesh.getFaceHalfEdges(f, 'outer');
        const patch = patches.get(f);
        f.surface = patch ? patch.surface
            : hes.length === 3 ? poleFaceSurface(mesh, f) ?? { kind: 'planar' } : makeQuadRuledSurface(hes);
        mesh.reindexFace(f);
    }
    return made;
}

/** Do these points lie in one plane (within `tol`)? */
function loopIsFlat(pts: readonly Vector3[], tol: number): boolean {
    const n = new Vector3();
    for (let i = 0; i < pts.length; i++) {
        const p = pts[i], q = pts[(i + 1) % pts.length];
        n.x += (p.y - q.y) * (p.z + q.z);
        n.y += (p.z - q.z) * (p.x + q.x);
        n.z += (p.x - q.x) * (p.y + q.y);
    }
    if (!(n.lengthSq() > 0)) return false;
    n.normalize();
    return pts.every((p) => Math.abs(n.dot(new Vector3().subVectors(p, pts[0]))) <= tol);
}

/** Which profile edge a straight wall side is, at which station turn. */
type MeridianReader = (h: HalfEdge) => { seg: ProfileSegment; angle: number; fromA: boolean } | null;

/**
 * ADR-028 R4 slice 3 — reads a wall side as a profile edge turned about
 * the axis: the segment whose ends are at the same height and distance
 * from the axis as the side's, and the turn that takes the segment's off
 * axis end to the side's. A curved segment must also land on the side's
 * ends when turned, which settles a segment the heights alone do not.
 */
function meridianReader(
    profile: readonly ProfileSegment[],
    origin: Vector3,
    dir: Vector3,
    tol: number,
): MeridianReader {
    const radial = (p: Vector3) => {
        const d = new Vector3().subVectors(p, origin);
        const h = d.dot(dir);
        return { h, rv: d.addScaledVector(dir, -h) };
    };
    const segs = profile.map((seg) => ({ seg, a: radial(seg.a), b: radial(seg.b) }));
    const near = (x: { h: number; rv: Vector3 }, y: { h: number; rv: Vector3 }) =>
        Math.abs(x.h - y.h) <= tol && Math.abs(x.rv.length() - y.rv.length()) <= tol;
    const turnOf = (from: Vector3, to: Vector3) =>
        libm.atan2(new Vector3().crossVectors(from, to).dot(dir), from.dot(to));
    return (h) => {
        if (!h.twin) return null;
        const X = h.twin.vertex.position, Y = h.vertex.position;
        const x = radial(X), y = radial(Y);
        for (const { seg, a, b } of segs) {
            for (const fromA of [true, false]) {
                // `fromA`: the side runs from the segment's `a` end.
                const [pa, pb] = fromA ? [x, y] : [y, x];
                if (!near(pa, a) || !near(pb, b)) continue;
                const angle = a.rv.length() > tol ? turnOf(a.rv, pa.rv) : turnOf(b.rv, pb.rv);
                if (seg.curve) {
                    const c = turnProfileCurve(seg.curve, { origin, direction: dir }, angle);
                    const [s, e] = [pointOnProfileCurve(c, 0), pointOnProfileCurve(c, 1)];
                    const [ea, eb] = fromA ? [X, Y] : [Y, X];
                    const ok = (s.distanceTo(ea) <= tol && e.distanceTo(eb) <= tol) || (s.distanceTo(eb) <= tol && e.distanceTo(ea) <= tol);
                    if (!ok) continue;
                }
                return { seg, angle, fromA };
            }
        }
        return null;
    };
}

/**
 * ADR-028 R4 slice 3 — the patch a wall becomes when its straight sides
 * are a curved profile edge at two stations (a quad between two round
 * sides, or a pole triangle with one): the curve turned from the first
 * side's station to the second's ({@link revolvedProfilePatch}; slice 4 a
 * cubic Bézier as well as a conic),
 * facing the way the wall's loop does. `null` for a wall of a straight
 * profile edge; `'refused'` for one whose sides do not read as one curved
 * profile edge one station apart.
 */
function curvedWall(
    hes: readonly HalfEdge[],
    roundSides: readonly HalfEdge[],
    meridian: MeridianReader,
    axis: { origin: Vector3; direction: Vector3 },
    onAxis: (p: Vector3) => boolean,
    tol: number,
): { surface: RationalBezierBicubicPatchFaceSurface; sides: { h: HalfEdge; curve: ProfileCurve }[] } | null | 'refused' {
    const straight = hes.filter((h) => !roundSides.includes(h));
    const read = straight.map((h) => ({ h, m: meridian(h) }));
    if (!read.some(({ m }) => m?.seg.curve)) return null;
    if (read.length !== 2 || roundSides.length !== hes.length - 2) return 'refused';
    const [s1, s2] = read;
    if (!s1.m || !s2.m || s1.m.seg !== s2.m.seg || !s1.m.seg.curve) return 'refused';
    const curve = s1.m.seg.curve;
    let theta = s2.m.angle - s1.m.angle;
    while (theta > Math.PI) theta -= 2 * Math.PI;
    while (theta <= -Math.PI) theta += 2 * Math.PI;
    const at1 = turnProfileCurve(curve, axis, s1.m.angle);
    const at2 = turnProfileCurve(curve, axis, s2.m.angle);
    // The first side's end that is the segment's `a`.
    const from = s1.m.fromA ? s1.h.twin!.vertex.position : s1.h.vertex.position;
    const surface = revolvedWallPatch(hes.map((h) => h.vertex.position), at1, from, theta, axis, onAxis, tol);
    if (!surface) return 'refused';
    return { surface, sides: [{ h: s1.h, curve: at1 }, { h: s2.h, curve: at2 }] };
}

/**
 * The patch of a wall whose corners (in loop order) are `corners`: the
 * profile piece `at1` at the wall's first meridian side, walked from
 * `from` (the piece's `a` end there), turned through `theta` to the
 * second ({@link revolvedProfilePatch}), facing the way the loop runs
 * (its Newell normal). A corner on the axis is the pole of a collapsed
 * row. Shared by the Revolve and the band-4 re-fit (ADR-028 R4 slice 5),
 * which re-derives each net from the moved profile.
 * @internal
 */
export function revolvedWallPatch(
    corners: readonly Vector3[],
    at1: ProfileCurve,
    from: Vector3,
    theta: number,
    axis: { origin: Vector3; direction: Vector3 },
    onAxis: (p: Vector3) => boolean,
    tol: number,
): RationalBezierBicubicPatchFaceSurface | null {
    const dir = axis.direction.clone().normalize();
    const apexes = corners.filter(onAxis);
    const pole = (p: Vector3): Vector3 | null => {
        const foot = axis.origin.clone().addScaledVector(dir, new Vector3().subVectors(p, axis.origin).dot(dir));
        if (foot.distanceTo(p) > tol) return null;
        return apexes.find((q) => q.distanceTo(p) <= tol) ?? foot;
    };
    const surface = revolvedProfilePatch(at1, from, axis, theta, pole);
    if (!surface) return null;
    const n = new Vector3();
    for (let i = 0; i < corners.length; i++) {
        const p = corners[i], q = corners[(i + 1) % corners.length];
        n.x += (p.y - q.y) * (p.z + q.z);
        n.y += (p.z - q.z) * (p.x + q.x);
        n.z += (p.x - q.x) * (p.y + q.y);
    }
    return patchMidNormal(surface).dot(n) < 0 ? reversePatchU(surface) : surface;
}

/**
 * The arc about the axis from `a` to `b` (a wall's round side), on the
 * basis a load gives it; `null` when the two points are not on one circle
 * about the axis within `tol`. The band-4 re-fit's rim (ADR-028 R4 slice 5).
 * @internal
 */
export function rimArcAboutAxis(
    a: Vector3,
    b: Vector3,
    axis: { origin: Vector3; direction: Vector3 },
    tol: number,
): ArcCurve | null {
    const dir = axis.direction.clone().normalize();
    const foot = (p: Vector3) => axis.origin.clone().addScaledVector(dir, new Vector3().subVectors(p, axis.origin).dot(dir));
    return arcAboutAxis(a, b, foot, dir, tol);
}

/**
 * The arc about the axis from `a` to `b`, or `null` when the two points do
 * not lie on one circle about it (different feet or radii, or a radius of
 * zero), or are the same point.
 */
function arcAboutAxis(
    a: Vector3,
    b: Vector3,
    foot: (p: Vector3) => Vector3,
    dir: Vector3,
    tol: number,
): ArcCurve | null {
    const c = foot(a);
    if (c.distanceTo(foot(b)) > tol) return null;
    const ra = new Vector3().subVectors(a, c);
    const rb = new Vector3().subVectors(b, c);
    const r = ra.length();
    if (r <= tol || Math.abs(rb.length() - r) > tol || a.distanceTo(b) <= tol) return null;
    const refAxis = ra.divideScalar(r);
    const turn = new Vector3().crossVectors(refAxis, rb).dot(dir);
    const normal = turn >= 0 ? dir.clone() : dir.clone().negate();
    const sweepAngle = libm.atan2(Math.abs(turn), refAxis.dot(rb));
    // On the basis a load would give it, so a save round-trips byte for byte.
    return normalizeArcBasis({ type: 'arc', center: c, normal, radius: r, startAngle: 0, sweepAngle, refAxis });
}

/**
 * How many stations a revolve over `sweep` radians takes so that every arc
 * of its walls turns at most a quarter-turn: a full turn is 4. Never fewer
 * than the 3 the faceted kernel requires.
 * @internal
 */
export function revolveStations(sweep: number): number {
    return Math.max(3, Math.ceil(sweep / (Math.PI / 2) - TOLERANCES.derivedFollowRel));
}

/**
 * Whether any of `points` lies on the axis (within the kernel's
 * point-coincidence tolerance, as `revolveOpenProfile` judges a pole).
 * @internal
 */
export function profileTouchesAxis(
    points: readonly Vector3[],
    axis: { origin: Vector3; direction: Vector3 },
): boolean {
    const dir = axis.direction.clone().normalize();
    return points.some((p) => {
        const d = new Vector3().subVectors(p, axis.origin);
        return d.addScaledVector(dir, -d.dot(dir)).length() <= toleranceContext.linear;
    });
}

/**
 * Whether revolving the profile through `points` (a closed loop when
 * `closed`) provably cannot cross itself, for any sweep. Two points of a
 * surface of revolution coincide exactly when two profile points are at
 * the same height and distance from the axis, so the result is free of
 * crossings when the profile lies in one half-plane bounded by the axis
 * (its edges are then their own meridians) and is a simple curve there,
 * meeting the axis at most at its ends. `false` means "not proven", never
 * "crosses": the caller then runs the general check
 * (`SelfCrossing.findSelfCrossings`), which on exact walls costs a face ×
 * face trace per pair (ADR-028 R4 slice 2).
 *
 * `curves[k]` is the curve of the edge from point `k` to the next (slice
 * 3; straight when absent). A curved edge is read as a chain of chords,
 * each within its sagitta of the curve (slice 4: a cubic Bézier piece's
 * farthest control from its chord), and two chords that are not
 * neighbors must stand apart by more than their two sagittas: the curves
 * are then apart too.
 * @internal
 */
export function revolveMeridianIsSimple(
    points: readonly Vector3[],
    axis: { origin: Vector3; direction: Vector3 },
    closed: boolean,
    curves?: readonly (ProfileCurve | null)[],
): boolean {
    if (points.length < 2) return false;
    // The chords: every point, and the cuts of each curved edge.
    const pts: Vector3[] = [];
    const sag: number[] = [];
    const segsIn = closed ? points.length : points.length - 1;
    for (let k = 0; k < segsIn; k++) {
        pts.push(points[k]);
        const c = curves?.[k] ?? null;
        if (!c) { sag.push(0); continue; }
        const chords = profileCurveChords(c, points[k], MERIDIAN_CHORD_TURN, isConicCurve(c) ? 4 : MERIDIAN_CUBIC_CUTS);
        pts.push(...chords.inner);
        sag.push(...chords.sag);
    }
    if (!closed) { pts.push(points[points.length - 1]); }
    const n = pts.length;
    const tol = toleranceContext.linear;
    const dir = axis.direction.clone().normalize();
    const rh: Array<{ r: number; h: number }> = [];
    let side: Vector3 | null = null;
    for (const p of pts) {
        const d = new Vector3().subVectors(p, axis.origin);
        const h = d.dot(dir);
        const radial = d.addScaledVector(dir, -h);
        const r = radial.length();
        if (r > tol) {
            if (!side) side = radial.clone().divideScalar(r);
            // In the half-plane of the first off-axis point, not across it.
            else if (radial.dot(side) <= 0 || radial.clone().addScaledVector(side, -radial.dot(side)).length() > tol) return false;
        }
        rh.push({ r: side ? new Vector3().subVectors(p, axis.origin).addScaledVector(dir, -h).dot(side) : r, h });
    }
    if (!side) return false;
    // Points before the first off-axis one were measured along no side:
    // they are on the axis, at r 0.
    const segs = closed ? n : n - 1;
    for (let i = 0; i < n; i++) {
        const onAxis = rh[i].r <= tol;
        const isEnd = !closed && (i === 0 || i === n - 1);
        if (onAxis && !isEnd) return false;
    }
    const at = (i: number) => rh[i % n];
    for (let i = 0; i < segs; i++) {
        for (let j = i + 1; j < segs; j++) {
            const adjacent = j === i + 1 || (closed && i === 0 && j === segs - 1);
            const [a0, a1, b0, b1] = [at(i), at(i + 1), at(j), at(j + 1)];
            if (adjacent) {
                // Sharing one end: neither may fold back along the other.
                const [far1, far2] = j === i + 1 ? [a0, b1] : [a1, b0];
                if (pointSegDist(far1, b0, b1) <= tol || pointSegDist(far2, a0, a1) <= tol) return false;
            } else if (segSegDist(a0, a1, b0, b1) <= tol + sag[i] + sag[j]) return false;
        }
    }
    return true;
}

/** The turn of one chord of a curved profile edge in {@link revolveMeridianIsSimple}. */
const MERIDIAN_CHORD_TURN = Math.PI / 32;
/**
 * The fewest chords a cubic Bézier is read as there, and where its axis
 * check samples it: its parameter is not its turn, so it is cut finer.
 */
const MERIDIAN_CUBIC_CUTS = 32;

type RH = { r: number; h: number };
function pointSegDist(p: RH, a: RH, b: RH): number {
    const dr = b.r - a.r, dh = b.h - a.h;
    const len2 = dr * dr + dh * dh;
    const t = len2 > 0 ? Math.min(1, Math.max(0, ((p.r - a.r) * dr + (p.h - a.h) * dh) / len2)) : 0;
    return hypot2(p.r - (a.r + t * dr), p.h - (a.h + t * dh));
}
function segSegDist(a0: RH, a1: RH, b0: RH, b1: RH): number {
    const cross = (o: RH, p: RH, q: RH) => (p.r - o.r) * (q.h - o.h) - (p.h - o.h) * (q.r - o.r);
    const d1 = cross(a0, a1, b0), d2 = cross(a0, a1, b1), d3 = cross(b0, b1, a0), d4 = cross(b0, b1, a1);
    if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return 0;
    return Math.min(pointSegDist(a0, b0, b1), pointSegDist(a1, b0, b1), pointSegDist(b0, a0, a1), pointSegDist(b1, a0, a1));
}

/**
 * ADR-028 R4 slice 2 — a profile FACE with one edge along the axis (a
 * right triangle on its leg: the cone gesture) revolves as the open chain
 * the rest of its outline is, from one end of that edge round to the
 * other, both ends poles. The closed-face revolve would turn the axis
 * edge into a fan of coincident copies of each of its ends; this is the
 * plan `revolveAcrossAxis` builds instead (the face consumed, the piece
 * wound outward). `null` when the face is not of that form: no edge, or
 * more than one run, on the axis; a hole; a curved axis edge or one that
 * is not an arc or ellipse; an edge shared with another face (it cannot
 * be consumed).
 *
 * Slice 3: the rest of the outline may have arcs and ellipses (a half
 * disc on its diameter is a sphere), slice 4 cubic Béziers; `curves[k]`
 * is the curve from `chains[0][k]` to the next point, `null` where
 * straight.
 * @internal
 */
export function facePoleChainPlan(
    mesh: HalfEdgeMesh,
    face: Face,
    axis: { origin: Vector3; direction: Vector3 },
): (Omit<RevolveAcrossAxisPlan, 'curves'> & { curves: (ProfileCurve | null)[] }) | null {
    if (face.innerLoops.length > 0) return null;
    const hes = mesh.getFaceHalfEdges(face, 'outer');
    const n = hes.length;
    if (n < 2 || hes.some((h) => (h.curve.type !== 'line' && !isProfileCurve(h.curve)) || h.twin?.face)) return null;
    if (n < 3 && hes.every((h) => h.curve.type === 'line')) return null;
    // `hes[i]` ends at `pts[i]`.
    const pts = hes.map((h) => h.vertex.position);
    const on = pts.map((p) => profileTouchesAxis([p], axis));
    const count = on.filter(Boolean).length;
    if (count < 2) return null;
    // The on-axis corners must be one run, joined by straight edges
    // (`hes[k + 1]` runs from `pts[k]` to `pts[k + 1]`): the axis edge,
    // or that edge in collinear pieces (a corner a wire drawn along it
    // left; tool soak 2026-11-25). The run starts at `first`. With every
    // corner on the axis (a half disc on its diameter), the one edge off
    // it is the curve into `first`.
    const first = count < n
        ? on.findIndex((x, k) => x && !on[(k + n - 1) % n])
        : hes.findIndex((h) => h.curve.type !== 'line');
    if (first < 0) return null;
    for (let k = 1; k < count; k++) {
        if (!on[(first + k) % n] || hes[(first + k) % n].curve.type !== 'line') return null;
    }
    const last = (first + count - 1) % n;
    // From the run's last corner round to its first, away from the axis edge.
    const chain: Vector3[] = [];
    const curves: (ProfileCurve | null)[] = [];
    const len = n - count + 2;
    for (let k = 0; k < len; k++) chain.push(pts[(last + k) % n].clone());
    for (let k = 0; k + 1 < len; k++) {
        const c = hes[(last + 1 + k) % n].curve;
        curves.push(isProfileCurve(c) ? c : null);
    }
    return {
        kind: 'face',
        chains: [chain],
        consumeIds: [face.id, ...hes.map((h) => h.id)],
        vertexIds: hes.map((h) => h.vertex.id),
        tol: toleranceContext.linear,
        curves,
    };
}

/**
 * The faceted chord of a curved profile edge where an exact revolve is
 * not available yet (the lazy surface chunk has not loaded): the turn of
 * one chord, as fine as the 24 stations of a faceted revolve.
 * @internal
 */
export const REVOLVE_FACETED_ARC_TURN = Math.PI / 12;

/**
 * The most an arc or ellipse profile piece may turn for its patch (a
 * quarter-turn, as a station does).
 * @internal
 */
export const REVOLVE_EXACT_ARC_TURN = Math.PI / 2;

/**
 * ADR-028 R4 slices 3 and 4 — the sentence that refuses a profile for the
 * curves its edges carry, or `null`: lines, arcs, ellipses and cubic
 * Béziers revolve; a Bézier of higher degree, or a rational cubic with a
 * weight that is not positive, does not.
 * @internal
 */
export function revolveCurveRefusal(curves: Iterable<EdgeCurve>): string | null {
    for (const c of curves) {
        if (c.type === 'line' || isConicCurve(c)) continue;
        if (isCubicProfileCurve(c)) {
            if (c.type === 'rational-bezier-cubic' && !c.weights.every((w) => w > 0)) {
                return 'Revolve: a rational Bézier profile edge with a weight that is not positive cannot be revolved.';
            }
            continue;
        }
        if (c.type.includes('bezier')) {
            return 'Revolve: a Bézier profile edge of degree above 3 cannot be revolved. Draw the profile with lines, arcs, ellipses and cubic Béziers.';
        }
        return `Revolve: a profile edge of kind '${c.type}' cannot be revolved. Draw the profile with lines, arcs, ellipses and cubic Béziers.`;
    }
    return null;
}

/**
 * ADR-028 R4 slice 3 — whether a curved profile edge meets or crosses the
 * axis between its ends (a half circle bowed over it): what it sweeps
 * would pass through itself. Read off points along each curve: every one
 * must be off the axis, on the side of the edge's farther end.
 * @internal
 */
export function profileArcMeetsAxis(
    points: readonly Vector3[],
    curves: readonly (ProfileCurve | null)[],
    axis: { origin: Vector3; direction: Vector3 },
): boolean {
    const dir = axis.direction.clone().normalize();
    const tol = toleranceContext.linear;
    const radial = (p: Vector3) => {
        const d = new Vector3().subVectors(p, axis.origin);
        return d.addScaledVector(dir, -d.dot(dir));
    };
    for (let k = 0; k < curves.length; k++) {
        const c = curves[k];
        if (!c) continue;
        const a = radial(points[k]), b = radial(points[(k + 1) % points.length]);
        // The side of the axis the arc lies on: its farther end's, or its
        // middle's when both ends are on the axis (pole to pole).
        const end = a.length() >= b.length() ? a : b;
        const ref = end.length() > tol ? end : radial(pointOnProfileCurve(c, 0.5));
        if (ref.length() <= tol) return true;
        const cuts = isConicCurve(c)
            ? Math.max(8, Math.ceil(Math.abs(c.sweepAngle) / MERIDIAN_CHORD_TURN))
            : 2 * MERIDIAN_CUBIC_CUTS;
        for (let q = 1; q < cuts; q++) {
            const r = radial(pointOnProfileCurve(c, q / cuts));
            if (r.length() <= tol || r.dot(ref) <= 0) return true;
        }
    }
    return false;
}

/**
 * Whether the corners of a loop enclose next to nothing by themselves (Newell's
 * method over them, under `RESOLUTION_REL · L²`): its area is all in its
 * curves, which {@link splitFaceProfile} turns to chords (fuzz hunt 5ec1b3e312).
 */
function cornersOnOneLine(hes: readonly HalfEdge[]): boolean {
    const pts = hes.map((h) => h.vertex.position);
    const n = new Vector3();
    for (let i = 0; i < pts.length; i++) {
        const a = pts[i], b = pts[(i + 1) % pts.length];
        n.x += (a.y - b.y) * (a.z + b.z); n.y += (a.z - b.z) * (a.x + b.x); n.z += (a.x - b.x) * (a.y + b.y);
    }
    const l = scaleFor(pts);
    return !(n.length() > RESOLUTION_REL * l * l);
}

/**
 * ADR-028 R4 slice 3 — make a profile face ready for the closed-face
 * revolve: every arc and ellipse edge is split (`splitEdge`, on its own
 * circle) into pieces of at most `maxTurn`, and into enough that the face
 * has three corners (a drawn circle is one closed edge); then the face's
 * edges are made straight, which `revolveProfileFaceted` needs, and what
 * they carried is returned, one segment per edge, for
 * {@link exactRevolutionWalls} to put back on every station.
 *
 * Slice 4: a cubic Bézier edge is split the same way (de Casteljau, at
 * even parameters), into as many pieces as its control polygon turns
 * quarter-turns ({@link profileCurvePieces}), and in two when the face
 * needs a corner (a Bézier and a line). Splitting a Bézier needs the lazy
 * curve evaluator.
 * @internal
 */
export function splitFaceProfile(mesh: HalfEdgeMesh, face: Face, maxTurn: number): ProfileSegment[] {
    // Slice 4: each Bézier, once, into its pieces from its origin end.
    for (const h of mesh.getFaceHalfEdges(face, 'outer')) {
        if (!isCubicProfileCurve(h.curve)) continue;
        const corners = mesh.getFaceHalfEdges(face, 'outer').length;
        const anyConic = mesh.getFaceHalfEdges(face, 'outer').some((x) => isConicCurve(x.curve));
        let pieces = profileCurvePieces(h.curve, maxTurn);
        if (corners < 3 && !anyConic) pieces = Math.max(pieces, 4 - corners);
        let rest = h;
        for (let k = pieces; k > 1; k--) {
            // `rest` runs from the last cut to the far end: cut its first 1/k.
            const v = mesh.splitEdge(rest, sampleHalfEdgeUniform(rest, k + 1, mesh)[1]);
            const next = mesh.getFaceHalfEdges(face, 'outer').find((x) => x.twin?.vertex === v);
            if (!next) break;
            rest = next;
        }
    }
    for (let guard = 0; guard < 4096; guard++) {
        const hes = mesh.getFaceHalfEdges(face, 'outer');
        // Under three corners, or corners on one line (a disc cut by a line
        // through it, the line in pieces): the chords would enclose nothing.
        const few = hes.length < 3 || cornersOnOneLine(hes);
        // The widest piece first, so a circle is cut evenly (four quarters,
        // not a quarter cut again to make up the corners).
        let target: HalfEdge | undefined;
        for (const h of hes) {
            if (!isConicCurve(h.curve)) continue;
            if (!(Math.abs(h.curve.sweepAngle) > maxTurn * (1 + TOLERANCES.derivedFollowRel) || few)) continue;
            if (!target || Math.abs(h.curve.sweepAngle) > Math.abs((target.curve as ConicCurve).sweepAngle)) target = h;
        }
        if (!target || !isConicCurve(target.curve)) break;
        const pieces = Math.max(few ? 2 : 1, Math.ceil(Math.abs(target.curve.sweepAngle) / maxTurn - TOLERANCES.derivedFollowRel));
        if (pieces < 2) break;
        mesh.splitEdge(target, sampleHalfEdgeUniform(target, pieces + 1, mesh)[1]);
    }
    const hes = mesh.getFaceHalfEdges(face, 'outer');
    const segs = hes.map((h) => ({
        a: h.twin!.vertex.position.clone(),
        b: h.vertex.position.clone(),
        curve: isProfileCurve(h.curve) ? h.curve : null,
    }));
    for (const h of hes) {
        if (h.curve.type === 'line') continue;
        h.curve = LINE_CURVE;
        if (h.twin) h.twin.curve = LINE_CURVE;
    }
    return segs;
}
