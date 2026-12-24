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
 * old boss is solid already.
 *
 * Where the push shrinks the circle (a boss pushed in, a hole pulled out)
 * past an edge beside it that shrinks to nothing (the floor of a
 * counterbore, the rim of a tube round a bore), the slide keeps going as
 * a flat face's does past its first event (the owner's choice of
 * 2026-12-23: neighboring faces hold their surfaces, a face that shrinks
 * to nothing goes away): what the wall sweeps is the ring between the
 * pushed radius and its own, between its rims, cut out of the solid or
 * joined onto it. That is the slide carried on only where both rims are
 * held by flat faces square to the axis, whose planes the ring keeps; a
 * cone or a slanted face at a rim (a countersink) would lean the ring's
 * end, and the slide's refusal stands. A hole pulled out by exactly its
 * radius is filled between its rims; past its axis no wall is left to
 * push, and the push is refused with that radius as its limit
 * (`closedBandAxisLimit`).
 * @internal
 */
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import type { Vector3 } from '../math/linear';
import { closeBottomFromNullFaceLoop } from './CuboidBuilder';
import { faceFrame } from './PlaneResolveFrames';
import { flatFaceNormal } from './FaceRegion';
import { ANGULAR_RESOLUTION, APPROXIMATION_REL } from '../math/tolerances/basis';
import './CurvedSurfaceBuilders';

/**
 * How a closed band past its reach is pushed: the cylinder to cut out of
 * the solid (`carve`) or to join onto it, less the cylinder `hollow` on
 * its axis where the push shrinks the circle (the ring the wall sweeps),
 * or `null` when `face` is no closed cylinder band, or a shrinking push
 * has no ring that carries the slide on (a rim not held by a flat face
 * square to the axis, a boss taken to its axis, a hole past it).
 * @internal
 */
export function closedBandPastReach(host: HalfEdgeMesh, face: Face, distance: number): { cylinder: HalfEdgeMesh; hollow?: HalfEdgeMesh; carve: boolean } | null {
    const band = distance !== 0 ? closedBand(host, face) : null;
    if (!band) return null;
    const { loop, rims, frame, axis } = band;
    // `front` is +1 where the wall faces away from its axis (a boss), −1 toward it (a hole).
    const radius = frame.radius + frame.front * distance;
    const near = APPROXIMATION_REL * frame.radius;
    const grows = radius > frame.radius + near;
    const fills = frame.front < 0 && Math.abs(radius) <= near;
    if (!grows && !fills && !(radius > near && radius < frame.radius - near)) return null;
    if (!grows && !rims.every((h) => rimHeldSquare(host, h.twin?.face, axis))) return null;
    let lo = Infinity;
    let hi = -Infinity;
    for (const h of loop) {
        const t = h.vertex.position.clone().sub(frame.base).dot(axis);
        lo = Math.min(lo, t);
        hi = Math.max(hi, t);
    }
    const length = hi - lo;
    if (!(length > APPROXIMATION_REL * frame.radius)) return null;
    const seam = loop[0].vertex.position.clone().sub(frame.base);
    seam.addScaledVector(axis, -seam.dot(axis));
    if (seam.lengthSq() === 0) return null;
    const at = frame.base.clone().addScaledVector(axis, lo);
    const cylinder = solidCylinder(at, Math.max(radius, frame.radius), axis, seam, length);
    const whole = grows || fills;
    const hollow = whole ? null : solidCylinder(at, radius, axis, seam, length);
    if (!cylinder || (!whole && !hollow)) return null;
    // A hole grows when pushed in (against its front), a boss when pulled out; a boss shrinks pushed in, a hole pulled out.
    return { cylinder, ...(hollow ? { hollow } : {}), carve: distance < 0 };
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
    if (!band || band.frame.front * distance > -band.frame.radius) return null;
    return band.rims.every((h) => rimHeldSquare(host, h.twin?.face, band.axis)) ? Math.sign(distance) * band.frame.radius : null;
}

/** `face` read as one closed cylinder band: its outline, the two whole circles of it that are its rims, its frame and unit axis; `null` when it is none. */
function closedBand(host: HalfEdgeMesh, face: Face) {
    if (face.innerLoops.length > 0) return null;
    const loop = host.getFaceHalfEdges(face, 'outer');
    // Its seam: one edge walked both ways in its own outline.
    if (!loop.some((h) => h.twin?.face === face)) return null;
    const rims = loop.filter((h) => h.twin?.face !== face);
    if (rims.length !== 2 || !rims.every((h) => h.curve.type === 'arc' && Math.abs(h.curve.sweepAngle) >= 2 * Math.PI - ANGULAR_RESOLUTION)) return null;
    const frame = faceFrame(host, face);
    if (frame?.kind !== 'cone' || frame.slope !== 0) return null;
    return { loop, rims, frame, axis: frame.axis.clone().normalize() };
}

/** The closed cylinder of `radius` on `axis` from `at`, `length` long, its seam toward `seam`; `null` when it cannot be built. */
function solidCylinder(at: Vector3, radius: number, axis: Vector3, seam: Vector3, length: number): HalfEdgeMesh | null {
    const cylinder = new HalfEdgeMesh();
    try {
        const { face: disc } = cylinder.makeCircleEdge(at.clone(), radius, axis.clone(), seam.clone());
        const back = disc.outerLoop!.twin!;
        cylinder.extrudeFace(disc, length);
        closeBottomFromNullFaceLoop(cylinder, back);
    } catch {
        return null;
    }
    return cylinder;
}

/** Whether `face`, beside a rim, is flat and square to `axis`: the ring the wall sweeps then ends in its plane, as the slide would. */
function rimHeldSquare(host: HalfEdgeMesh, face: Face | null | undefined, axis: Vector3): boolean {
    const n = face ? flatFaceNormal(host, face) : null;
    return !!n && n.lengthSq() > 0 && Math.abs(Math.abs(n.clone().normalize().dot(axis)) - 1) <= ANGULAR_RESOLUTION;
}

