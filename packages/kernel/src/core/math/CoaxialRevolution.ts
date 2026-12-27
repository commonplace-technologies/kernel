/**
 * Two faces on surfaces of revolution about one axis meet in parallels:
 * circles square to the axis, in closed form (decision, 2026-11-15:
 * closed forms wherever they gain speed).
 *
 * In a meridian half-plane, at distance `ρ` from the axis and height `h`
 * along it, each surface is a profile: a right circular cylinder or cone
 * (a rail pair of two coaxial circles joined by meridian rulings) a line,
 * a sphere or ring torus (`SphereTorusForm.ts`) a circle. Where the two
 * profiles cross at `(ρ, h)` with `ρ > 0` the surfaces share the parallel
 * of radius `ρ` at height `h`; where they touch they are tangent along it.
 * A sphere is a revolution about any line through its center, so it takes
 * the other face's axis (two spheres: the line through both centers).
 *
 * {@link coaxialParallels} gives the planes of those parallels; the face
 * solve cuts one face with each plane and clips the circle to the other
 * (`FaceFaceIntersection.solveSections`). Anything else (axes apart, one
 * profile on the other, a parallel shrunk to a point on the axis) reads
 * `null` and keeps the march.
 * @internal
 */
import { Vector3 } from './linear';
import type { ArcCurve } from '../half-edge/EdgeCurve';
import type { FaceModel } from './CurveSurfaceIntersection';
import type { RailPairValue } from './RailPairEval';
import { railPoint } from './RailPairScale';
import { sphereTorusOf } from './SphereTorusForm';
import { hypot2 } from './hypot';
import * as libm from './fdlibm';

type P2 = [number, number];

/** A profile in the meridian half-plane `(ρ, h)`: a line through two points, or a circle. */
type Profile = { kind: 'line'; a: P2; b: P2 } | { kind: 'circle'; c: P2; r: number };

/** A surface of revolution: its axis (`point`, unit `axis`; `free` for a sphere) and its profile about that axis. */
interface Revolution {
    point: Vector3;
    axis: Vector3;
    free: boolean;
    /** The profile, read about a given axis through `point`. */
    profile(O: Vector3, a: Vector3): Profile;
}

/**
 * A plane of a shared parallel, and whether the surfaces only touch there.
 * `point` is on the axis, `normal` along it, and `radius` is the
 * parallel's distance from the axis.
 * @internal
 */
export interface ParallelPlane {
    point: Vector3;
    normal: Vector3;
    tangent: boolean;
    radius: number;
}

/**
 * Whether a section `P` lies on cuts off the shared parallel: for a
 * parallel plane, read by its distance from the axis (a sphere or torus
 * piece's other circle at that height is on one face only); for any other
 * plane, by `dist` (`P`'s distance from the other face).
 *
 * A single point of the other face is not enough for a parallel: the
 * other face may hold only an arc of it (a revolve turned 30° at a time),
 * and a point of the section outside that arc reads off the face though
 * the section crosses it (two coaxial revolves read the parallel on one
 * of three wall pieces only, and the others were never cut).
 * @internal
 */
export function offSection(pl: { point: Vector3; normal: Vector3; radius?: number }, P: Vector3, dist: (P: Vector3) => number, tol: number): boolean {
    if (pl.radius === undefined) return !(dist(P) <= tol);
    const w = P.clone().sub(pl.point);
    return !(Math.abs(w.addScaledVector(pl.normal, -w.dot(pl.normal)).length() - pl.radius) <= tol);
}

/**
 * `tracks` with the one at `index` read outside its face wherever `off`
 * holds: a section's points off the other face's surface. That face's
 * coordinates come from a projection onto its surface, clamped to its
 * domain, so a point of the section past the face's edge reads on that
 * edge, inside, and the section is never cut where it leaves the face
 * (a parallel of a torus piece across three 30° pieces of a revolved wall
 * came back whole on each, and their imprints overlapped).
 * @internal
 */
