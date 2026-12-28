/**
 * A flat face pulled out beside a round wall that runs along one of its
 * edges, past the first event of its slide: the solid it sweeps, the round
 * wall going on round its own axis, joined on whole. The frustums of
 * `OffsetPastEvent` have flat sides only.
 *
 * The solid is a prism along that axis: its outline is a line or an arc for
 * each of the face's two long sides, and the face before and after.
 * @internal
 */
import type { Face, HalfEdge, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { HalfEdgeMesh as Mesh } from '../half-edge/HalfEdgeMesh';
import { addCurvedPolygonPrismShell } from '../half-edge/CuboidBuilder';
import type { EdgeCurveJSON } from '../half-edge/EdgeCurve';
import { flatFaceNormal } from '../half-edge/FaceRegion';
import { faceFrame } from '../half-edge/PlaneResolveFrames';
import { TOLERANCES } from '../math/KernelTolerances';
import type { Vector3 } from '../math/linear';
import { APPROXIMATION_REL } from '../math/tolerances/basis';
import { facesStandSquare } from './OffsetFaceWalls';
import { arcJSON } from './RoundPart';

/** The circle a corner of the face runs round, seen along its axis: `low` above the center along the push, `out` the way from the center to the corner across it. */
interface Round { readonly center: Vector3; readonly radius: number; readonly low: number; readonly out: Vector3 }

/** The circle the corner `at` of the side at `h` runs round as the face moves along `n`, `null` where the wall beside is square to it; `undefined` where it is neither that nor a cylinder about `axis`. */
function roundBeside(mesh: HalfEdgeMesh, h: HalfEdge, at: Vector3, n: Vector3, axis: Vector3): Round | null | undefined {
    const wall = h.twin?.face;
    if (!wall) return undefined;
    if (facesStandSquare(mesh, [wall], n)) return null;
    const cut = faceFrame(mesh, wall);
    if (cut?.kind !== 'cone' || cut.slope !== 0 || cut.axis.clone().cross(axis).length() > TOLERANCES.planeResolveAgreement) return undefined;
    // The axis where it meets the plane of the outline.
    const center = cut.base.clone().addScaledVector(axis, at.clone().sub(cut.base).dot(axis));
    const arm = at.clone().sub(center), low = arm.dot(n), out = arm.addScaledVector(n, -low);
    return out.length() <= TOLERANCES.planeResolveAgreement * cut.radius ? undefined : { center, radius: cut.radius, low, out: out.normalize() };
}

/**
 * The way of a corner from `at` to `distance` further along `n`, round the circle `round` if there is one, and
 * straight on from where that is upright (its tangent across the push): the points it passes, each with the
 * center it is reached round. `null` where it would turn back into the face.
 */
function wayOf(at: Vector3, round: Round | null, n: Vector3, distance: number, opens: boolean): Stop[] | null {
    if (!round) return [{ to: at.clone().addScaledVector(n, distance), center: null }];
    const { center, radius, low, out } = round, high = low + distance, under = radius * radius - high * high;
    if (high < radius && under > 0) return [{ to: center.clone().addScaledVector(n, high).addScaledVector(out, Math.sqrt(under)), center }];
    if (!opens) return null;
    const upright = center.clone().addScaledVector(n, radius), past = high - radius;
    return [{ to: upright, center }, ...(past > TOLERANCES.planeResolveAgreement * radius ? [{ to: upright.clone().addScaledVector(n, past), center: null }] : [])];
}

/** A point on the way of a corner, and the center it is reached round (`null` on a straight line). */
interface Stop { readonly to: Vector3; readonly center: Vector3 | null }

/** How far on the corner that runs round `round` comes to the line along the push through `other`; `null` where it moves away from it. */
function meetsLineAt(round: Round, at: Vector3, other: Vector3): number | null {
    const gone = other.clone().sub(round.center).dot(round.out);
    if (gone <= 0 || gone >= at.clone().sub(round.center).dot(round.out)) return null;
    return Math.sqrt(round.radius * round.radius - gone * gone) - round.low;
}

/** The line, or the arc about `center`, from `from` to `to`, seen along `normal`. */
function stretch(from: Vector3, to: Vector3, center: Vector3 | null, normal: Vector3): EdgeCurveJSON {
    if (!center) return { type: 'line' };
    return arcJSON(center, normal, from, to, from.clone().sub(center).cross(to.clone().sub(center)).dot(normal) < 0 ? -1 : 1);
}

/**
 * The solid `face` sweeps `distance` out, a round wall beside it going on
 * round its axis, or `meetAt`, where before that it narrows to a line; `null`
 * where the face is no rectangle between two walls square to that axis, or no wall beside it is round.
 * @internal
 */
export function sweptBesideRoundWall(mesh: HalfEdgeMesh, face: Face, distance: number): { readonly solid: HalfEdgeMesh } | { readonly meetAt: number } | null {
    const n = flatFaceNormal(mesh, face)?.normalize();
    const edges = mesh.getFaceHalfEdges(face, 'outer');
    if (!n || distance <= 0 || face.innerLoops.length > 0 || edges.length !== 4 || edges.some((h) => h.curve.type !== 'line')) return null;
    const first = edges.findIndex((h) => h.twin?.face && !facesStandSquare(mesh, [h.twin.face], n));
    if (first < 0) return null;
    const [side, end, other, start] = [0, 1, 2, 3].map((k) => edges[(first + k) % 4]);
    // The side runs from the corner at `start` to the one at `end`; the outline is the one at `start`.
    const [a, b] = [start.vertex.position, other.vertex.position];
    const axis = side.vertex.position.clone().sub(a), long = axis.length();
    axis.divideScalar(long);
    const ends = [start, end].map((h) => h.twin?.face && flatFaceNormal(mesh, h.twin.face)?.normalize());
    if (!ends.every((m) => m && Math.abs(m.dot(axis)) >= TOLERANCES.coplanarNormalDot)) return null;
    const [ra, rb] = [roundBeside(mesh, side, a, n, axis), roundBeside(mesh, other, b, n, axis)];
    if (!ra || rb === undefined) return null;
    const meetAt = rb ? null : meetsLineAt(ra, a, b);
    // As far as the line, but for rounding, is onto it.
    const lands = meetAt !== null && Math.abs(distance - meetAt) <= APPROXIMATION_REL * meetAt;
    if (meetAt !== null && distance > meetAt && !lands) return { meetAt };
    const width = b.clone().sub(a), opens = (r: Round | null, across: Vector3): boolean => !!r && r.out.dot(across) > 0;
    const up = lands ? [] : wayOf(a, ra, n, distance, opens(ra, width));
    const down = wayOf(b, rb, n, lands ? meetAt : distance, opens(rb, width.clone().negate()));
    if (!up || !down) return null;
    const last = down[down.length - 1].to, top = up.length > 0 ? up[up.length - 1].to : last;
    if (!lands && last.clone().sub(top).dot(width) <= TOLERANCES.planeResolveAgreement * width.lengthSq()) return null;
    const wound = width.cross(n).normalize();
    // Out along one side, over, and back along the other.
    const corners = [a, b, ...down.map((s) => s.to), ...up.map((s) => s.to).reverse()];
    const centers = [null, ...down.map((s) => s.center), ...(lands ? [] : [null]), ...(lands ? [ra.center] : up.map((s) => s.center).reverse())];
    const curves = corners.map((p, i) => stretch(p, corners[(i + 1) % corners.length], centers[i], wound));
    const solid = new Mesh();
    addCurvedPolygonPrismShell(solid, corners, curves, wound.dot(axis) * long);
    return { solid };
}
