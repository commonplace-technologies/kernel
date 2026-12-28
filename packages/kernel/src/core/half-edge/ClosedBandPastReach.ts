/**
 * A round hole's wall (or a round boss's) pushed past the reach of its
 * slide, when the wall is one closed band: a whole cylinder between two
 * whole circles, closed by its own seam.
 *
 * A cylinder wall in pieces (what a Boolean leaves of a hole cut by a
 * cylinder taller than the part) is pushed past its reach by
 * `pushCylinderWallPastReach`: the annular sector between its radius and
 * the pushed one is cut out of the solid or fused onto it, so a hole
 * near a plate's side breaks out through it as a notch. The same hole
 * cut by a cylinder exactly as tall as the plate has one closed wall,
 * which no sector describes (a sector's ends are the wall's own seam), so
 * it was refused as too far. The owner reversed that refusal on
 * 2026-12-07 (the refusal of plan 101 Q8 for closed bands): the hole
 * breaks out however it was made.
 *
 * Where the push grows the circle (a hole pushed into the material, a
 * boss pulled out of it), the wall's whole inside lies within the pushed
 * circle, so the cut (or the join) is the whole cylinder of the pushed
 * radius between the wall's two rims: the old hole is empty already, the
 * old boss is solid already. Where something stands in it (a tube's bore, a
 * pin in the hole) it is the ring between the two circles.
 *
 * Where the push shrinks the circle (a boss pushed in, a hole pulled out)
 * past an edge beside it that shrinks to nothing (the floor of a
 * counterbore, the rim of a tube round a bore), the slide keeps going as
 * a flat face's does past its first event (neighboring faces hold their surfaces, a face that shrinks
 * to nothing goes away): what the wall sweeps is the ring between the
 * pushed radius and its own, between its rims, cut out of the solid or
 * joined onto it. That is the slide carried on only where both rims are
 * held by flat faces, whose planes the ring keeps; a cone at a rim (a
 * countersink, a chamfer) leans the ring's end, whichever way the push goes
 * (`ClosedBandEnds`).
 *
 * A rim on a flat face that slants across the axis is an ellipse. The
 * cylinder is then built longer than the wall and trimmed by that face's
 * plane (`trims`), whichever way the push goes.
 *
 * A hole pulled out by exactly its
 * radius is filled between its rims; past its axis no wall is left to
 * push, and the push is refused with that radius as its limit
 * (`closedBandAxisLimit`).
 * @internal
 */
import { HalfEdgeMesh, type Face, type HalfEdge } from './HalfEdgeMesh';
import { Vector3 } from '../math/linear';
import { addPolygonPrismShell, closeBottomFromNullFaceLoop } from './CuboidBuilder';
import { faceFrame } from './PlaneResolveFrames';
import { flatFaceNormal } from './FaceRegion';
import { endedSweep, sidesInPlane, standsInside, type BandEnd, type BandReading, type EndedSweep, type Sector } from './ClosedBandEnds';
import { pointOnArc } from '../math/ArcMath';
import { hypot2 } from '../math/hypot';
import { ANGULAR_RESOLUTION, APPROXIMATION_REL } from '../math/tolerances/basis';
import './CurvedSurfaceBuilders';

/**
 * How a closed band past its reach is pushed: the cylinder to cut out of
 * the solid (`carve`) or to join onto it, less the cylinder `hollow` on
 * its axis where the push shrinks the circle (the ring the wall sweeps),
 * and less each of `trims` (what lies beyond a slanted rim's plane),
 * or `null` when `face` is no closed cylinder band, or a shrinking push
 * has no ring that carries the slide on (a rim held by neither a flat face
 * nor a cone, a boss taken to its axis, a hole past it).
 * @internal
 */
