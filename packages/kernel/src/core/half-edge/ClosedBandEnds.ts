/**
 * What a closed band of a cylinder or a cone sweeps as it moves square to
 * itself, its ends holding their surfaces (decision 2026-12-23): a hole's
 * wall or a rod's with a cone at its end, a countersink, the chamfer round
 * a rod's end. Each rim runs along the face at its end, off that face's far
 * rim onto the face beyond, or back along the face's own surface where the
 * band draws away from it. So a countersunk hole widened past its countersink
 * takes the countersink with it, and a rod thinned past its chamfer ends
 * square.
 *
 * In the half plane beside the axis the band is a segment, the pushed one a
 * line parallel to it, and each end's run a chain of segments from the one
 * to the other. The polygon between them, turned round the axis, is what the
 * band sweeps: one solid of revolution less others.
 * @internal
 */
import { HalfEdgeMesh, type Face, type HalfEdge } from './HalfEdgeMesh';
import { Vector3 } from '../math/linear';
import { hypot2 } from '../math/hypot';
import { APPROXIMATION_REL } from '../math/tolerances/basis';
import { closeBottomFromNullFaceLoop } from './CuboidBuilder';
import { flatFaceNormal } from './FaceRegion';
import { faceFrame } from './PlaneResolveFrames';
import './CurvedSurfaceBuilders';

/** A point of the half plane beside the axis: its height along it, and its distance from it. */
interface At { readonly z: number; readonly r: number }

/**
 * A closed band's own numbers: its axis (unit), a point on it, a radius of
 * its own (its size), the change of radius along the axis (0 for a
 * cylinder), its two rims, the way to its seam.
 * @internal
 */
export interface BandReading { readonly axis: Vector3; readonly base: Vector3; readonly radius: number; readonly slope: number; readonly rims: readonly HalfEdge[]; readonly seam: Vector3 }

/**
 * What the band sweeps: `whole` less each of `less`; or, where its two ends
 * meet before the push is done, how far it has gone when they do.
 * @internal
 */
export type EndedSweep = { readonly whole: HalfEdgeMesh; readonly less: readonly HalfEdgeMesh[] } | { readonly meetAt: number };

/** The far rim of `face`, a closed band round `axis` that starts at the whole circle `rim`; `null` when it is none. */
function acrossBand(mesh: HalfEdgeMesh, face: Face, rim: HalfEdge, band: BandReading): { rim: HalfEdge; at: At } | null {
    const loop = mesh.getFaceHalfEdges(face, 'outer');
    const rims = loop.filter((h) => h.twin?.face !== face);
    const far = rims.find((h) => h !== rim.twin);
    if (face.innerLoops.length > 0 || rims.length !== 2 || !far || !rims.includes(rim.twin!) || far.curve.type !== 'arc') return null;
    const off = far.curve.center.clone().sub(band.base), z = off.dot(band.axis);
    const near = APPROXIMATION_REL * Math.max(band.radius, far.curve.radius);
    if (off.addScaledVector(band.axis, -z).length() > near || 1 - Math.abs(far.curve.normal.dot(band.axis)) > APPROXIMATION_REL) return null;
    return { rim: far, at: { z, r: far.curve.radius } };
}

/**
 * The way `rim` runs until the band has gone `by` its own way (`gone` reads
 * how far a point is on it): from corner to corner, the last on the pushed
 * band. A flat face square to the axis goes on in its plane. A face that is
 * neither flat nor a cone or cylinder about the axis is run past only whole,
 * and only where the band `grows` over it: what lies between is empty
 * already (a hole) or solid already (a boss). `null` where the end does not
 * go on.
 */
