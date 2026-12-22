/**
 * Closed forms for a grid surface that is a piece of a sphere or a ring
 * torus (decision, 2026-11-15: a reference model's spheres and tori are
 * evaluated as OCCT evaluates them, in closed form).
 *
 * A STEP sphere or torus comes in as its exact rational form: a whole one
 * as ADR-028 R4's quarter-by-quarter bicubic patches, a part of one as a
 * `trimmed-patch` on the NURBS form the reader builds (`stepSurface.ts`).
 * Both are a circle turned about an axis, each direction a run of
 * symmetric rational quadratic arcs (degree-elevated in the bicubic
 * patch). {@link sphereTorusOf} reads that back off the surface: the
 * center, the axis, the ring and tube radii, and in each direction the
 * angle at every knot break. The reading is kept only when every sample
 * of the surface lies on the shape and the closed-form inversion
 * ({@link sphereTorusUV}) returns each sample's own point, both within the
 * incidence band; any other surface (an ellipse swept round an axis, a
 * Bézier patch near a sphere) reads `null` and keeps the general solvers.
 *
 * **Arc parameter.** On one symmetric rational quadratic arc of angle `δ`,
 * the point at parameter `s` lies at angle `ψ` from the arc's start with
 * `s / (1 − s) = sin(ψ/2) / sin((δ − ψ)/2)`, so `s` is a closed form of
 * the angle. Degree elevation keeps the parameterization.
 *
 * **Plane sections** ({@link sphereTorusPlaneCircles}): a plane meets a
 * sphere in a circle; a ring torus in two circles round its axis when the
 * plane is square to the axis, and in two meridian circles when the plane
 * holds the axis. Every other torus section is a spiric quartic and is
 * left to the march.
 * @internal
 */
import { Vector3 } from './linear';
import type { SurfaceEval } from './CurveSurfaceSolve';
import type { GridSurfaceValue } from './GridSurface';
import { TOLERANCES } from './KernelTolerances';
import { UNIT_ZERO } from './tolerances/basis';
import { hypot2 } from './hypot';
import * as libm from './fdlibm';

const TWO_PI = 2 * Math.PI;
/** Samples per side of the domain for the shape and round-trip checks. */
const CHECK = 6;

/** One direction's angle map: knot breaks and the angle at each, increasing (`sense` −1: the angle decreases). */
interface AngleMap {
    breaks: number[];
    angles: number[];
    sense: 1 | -1;
}

/**
 * A grid surface read as a piece of a sphere (`ring = 0`) or a ring torus.
 * @internal
 */
export interface SphereTorusForm {
    kind: 'sphere' | 'torus';
    center: Vector3;
    /** Unit. */
    axis: Vector3;
    /** Unit, square to `axis`: angle 0 round the axis. */
    ref: Vector3;
    /** Distance of the tube's center circle from the axis (0 for a sphere). */
    ring: number;
    /** The tube's (sphere's) radius. */
    radius: number;
    /** Which surface direction turns round the axis (`'u'`) and which along the meridian. */
    turn: 'u' | 'v';
    /** Angle maps for the turn and the meridian. */
    theta: AngleMap;
    phi: AngleMap;
    /** Incidence band the reading was checked to. */
    tol: number;
}

const FORMS = new WeakMap<SurfaceEval, { form: SphereTorusForm | null }>();

/**
 * The sphere or torus `surf` is a piece of, or `null`. `g` is the grid
 * value `surf` evaluates (for its knot breaks). Memoized per evaluator.
 * @internal
 */
export function sphereTorusOf(surf: SurfaceEval, g: GridSurfaceValue): SphereTorusForm | null {
    const hit = FORMS.get(surf);
    if (hit) return hit.form;
    const form = g.kind === 'tangent-developable' ? null : readForm(surf, g);
    FORMS.set(surf, { form });
    return form;
}

function breaksOf(g: Exclude<GridSurfaceValue, { kind: 'tangent-developable' }>, dir: 'u' | 'v'): number[] {
    if (g.kind === 'rational-bezier-bicubic-patch') return [0, 1];
    const n = g.surface;
    const knots = dir === 'u' ? n.knotsU : n.knotsV;
    const count = dir === 'u' ? n.uCount : n.vCount;
    const degree = dir === 'u' ? n.degreeU : n.degreeV;
    const out: number[] = [];
    for (let i = degree; i <= count; i++) if (out.length === 0 || knots[i] > out[out.length - 1]) out.push(knots[i]);
    return out;
}

