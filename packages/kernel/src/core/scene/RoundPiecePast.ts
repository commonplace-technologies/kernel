/**
 * A piece of a round wall between two flat ones (a rounded corner, the
 * round end of a slot) pushed past what its slide can do. It moves about its
 * own axis, its two sides holding their planes, so what it sweeps is a prism
 * along that axis: the arc it was, the arc of the pushed radius, and a line
 * along each side.
 *
 * Where the two sides meet the piece narrows to nothing: a push of exactly
 * that far removes it and leaves a sharp corner, and past it there is no face
 * left to push (decision 2026-12-24, as for a flat face: `SlidePastEvent`).
 * Made smaller, it comes to stand square on one side, or on both at once (a
 * half circle as wide as its part); past that it goes straight on along it.
 * @internal
 */
import { addCurvedPolygonPrismShell } from '../half-edge/CuboidBuilder';
import { ISLAND_OVERHANG } from '../half-edge/ExactCarve';
import { flatFaceNormal } from '../half-edge/FaceRegion';
import { HalfEdgeMesh, type Face, type HalfEdge } from '../half-edge/HalfEdgeMesh';
import { offsetSaid } from '../half-edge/OffsetSaid';
import { faceFrame } from '../half-edge/PlaneResolveFrames';
import { pointOnArc } from '../math/ArcMath';
import { ringIsSimple } from '../half-edge/UvRingSimple';
import * as libm from '../math/fdlibm';
import { TOLERANCES } from '../math/KernelTolerances';
import { Vector3 } from '../math/linear';
import { APPROXIMATION_REL } from '../math/tolerances/basis';
import { type OffsetNoticeEnv, refuseSaid } from './OffsetStepEnv';
import { RAIL_SWEEP_HELD, railSweepOrNull } from './railSweepLoader';
import { arcJSON } from './RoundPart';

/** An arc is split in at most this many parts: a quarter turn or less each. */
const MOST_PIECES = 4;

/** How much of the way to where its sides meet the piece is read at, to tell a piece that narrows from one that closes to a circle. */
const SHORT_OF = 0.999;

/** A side of the piece in the plane of its rim: the corner it starts at, from the axis, and its direction, off its flat face. */
interface Side { readonly at: Vector3; readonly along: Vector3 }

/** Where the corner of `side` is once the wall's radius is `radius`, as its slide from the corner carries it; `null` where the side does not reach that far. */
function cornerAt(side: Side, radius: number): Vector3 | null {
    const b = side.at.dot(side.along), under = b * b - side.at.lengthSq() + radius * radius;
    // A side the wall meets smoothly (a slot's end) goes on off its face as the wall grows.
    const way = Math.abs(b) <= TOLERANCES.planeResolveAgreement * radius ? 1 : Math.sign(b);
    return under < 0 || !(radius > 0) ? null : side.at.clone().addScaledVector(side.along, -b + way * Math.sqrt(under));
}

/** Where the lines of two sides cross, or `null` for parallel ones. */
function crossing(a: Side, b: Side, axis: Vector3): Vector3 | null {
    const square = axis.clone().cross(b.along), rate = a.along.dot(square);
    if (Math.abs(rate) <= TOLERANCES.planeResolveAgreement) return null;
    return a.at.clone().addScaledVector(a.along, b.at.clone().sub(a.at).dot(square) / rate);
}

/** How far round `axis` it is from `from` to `to`, turning `way`: more than nothing, up to a full turn, signed as `way`. */
function turnTo(from: Vector3, to: Vector3, way: number, axis: Vector3): number {
    const angle = libm.atan2(to.dot(axis.clone().cross(from)), to.dot(from));
    return angle * way > 0 ? angle : angle + way * 2 * Math.PI;
}

/** A stretch of an outline round the origin: from `at` on to the next one's, along an arc turning `way` about the axis (one through `about`, if given), or straight (0). */
interface Stretch { readonly at: Vector3; readonly way: number; readonly about?: Vector3 }