export function offSurfaceTracks<T extends { q: (s: number) => readonly [number, number] }>(tracks: readonly T[], index: number, off: (s: number) => boolean): T[] {
    return tracks.map((t, i) => (i === index ? { ...t, q: (s: number): readonly [number, number] => (off(s) ? [NaN, NaN] : t.q(s)) } : t));
}

/**
 * The domain coordinates of a point on the surface of a rail pair of two
 * coaxial arcs (a cylinder or cone piece), in closed form and not clamped
 * to the face: `u` by the point's angle about the axis along the rails'
 * sweep, `v` along the ruling there. `null` for any other face.
 *
 * A parallel crossing such a face leaves it across an end ruling, where
 * `u` passes 0 or 1. A projection clamps `u` there, so it cannot see the
 * crossing; this reads it to rounding.
 * @internal
 */
export function revolutionCoords(m: FaceModel, tol: number): ((P: Vector3) => [number, number]) | null {
    const s = m.railValue;
    if (!s || !m.rails || !railRevolution(s, tol)) return null;
    const A = s.railA as ArcCurve;
    if (!(Math.abs(A.sweepAngle) > 0)) return null;
    const bin = new Vector3().crossVectors(A.normal, A.refAxis);
    return (P) => {
        const w = P.clone().sub(A.center);
        // The angle from the rails' start, taken within half a turn of their middle.
        const d = libm.atan2(w.dot(bin), w.dot(A.refAxis)) - A.startAngle - A.sweepAngle / 2;
        const u = (d - 2 * Math.PI * Math.round(d / (2 * Math.PI))) / A.sweepAngle + 0.5;
        const a = railPoint(s.railA, u), ab = railPoint(s.railB, u).sub(a);
        const len2 = ab.lengthSq();
        return [u, len2 > 0 ? P.clone().sub(a).dot(ab) / len2 : 0];
    };
}

/** `(ρ, h)` of `p` about the axis through `O` along unit `a`. */
function meridian(O: Vector3, a: Vector3, p: Vector3): P2 {
    const w = p.clone().sub(O);
    const h = w.dot(a);
    return [w.addScaledVector(a, -h).length(), h];
}

/** A rail pair of two coaxial circles joined by meridian rulings (a cylinder or cone), or null. */
function railRevolution(s: RailPairValue, tol: number): Revolution | null {
    if (s.railA.type !== 'arc' || s.railB.type !== 'arc') return null;
    const A = s.railA as ArcCurve, B = s.railB as ArcCurve;
    const axis = A.normal.clone().normalize();
    const off = B.center.clone().sub(A.center);
    if (new Vector3().crossVectors(axis, B.normal.clone().normalize()).length() * Math.max(A.radius, B.radius, off.length()) > tol) return null;
    if (off.clone().addScaledVector(axis, -off.dot(axis)).length() > tol) return null;
    // Meridian rulings: each ruling lies in the plane of the axis and its foot.
    for (const u of [0, 0.25, 0.5, 0.75]) {
        const pa = railPoint(s.railA, u), pb = railPoint(s.railB, u);
        const side = new Vector3().crossVectors(axis, pa.clone().sub(A.center)).normalize();
        if (Math.abs(pb.sub(pa).dot(side)) > tol) return null;
    }
    return {
        point: A.center.clone(), axis, free: false,
        profile: (O, a) => ({ kind: 'line', a: meridian(O, a, railPoint(s.railA, 0)), b: meridian(O, a, railPoint(s.railB, 0)) }),
    };
}

/** The face as a surface of revolution, or null. */
function revolutionOf(m: FaceModel, tol: number): Revolution | null {
    if (m.railValue && m.rails) return railRevolution(m.railValue, tol);
    if (!m.grid || !m.surf) return null;
    const f = sphereTorusOf(m.surf, m.grid);
    if (!f) return null;
    return {
        point: f.center.clone(), axis: f.axis.clone(), free: f.kind === 'sphere',
        profile: (O, a) => {
            const [rho, h] = meridian(O, a, f.center);
            return { kind: 'circle', c: [rho + f.ring, h], r: f.radius };
        },
    };
}

