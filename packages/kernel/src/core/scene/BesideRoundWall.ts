/**
 * A flat face pushed or pulled beside a round wall that runs along one of
 * its edges, past the first event of its slide: the solid it sweeps, the
 * round wall going on round its own axis, cut away or joined on whole. The other side
 * may be round too, or flat, square to the face or leaning. The frustums of
 * `OffsetPastEvent` have flat sides only.
 *
 * The solid is a prism along that axis: its outline is a line or an arc for
 * each of the face's two long sides, and the face before and after.
 * @internal
 */
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from '../half-edge/HalfEdgeMesh';
import { HalfEdgeMesh as Mesh } from '../half-edge/HalfEdgeMesh';
import { addCurvedPolygonPrismShell } from '../half-edge/CuboidBuilder';
import type { EdgeCurveJSON } from '../half-edge/EdgeCurve';
import { flatFaceNormal } from '../half-edge/FaceRegion';
import { faceFrame } from '../half-edge/PlaneResolveFrames';
import { TOLERANCES } from '../math/KernelTolerances';
import { hypot2 } from '../math/hypot';
import type { Vector3 } from '../math/linear';
import { APPROXIMATION_REL } from '../math/tolerances/basis';
import { facesStandSquare, nearlyLevel } from './OffsetFaceWalls';
import { arcJSON } from './RoundPart';

/** The circle a corner of the face runs round, seen along its axis: `low` above the center along the push, `out` the way from the center to the corner across it. */
interface Round { readonly center: Vector3; readonly radius: number; readonly low: number; readonly out: Vector3 }

/** A flat wall that leans: the corner on it goes `rate` for each unit of the push. */
interface Lean { readonly rate: Vector3 }

/** What a corner of the face runs along: round a circle, up a leaning wall, or straight along the push (`null`). */
type Beside = Round | Lean | null;

const roundOf = (b: Beside): Round | null => (b && 'radius' in b ? b : null);

/** The way of a corner on a flat wall, for each unit of the push along `n`. */
const rateOf = (b: Lean | null, n: Vector3): Vector3 => b?.rate ?? n;

/**
 * Whether flat `wall` ends on the way of a corner from `at` to `far` along `n`, other than on a level face (a floor, past
 * which the side goes on in the wall's plane): past there another face bounds the push.
 */
function endsBefore(mesh: HalfEdgeMesh, wall: Face, at: Vector3, n: Vector3, far: number): boolean {
    const up = (v: Vertex): number => v.position.clone().sub(at).dot(n), tol = TOLERANCES.facePlanarity * Math.max(1, at.length());
    const end = Math.max(...mesh.getFaceVertices(wall, 'outer').map(up));
    if (end <= tol || end >= far * (1 - APPROXIMATION_REL)) return false;
    return !mesh.getFaceHalfEdges(wall, 'outer').some((h) => {
        const beyond = h.twin && Math.min(up(h.vertex), up(h.twin.vertex)) >= end - tol && h.twin.face;
        return !!beyond && Math.abs(flatFaceNormal(mesh, beyond)?.normalize().dot(n) ?? 0) >= TOLERANCES.coplanarNormalDot;
    });
}

/** What the corner `at` of the side at `h` runs along as the face, `width` across, moves `far` along `n`; `undefined` where the wall beside is neither flat nor a cylinder about `axis`. */
function wallBeside(mesh: HalfEdgeMesh, h: HalfEdge, at: Vector3, n: Vector3, axis: Vector3, width: Vector3, far: number, level: boolean): Beside | undefined {
    const wall = h.twin?.face;
    if (!wall) return undefined;
    if (facesStandSquare(mesh, [wall], n)) return null;
    const flat = flatFaceNormal(mesh, wall)?.normalize();
    if (flat) {
        if (level && nearlyLevel(flat, n)) return null;
        // One that reads as going on in the face's plane would cross the face at once (ABC 00067494, a slope of 0.05 degrees).
        if (Math.abs(flat.dot(n)) >= TOLERANCES.coplanarNormalDot || endsBefore(mesh, wall, at, n, far)) return undefined;
        const across = width.clone().normalize();
        return { rate: across.multiplyScalar(-flat.dot(n) / flat.dot(across)).add(n) };
    }
    const cut = faceFrame(mesh, wall);
    if (cut?.kind !== 'cone' || cut.slope !== 0 || cut.axis.clone().cross(axis).length() > TOLERANCES.planeResolveAgreement) return undefined;
    // The axis where it meets the plane of the outline.
    const center = cut.base.clone().addScaledVector(axis, at.clone().sub(cut.base).dot(axis));
    const arm = at.clone().sub(center), low = arm.dot(n), out = arm.addScaledVector(n, -low);
    return out.length() <= TOLERANCES.planeResolveAgreement * cut.radius ? undefined : { center, radius: cut.radius, low, out: out.normalize() };
}