/** The outline with each arc cut in `pieces` equal parts. */
function cutArcs(outline: readonly Stretch[], axis: Vector3, pieces: number): Stretch[] {
    return outline.flatMap(({ at, way, about = new Vector3() }, i) => {
        if (way === 0) return [{ at, way }];
        const from = at.clone().sub(about), across = axis.clone().cross(from), sweep = turnTo(from, outline[(i + 1) % outline.length].at.clone().sub(about), way, axis);
        return Array.from({ length: pieces }, (_, k) => ({ at: about.clone().addScaledVector(from, libm.cos(sweep * k / pieces)).addScaledVector(across, libm.sin(sweep * k / pieces)), way, about }));
    });
}

/** Which way the straight outline through `corners` winds about `axis`: 1, -1, or 0 for no area. */
function windingOf(corners: readonly Vector3[], axis: Vector3): number {
    const area = corners.reduce((sum, p, i) => sum + p.clone().cross(corners[(i + 1) % corners.length]).dot(axis), 0);
    return Math.abs(area) <= APPROXIMATION_REL * Math.max(...corners.map((p) => p.lengthSq())) ? 0 : Math.sign(area);
}

/** The prism from `from` to `to` along `axis` on an outline about `center` that winds `wound` about it. */
function prismOn(outline: readonly Stretch[], wound: number, center: Vector3, axis: Vector3, from: number, to: number): HalfEdgeMesh | null {
    const foot = center.clone().addScaledVector(axis, from);
    // The shell reads its winding off the corners alone, so a long arc is split until they wind as the outline does and no chord crosses another.
    const u = outline[0].at.clone().divideScalar(outline[0].at.lengthSq()), v = axis.clone().cross(u);
    for (let pieces = 1; pieces <= MOST_PIECES; pieces++) {
        const cut = cutArcs(outline, axis, pieces);
        if (windingOf(cut.map((s) => s.at), axis) !== wound || !ringIsSimple(cut.map(({ at }) => [at.dot(u), at.dot(v)] as const))) continue;
        const placed = cut.map((s) => s.at.clone().add(foot)), solid = new HalfEdgeMesh();
        addCurvedPolygonPrismShell(solid, placed, cut.map(({ way, about }, i) => (way === 0 ? { type: 'line' } : arcJSON(foot.clone().add(about ?? new Vector3()), axis, placed[i], placed[(i + 1) % placed.length], way > 0 ? 1 : -1))), wound * (to - from));
        return solid;
    }
    return null;
}

/**
 * The piece made smaller until it stands square on a side, then moved straight on along it, into the part: its corners and its
 * axis, `past` how far the push goes beyond the axis it began about (less than nothing). Square on both sides at once it stays
 * so: between sides that part it grows as it goes, between sides that meet it shrinks to nothing (`endsAt`, how far beyond that
 * axis), its middle moving by the push. `null` where it stood so from the start (a
 * slot's end, which only slides) or its sides run through the axis, or leaves its other side.
 */
function straightOn(a: Side, b: Side, past: number): { readonly a: Vector3; readonly b: Vector3; readonly about: Vector3 } | { readonly endsAt: number } | null {
    const [fa, fb] = [a, b].map((s) => s.at.clone().addScaledVector(s.along, -s.at.dot(s.along)));
    const [near, far, first, other] = fa.length() >= fb.length() ? [a, b, fa, fb] : [b, a, fb, fa], radius = first.length(), on = past + radius;
    if (first.distanceTo(near.at) <= TOLERANCES.planeResolveAgreement * radius || radius <= TOLERANCES.planeResolveAgreement * near.at.length()) return null;
    if (Math.abs(other.length() - radius) <= TOLERANCES.planeResolveAgreement * radius) {
        const into = a.along.clone().add(b.along).negate();
        if (into.length() <= TOLERANCES.planeResolveAgreement) return null;
        // How much of a step toward each side's foot the way in goes: the circle that touches both grows by it, less than nothing.
        const toward = into.normalize().dot(first) / radius, step = on / (1 + toward), size = 1 - step * toward / radius;
        const about = into.multiplyScalar(step);
        // Within the tolerance of where they meet nothing of it is left.
        return size > APPROXIMATION_REL ? { a: fa.multiplyScalar(size).add(about), b: fb.multiplyScalar(size).add(about), about } : { endsAt: radius / toward };
    }
    const about = near.along.clone().multiplyScalar(-on);
    const end = cornerAt({ at: far.at.clone().sub(about), along: far.along }, radius)?.add(about), start = first.clone().add(about);
    return end ? (near === a ? { a: start, b: end, about } : { a: end, b: start, about }) : null;
}