export function closedBandPastReach(host: HalfEdgeMesh, face: Face, distance: number): { cylinder: HalfEdgeMesh; hollow?: HalfEdgeMesh; trims: HalfEdgeMesh[]; carve: boolean } | null {
    const band = distance !== 0 ? closedBand(host, face) : null;
    if (!band) {
        const tip = distance !== 0 ? coneTip(host, face) : null;
        const swept = tip && endedSweep(host, tip, distance);
        return swept && 'whole' in swept ? { cylinder: swept.whole, trims: [...swept.less], carve: distance < 0 } : null;
    }
    const { loop, rims, frame, axis } = band;
    if (frame.slope !== 0) {
        const swept = endedSweep(host, readingOf(band), distance);
        return swept && 'whole' in swept ? { cylinder: swept.whole, trims: [...swept.less], carve: distance < 0 } : null;
    }
    // `front` is +1 where the wall faces away from its axis (a boss), −1 toward it (a hole).
    const radius = frame.radius + frame.front * distance;
    const near = APPROXIMATION_REL * frame.radius;
    const grows = radius > frame.radius + near;
    const fills = frame.front < 0 && Math.abs(radius) <= near;
    if (!grows && !fills && !(radius > near && radius < frame.radius - near)) return null;
    const ended = endsFlat(host, band) ? undefined : endedSweep(host, readingOf(band), fills ? -frame.front * frame.radius : distance);
    if (ended !== undefined) return ended && 'whole' in ended ? { cylinder: ended.whole, trims: [...ended.less], carve: distance < 0 } : null;
    const planes = rims.map((h) => rimPlane(host, h, axis));
    if (!planes.every((plane) => plane)) return null;
    // Where each rim's plane crosses the axis (an arc's circle is square to it), and how far a slanted one runs along the pushed cylinder either side of that.
    const outer = Math.max(radius, frame.radius);
    const ends = rims.map((h, k) => {
        const plane = planes[k];
        const n = plane && !plane.square ? plane.normal : null;
        const p = h.vertex.position.clone().sub(frame.base);
        const at = n ? p.dot(n) / axis.dot(n) : p.dot(axis);
        return { at, n, reach: n ? 2 * outer * Math.sqrt(Math.max(0, 1 - axis.dot(n) ** 2)) / Math.abs(axis.dot(n)) + outer : 0 };
    }).sort((a, b) => a.at - b.at);
    if (!(ends[1].at - ends[0].at > APPROXIMATION_REL * frame.radius)) return null;
    const lo = ends[0].at - ends[0].reach;
    const length = ends[1].at + ends[1].reach - lo;
    const seam = loop[0].vertex.position.clone().sub(frame.base);
    seam.addScaledVector(axis, -seam.dot(axis));
    if (seam.lengthSq() === 0) return null;
    const at = frame.base.clone().addScaledVector(axis, lo);
    const cylinder = solidCylinder(at, outer, axis, seam, length);
    // Something in the band's own inside (a tube's bore, a pin in a hole) stays: the ring alone.
    const kept = grows && standsInside(host, { axis, base: frame.base, size: frame.radius }, [[{ z: ends[0].at - ends[0].reach, r: frame.radius }, { z: ends[1].at + ends[1].reach, r: frame.radius }]]);
    const whole = (grows && !kept) || fills;
    const hollow = whole ? null : solidCylinder(at, Math.min(radius, frame.radius), axis, seam, length);
    if (!cylinder || (!whole && !hollow)) return null;
    const trims: HalfEdgeMesh[] = [];
    for (const [k, end] of ends.entries()) {
        if (end.n) trims.push(beyondPlane(frame.base.clone().addScaledVector(axis, end.at), end.n, k === 0 ? axis.clone().negate() : axis, 4 * (length + outer)));
    }
    // A hole grows when pushed in (against its front), a boss when pulled out; a boss shrinks pushed in, a hole pulled out.
    return { cylinder, ...(hollow ? { hollow } : {}), trims, carve: distance < 0 };
}

/**
 * Is `face` part of a turn with a face at an end that is not flat? The
 * annular sector between its circle and the pushed one
 * (`concentricWallSector`) ends square and would leave a lip of that face.
 * @internal
 */
export function endsOffFlat(host: HalfEdgeMesh, face: Face): boolean {
    return closedBand(host, face)?.sector !== undefined;
}

/**
 * The farthest a push of a closed band past its axis can go, signed as
 * `distance`: its radius, where every shorter push has its ring
 * ({@link closedBandPastReach}), so an edge beside it that shrinks to
 * nothing sooner is no limit. `null` for any other push.
 * @internal
 */
export function closedBandAxisLimit(host: HalfEdgeMesh, face: Face, distance: number): number | null {
    const band = closedBand(host, face);
    if (!band || band.frame.slope !== 0 || band.frame.front * distance >= -band.frame.radius * (1 + APPROXIMATION_REL)) return null;
    const ended = endsFlat(host, band) ? undefined : endedSweep(host, readingOf(band), -band.frame.front * band.frame.radius);
    return (ended ? 'whole' in ended : ended === undefined && band.rims.every((h) => rimPlane(host, h, band.axis))) ? Math.sign(distance) * band.frame.radius : null;
}

