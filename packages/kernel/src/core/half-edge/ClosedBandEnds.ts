/**
 * What a closed cylinder band sweeps as its circle grows or shrinks, where a
 * cone stands at its end (a countersink, the chamfer round a rod's end).
 * The face at each end holds its surface (decision 2026-12-23): the band's
 * rim runs along the cone, off its far rim onto the face beyond, or on along
 * the cone's own rulings where the circle draws away from it. So a
 * countersunk hole widened past its countersink takes the countersink with
 * it, and a rod thinned past its chamfer ends square.
 *
 * Seen across the axis the swept region lies between two profiles, the
 * band's circle and the pushed one, each going on along the ends where it
 * runs out; the solid between them is one solid of revolution less another.
 * @internal
 */
import { HalfEdgeMesh, type Face, type HalfEdge } from './HalfEdgeMesh';
import { Vector3 } from '../math/linear';
import { APPROXIMATION_REL } from '../math/tolerances/basis';
import { closeBottomFromNullFaceLoop } from './CuboidBuilder';
import { flatFaceNormal } from './FaceRegion';
import { faceFrame } from './PlaneResolveFrames';
import './CurvedSurfaceBuilders';

/** A point of a profile: its height along the axis, and its distance from it. */
interface At { readonly z: number; readonly r: number }

/**
 * A closed band's own numbers: its axis (unit), a point on it, its radius, its two rims, the way to its seam.
 * @internal
 */
export interface BandReading { readonly axis: Vector3; readonly base: Vector3; readonly radius: number; readonly rims: readonly HalfEdge[]; readonly seam: Vector3 }

/**
 * What the band sweeps: `whole` less each of `less`; or, where its two ends
 * meet before the push is done, the radius at which they do.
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
 * The way `rim` of the band runs as its circle goes from its radius to `to`:
 * from corner to corner, the last at `to`. `end` is +1 for the rim farther
 * along the axis. A face at the end that is no cone is run past only whole,
 * and only where the circle `grows` over it: what lies between is empty
 * already (a hole) or solid already (a boss).
 */
function runOf(mesh: HalfEdgeMesh, rim: HalfEdge, band: BandReading, to: number, end: 1 | -1, grows: boolean): At[] | null {
    const near = APPROXIMATION_REL * band.radius;
    const start = rim.vertex.position.clone().sub(band.base).dot(band.axis);
    const run: At[] = [{ z: start, r: band.radius }];
    for (let at = rim; run.length <= mesh.faces.size;) {
        const face = at.twin?.face, last = run[run.length - 1];
        if (!face) return null;
        const n = flatFaceNormal(mesh, face)?.normalize();
        if (n) return 1 - Math.abs(n.dot(band.axis)) <= APPROXIMATION_REL ? [...run, { z: last.z, r: to }] : null;
        const frame = faceFrame(mesh, face), across = acrossBand(mesh, face, at, band);
        const cone = frame?.kind === 'cone' && 1 - Math.abs(frame.axis.dot(band.axis)) <= APPROXIMATION_REL && Math.abs(frame.slope) > APPROXIMATION_REL ? frame : null;
        const lean = cone ? cone.slope * Math.sign(cone.axis.dot(band.axis)) : 0;
        if (across && (across.at.r - last.r) * (to - last.r) > 0) {
            // The circle runs over this face, out of the band's own length.
            if ((across.at.z - last.z) * end < -near) return null;
            const past = Math.abs(to - last.r) >= Math.abs(across.at.r - last.r) - near;
            if (!past) return cone ? [...run, { z: last.z + (to - last.r) / lean, r: to }] : null;
            if (!cone && !grows) return null;
            run.push(across.at);
            if (Math.abs(across.at.r - to) <= near) return run;
            at = across.rim;
            continue;
        }
        // Away from it: on along the cone's rulings, into the band's own length.
        return cone && run.length === 1 && (to - last.r) / lean * end < 0 ? [...run, { z: last.z + (to - last.r) / lean, r: to }] : null;
    }
    return null;
}

/** The height of a run where its circle has radius `r`. */
function heightAt(run: readonly At[], r: number): number {
    for (let i = 1; i < run.length; i++) {
        const [a, b] = [run[i - 1], run[i]];
        if ((r - a.r) * (r - b.r) <= 0 && a.r !== b.r) return a.z + (b.z - a.z) * (r - a.r) / (b.r - a.r);
    }
    return run[run.length - 1].z;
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
 * What the band sweeps as its circle goes to radius `to`, its ends holding
 * their surfaces; `undefined` when a flat face square to the axis stands at
 * both ends (`closedBandPastReach` builds that ring), `null` when a face at
 * an end does not go on.
 * @internal
 */
export function endedSweep(mesh: HalfEdgeMesh, band: BandReading, to: number): EndedSweep | null | undefined {
    if (band.rims.every((h) => h.twin?.face && flatFaceNormal(mesh, h.twin.face))) return undefined;
    const heights = band.rims.map((h) => h.vertex.position.clone().sub(band.base).dot(band.axis));
    const [low, high] = heights[0] < heights[1] ? [band.rims[0], band.rims[1]] : [band.rims[1], band.rims[0]];
    const grows = to > band.radius, near = APPROXIMATION_REL * band.radius;
    const lo = runOf(mesh, low, band, to, -1, grows), hi = runOf(mesh, high, band, to, 1, grows);
    if (!lo || !hi) return null;
    // The band's length at each corner of either run: where it comes to nothing the two ends have met.
    const radii = [...lo, ...hi].map((p) => p.r).sort((a, b) => (grows ? a - b : b - a));
    for (let i = 1; i < radii.length; i++) {
        const [before, after] = [radii[i - 1], radii[i]].map((r) => heightAt(hi, r) - heightAt(lo, r));
        if (after < -near) return { meetAt: radii[i - 1] + (radii[i] - radii[i - 1]) * before / (before - after) };
    }
    // Each circle over its own length of the axis, and along an end's run where the other has gone on past it.
    const spans = (k: 0 | -1): At[] => {
        const [a, b] = [lo.at(k)!, hi.at(k)!];
        const below = k === 0 ? [...lo].reverse() : [...lo], above = k === 0 ? [...hi] : [...hi].reverse();
        const profile = [...below.filter((p) => p.z < a.z - near), a, b, ...above.filter((p) => p.z > b.z + near)];
        // A flat end is a cap: of its two corners, the one the profile comes to it by.
        return profile.filter((p, i) => p === a || p === b || !(p.z < a.z && profile[i + 1].z - p.z <= near) && !(p.z > b.z && p.z - profile[i - 1].z <= near));
    };
    const [was, is] = [spans(0), spans(-1)];
    const [outer, inner] = grows ? [is, was] : [was, is];
    const whole = revolved(band, outer);
    if (!whole) return null;
    if (grows) return { whole, less: [] };
    if (to > near) {
        const less = revolved(band, inner);
        return less ? { whole, less: [less] } : null;
    }
    // Shrunk to the axis: what is left of the inner profile is the tip of each cone at an end.
    const tips: HalfEdgeMesh[] = [];
    for (const part of [inner.slice(0, inner.indexOf(lo.at(-1)!) + 1), inner.slice(inner.indexOf(hi.at(-1)!))]) {
        if (part.length < 2) continue;
        const tip = revolved(band, part);
        if (!tip) return null;
        tips.push(tip);
    }
    return { whole, less: tips };
}