/**
 * The way of a corner from `at` to `distance` further along `n`, up a flat wall, or round a circle and
 * straight on from where that is upright (its tangent across the push): the points it passes, each with the
 * center it is reached round. `null` where it would turn back into the face.
 */
function wayOf(at: Vector3, beside: Beside, n: Vector3, distance: number, opens: boolean): Stop[] | null {
    if (!beside || !('radius' in beside)) return [{ to: at.clone().addScaledVector(rateOf(beside, n), distance), center: null }];
    const { center, radius, low, out } = beside, high = low + distance, under = radius * radius - high * high;
    if (high < radius && under > 0) return [{ to: center.clone().addScaledVector(n, high).addScaledVector(out, Math.sqrt(under)), center }];
    if (!opens) return null;
    const upright = center.clone().addScaledVector(n, radius), past = high - radius;
    return [{ to: upright, center }, ...(past > TOLERANCES.planeResolveAgreement * radius ? [{ to: upright.clone().addScaledVector(n, past), center: null }] : [])];
}

/** A point on the way of a corner, and the center it is reached round (`null` on a straight line). */
interface Stop { readonly to: Vector3; readonly center: Vector3 | null }

/**
 * Where a corner run round `round` comes to the line from `other` that goes `rate` for each unit of the push along `n`,
 * and how far on; `null` where they do not meet. `opens`: the corner goes straight on from where the circle is upright.
 */
function meetsLine(round: Round, n: Vector3, other: Vector3, rate: Vector3, opens: boolean): Meeting | null {
    const { center, radius, out } = round, slack = TOLERANCES.planeResolveAgreement * radius;
    const from = other.clone().sub(center), across = from.dot(out), up = from.dot(n), lean = rate.dot(out);
    // In the outline's plane the line is at (across + t lean, up + t): on the circle where a t² + 2 b t + c = 0.
    const a = lean * lean + 1, b = across * lean + up, c = across * across + up * up - radius * radius, under = b * b - a * c;
    const root = Math.sqrt(Math.max(0, under));
    const met = (under < 0 ? [] : [(-b - root) / a, (-b + root) / a]).filter((t) => t > 0 && across + t * lean >= -slack);
    if (opens && lean !== 0 && up - across / lean >= radius && across / lean < 0) met.push(-across / lean);
    if (met.length === 0) return null;
    const distance = Math.min(...met);
    return { distance, at: other.clone().addScaledVector(rate, distance) };
}

/** Where two corners `width` apart, each run round its circle toward the other, meet (the circles' crossing further along `n`), and how far on; `null` where they do not close in on each other. */
function meetsRound(a: Round, b: Round, n: Vector3, width: Vector3): Meeting | null {
    if (a.out.dot(width) >= 0 || b.out.dot(width) <= 0) return null;
    // In the outline's plane, from the center of `a`: `x` along its `out`, `y` along the push.
    const to = b.center.clone().sub(a.center), x = to.dot(a.out), y = to.dot(n), apart = hypot2(x, y);
    const met = (along: number, up: number): Meeting => ({ distance: up - a.low, at: a.center.clone().addScaledVector(a.out, along).addScaledVector(n, up) });
    // One circle: its far point.
    if (apart <= TOLERANCES.planeResolveAgreement * a.radius && Math.abs(a.radius - b.radius) <= TOLERANCES.planeResolveAgreement * a.radius) return met(0, a.radius);
    const foot = (apart * apart + a.radius * a.radius - b.radius * b.radius) / (2 * apart), half = a.radius * a.radius - foot * foot;
    if (half < 0) return null;
    const [cx, cy, h] = [(foot * x) / apart, (foot * y) / apart, Math.sqrt(half) / apart];
    // Each corner stays on its own half of its circle: a crossing on the far half of either is not on its way (ABC 00066658).
    const onWay = (m: Meeting): boolean => m.distance > 0 && [a, b].every((r) => m.at.clone().sub(r.center).dot(r.out) >= -TOLERANCES.planeResolveAgreement * r.radius);
    return [met(cx - h * y, cy + h * x), met(cx + h * y, cy - h * x)].filter(onWay).sort((p, q) => p.distance - q.distance)[0] ?? null;
}

