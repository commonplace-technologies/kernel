/**
 * The solid the push of a part of a flat face sweeps where an arc bounds
 * the part, or a cone leans beside it: the part is cut straight along the
 * push where the flat face goes on past it, and each face that leans beside
 * it holds its own surface (`pushPartFollowing`). The frustums of
 * `OffsetPastEvent` have straight outlines and flat sides only.
 *
 * Built by the exact Boolean: the prism on the part, its outline moved out
 * past every leaning side, less what lies beyond each of them.
 * @internal
 */
import type { Face, HalfEdge, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { HalfEdgeMesh as Mesh } from '../half-edge/HalfEdgeMesh';
import { addCurvedPolygonPrismShell, addPolygonPrismShell } from '../half-edge/CuboidBuilder';
import type { ArcCurve, EdgeCurveJSON } from '../half-edge/EdgeCurve';
import type { ExactCarver } from '../half-edge/ExactCarve';
import { flatFaceNormal } from '../half-edge/FaceRegion';
import { faceFrame } from '../half-edge/PlaneResolveFrames';
import { setEdgeCurve } from '../half-edge/RadialRingCore';
import { TOLERANCES } from '../math/KernelTolerances';
import * as libm from '../math/fdlibm';
import { Vector3 } from '../math/linear';
import { facesAlike, facesStandSquare } from './OffsetFaceWalls';
import { planeFrame } from './PlaneOutline';

/** The circle a side of the part runs round: `turn` +1 where the part lies inside it. */
interface Circle { readonly center: Vector3; readonly radius: number; readonly turn: 1 | -1 }

/** A side of the part: a line or an arc from `from` to `to`, the way the face's loop runs. */
interface PartSide {
    readonly from: Vector3;
    readonly to: Vector3;
    /** Out of the part across a straight side, in the face's plane. */
    readonly out: Vector3;
    readonly circle: Circle | null;
    /** How far out the face beside it has moved for each unit along the push; `null` where the part is cut straight. */
    readonly lean: number | null;
}

const TURN = 2 * Math.PI;

/** The signed angle about `n` from `a` to `b`, seen from `c`. */
function angleAbout(c: Vector3, n: Vector3, a: Vector3, b: Vector3): number {
    const [p, q] = [a.clone().sub(c), b.clone().sub(c)];
    return libm.atan2(p.clone().cross(q).dot(n), p.dot(q));
}

/** Rotate `p` about the axis `n` through `c`. */
function turned(p: Vector3, c: Vector3, n: Vector3, angle: number): Vector3 {
    const r = p.clone().sub(c);
    return c.clone().addScaledVector(r, libm.cos(angle)).addScaledVector(n.clone().cross(r), libm.sin(angle));
}

/** The circle a side's arc lies on, seen along the part's normal: the way it turns read off the arc itself, not the half-edge's name for it. */
function circleOf(arc: ArcCurve, n: Vector3, from: Vector3, to: Vector3): Circle {
    const about = arc.normal.dot(n) * arc.sweepAngle;
    const start = arc.refAxis.clone().multiplyScalar(arc.radius).add(arc.center);
    const first = turned(start, arc.center, arc.normal, arc.startAngle);
    return { center: arc.center, radius: arc.radius, turn: (first.distanceTo(from) <= first.distanceTo(to) ? about : -about) > 0 ? 1 : -1 };
}

/** The side at `h`, or `null` for a curve or a face beside it that is none of those built here. */
function sideAt(mesh: HalfEdgeMesh, h: HalfEdge, n: Vector3): PartSide | null {
    const beside = h.twin?.face, curve = h.curve;
    if (!beside || (curve.type !== 'line' && curve.type !== 'arc')) return null;
    const [from, to] = [h.twin!.vertex.position, h.vertex.position];
    if (from === to) return null;
    const circle = curve.type === 'arc' ? circleOf(curve, n, from, to) : null;
    const out = to.clone().sub(from).cross(n).normalize();
    const side = (lean: number | null): PartSide => ({ from, to, out, circle, lean });
    if (facesAlike(mesh, beside, n) || facesStandSquare(mesh, [beside], n)) return side(null);
    const m = flatFaceNormal(mesh, beside)?.normalize();
    if (m) {
        const across = m.dot(out);
        return circle || Math.abs(across) <= TOLERANCES.planeResolveAgreement ? null : side(-m.dot(n) / across);
    }
    const cone = circle && faceFrame(mesh, beside);
    if (!cone || cone.kind !== 'cone' || 1 - Math.abs(cone.axis.dot(n)) > TOLERANCES.planeResolveAgreement) return null;
    return side(circle.turn * cone.slope * Math.sign(cone.axis.dot(n)));
}

/** Where the side's line or circle, moved `by` out, meets the next one's: the crossing nearest to the corner they share. */
function cornerMoved(a: PartSide, byA: number, b: PartSide, byB: number, n: Vector3): Vector3 | null {
    const at = a.to;
    if (byA === 0 && byB === 0) return at.clone();
    const [u, w] = planeFrame(n);
    const line = (s: PartSide, by: number) => ({ p: s.from.clone().addScaledVector(s.out, by), d: s.to.clone().sub(s.from).normalize() });
    const nearest = (ps: Vector3[]) => ps.sort((p, q) => p.distanceTo(at) - q.distanceTo(at))[0] ?? null;
    if (!a.circle && !b.circle) {
        const [k, l] = [line(a, byA), line(b, byB)];
        const cross = k.d.clone().cross(l.d).dot(n);
        if (Math.abs(cross) <= TOLERANCES.planeResolveAgreement) return null;
        return k.p.addScaledVector(k.d, l.p.clone().sub(k.p).cross(l.d).dot(n) / cross);
    }
    const [round, byRound, other, byOther] = a.circle ? [a, byA, b, byB] : [b, byB, a, byA];
    const c = round.circle!, r = c.radius + c.turn * byRound;
    if (r <= 0) return null;
    // Two circles meet on their radical line.
    let chord: { p: Vector3; d: Vector3 };
    if (other.circle) {
        const across = other.circle.center.clone().sub(c.center), gap = across.length(), r2 = other.circle.radius + other.circle.turn * byOther;
        if (gap <= TOLERANCES.planeResolveAgreement * r) return null;
        across.divideScalar(gap);
        chord = { p: c.center.clone().addScaledVector(across, (gap * gap + r * r - r2 * r2) / (2 * gap)), d: n.clone().cross(across) };
    } else chord = line(other, byOther);
    const rel = chord.p.clone().sub(c.center);
    const [px, py, dx, dy] = [rel.dot(u), rel.dot(w), chord.d.dot(u), chord.d.dot(w)];
    const mid = -(px * dx + py * dy), under = r * r - (px * px + py * py) + mid * mid;
    return under < 0 ? null : nearest([-1, 1].map((s) => chord.p.clone().addScaledVector(chord.d, mid + s * Math.sqrt(under))));
}

/**
 * The arc about `c` from `from` to `to`, turning `turn` about `n`.
 * @internal
 */
export function arcJSON(c: Vector3, n: Vector3, from: Vector3, to: Vector3, turn: 1 | -1): EdgeCurveJSON {
    const angle = angleAbout(c, n, from, to), sweepAngle = angle * turn > 0 ? angle : angle + turn * TURN;
    const ref = from.clone().sub(c), radius = ref.length();
    return { type: 'arc', center: c.toArray(), normal: n.toArray(), radius, startAngle: 0, sweepAngle, refAxis: ref.divideScalar(radius).toArray() };
}

/** The prism on the outline of `corners` (corner `i` ends side `i`), its sides split in two until a solid stands on three. */
function prismOn(sides: readonly PartSide[], corners: readonly Vector3[], n: Vector3, distance: number): HalfEdgeMesh {
    const points: Vector3[] = [], curves: EdgeCurveJSON[] = [];
    const pieces = sides.length > 2 ? 1 : 2;
    for (const [i, s] of sides.entries()) {
        const [from, to] = [corners.at(i - 1)!, corners[i]];
        const c = s.circle;
        const whole = c ? angleAbout(c.center, n, from, to) : 0, sweep = c && whole * c.turn < 0 ? whole + c.turn * TURN : whole;
        const at = (k: number) => (c ? turned(from, c.center, n, sweep * k / pieces) : from.clone().lerp(to, k / pieces));
        for (let k = 0; k < pieces; k++) {
            const [p, q] = [k === 0 ? from : at(k), k === pieces - 1 ? to : at(k + 1)];
            points.push(p);
            curves.push(c ? arcJSON(c.center, n, p, q, c.turn) : { type: 'line' });
        }
    }
    const mesh = new Mesh();
    addCurvedPolygonPrismShell(mesh, points, curves, distance);
    return mesh;
}

/** The solid inside the cone of radius `radius(h)` at height `h` about `n` through `c`, from `low` to `high`; none of its rulings but `away`'s side is a seam. */
function coneSolid(c: Vector3, n: Vector3, radius: (h: number) => number, low: number, high: number, away: readonly Vector3[]): HalfEdgeMesh | null {
    const [r0, r1] = [radius(low), radius(high)];
    if (Math.min(r0, r1) <= 0) return null;
    const foot = c.clone().addScaledVector(n, low), top = c.clone().addScaledVector(n, high);
    const ring = away.map((d) => foot.clone().addScaledVector(d, r0));
    const mesh = new Mesh();
    addCurvedPolygonPrismShell(mesh, ring, ring.map((p, i) => arcJSON(foot, n, p, ring[(i + 1) % ring.length], 1)), high - low);
    for (const v of mesh.vertices.values()) {
        const r = v.position.clone().sub(top);
        if (Math.abs(r.dot(n)) < (high - low) / 2) v.position.copy(top).addScaledVector(r, r1 / r0);
    }
    for (const h of mesh.halfEdges.values()) {
        if (h.curve.type === 'arc' && h.curve.radius !== r1 && h.curve.center.distanceTo(top) < (high - low) / 2) setEdgeCurve(h, { ...h.curve, radius: r1 });
    }
    return mesh;
}

/**
 * The solid the push of `face` by `distance` sweeps, each face that leans
 * beside it holding its surface; `null` where it is not built: a hole in the
 * part, a leaning face that is neither flat nor a cone square to the push, or
 * one that ends before the push does.
 * @internal
 */
export function roundPartSolid(mesh: HalfEdgeMesh, face: Face, distance: number, drill: ExactCarver): HalfEdgeMesh | null {
    const n = flatFaceNormal(mesh, face)?.normalize();
    if (!n || face.innerLoops.length > 0) return null;
    const edges = mesh.getFaceHalfEdges(face, 'outer');
    const sides = edges.map((h) => sideAt(mesh, h, n));
    if (sides.length < 2 || !sides.every((s): s is PartSide => !!s)) return null;
    const box = mesh.getFaceVertices(face, 'outer').map((v) => v.position);
    const reach = sides.reduce((far, s) => Math.max(far, (s.circle?.radius ?? 0) * 2, ...box.map((p) => p.distanceTo(s.from))), Math.abs(distance));
    const tol = TOLERANCES.facePlanarity * Math.max(reach, ...box.map((p) => p.length()));
    for (const [i, s] of sides.entries()) {
        if (s.lean === null) continue;
        // The leaning face goes on as far as the push does, or the push leaves it behind on its way out of the part.
        const along = mesh.getFaceVertices(edges[i].twin!.face!, 'outer').map((v) => v.position.clone().sub(s.from).dot(n) * Math.sign(distance)).filter((d) => d > tol);
        if (along.some((d) => d < Math.abs(distance) - tol)) return null;
        // Beyond a leaning side lies none of the part.
        if (!box.every((p) => (s.circle ? s.circle.turn * (p.distanceTo(s.circle.center) - s.circle.radius) : p.clone().sub(s.from).dot(s.out)) <= tol)) return null;
    }
    const solid = widened(sides, n, distance);
    if (!solid) return null;
    const [low, high] = [Math.min(0, distance) - Math.abs(distance) / 2, Math.max(0, distance) + Math.abs(distance) / 2];
    for (const s of sides) {
        if (s.lean === null) continue;
        const beyond = s.circle ? beyondCone(s, s.circle, s.lean, n, low, high, reach, drill) : beyondPlane(s, s.lean, n, low, high, reach);
        if (!beyond || drill.carveCutterExactly(solid, beyond) !== null) return null;
    }
    return solid;
}

/** The prism on the part's outline, each leaning side of it moved out past where its face goes; `null` where the straight sides beside it end before. */
function widened(sides: readonly PartSide[], n: Vector3, distance: number): HalfEdgeMesh | null {
    // An arc from a leaning side back to it: its whole circle, which reaches past the lean wherever the part does.
    const arc = sides.length === 2 ? sides.find((s) => s.lean === null && s.circle?.turn === 1) : undefined;
    if (arc) {
        const mesh = new Mesh(), c = arc.circle!.center;
        const ring = seamsOff(arc, arc.circle!, n).map((d) => c.clone().addScaledVector(d, arc.circle!.radius));
        addCurvedPolygonPrismShell(mesh, ring, ring.map((p, i) => arcJSON(c, n, p, ring[(i + 1) % ring.length], 1)), distance);
        return mesh;
    }
    // As far past as an arc cut straight still goes.
    for (const more of [1, 1 / 4, 1 / 16]) {
        const by = sides.map((s) => (s.lean === null ? 0 : Math.max(0, s.lean * distance) + more * Math.abs(s.lean * distance)));
        const corners = sides.map((s, i) => cornerMoved(s, by[i], sides[(i + 1) % sides.length], by[(i + 1) % sides.length], n));
        if (corners.every((c): c is Vector3 => !!c)) return prismOn(sides, corners, n, distance);
    }
    return null;
}

/** Three directions about `n` from the center of the circle side `s` runs on, in the order of a turn about `n`, none of them on its arc. */
function seamsOff(s: PartSide, c: Circle, n: Vector3): Vector3[] {
    const angle = angleAbout(c.center, n, s.from, s.to), sweep = angle * c.turn > 0 ? Math.abs(angle) : TURN - Math.abs(angle);
    const seams = [1, 2, 3].map((k) => turned(s.to, c.center, n, c.turn * (TURN - sweep) * k / 4).sub(c.center).normalize());
    return c.turn < 0 ? seams.reverse() : seams;
}

/** What lies out past the plane beside a straight side, between the heights `low` and `high`. */
function beyondPlane(s: PartSide, lean: number, n: Vector3, low: number, high: number, reach: number): HalfEdgeMesh {
    const along = s.to.clone().sub(s.from).normalize(), far = 4 * reach + Math.abs(lean) * (high - low);
    const at = (out: number, h: number) => s.from.clone().addScaledVector(along, -far).addScaledVector(s.out, out).addScaledVector(n, h);
    const mesh = new Mesh();
    addPolygonPrismShell(mesh, [at(lean * low, low), at(lean * high, high), at(far, high), at(far, low)], 2 * far);
    return mesh;
}

/** What lies past the cone beside an arc: its inside where the part lies round it, else a slab less its inside. */
function beyondCone(s: PartSide, c: Circle, lean: number, n: Vector3, low: number, high: number, reach: number, drill: ExactCarver): HalfEdgeMesh | null {
    const seams = seamsOff(s, c, n);
    const inside = (from: number, to: number) => coneSolid(c.center, n, (h) => c.radius + c.turn * lean * h, from, to, seams);
    if (c.turn < 0) return inside(low, high);
    const [u, w] = planeFrame(n), size = 4 * reach + Math.abs(lean) * (high - low), more = (high - low) / 8;
    const slab = new Mesh();
    addPolygonPrismShell(slab, [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, y]) => c.center.clone().addScaledVector(u, x * size).addScaledVector(w, y * size).addScaledVector(n, low + more)), high - low - 2 * more);
    const hole = inside(low, high);
    return hole && drill.carveCutterExactly(slab, hole) === null ? slab : null;
}