/** The circle through three points, or `null` when they are (nearly) in line. */
function circleThrough(a: Vector3, b: Vector3, c: Vector3): { center: Vector3; radius: number; normal: Vector3 } | null {
    const ab = b.clone().sub(a), ac = c.clone().sub(a);
    const n = ab.clone().cross(ac);
    const nn = n.lengthSq();
    if (!(nn > UNIT_ZERO * ab.lengthSq() * ac.lengthSq())) return null;
    const t1 = n.clone().cross(ab).multiplyScalar(ac.lengthSq());
    const t2 = ac.clone().cross(n).multiplyScalar(ab.lengthSq());
    const center = a.clone().add(t1.add(t2).divideScalar(2 * nn));
    return { center, radius: center.distanceTo(a), normal: n.normalize() };
}

function readForm(surf: SurfaceEval, g: Exclude<GridSurfaceValue, { kind: 'tangent-developable' }>): SphereTorusForm | null {
    const { u0, u1, v0, v1 } = surf;
    const um = (u0 + u1) / 2, vm = (v0 + v1) / 2;
    const tol = TOLERANCES.railSurfaceIncidenceRel * surf.scale;
    // An iso-u curve (along v) and an iso-v curve (along u), each a circle on a sphere or torus.
    const alongV = circleThrough(surf.point(um, v0), surf.point(um, vm), surf.point(um, v1));
    const alongU = circleThrough(surf.point(u0, vm), surf.point(um, vm), surf.point(u1, vm));
    if (!alongV || !alongU) return null;
    for (const turn of ['u', 'v'] as const) {
        const parallel = turn === 'u' ? alongU : alongV;
        const meridian = turn === 'u' ? alongV : alongU;
        const axis = parallel.normal.clone();
        const foot = parallel.center.clone().addScaledVector(axis, meridian.center.clone().sub(parallel.center).dot(axis));
        const off = foot.distanceTo(meridian.center);
        const sphere = off <= tol;
        const center = sphere ? meridian.center.clone() : foot;
        const ring = sphere ? 0 : off;
        const radius = meridian.radius;
        if (!sphere && !(ring > radius + tol)) continue;
        // The reference direction: from the axis toward the surface's first corner (any square direction on a pole).
        const p0 = surf.point(turn === 'u' ? u0 : um, turn === 'u' ? vm : v0);
        const ref = p0.clone().sub(center);
        ref.addScaledVector(axis, -ref.dot(axis));
        if (!(ref.length() > tol)) continue;
        ref.normalize();
        const shape = { kind: sphere ? 'sphere' as const : 'torus' as const, center, axis, ref, ring, radius };
        let onShape = true;
        for (let i = 0; i <= CHECK && onShape; i++) {
            for (let j = 0; j <= CHECK && onShape; j++) {
                const p = surf.point(u0 + ((u1 - u0) * i) / CHECK, v0 + ((v1 - v0) * j) / CHECK);
                onShape = Math.abs(shapeDistance(shape, p)) <= tol;
            }
        }
        if (!onShape) continue;
        const theta = angleMap(surf, g, turn, shape, 'theta');
        const phi = angleMap(surf, g, turn === 'u' ? 'v' : 'u', shape, 'phi');
        if (!theta || !phi) continue;
        const form: SphereTorusForm = { ...shape, turn, theta, phi, tol };
        if (roundTrips(surf, form)) return form;
    }
    return null;
}

type Shape = Pick<SphereTorusForm, 'kind' | 'center' | 'axis' | 'ref' | 'ring' | 'radius'>;

/** `(θ, φ, ρ, z)` of `p`: its angle round the axis, its meridian angle, its distance from the axis and height. */
function anglesOf(s: Shape, p: Vector3): { theta: number; phi: number; rho: number; z: number } {
    const d = p.clone().sub(s.center);
    const z = d.dot(s.axis);
    const x = d.dot(s.ref);
    const y = d.dot(new Vector3().crossVectors(s.axis, s.ref));
    const rho = hypot2(x, y);
    return { theta: libm.atan2(y, x), phi: libm.atan2(z, rho - s.ring), rho, z };
}

/**
 * Signed distance of `p` from the sphere or torus (positive outside).
 * @internal
 */
export function shapeDistance(s: Pick<SphereTorusForm, 'center' | 'axis' | 'ring' | 'radius'>, p: Vector3): number {
    const d = p.clone().sub(s.center);
    if (s.ring === 0) return d.length() - s.radius;
    const z = d.dot(s.axis);
    const rho = Math.sqrt(Math.max(0, d.lengthSq() - z * z));
    return hypot2(rho - s.ring, z) - s.radius;
}

