/**
 * Surface fitting as the STL package exports it: the fitter `readStl`
 * uses, for a host that has its own patches of a triangle mesh to fit
 * (a mesh-to-paper-pieces tool, a scan cleaner). Declared here under
 * the names the package gives them.
 */
import { radiansOperand, toDegrees, withEarlierValues } from '@commonplace-technologies/kernel/step-support';
import { fitSurface as fitSurfaceImpl, maxDeviation, type FitSample } from './io/stl/stlFit';
import { minimaxFit } from './io/stl/stlMinimax';
import { signedDistance, type FitSurface } from './io/stl/stlSurface';
import { cross, dist, len, perpendicular, scale, sub, unit, type V3 } from './io/stl/stlMath';
import type { SurfaceDef } from '@commonplace-technologies/kernel/step-support';
import type { Vec3Like } from '@commonplace-technologies/kernel/step-support';

/**
 * A surface `fitSurface` fits: a plane, cylinder, cone, sphere or torus,
 * in the kernel's own surface terms (`SurfaceDef`, as `KernelQuery`'s
 * `faceSurface` reads a face's surface). Planes, cylinders and cones are
 * paper surfaces (developable: they unfold flat without stretching);
 * spheres and tori are not.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type FittedSurface = Extract<SurfaceDef, { kind: 'plane' | 'cylinder' | 'cone' | 'sphere' | 'torus' }>;

/**
 * A patch of a triangle mesh to fit: its corners, and its triangles as
 * three indices into `points` each, counterclockwise seen from the side
 * the patch faces (as an STL file winds them). The triangles' normals
 * steer the first estimate of a curved surface and pick which way a
 * plane's normal points.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface SurfaceFitPatch {
    /** The patch's corners. */
    readonly points: readonly Vec3Like[];
    /** The patch's triangles, three indices into `points` each, counterclockwise seen from the front. */
    readonly triangles: readonly (readonly [number, number, number])[];
}

/**
 * How `fitSurface` fits: the kind of surface; the objective, `'least-squares'`
 * (the default: the sum of the corners' squared distances is least),
 * `'minimax'` (the largest distance of a corner is least, so that a fit
 * meant to hold every corner within a gap holds as many as it can) or
 * `'estimate'` (the closed-form first estimate, not refined: a small
 * fraction of the time of a least-squares fit, and a looser one, for a
 * host that ranks many candidate patches and fits only the ones it keeps);
 * and a surface of the same kind to refine from instead of estimating one,
 * such as the fit of a smaller part of the patch (with `'estimate'`, it is
 * returned as it is).
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface SurfaceFitOptions {
    /** The kind of surface to fit. */
    readonly kind: FittedSurface['kind'];
    /** What the fit makes least. Default `'least-squares'`. */
    readonly objective?: 'least-squares' | 'minimax' | 'estimate';
    /** A surface of the same kind to refine from. */
    readonly start?: FittedSurface;
}

/**
 * A fitted surface and how well it fits: the largest distance of a patch
 * corner from it and the root-mean-square distance, in the points' unit.
 * `fitted` is always true: the surface was fitted to sampled points, not
 * read from a model, and its parameters are only as good as the samples.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface SurfaceFit {
    /** The fitted surface. */
    readonly surface: FittedSurface;
    /** The objective it was fitted to. */
    readonly objective: 'least-squares' | 'minimax' | 'estimate';
    /** The largest distance of a patch corner from the surface. */
    readonly largestDistance: number;
    /** The root-mean-square distance of the patch corners from the surface. */
    readonly rmsDistance: number;
    /** Always `true`: the surface was fitted to samples, not read from a model. */
    readonly fitted: true;
}