/** What a push sweeps: one prism, less another; `ends` where its two sides have met, `on` where it goes straight on into its part. */
interface Swept { readonly solid: HalfEdgeMesh | null; readonly less?: HalfEdgeMesh | null; readonly ends: boolean; readonly on?: boolean }

/**
 * What the piece `face` sweeps pushed by `distance`, or how far it can go (signed) where it narrows to nothing before;
 * `null` where it is no such piece. A piece whose sides meet behind it (a disc on a neck that tapers away from it) does not
 * narrow: it closes to a whole circle there, and goes on as one.
 */
function sweptPiece(mesh: HalfEdgeMesh, face: Face, distance: number): Swept | { readonly meetAt: number } | null {
    const wall = face.innerLoops.length === 0 ? faceFrame(mesh, face) : null, loop = mesh.getFaceHalfEdges(face, 'outer');
    if (wall?.kind !== 'cone' || loop.length !== 4) return null;
    const first = loop.findIndex((h) => h.curve.type === 'arc');
    const [rim, side, top, before] = [0, 1, 2, 3].map((k) => loop[(first + k) % 4]);
    if (first < 0 || rim.curve.type !== 'arc' || top.curve.type !== 'arc' || side.curve.type !== 'line' || before.curve.type !== 'line') return null;
    const normals = [rim, side, top, before].map((h) => h.twin?.face && flatFaceNormal(mesh, h.twin.face)?.normalize());
    if (normals.some((n) => !n)) return null;
    // The rim runs from `before`'s end to its own; the axis goes from it to the other rim.
    const up = side.vertex.position.clone().sub(rim.vertex.position), long = up.length(), axis = up.divideScalar(long);
    // A scanned wall reads as a cone that leans by next to nothing.
    if (Math.abs(wall.slope) * long > APPROXIMATION_REL * wall.radius) return null;
    const center = wall.base.clone().addScaledVector(axis, rim.vertex.position.clone().sub(wall.base).dot(axis));
    const sideOf = (h: HalfEdge, edge: HalfEdge, n: Vector3): Side => {
        const off = h.vertex.position.clone().sub(center), at = off.addScaledVector(axis, -off.dot(axis)), along = axis.clone().cross(n).normalize(), from = h.vertex.position.dot(along);
        const far = mesh.getFaceVertices(edge.twin!.face!, 'outer').map((v) => v.position.dot(along) - from).reduce((p, q) => (Math.abs(q) > Math.abs(p) ? q : p), 0);
        return { at, along: far > 0 ? along.negate() : along };
    };
    const [a, b] = [sideOf(before, before, normals[3]!), sideOf(rim, side, normals[1]!)];
    const radius = wall.radius + wall.front * distance, meet = crossing(a, b, axis);
    // Its curve may run either way along the half-edge: the way round is read off its middle.
    const turn = a.at.clone().cross(pointOnArc(rim.curve, 1 / 2).sub(center)).dot(axis) > 0 ? 1 : -1;
    const was: Stretch[] = [{ at: a.at, way: turn }, { at: b.at, way: 0 }];
    if (meet) {
        const far = meet.length(), reach = (far - wall.radius) * wall.front, near = wall.radius + (far - wall.radius) * SHORT_OF;
        // The line both corners come to, not one behind them.
        const onto = [a, b].every((s) => (cornerAt(s, far)?.distanceTo(meet) ?? Infinity) <= APPROXIMATION_REL * far);
        // On it, or so near that what is left of the arc is no edge to the slide either.
        const [pa, pb] = [cornerAt(a, radius), cornerAt(b, radius)];
        const lands = Math.abs(distance - reach) <= APPROXIMATION_REL * Math.abs(reach)
            || (!!pa && !!pb && Math.abs(turnTo(pa, pb, turn, axis)) <= 2 * TOLERANCES.planeResolveCollapse * Math.abs(turnTo(a.at, b.at, turn, axis)));
        if (onto && reach * distance > 0 && (lands || Math.abs(distance) > Math.abs(reach))) {
            const closing = [cornerAt(a, near), cornerAt(b, near)], toMeet = [...was, { at: meet, way: 0 }];
            if (!closing[0] || !closing[1]) return null;
            if (Math.abs(turnTo(closing[0], closing[1], turn, axis)) < Math.PI) {
                return lands ? { solid: prismOn(toMeet, radius > wall.radius ? -turn : turn, center, axis, 0, long), ends: true } : { meetAt: reach };
            }
            if (radius < wall.radius) return null;
            const start = a.at.clone().setLength(radius), over = ISLAND_OVERHANG * long;
            const whole = cutArcs([{ at: start, way: turn }], axis, MOST_PIECES);
            return { solid: prismOn(whole, turn, center, axis, 0, long), less: prismOn(toMeet, turn, center, axis, -over, long + over), ends: true };
        }
    }
    // Out along one side, over about the axis, and back along the other.
    const [ta, tb] = [cornerAt(a, radius), cornerAt(b, radius)];
    if (!ta || !tb) {
        const back = straightOn(a, b, Math.abs(distance) - wall.radius);
        if (back && 'endsAt' in back) {
            const reach = wall.radius + back.endsAt, lands = !!meet && Math.abs(Math.abs(distance) - reach) <= APPROXIMATION_REL * reach;
            return lands ? { solid: prismOn([...was, { at: meet, way: 0 }], turn, center, axis, 0, long), ends: true, on: true } : { meetAt: -wall.front * reach };
        }
        return back && { solid: prismOn([...was, { at: back.b, way: -turn, about: back.about }, { at: back.a, way: 0 }], turn, center, axis, 0, long), ends: false, on: true };
    }
    return { solid: prismOn([...was, { at: tb, way: -turn }, { at: ta, way: 0 }], radius > wall.radius ? -turn : turn, center, axis, 0, long), ends: false };
}