function runOf(mesh: HalfEdgeMesh, rim: HalfEdge, band: BandReading, gone: (p: At) => number, by: number, grows: boolean): At[] | null {
    const near = APPROXIMATION_REL * band.radius;
    const foot = rim.vertex.position.clone().sub(band.base), z = foot.dot(band.axis);
    const run: At[] = [{ z, r: band.radius + band.slope * z }];
    // On from the last corner along the line through it and `p`, to the pushed band.
    const onto = (p: At): At[] | null => {
        const last = run[run.length - 1], rate = gone(p) - gone(last), k = (by - gone(last)) / rate;
        if (Math.abs(rate) <= APPROXIMATION_REL * hypot2(p.z - last.z, p.r - last.r)) return null;
        return [...run, { z: last.z + k * (p.z - last.z), r: last.r + k * (p.r - last.r) }];
    };
    for (let at = rim; run.length <= mesh.faces.size;) {
        const face = at.twin?.face, last = run[run.length - 1];
        if (!face) return null;
        const n = flatFaceNormal(mesh, face)?.normalize();
        if (n) return 1 - Math.abs(n.dot(band.axis)) <= APPROXIMATION_REL ? onto({ z: last.z, r: last.r + band.radius }) : null;
        const frame = faceFrame(mesh, face), across = acrossBand(mesh, face, at, band);
        const straight = frame?.kind === 'cone' && 1 - Math.abs(frame.axis.dot(band.axis)) <= APPROXIMATION_REL;
        if (!across) return null;
        if (gone(across.at) <= gone(last)) return straight ? onto(across.at) : null; // away from the pushed band: back along its own line
        if (gone(across.at) < by - near) {
            if (!straight && !grows) return null;
            run.push(across.at);
            at = across.rim;
            continue;
        }
        return straight ? onto(across.at) : Math.abs(gone(across.at) - by) <= near ? [...run, across.at] : null;
    }
    return null;
}

/** `polygon` kept on this side of the axis. */
function besideAxis(polygon: readonly At[]): At[] {
    return polygon.flatMap((p, i) => {
        const q = polygon[(i + 1) % polygon.length];
        const cut = (p.r < 0) !== (q.r < 0) ? [{ z: p.z + (q.z - p.z) * p.r / (p.r - q.r), r: 0 }] : [];
        return p.r < 0 ? cut : [p, ...cut];
    });
}

/**
 * The outer and the inner side of `polygon` as profiles that rise along the
 * axis: the outer whole, the inner in parts, where it stands off the axis.
 * `null` when a height crosses the polygon more than once, or its outer side
 * has a step.
 */
function sidesOf(polygon: readonly At[], near: number): { outer: At[]; inner: At[][] } | null {
    const heights = polygon.map((p) => p.z).sort((a, b) => a - b).filter((z, i, all) => i === 0 || z - all[i - 1] > near);
    const outer: At[] = [], inner: At[][] = [];
    for (let i = 1; i < heights.length; i++) {
        const [low, high] = [heights[i - 1], heights[i]], mid = (low + high) / 2;
        const crossing = polygon.flatMap((p, k) => {
            const q = polygon[(k + 1) % polygon.length];
            if ((p.z < mid) === (q.z < mid)) return [];
            const at = (z: number): At => ({ z, r: Math.max(0, p.r + (q.r - p.r) * (z - p.z) / (q.z - p.z)) });
            return [{ r: at(mid).r, ends: [at(low), at(high)] }];
        }).sort((a, b) => b.r - a.r);
        if (crossing.length !== 2) return null;
        const [out, back] = crossing.map((c) => c.ends);
        if (outer.length > 0 && Math.abs(outer[outer.length - 1].r - out[0].r) > near) return null;
        outer.push(...(outer.length > 0 ? [out[1]] : out));
        if (back.every((p) => p.r <= near)) continue;
        const part = inner.at(-1), end = part?.at(-1);
        if (part && end && end.z === low && Math.abs(end.r - back[0].r) <= near) part.push(back[1]); else inner.push(back);
    }
    return outer.length > 0 ? { outer, inner } : null;
}

