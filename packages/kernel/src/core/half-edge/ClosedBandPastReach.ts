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
 * old boss is solid already. A push that shrinks the circle (a hole
 * pulled out, a boss pushed in) would need a ring, and is left to the
 * slide's refusal.
 * @internal
 */
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { closeBottomFromNullFaceLoop } from './CuboidBuilder';
import { faceFrame } from './PlaneResolveFrames';
import { ANGULAR_RESOLUTION, APPROXIMATION_REL } from '../math/tolerances/basis';
import './CurvedSurfaceBuilders';

/**
 * How a closed band past its reach is pushed: the cylinder to cut out of
 * the solid (`carve`) or to join onto it (`fuse`), or `null` when `face`
 * is no closed cylinder band, or the push does not grow its circle.
 * @internal
 */
export function closedBandPastReach(host: HalfEdgeMesh, face: Face, distance: number): { cylinder: HalfEdgeMesh; carve: boolean } | null {
    if (!(distance !== 0) || face.innerLoops.length > 0) return null;
    const loop = host.getFaceHalfEdges(face, 'outer');
    // Its seam: one edge walked both ways in its own outline.
    if (!loop.some((h) => h.twin?.face === face)) return null;
    const rims = loop.filter((h) => h.twin?.face !== face);
    if (rims.length !== 2 || !rims.every((h) => h.curve.type === 'arc' && Math.abs(h.curve.sweepAngle) >= 2 * Math.PI - ANGULAR_RESOLUTION)) return null;
    const frame = faceFrame(host, face);
    if (frame?.kind !== 'cone' || frame.slope !== 0) return null;
    // `front` is +1 where the wall faces away from its axis (a boss), −1 toward it (a hole).
    const radius = frame.radius + frame.front * distance;
    if (!(radius > frame.radius * (1 + APPROXIMATION_REL))) return null;
    const axis = frame.axis.clone().normalize();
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
    const cylinder = new HalfEdgeMesh();
    try {
        const { face: disc } = cylinder.makeCircleEdge(frame.base.clone().addScaledVector(axis, lo), radius, axis.clone(), seam);
        const back = disc.outerLoop!.twin!;
        cylinder.extrudeFace(disc, length);
        closeBottomFromNullFaceLoop(cylinder, back);
    } catch {
        return null;
    }
    // A hole grows when pushed in (against its front); a boss when pulled out.
    return { cylinder, carve: distance < 0 };
}