/**
 * Fit one surface of `options.kind` to a patch of a triangle mesh. A
 * curved kind is first estimated in closed form from the triangles'
 * normals, then refined by Levenberg–Marquardt least squares on the
 * corners' true distances (Lukács, Marshall and Martin, 1998); a plane is
 * the principal component analysis of the corners. With
 * `objective: 'minimax'` that fit is refined further by the Pólya
 * algorithm (Lp fits for p = 4 up to 256, each by Gauss–Newton steps)
 * toward the least largest distance; the result is never farther off
 * than the least-squares fit. With `objective: 'estimate'` the first
 * estimate is returned as it is (a plane's is already its least-squares
 * fit). Returns null when the patch says nothing about that
 * kind: fewer than three corners, normals all one way for a cylinder, a
 * torus that would cross its own axis, a cone whose radius changes across
 * the corners by no more than their rms distance from it (the patch reads
 * a cylinder, and the cone's apex is wherever the fit left it). Throws a `RangeError` on a corner
 * that is not finite or an index outside `points`.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function fitSurface(patch: SurfaceFitPatch, options: SurfaceFitOptions): SurfaceFit | null {
    const points = patch.points.map((p, i): V3 => {
        if (!Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isFinite(p.z)) throw new RangeError(`fitSurface: point ${i} is not finite`);
        return [p.x, p.y, p.z];
    });
    const sample: FitSample = { points, centroids: [], normals: [], areas: [] };
    for (const t of patch.triangles) {
        for (const k of t) if (!(Number.isInteger(k) && k >= 0 && k < points.length)) throw new RangeError(`fitSurface: triangle index ${k} is outside the points`);
        const [a, b, c] = [points[t[0]], points[t[1]], points[t[2]]];
        const n = cross(sub(b, a), sub(c, a)), twice = len(n);
        if (!(twice > 0)) continue;
        sample.centroids.push(scale([a[0] + b[0] + c[0], a[1] + b[1] + c[1], a[2] + b[2] + c[2]], 1 / 3));
        sample.normals.push(scale(n, 1 / twice));
        sample.areas.push(twice / 2);
    }
    if (points.length < 3 || sample.areas.length === 0) return null;
    const lo: V3 = [...points[0]], hi: V3 = [...points[0]];
    for (const p of points) for (let i = 0; i < 3; i++) { lo[i] = Math.min(lo[i], p[i]); hi[i] = Math.max(hi[i], p[i]); }
    const size = dist(lo, hi);
    if (!(size > 0)) return null;
    const start = options.start ? fromSurfaceDef(options.start) : undefined;
    const objective = options.objective ?? 'least-squares';
    const least = fitSurfaceImpl(options.kind, sample, size, start, Infinity, objective !== 'estimate');
    if (!least) return null;
    const s = objective === 'minimax' ? minimaxFit(least, points) : least;
    let squares = 0;
    for (const p of points) squares += signedDistance(s, p) ** 2;
    const rms = Math.sqrt(squares / points.length);
    if (s.type === 'cone' && !readsTaper(s, points, rms)) return null;
    return { surface: toSurfaceDef(s), objective, largestDistance: maxDeviation(s, points), rmsDistance: rms, fitted: true };
}

/**
 * Whether the points read a cone's taper: its radius changes across them
 * by more than their rms distance from it. A cone that does not is a
 * cylinder to the patch's own accuracy, its apex wherever the fit's last
 * step left it (a least-squares run on a cylinder's patch walks the apex
 * off toward infinity, each step a hair closer).
 */
function readsTaper(s: Extract<FitSurface, { type: 'cone' }>, points: readonly V3[], rms: number): boolean {
    let lo = Infinity, hi = -Infinity;
    for (const p of points) {
        const h = (p[0] - s.apex[0]) * s.axis[0] + (p[1] - s.apex[1]) * s.axis[1] + (p[2] - s.apex[2]) * s.axis[2];
        lo = Math.min(lo, h); hi = Math.max(hi, h);
    }
    return (hi - lo) * Math.tan(s.semiAngle) > rms;
}

/**
 * The largest distance of any of `points` from `surface`, in their unit.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function largestSurfaceDistance(surface: FittedSurface, points: readonly Vec3Like[]): number {
    return maxDeviation(fromSurfaceDef(surface), points.map((p): V3 => [p.x, p.y, p.z]));
}

function toSurfaceDef(s: FitSurface): FittedSurface {
    switch (s.type) {
        case 'plane': {
            const uAxis = perpendicular(s.normal);
            return { kind: 'plane', origin: s.origin, normal: s.normal, uAxis, vAxis: cross(s.normal, uAxis) };
        }
        case 'cylinder': return { kind: 'cylinder', origin: s.origin, axis: s.axis, radius: s.radius };
        case 'cone': return withEarlierValues({ kind: 'cone' as const, apex: s.apex, axis: s.axis, halfAngleDegrees: toDegrees(s.semiAngle) }, { halfAngle: s.semiAngle });
        case 'sphere': return { kind: 'sphere', center: s.center, radius: s.radius };
        case 'torus': return { kind: 'torus', center: s.center, axis: s.axis, majorRadius: s.major, minorRadius: s.minor };
    }
}

function fromSurfaceDef(s: FittedSurface): FitSurface {
    const v = (p: readonly [number, number, number]): V3 => [p[0], p[1], p[2]];
    switch (s.kind) {
        case 'plane': return { type: 'plane', origin: v(s.origin), normal: unit(v(s.normal)) };
        case 'cylinder': return { type: 'cylinder', origin: v(s.origin), axis: unit(v(s.axis)), radius: s.radius };
        case 'cone': return { type: 'cone', apex: v(s.apex), axis: unit(v(s.axis)), semiAngle: radiansOperand(s, 'halfAngleDegrees', 'halfAngle')! };
        case 'sphere': return { type: 'sphere', center: v(s.center), radius: s.radius };
        case 'torus': return { type: 'torus', center: v(s.center), axis: unit(v(s.axis)), major: s.majorRadius, minor: s.minorRadius };
    }
}