/** The angle of `which` at `p`, unwrapped nearest `near`. */
function angleNear(s: Shape, p: Vector3, which: 'theta' | 'phi', near: number): number {
    const a = anglesOf(s, p)[which];
    return a + TWO_PI * Math.round((near - a) / TWO_PI);
}

/**
 * The angle at each knot break of direction `dir` (read at the other
 * direction's middle), each span checked to be one symmetric arc.
 */
function angleMap(
    surf: SurfaceEval, g: Exclude<GridSurfaceValue, { kind: 'tangent-developable' }>, dir: 'u' | 'v', s: Shape,
    which: 'theta' | 'phi',
): AngleMap | null {
    const breaks = breaksOf(g, dir);
    const other = dir === 'u' ? (surf.v0 + surf.v1) / 2 : (surf.u0 + surf.u1) / 2;
    const at = (t: number) => (dir === 'u' ? surf.point(t, other) : surf.point(other, t));
    const angles: number[] = [];
    for (const b of breaks) {
        const prev = angles.length ? angles[angles.length - 1] : anglesOf(s, at(b))[which];
        if (angles.length) {
            // Unwrap through the span's middle (a span is under half a turn).
            const mid = angleNear(s, at((b + breaks[angles.length - 1]) / 2), which, prev);
            angles.push(angleNear(s, at(b), which, mid));
        } else angles.push(prev);
    }
    const total = angles[angles.length - 1] - angles[0];
    if (!(Math.abs(total) > 0) || Math.abs(total) > TWO_PI * (1 + UNIT_ZERO)) return null;
    const sense: 1 | -1 = total > 0 ? 1 : -1;
    for (let k = 1; k < angles.length; k++) {
        const span = (angles[k] - angles[k - 1]) * sense;
        if (!(span > 0) || !(span < Math.PI)) return null;
    }
    return { breaks, angles, sense };
}

/** Parameter of angle `a` on the map; outside the run, beyond the nearer end at the end span's rate. */
function paramOf(m: AngleMap, a: number, period: boolean): number {
    const { breaks, angles, sense } = m;
    const n = angles.length - 1;
    const lo = angles[0];
    let x = (a - lo) * sense;
    const run = (angles[n] - lo) * sense;
    if (period) x = ((x % TWO_PI) + TWO_PI) % TWO_PI;
    if (x > run) {
        // Past the end: whichever end is nearer round the turn (a meridian of a sphere never wraps).
        const past = x - run, before = period ? TWO_PI - x : Infinity;
        if (before < past) x = -before;
    }
    if (x <= 0) return breaks[0] + (x / ((angles[1] - lo) * sense)) * (breaks[1] - breaks[0]);
    if (x >= run) return breaks[n] + ((x - run) / ((angles[n] - angles[n - 1]) * sense)) * (breaks[n] - breaks[n - 1]);
    let k = 0;
    while (k < n - 1 && (angles[k + 1] - lo) * sense < x) k++;
    const delta = (angles[k + 1] - angles[k]) * sense;
    const psi = x - (angles[k] - lo) * sense;
    const a1 = libm.sin(psi / 2), a2 = libm.sin((delta - psi) / 2);
    const t = a1 + a2 > 0 ? a1 / (a1 + a2) : 0;
    return breaks[k] + t * (breaks[k + 1] - breaks[k]);
}

/**
 * The surface parameters of the point of the shape nearest `p`, in closed
 * form. Outside the surface's own piece of the shape, the `(u, v)` is
 * outside its domain (extended past the nearer end).
 * @internal
 */
export function sphereTorusUV(f: SphereTorusForm, p: Vector3): [number, number] {
    const { theta, phi, rho } = anglesOf(f, p);
    // At a sphere's pole every angle round the axis is the same point: the middle of the face's.
    const b = f.theta.breaks;
    const tu = f.ring === 0 && rho <= f.tol ? (b[0] + b[b.length - 1]) / 2 : paramOf(f.theta, theta, true);
    // A sphere's meridian runs pole to pole and does not wrap; a torus's turns round.
    const pv = paramOf(f.phi, phi, f.kind === 'torus');
    return f.turn === 'u' ? [tu, pv] : [pv, tu];
}