/** The solid of revolution about the band's axis under a profile that rises along it, tapering to a point where a radius is nought; `null` when it has no thickness or is not built. */
function revolved(band: BandReading, profile: readonly At[]): HalfEdgeMesh | null {
    const near = APPROXIMATION_REL * band.radius;
    let points = profile.filter((p, i) => i === 0 || Math.abs(p.z - profile[i - 1].z) > near || Math.abs(p.r - profile[i - 1].r) > near);
    // Built up from a circle: from the other end where the first is a point.
    let axis = band.axis;
    if (points[0].r <= near) {
        points = points.map((p) => ({ z: -p.z, r: p.r })).reverse();
        axis = axis.clone().negate();
    }
    points = points.filter((p, i) => i === 0 || p.z - points[i - 1].z > near);
    // A corner on the line through the two beside it would split one cone in two.
    points = points.filter((p, i, all) => {
        if (i === 0 || i === all.length - 1) return true;
        const [a, b] = [all[i - 1], all[i + 1]];
        return Math.abs(a.r + (b.r - a.r) * (p.z - a.z) / (b.z - a.z) - p.r) > near;
    });
    if (points.length < 2 || points[0].r <= near) return null;
    const mesh = new HalfEdgeMesh();
    try {
        const { face: disc } = mesh.makeCircleEdge(band.base.clone().addScaledVector(axis, points[0].z), points[0].r, axis.clone(), band.seam.clone());
        const back = disc.outerLoop!.twin!;
        let cap = disc;
        for (let i = 1; i < points.length; i++) {
            const out: { topFace?: Face } = {};
            mesh.extrudeFace(cap, points[i].z - points[i - 1].z, out, points[i].r <= near ? 0 : points[i].r / points[i - 1].r);
            if (i + 1 < points.length) cap = out.topFace ?? cap;
        }
        // A cone drawn to its point has closed its base already.
        if (!back.face) closeBottomFromNullFaceLoop(mesh, back);
    } catch {
        return null;
    }
    return mesh;
}

/**
 * What the band sweeps as it goes `by` square to itself, away from its axis
 * where that is positive, its ends holding their surfaces; `undefined` for a
 * cylinder with a flat face at both ends (`closedBandPastReach` builds that
 * ring), `null` when a face at an end does not go on.
 * @internal
 */
export function endedSweep(mesh: HalfEdgeMesh, band: BandReading, by: number): EndedSweep | null | undefined {
    if (band.slope === 0 && band.rims.every((h) => h.twin?.face && flatFaceNormal(mesh, h.twin.face))) return undefined;
    const heights = band.rims.map((h) => h.vertex.position.clone().sub(band.base).dot(band.axis));
    const [low, high] = heights[0] < heights[1] ? [band.rims[0], band.rims[1]] : [band.rims[1], band.rims[0]];
    const near = APPROXIMATION_REL * band.radius, lean = hypot2(1, band.slope), way = Math.sign(by) / lean;
    const gone = (p: At): number => way * (p.r - band.radius - band.slope * p.z);
    const [lo, hi] = [low, high].map((rim) => runOf(mesh, rim, band, gone, Math.abs(by), by > 0));
    if (!lo || !hi) return null;
    // How long the band is when it has gone `far`: where that comes to nothing the two ends have met.
    const along = (run: readonly At[], far: number): number => {
        const i = Math.max(1, run.findIndex((p) => gone(p) >= far - near)), [a, b] = [run[i - 1], run[i]];
        const k = (far - gone(a)) / (gone(b) - gone(a));
        return (a.z + k * (b.z - a.z) + band.slope * (a.r + k * (b.r - a.r))) / lean;
    };
    const corners = [...lo, ...hi].map((p) => Math.min(Math.abs(by), gone(p))).sort((a, b) => a - b);
    for (let i = 1; i < corners.length; i++) {
        const [before, after] = [corners[i - 1], corners[i]].map((far) => along(hi, far) - along(lo, far));
        if (after < -near) return { meetAt: corners[i - 1] + (corners[i] - corners[i - 1]) * before / (before - after) };
    }
    const sides = sidesOf(besideAxis([...lo].reverse().concat(hi)), near);
    const whole = sides && revolved(band, sides.outer);
    if (!whole) return null;
    // Grown, the band's own inside is empty already (a hole) or solid already (a boss).
    const less = by > 0 ? [] : sides.inner.map((part) => revolved(band, part));
    return less.every((part) => part !== null) ? { whole, less } : null;
}