/**
 * The farthest a push of a closed band can go whose two ends, a cone at
 * one of them, meet on the way (`ClosedBandEnds`), signed as `distance`:
 * the wall narrows to a circle there. `null` for any other push.
 * @internal
 */
export function closedBandLineLimit(host: HalfEdgeMesh, face: Face, distance: number): number | null {
    const band = closedBand(host, face);
    if (!band || endsFlat(host, band)) return null;
    // A cylinder goes no farther in than its axis.
    const { frame } = band, inward = frame.slope === 0 && frame.front * distance < -frame.radius;
    const ended = endedSweep(host, readingOf(band), inward ? -frame.front * frame.radius : distance);
    return ended && 'meetAt' in ended ? Math.sign(distance) * ended.meetAt : null;
}

/**
 * What a closed band sweeps on its way to its axis where a cone stands at an
 * end of it, as one solid less others; `undefined` where none does, `null`
 * where the ends do not go on.
 * @internal
 */
export function closedBandToAxis(host: HalfEdgeMesh, face: Face): { whole: HalfEdgeMesh; less: readonly HalfEdgeMesh[] } | null | undefined {
    const band = closedBand(host, face);
    const ended = band?.frame.slope === 0 && !endsFlat(host, band) ? endedSweep(host, readingOf(band), -band.frame.front * band.frame.radius) : undefined;
    return ended && !('whole' in ended) ? null : ended;
}

/** Whether a cylinder band stands between two flat faces, whose ring {@link closedBandPastReach} builds itself. */
const endsFlat = (host: HalfEdgeMesh, band: NonNullable<ReturnType<typeof closedBand>>): boolean =>
    band.frame.slope === 0 && band.rims.every((h) => h.twin?.face && flatFaceNormal(host, h.twin.face));

/** What `endedSweep` reads of a band. */
function readingOf(band: NonNullable<ReturnType<typeof closedBand>>): BandReading {
    const { axis, frame, rims, sector } = band, slope = frame.slope * Math.sign(frame.axis.dot(axis)), lean = hypot2(1, slope);
    // Of a part of a turn, the seam stands in the rest of it, which is cut off.
    const seam = sector ? sector.from.clone().applyAxisAngle(axis, sector.way * (sector.angle / 2 + Math.PI)) : band.loop[0].vertex.position.clone().sub(frame.base);
    const ends = rims.map((rim) => {
        const z = rim.vertex.position.clone().sub(frame.base).dot(axis);
        return { rim, at: { z, r: frame.radius + slope * z } };
    }).sort((a, b) => a.at.z - b.at.z);
    return { axis, base: frame.base, size: frame.radius, ends: [ends[0], ends[1]], front: { z: -frame.front * slope / lean, r: frame.front / lean }, seam: seam.addScaledVector(axis, -seam.dot(axis)), ...(sector ? { sector } : {}) };
}

/**
 * The push of a flat face whole round an axis (a rod's end, a tube's) past
 * where a face at its edge runs out: what it sweeps, joined on or cut away,
 * or the distance at which it narrows to a circle or a point. `null` for any
 * other face, and where a face at its edge does not go on.
 * @internal
 */
export function turnedEndSweep(host: HalfEdgeMesh, face: Face, distance: number): EndedSweep | null {
    const normal = flatFaceNormal(host, face)?.normalize();
    if (!normal || distance === 0 || face.innerLoops.length > 1) return null;
    const loops = [host.getFaceHalfEdges(face, 'outer'), ...face.innerLoops.map((_, i) => host.getFaceHalfEdges(face, i))];
    const rims = loops.flatMap((loop) => (loop.length === 1 && loop[0].curve.type === 'arc' ? [{ rim: loop[0], curve: loop[0].curve }] : []));
    if (rims.length !== loops.length) return null;
    const { center: base, radius: size } = rims[0].curve;
    if (rims.some(({ curve }) => curve.center.distanceTo(base) > APPROXIMATION_REL * size)) return null;
    const outer: BandEnd = { rim: rims[0].rim, at: { z: 0, r: size } };
    const inner: BandEnd = rims.length > 1 ? { rim: rims[1].rim, at: { z: 0, r: rims[1].curve.radius } } : { rim: null, at: { z: 0, r: 0 } };
    return endedSweep(host, { axis: normal, base, size, ends: [inner, outer], front: { z: 1, r: 0 }, seam: rims[0].rim.vertex.position.clone().sub(base) }, distance);
}