/**
 * Where the line of `q` crosses the one through `a` along the unit `t`,
 * `len` long: two coaxial cones or cylinders. None when they run apart side
 * by side; null when they run within `tol` of each other for as long as
 * either is (one surface, or a crossing with no place of its own).
 */
function linesCross(a: P2, t: P2, len: number, q: Extract<Profile, { kind: 'line' }>, tol: number): Array<{ x: P2; tangent: boolean }> | null {
    const e: P2 = [q.b[0] - q.a[0], q.b[1] - q.a[1]], long = hypot2(e[0], e[1]);
    if (!(long > tol)) return null;
    const sin = (t[0] * e[1] - t[1] * e[0]) / long, w: P2 = [q.a[0] - a[0], q.a[1] - a[1]];
    if (Math.abs(sin) * Math.min(len, long) <= 2 * tol) {
        const apart = (p: P2) => Math.abs((p[0] - a[0]) * t[1] - (p[1] - a[1]) * t[0]);
        return Math.min(apart(q.a), apart(q.b)) > 2 * tol ? [] : null;
    }
    const k = (w[0] * e[1] - w[1] * e[0]) / (long * sin);
    return [{ x: [a[0] + k * t[0], a[1] + k * t[1]], tangent: false }];
}

/** Where two profiles cross (`tangent` where they touch), or null when they coincide. */
function crossings(p: Profile, q: Profile, tol: number): Array<{ x: P2; tangent: boolean }> | null {
    if (p.kind === 'circle' && q.kind === 'line') return crossings(q, p, tol);
    if (p.kind === 'line') {
        const d: P2 = [p.b[0] - p.a[0], p.b[1] - p.a[1]];
        const len = hypot2(d[0], d[1]);
        if (!(len > tol)) return null;
        const t: P2 = [d[0] / len, d[1] / len], n: P2 = [-t[1], t[0]];
        if (q.kind === 'line') return linesCross(p.a, t, len, q, tol);
        // Line and circle: the foot of the center, and half chords either side.
        const w: P2 = [q.c[0] - p.a[0], q.c[1] - p.a[1]];
        const along = w[0] * t[0] + w[1] * t[1], dist = w[0] * n[0] + w[1] * n[1];
        const foot: P2 = [p.a[0] + along * t[0], p.a[1] + along * t[1]];
        const gap = q.r - Math.abs(dist);
        if (gap < -tol) return [];
        if (gap <= tol) return [{ x: foot, tangent: true }];
        const half = Math.sqrt(q.r * q.r - dist * dist);
        return [-half, half].map((k) => ({ x: [foot[0] + k * t[0], foot[1] + k * t[1]] as P2, tangent: false }));
    }
    if (q.kind !== 'circle') return null;
    const dx = q.c[0] - p.c[0], dy = q.c[1] - p.c[1];
    const d = hypot2(dx, dy);
    if (d <= tol && Math.abs(p.r - q.r) <= tol) return null;
    if (d > p.r + q.r + tol || d < Math.abs(p.r - q.r) - tol || !(d > tol)) return [];
    const ux = dx / d, uy = dy / d;
    const along = (d * d + p.r * p.r - q.r * q.r) / (2 * d);
    const base: P2 = [p.c[0] + along * ux, p.c[1] + along * uy];
    if (Math.abs(d - (p.r + q.r)) <= tol || Math.abs(d - Math.abs(p.r - q.r)) <= tol) return [{ x: base, tangent: true }];
    const half = Math.sqrt(Math.max(0, p.r * p.r - along * along));
    return [-half, half].map((k) => ({ x: [base[0] - k * uy, base[1] + k * ux] as P2, tangent: false }));
}