/** The point the face narrows to, seen along its sides, and how far the push is there. */
interface Meeting { readonly distance: number; readonly at: Vector3 }

/** The line, or the arc about `center`, from `from` to `to`, seen along `normal`. */
function stretch(from: Vector3, to: Vector3, center: Vector3 | null, normal: Vector3): EdgeCurveJSON {
    if (!center) return { type: 'line' };
    return arcJSON(center, normal, from, to, from.clone().sub(center).cross(to.clone().sub(center)).dot(normal) < 0 ? -1 : 1);
}

/**
 * The solid `face` sweeps pushed by `distance` (out, or in where negative), a round wall beside it going on
 * round its axis, or `meetAt`, where before that it narrows to a line; `null`
 * where the face is no rectangle between two walls square to that axis, or no wall along it is round. A face with inner
 * loops is `null` too, unless `holed`: the solid is then its outline's, and the caller answers for them. With `level`, a flat
 * wall within a degree of level with the face is cut straight, not followed.
 * @internal
 */
export function sweptBesideRoundWall(mesh: HalfEdgeMesh, face: Face, distance: number, holed = false, level = false): { readonly solid: HalfEdgeMesh } | { readonly meetAt: number } | null {
    const n = flatFaceNormal(mesh, face)?.normalize().multiplyScalar(Math.sign(distance)), far = Math.abs(distance); // the way of the push
    const edges = mesh.getFaceHalfEdges(face, 'outer');
    if (!n || far === 0 || (face.innerLoops.length > 0 && !holed) || edges.length !== 4 || edges.some((h) => h.curve.type !== 'line')) return null;
    const first = edges.findIndex((h) => h.twin?.face && !facesStandSquare(mesh, [h.twin.face], n));
    if (first < 0) return null;
    const [side, end, other, start] = [0, 1, 2, 3].map((k) => edges[(first + k) % 4]);
    // The side runs from the corner at `start` to the one at `end`; the outline is the one at `start`.
    const [a, b] = [start.vertex.position, other.vertex.position];
    const axis = side.vertex.position.clone().sub(a), long = axis.length();
    axis.divideScalar(long);
    const ends = [start, end].map((h) => h.twin?.face && flatFaceNormal(mesh, h.twin.face)?.normalize());
    if (!ends.every((m) => m && Math.abs(m.dot(axis)) >= TOLERANCES.coplanarNormalDot)) return null;
    const width = b.clone().sub(a);
    const [ra, rb] = [wallBeside(mesh, side, a, n, axis, width, far, level), wallBeside(mesh, other, b, n, axis, width, far, level)];
    if (ra === undefined || rb === undefined) return null;
    const [ca, cb] = [roundOf(ra), roundOf(rb)];
    const opens = (r: Round | null, across: Vector3): boolean => !!r && r.out.dot(across) > 0;
    const [oa, ob] = [opens(ca, width), opens(cb, width.clone().negate())];
    if (!ca && !cb) return null;
    const met = ca && cb ? meetsRound(ca, cb, n, width) : ca ? meetsLine(ca, n, b, rateOf(rb as Lean | null, n), oa) : meetsLine(cb!, n, a, rateOf(ra as Lean | null, n), ob);
    // As far as the line, but for rounding, is onto it.
    const lands = met && Math.abs(far - met.distance) <= APPROXIMATION_REL * met.distance ? met : null;
    if (met && far > met.distance && !lands) return { meetAt: met.distance };
    const up = lands ? [] : wayOf(a, ra, n, far, oa);
    const down = lands ? [{ to: lands.at, center: cb?.center ?? null }] : wayOf(b, rb, n, far, ob);
    if (!up || !down) return null;
    const last = down[down.length - 1].to, top = up.length > 0 ? up[up.length - 1].to : last;
    if (!lands && last.clone().sub(top).dot(width) <= TOLERANCES.planeResolveAgreement * width.lengthSq()) return null;
    const wound = width.cross(n).normalize();
    // Out along one side, over, and back along the other.
    const corners = [a, b, ...down.map((s) => s.to), ...up.map((s) => s.to).reverse()];
    const centers = [null, ...down.map((s) => s.center), ...(lands ? [] : [null]), ...(lands ? [ca?.center ?? null] : up.map((s) => s.center).reverse())];
    const curves = corners.map((p, i) => stretch(p, corners[(i + 1) % corners.length], centers[i], wound));
    const solid = new Mesh();
    addCurvedPolygonPrismShell(solid, corners, curves, wound.dot(axis) * long);
    return { solid };
}