/**
 * `face` read as one band of a cylinder or a cone: its outline, the two
 * whole circles (or, across a slanted face, ellipses) of it that are its
 * rims, its frame and unit axis. Or a part of a turn (`sector`), between two
 * arcs and two flat faces through the axis, where it is a cone or a
 * cylinder with one at an end (a cylinder between flat faces has its own
 * sector, `concentricWallSector`). `null` when it is none.
 */
function closedBand(host: HalfEdgeMesh, face: Face): { loop: HalfEdge[]; rims: HalfEdge[]; frame: Extract<NonNullable<ReturnType<typeof faceFrame>>, { kind: 'cone' }>; axis: Vector3; sector?: Sector } | null {
    if (face.innerLoops.length > 0) return null;
    const loop = host.getFaceHalfEdges(face, 'outer');
    // Its seam: one edge walked both ways in its own outline.
    const closed = loop.some((h) => h.twin?.face === face);
    const rims = loop.filter((h) => h.twin?.face !== face && (closed || h.curve.type === 'arc'));
    if (rims.length !== 2 || (!closed && loop.length !== 4)) return null;
    if (closed && !rims.every((h) => (h.curve.type === 'arc' || h.curve.type === 'ellipse') && Math.abs(h.curve.sweepAngle) >= 2 * Math.PI - ANGULAR_RESOLUTION)) return null;
    const frame = faceFrame(host, face);
    if (frame?.kind !== 'cone') return null;
    const axis = frame.axis.clone().normalize();
    if (closed) return { loop, rims, frame, axis };
    if (!sidesInPlane(host, face, { axis, base: frame.base, size: frame.radius }) || (frame.slope === 0 && rims.every((h) => h.twin?.face && flatFaceNormal(host, h.twin.face)))) return null;
    const sector = sectorOf(rims, axis, frame.base, frame.radius);
    return sector && { loop, rims, frame, axis, sector };
}

/** A whole cone down to its tip (the end of a drilled hole), read as a band that ends on its axis; `null` for any other face. */
function coneTip(host: HalfEdgeMesh, face: Face): BandReading | null {
    if (face.innerLoops.length > 0) return null;
    const loop = host.getFaceHalfEdges(face, 'outer');
    const rims = loop.filter((h) => h.twin?.face !== face);
    // One circle, and a seam to the tip and back.
    if (loop.length !== 3 || rims.length !== 1 || rims[0].curve.type !== 'arc' || Math.abs(rims[0].curve.sweepAngle) < 2 * Math.PI - ANGULAR_RESOLUTION) return null;
    const frame = faceFrame(host, face);
    if (frame?.kind !== 'cone' || frame.slope === 0) return null;
    const axis = frame.axis.clone().normalize(), slope = frame.slope * Math.sign(frame.axis.dot(axis)), lean = hypot2(1, slope);
    const from = rims[0].vertex.position.clone().sub(frame.base), z = from.dot(axis);
    const ends: BandEnd[] = [{ rim: rims[0], at: { z, r: frame.radius + slope * z } }, { rim: null, at: { z: -frame.radius / slope, r: 0 } }];
    ends.sort((a, b) => a.at.z - b.at.z);
    return { axis, base: frame.base, size: frame.radius, ends: [ends[0], ends[1]], front: { z: -frame.front * slope / lean, r: frame.front / lean }, seam: from.addScaledVector(axis, -z) };
}