/**
 * Whether faces `A` and `B` are pieces of one sphere or one ring torus
 * (`SphereTorusForm.ts`): one center, one radius, and for a torus one
 * axis and one ring, each within `tol`. Two such pieces lie on one
 * surface, so where they meet is an overlap (two patches of a sphere side
 * by side share an edge and nothing else). The march sees each seed there
 * as a touch, and on two pieces that only share an edge cannot tell it
 * from the surface's own neighborhood (the probes fall off the other
 * piece), so it never settles.
 * @internal
 */
export function oneSphereOrTorus(A: FaceModel, B: FaceModel, tol: number): boolean {
    if (!A.grid || !B.grid || !A.surf || !B.surf) return false;
    const fa = sphereTorusOf(A.surf, A.grid), fb = sphereTorusOf(B.surf, B.grid);
    if (!fa || !fb || fa.kind !== fb.kind) return false;
    if (!(fa.center.distanceTo(fb.center) <= tol) || !(Math.abs(fa.radius - fb.radius) <= tol)) return false;
    if (fa.kind === 'sphere') return true;
    const reach = fa.ring + fa.radius;
    return Math.abs(fa.ring - fb.ring) <= tol && new Vector3().crossVectors(fa.axis, fb.axis).length() * reach <= tol;
}

/**
 * The planes of the parallels where faces `A` and `B` meet when both are
 * on surfaces of revolution about one axis and at least one is a sphere or
 * torus piece (or, with `rails`, both are cones or cylinders, for what the ruled
 * trace leaves to the march: rails that start at different angles, two
 * halves of a turn that share a rim); `null` when they are not, or the solve is not closed form
 * (see the module doc). `tol` is the solve's distance tolerance.
 * @internal
 */
export function coaxialParallels(A: FaceModel, B: FaceModel, tol: number, rails = false): ParallelPlane[] | null {
    if (!rails && !A.grid && !B.grid) return null;
    const ra = revolutionOf(A, tol), rb = revolutionOf(B, tol);
    if (!ra || !rb) return null;
    let O: Vector3, a: Vector3;
    if (ra.free && rb.free) {
        a = rb.point.clone().sub(ra.point);
        if (!(a.length() > tol)) return null;
        O = ra.point.clone();
        a.normalize();
    } else {
        const fixed = ra.free ? rb : ra, other = ra.free ? ra : rb;
        O = fixed.point.clone();
        a = fixed.axis.clone();
        const w = other.point.clone().sub(O);
        if (w.clone().addScaledVector(a, -w.dot(a)).length() > tol) return null;
        const reach = Math.max(w.length(), 1);
        if (!other.free && new Vector3().crossVectors(a, other.axis).length() * reach > tol) return null;
    }
    const found = crossings(ra.profile(O, a), rb.profile(O, a), tol);
    if (!found) return null;
    // A crossing across the axis (`ρ < 0`) is the parallel of radius `|ρ|`:
    // a profile that crosses the axis (a sphere's circle centered on it, a
    // cone's line past its apex) is the surface's meridian on both sides,
    // and the other profile is read the same way there. Two spheres' circles
    // both centered on the axis cross once on each side: one parallel.
    const xs: Array<{ x: P2; tangent: boolean }> = [];
    for (const c of found) {
        const x: P2 = [Math.abs(c.x[0]), c.x[1]];
        if (!(x[0] > tol)) return null; // a parallel shrunk to a point on the axis
        if (xs.some((y) => Math.abs(y.x[0] - x[0]) <= tol && Math.abs(y.x[1] - x[1]) <= tol)) continue;
        xs.push({ x, tangent: c.tangent });
    }
    return xs.map(({ x, tangent }) => ({ point: O.clone().addScaledVector(a, x[1]), normal: a.clone(), tangent, radius: x[0] }));
}