/**
 * Does the piece `face`, pushed by `distance`, go past where it stands square on its sides, straight on into its part?
 * @internal
 */
export function goesStraightOn(mesh: HalfEdgeMesh, face: Face, distance: number): boolean {
    const swept = sweptPiece(mesh, face, distance);
    return !!swept && ('meetAt' in swept || (!!swept.on && !!swept.solid));
}

/**
 * The push by `distance` of a piece of a round wall between two flat ones, past its slide: to the corner its sides meet in and
 * no farther, or, where the slide only runs out of the face it is on (`narrows` false), what it sweeps about its axis cut
 * away or joined on. `null`, the mesh untouched, for any other face, or where that is not built exactly.
 * @internal
 */
export function pushRoundPiecePast(mesh: HalfEdgeMesh, face: Face, distance: number, env: OffsetNoticeEnv, narrows: boolean): 'done' | 'refused' | null {
    const swept = sweptPiece(mesh, face, distance);
    if (!swept) return null;
    if ('meetAt' in swept) {
        refuseSaid(env, 'too-far', offsetSaid('offset/past-line', { limit: Math.abs(swept.meetAt) }, env.formatDistance), [swept.meetAt]);
        return 'refused';
    }
    const { solid, less, ends } = swept, drill = RAIL_SWEEP_HELD ? null : railSweepOrNull();
    if ((narrows && !ends) || !drill || !solid || less === null) return null;
    if (less && drill.carveCutterExactly(solid, less) !== null) return null;
    const why = distance < 0 ? drill.carveCutterExactly(mesh, solid) : drill.fuseSolidExactly(mesh, solid);
    if (why?.emptied && ends) mesh.deleteEntities(new Set([...mesh.faces.keys(), ...mesh.halfEdges.keys(), ...mesh.vertices.keys()]));
    return why === null || (why.emptied && ends) ? 'done' : null;
}