/** The part of a turn both of `rims`, arcs about `axis`, cover; `null` when they are not that. */
function sectorOf(rims: readonly HalfEdge[], axis: Vector3, base: Vector3, size: number): Sector | null {
    const near = APPROXIMATION_REL * size;
    const read = rims.map((h) => {
        if (h.curve.type !== 'arc') return null;
        const { center, radius, normal, sweepAngle } = h.curve, off = center.clone().sub(base);
        if (off.addScaledVector(axis, -off.dot(axis)).length() > near || 1 - Math.abs(normal.dot(axis)) > APPROXIMATION_REL) return null;
        const mid = pointOnArc(h.curve, 0.5).sub(center), from = h.twin!.vertex.position.clone().sub(center).divideScalar(radius), angle = Math.abs(sweepAngle);
        const turned = (way: 1 | -1) => from.clone().applyAxisAngle(axis, way * angle / 2).multiplyScalar(radius).distanceTo(mid);
        return { from, angle, way: turned(1) < turned(-1) ? 1 as const : -1 as const };
    });
    const [a, b] = read;
    if (!a || !b || Math.abs(a.angle - b.angle) > ANGULAR_RESOLUTION) return null;
    // The same start, or the other's end.
    const end = b.from.clone().applyAxisAngle(axis, b.way * b.angle);
    const same = a.way === b.way ? b.from : end;
    return a.from.distanceTo(same) <= APPROXIMATION_REL ? a : null;
}

/**
 * The shaft over an inner loop of a flat face (unit normal `normal`) pulled out by `travel`, where the loop is one whole circle
 * and a cone stands on it: the cone goes on in its own slope through all the pull. `null` for any other loop, and where the cone comes to its tip on the way.
 * @internal
 */
export function coneShaft(host: HalfEdgeMesh, loop: HalfEdge, normal: Vector3, travel: number): HalfEdgeMesh | null {
    const { curve } = loop, frame = loop.twin?.face ? faceFrame(host, loop.twin.face) : null;
    if (loop.next !== loop || curve.type !== 'arc' || frame?.kind !== 'cone' || frame.slope === 0) return null;
    if (frame.axis.clone().normalize().cross(normal).length() > ANGULAR_RESOLUTION) return null;
    // From a little behind the face to a little past the pull, so no cap of it lies in a cap of what is grown.
    const slope = frame.slope * Math.sign(frame.axis.dot(normal)), over = travel / 4;
    const from = curve.radius - slope * over, to = curve.radius + slope * (travel + over);
    if (!(Math.min(from, to) > APPROXIMATION_REL * curve.radius)) return null;
    return solidCylinder(curve.center.clone().addScaledVector(normal, -over), from, normal, loop.vertex.position.clone().sub(curve.center), travel + 2 * over, to / from);
}

/** The closed cylinder of `radius` on `axis` from `at`, `length` long, its seam toward `seam`, or the cone that ends `scale` times as wide; `null` when it cannot be built. */
function solidCylinder(at: Vector3, radius: number, axis: Vector3, seam: Vector3, length: number, scale = 1): HalfEdgeMesh | null {
    const cylinder = new HalfEdgeMesh();
    try {
        const { face: disc } = cylinder.makeCircleEdge(at.clone(), radius, axis.clone(), seam.clone());
        const back = disc.outerLoop!.twin!;
        cylinder.extrudeFace(disc, length, undefined, scale);
        closeBottomFromNullFaceLoop(cylinder, back);
    } catch {
        return null;
    }
    return cylinder;
}

/** The plane of the flat face that holds a rim (its unit normal, and whether it is square to `axis`): what the wall sweeps then ends in it, as the slide would. `null` when no flat face does. */
function rimPlane(host: HalfEdgeMesh, rim: HalfEdge, axis: Vector3): { normal: Vector3; square: boolean } | null {
    const n = rim.twin?.face ? flatFaceNormal(host, rim.twin.face) : null;
    if (!n || n.lengthSq() === 0) return null;
    const normal = n.clone().normalize();
    const lean = Math.abs(normal.dot(axis));
    return lean > ANGULAR_RESOLUTION ? { normal, square: Math.abs(lean - 1) <= ANGULAR_RESOLUTION } : null;
}

/** A block of `size` with one face in the plane through `at` square to `normal`, on the side `toward` points to. */
function beyondPlane(at: Vector3, normal: Vector3, toward: Vector3, size: number): HalfEdgeMesh {
    const out = normal.clone().multiplyScalar(Math.sign(normal.dot(toward)));
    const u = new Vector3().crossVectors(out, toward).normalize().multiplyScalar(size / 2);
    const v = new Vector3().crossVectors(out, u);
    const block = new HalfEdgeMesh();
    const corner = (a: number, b: number) => at.clone().addScaledVector(u, a).addScaledVector(v, b);
    addPolygonPrismShell(block, [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)], size);
    return block;
}