/** Every sample's inversion returns its own point. */
function roundTrips(surf: SurfaceEval, f: SphereTorusForm): boolean {
    for (let i = 0; i <= CHECK; i++) {
        for (let j = 0; j <= CHECK; j++) {
            const p = surf.point(surf.u0 + ((surf.u1 - surf.u0) * i) / CHECK, surf.v0 + ((surf.v1 - surf.v0) * j) / CHECK);
            const [u, v] = sphereTorusUV(f, p);
            if (!(u >= surf.u0 - PARAM_SLACK && u <= surf.u1 + PARAM_SLACK && v >= surf.v0 - PARAM_SLACK && v <= surf.v1 + PARAM_SLACK)) return false;
            if (!(surf.point(clamp(u, surf.u0, surf.u1), clamp(v, surf.v0, surf.v1)).distanceTo(p) <= f.tol)) return false;
        }
    }
    return true;
}

const PARAM_SLACK = TOLERANCES.railSurfaceParam;

function clamp(x: number, a: number, b: number): number {
    return Math.min(b, Math.max(a, x));
}

/**
 * A circle where a plane meets the shape: `P(t) = center + cos t·U + sin t·V`
 * (`|U| = |V| = radius`, `U ⟂ V`), `tangent` where the plane touches the
 * shape all along it.
 * @internal
 */
export interface ShapeCircle {
    center: Vector3;
    U: Vector3;
    V: Vector3;
    radius: number;
    tangent: boolean;
}

/**
 * The plane `n·x = d` (`n` unit) against the shape, in closed form:
 * `circles` (possibly none) and isolated touching `points`; or `null`
 * when the section is no circle (a torus cut aslant), for the march.
 * `tol` is the incidence band.
 * @internal
 */
export function sphereTorusPlaneCircles(
    f: Pick<SphereTorusForm, 'center' | 'axis' | 'ring' | 'radius'>, n: Vector3, d: number, tol: number,
): { circles: ShapeCircle[]; points: Vector3[] } | null {
    const h = n.dot(f.center) - d;
    const e1 = anyPerpendicular(n);
    const e2 = new Vector3().crossVectors(n, e1);
    const circle = (c: Vector3, r: number, a: Vector3, b: Vector3, tangent: boolean): ShapeCircle => ({
        center: c, U: a.clone().multiplyScalar(r), V: b.clone().multiplyScalar(r), radius: r, tangent,
    });
    if (f.ring === 0) {
        const R = f.radius;
        if (Math.abs(h) > R + tol) return { circles: [], points: [] };
        const foot = f.center.clone().addScaledVector(n, -h);
        if (R - Math.abs(h) <= tol) return { circles: [], points: [foot] };
        return { circles: [circle(foot, Math.sqrt(R * R - h * h), e1, e2, false)], points: [] };
    }
    const c = n.dot(f.axis);
    // The sine as the cross product's length, not √(1 − c²): one ulp of a
    // cosine near 1 is a sine of 1.5e-8, past `tol` on a torus of size 5,
    // so a plane square to the axis read as aslant in one frame and not in
    // another (OCCT ZL2–ZL5 turned and moved off the origin).
    const s = new Vector3().crossVectors(n, f.axis).length();
    const reach = f.ring + f.radius;
    if (s * reach <= tol) {
        // Square to the axis: circles round it at height z.
        const z = -h / c;
        if (Math.abs(z) > f.radius + tol) return { circles: [], points: [] };
        const foot = f.center.clone().addScaledVector(f.axis, z);
        const a = anyPerpendicular(f.axis), b = new Vector3().crossVectors(f.axis, a);
        if (f.radius - Math.abs(z) <= tol) return { circles: [circle(foot, f.ring, a, b, true)], points: [] };
        const w = Math.sqrt(f.radius * f.radius - z * z);
        return { circles: [circle(foot, f.ring + w, a, b, false), circle(foot.clone(), f.ring - w, a.clone(), b.clone(), false)], points: [] };
    }
    if (Math.abs(c) * reach <= tol && Math.abs(h) <= tol) {
        // Through the axis: the two meridian circles.
        const w = new Vector3().crossVectors(f.axis, n).normalize();
        const out: ShapeCircle[] = [];
        for (const sgn of [1, -1]) {
            const mc = f.center.clone().addScaledVector(w, sgn * f.ring);
            out.push(circle(mc, f.radius, w.clone(), f.axis.clone(), false));
        }
        return { circles: out, points: [] };
    }
    return null;
}

/** A unit vector square to unit `n`. */
function anyPerpendicular(n: Vector3): Vector3 {
    const a = Math.abs(n.x) < Math.abs(n.y)
        ? (Math.abs(n.x) < Math.abs(n.z) ? new Vector3(1, 0, 0) : new Vector3(0, 0, 1))
        : (Math.abs(n.y) < Math.abs(n.z) ? new Vector3(0, 1, 0) : new Vector3(0, 0, 1));
    return a.addScaledVector(n, -a.dot(n)).normalize();
}
