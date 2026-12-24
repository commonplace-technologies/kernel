/**
 * Fitting one surface to a region of an STL mesh.
 *
 * Each kind is first estimated in closed form from the triangles' normals,
 * then refined by Levenberg–Marquardt least squares on the true (not
 * algebraic) distances of the region's vertices, the geometric fit of
 * Lukács, Marshall and Martin (1998):
 *
 * - **Plane.** Principal component analysis of the vertices: the normal
 *   is the eigenvector of their covariance with the least eigenvalue.
 * - **Sphere.** Every normal line passes through the center: the point
 *   nearest them all, in least squares.
 * - **Cylinder.** Every normal is square to the axis: the axis is the
 *   eigenvector of `Σ n nᵀ` with the least eigenvalue. The vertices seen
 *   down the axis lie on a circle (Kåsa's circle fit).
 * - **Cone.** Every normal makes the same angle with the axis: the axis
 *   is the eigenvector of the normals' covariance with the least
 *   eigenvalue. Every tangent plane passes through the apex: the point
 *   nearest them all.
 * - **Torus.** Every normal line meets the axis. In Plücker coordinates
 *   that is one linear condition per line, so the axis is the least
 *   eigenvector of a 6 × 6 matrix; the vertices in the meridian plane lie
 *   on the tube's circle.
 *
 * The caller accepts a fit only when every vertex of the region lies
 * within its tolerance of the surface (`maxDeviation`).
 * @internal
 */
import { add, cross, dot, eigenVector3, fitCircle2, len, nearestToLines, perpendicular, reject, scale, solveDense, sub, symmetricEigen, unit, type V3 } from './stlMath';
import { signedDistance, type FitSurface, type FitSurfaceType } from './stlSurface';
import { UNIT_ZERO } from '@commonplace-technologies/kernel/step-support';
import { hypot2 } from '@commonplace-technologies/kernel/step-support';
import { STL_FIT_ITERATIONS, STL_FIT_PROGRESS, STL_FIT_SAMPLE_POINTS } from '@commonplace-technologies/kernel/step-support';
import { libm } from '@commonplace-technologies/kernel/step-support';

/**

 * What a fit reads: the region's vertices, and its triangles' centroids, unit normals and areas.

 * @internal

 */
export interface FitSample {
    points: V3[];
    centroids: V3[];
    normals: V3[];
    areas: number[];
}

/**

 * The largest distance of a point of `points` from `s`.

 * @internal

 */
export function maxDeviation(s: FitSurface, points: readonly V3[]): number {
    let m = 0;
    for (const p of points) m = Math.max(m, Math.abs(signedDistance(s, p)));
    return m;
}

/**
 * Fit a surface of kind `type` to the sample, refined from `start` when
 * given (a fit of a smaller part of the region), or null when the sample
 * says nothing about that kind (too few points, normals all one way for a
 * cylinder, a torus that crosses its own axis). With `refined` false, the
 * closest of the closed-form estimates as it is, without the
 * Levenberg–Marquardt refinement.
 * @internal
 */
export function fitSurface(type: FitSurfaceType, sample: FitSample, size: number, start?: FitSurface, reach = Infinity, refined = true): FitSurface | null {
    if (sample.points.length < 3) return null;
    if (type === 'plane') return fitPlane(sample);
    const points = subsample(sample.points);
    const starts = start && start.type === type ? [start] : type === 'torus' ? torusEstimates(sample) : [estimate(type, sample)];
    let best: FitSurface | null = null, bestDev = Infinity;
    for (const first of starts) {
        // An estimate far off every point is the wrong kind: refining it would not make it fit.
        if (!first || maxDeviation(first, points) > reach) continue;
        const s = refined ? refine(first, points, size) : first;
        const d = s ? maxDeviation(s, points) : Infinity;
        if (s && d < bestDev) { best = s; bestDev = d; }
    }
    return best;
}

/**
 * A torus's normals also all pass through its core circle, `minor` in from
 * the surface: offset by the right `minor`, the points lie on one circle.
 * The offset is searched over a geometric ladder of trial radii (both
 * ways, for a torus whose triangles face in), each scored by how far the
 * offset points stand off the plane and circle fitted to them, and the
 * Plücker-coordinate estimate is tried too.
 */
/** Golden-section steps after the ladder: the bracket, a factor 10^0.4 wide, shrinks to 0.618^20 of it, past a ten-thousandth. */
const TORUS_SECTION_STEPS = 20;

function torusEstimates(s: FitSample): (FitSurface | null)[] {
    const out: (FitSurface | null)[] = [estimate('torus', s)];
    let lo: V3 = [Infinity, Infinity, Infinity], hi: V3 = [-Infinity, -Infinity, -Infinity];
    for (const p of s.points) { lo = [Math.min(lo[0], p[0]), Math.min(lo[1], p[1]), Math.min(lo[2], p[2])]; hi = [Math.max(hi[0], p[0]), Math.max(hi[1], p[1]), Math.max(hi[2], p[2])]; }
    const span = len(sub(hi, lo));
    if (!(span > 0)) return out;
    // The search reads at most as many triangles as a refinement reads points.
    const every = Math.max(1, Math.ceil(s.centroids.length / STL_FIT_SAMPLE_POINTS));
    const cs = s.centroids.filter((_, i) => i % every === 0), ns = s.normals.filter((_, i) => i % every === 0);
    const coreFit = (r: number): { surf: FitSurface | null; err: number } => {
        const q = cs.map((c, i) => sub(c, scale(ns[i], r)));
        const c0 = centroidOf(q);
        const cov = new Float64Array(9);
        for (const p of q) { const d = sub(p, c0); for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) cov[a * 3 + b] += d[a] * d[b]; }
        const axis = eigenVector3(cov, 'min').vector;
        const e1 = perpendicular(axis), e2 = cross(axis, e1);
        const circle = fitCircle2(q.map((p) => dot(sub(p, c0), e1)), q.map((p) => dot(sub(p, c0), e2)));
        if (!circle) return { surf: null, err: Infinity };
        const center = add(c0, add(scale(e1, circle.cx), scale(e2, circle.cy)));
        let err = 0;
        for (const p of q) { const d = sub(p, center), h = dot(d, axis); err += h * h + (len(reject(d, axis)) - circle.r) ** 2; }
        const minor = Math.abs(r);
        if (!(circle.r > minor)) return { surf: null, err };
        return { surf: { type: 'torus', center, axis, major: circle.r, minor }, err };
    };
    for (const sign of [1, -1]) {
        let best = { r: 0, err: Infinity };
        for (let k = 0; k <= 20; k++) {
            const r = sign * span * 0.01 * 10 ** (k / 5);
            const e = coreFit(r).err;
            if (e < best.err) best = { r, err: e };
        }
        if (!Number.isFinite(best.err)) continue;
        // Golden-section search between the ladder's neighbors of the best.
        let a = best.r / 10 ** 0.2, b = best.r * 10 ** 0.2;
        // Each step keeps one of its two trial radii as the next step's other, so it fits one offset, not two.
        const g = (Math.sqrt(5) - 1) / 2;
        let x1 = b - g * (b - a), x2 = a + g * (b - a);
        let f1 = coreFit(x1).err, f2 = coreFit(x2).err;
        for (let it = 0; it < TORUS_SECTION_STEPS; it++) {
            if (f1 < f2) {
                b = x2; x2 = x1; f2 = f1;
                x1 = b - g * (b - a); f1 = coreFit(x1).err;
            } else {
                a = x1; x1 = x2; f1 = f2;
                x2 = a + g * (b - a); f2 = coreFit(x2).err;
            }
        }
        out.push(coreFit((a + b) / 2).surf);
    }
    return out;
}

function centroidOf(points: readonly V3[]): V3 {
    let c: V3 = [0, 0, 0];
    for (const p of points) c = add(c, p);
    return scale(c, 1 / points.length);
}

function meanNormal(sample: FitSample): V3 {
    let n: V3 = [0, 0, 0];
    sample.normals.forEach((m, i) => { n = add(n, scale(m, sample.areas[i])); });
    return unit(n);
}

function fitPlane(sample: FitSample): FitSurface | null {
    const c = centroidOf(sample.points);
    const m = new Float64Array(9);
    for (const p of sample.points) {
        const d = sub(p, c);
        for (let r = 0; r < 3; r++) for (let k = 0; k < 3; k++) m[r * 3 + k] += d[r] * d[k];
    }
    let n = eigenVector3(m, 'min').vector;
    if (len(n) === 0) return null;
    if (dot(n, meanNormal(sample)) < 0) n = scale(n, -1);
    return { type: 'plane', origin: c, normal: n };
}

function estimate(type: Exclude<FitSurfaceType, 'plane'>, s: FitSample): FitSurface | null {
    switch (type) {
        case 'sphere': {
            const c = nearestToLines(s.centroids, s.normals, s.areas);
            if (!c) return null;
            let r = 0;
            for (const p of s.points) r += len(sub(p, c));
            return { type: 'sphere', center: c, radius: r / s.points.length };
        }
        case 'cylinder': {
            const m = new Float64Array(9);
            s.normals.forEach((n, i) => { for (let r = 0; r < 3; r++) for (let k = 0; k < 3; k++) m[r * 3 + k] += s.areas[i] * n[r] * n[k]; });
            const axis = eigenVector3(m, 'min').vector;
            const e1 = perpendicular(axis), e2 = cross(axis, e1);
            const circle = fitCircle2(s.points.map((p) => dot(p, e1)), s.points.map((p) => dot(p, e2)));
            if (!circle) return null;
            const origin = add(scale(e1, circle.cx), add(scale(e2, circle.cy), scale(axis, dot(centroidOf(s.points), axis))));
            return { type: 'cylinder', origin, axis, radius: circle.r };
        }
        case 'cone': {
            const mean = meanNormal(s);
            const m = new Float64Array(9), A = new Float64Array(9), b = new Float64Array(3);
            s.normals.forEach((n, i) => {
                const d = sub(n, mean), w = s.areas[i], c = dot(n, s.centroids[i]);
                for (let r = 0; r < 3; r++) {
                    for (let k = 0; k < 3; k++) { m[r * 3 + k] += w * d[r] * d[k]; A[r * 3 + k] += w * n[r] * n[k]; }
                    b[r] += w * n[r] * c;
                }
            });
            let axis = eigenVector3(m, 'min').vector;
            const apexSol = symmetricSolve(A, b);
            if (!apexSol) return null;
            const apex = apexSol;
            const along = s.points.reduce((t, p) => t + dot(sub(p, apex), axis), 0);
            if (along < 0) axis = scale(axis, -1);
            let angle = 0;
            for (const p of s.points) {
                const q = sub(p, apex);
                angle += libm.atan2(len(reject(q, axis)), dot(q, axis));
            }
            const semiAngle = angle / s.points.length;
            if (!(semiAngle > 0 && semiAngle < Math.PI / 2)) return null;
            return { type: 'cone', apex, axis, semiAngle };
        }
        case 'torus': {
            const M = new Float64Array(36);
            s.normals.forEach((n, i) => {
                const row = [...cross(s.centroids[i], n), ...n], w = s.areas[i];
                for (let r = 0; r < 6; r++) for (let k = 0; k < 6; k++) M[r * 6 + k] += w * row[r] * row[k];
            });
            const v = symmetricEigen(M, 6).vectors[0];
            const a: V3 = [v[0], v[1], v[2]], mL: V3 = [v[3], v[4], v[5]];
            const la = len(a);
            if (la <= UNIT_ZERO) return null;
            const axis = scale(a, 1 / la);
            const base = scale(cross(a, mL), 1 / (la * la));
            const circle = fitCircle2(
                s.points.map((p) => len(reject(sub(p, base), axis))),
                s.points.map((p) => dot(sub(p, base), axis)),
            );
            if (!circle || !(circle.cx > circle.r)) return null;
            return { type: 'torus', center: add(base, scale(axis, circle.cy)), axis, major: circle.cx, minor: circle.r };
        }
    }
}

function symmetricSolve(A: Float64Array, b: Float64Array): V3 | null {
    const e = symmetricEigen(A, 3);
    if (!(e.values[0] > UNIT_ZERO * e.values[2])) return null;
    let x: V3 = [0, 0, 0];
    for (let i = 0; i < 3; i++) {
        const v = e.vectors[i] as V3;
        x = add(x, scale(v, (v[0] * b[0] + v[1] * b[1] + v[2] * b[2]) / e.values[i]));
    }
    return x;
}

/**
 * At most {@link STL_FIT_SAMPLE_POINTS} of the points, evenly spread through the list.
 * @internal
 */
export function subsample(points: readonly V3[]): V3[] {
    if (points.length <= STL_FIT_SAMPLE_POINTS) return [...points];
    const out: V3[] = [];
    const step = points.length / STL_FIT_SAMPLE_POINTS;
    for (let i = 0; i < STL_FIT_SAMPLE_POINTS; i++) out.push(points[Math.floor(i * step)]);
    return out;
}

/** @internal */
export interface Parameterized {
    x0: number[];
    make: (x: number[]) => FitSurface | null;
    row: (x: number[], f: FitSurface, p: V3, J: Float64Array, at: number) => number;
}

/**
 * The surface as parameters near `s`: lengths first, then any angles. An
 * axis moves by two small turns about the two directions square to it, a
 * point on a cylinder's axis only square to it. A cone turns about its
 * apex, or, given points to be `levelWith`, about the point of its axis
 * level with them (which moves only square to the axis, its radius there a
 * length). `row` is the distance of a point from the surface at `x`, and
 * writes its derivatives by each
 * parameter into `J` from `at` (the slope of the distance by the
 * surface's center, axis and sizes, carried through the parameters by the
 * chain rule). A plane moves along its normal and turns its normal.
 * @internal
 */
export function parameterize(s: FitSurface, levelWith?: readonly V3[]): Parameterized {
    const tilt = (axis: V3) => {
        const e1 = perpendicular(axis), e2 = cross(axis, e1);
        const raw = (u: number, v: number) => add(axis, add(scale(e1, u), scale(e2, v)));
        // The turn of the unit axis as u or v moves: the direction's part square to the axis, over its length.
        // Read once for each point of a step: kept for the last (u, v).
        let last: { u: number; v: number; d: [V3, V3] } | null = null;
        const slope = (u: number, v: number, a: V3): [V3, V3] => {
            if (last && last.u === u && last.v === v) return last.d;
            const l = len(raw(u, v));
            last = { u, v, d: [scale(reject(e1, a), 1 / l), scale(reject(e2, a), 1 / l)] };
            return last.d;
        };
        return { e1, e2, at: (u: number, v: number) => unit(raw(u, v)), slope };
    };
    /** The point's height `h` along the axis, its distance `rho` from it, and the unit direction out from it. */
    const polar = (p: V3, c: V3, a: V3) => {
        const q = sub(p, c), h = dot(q, a), off = sub(q, scale(a, h)), rho = len(off);
        return { q, h, rho, out: rho > 0 ? scale(off, 1 / rho) : ([0, 0, 0] as V3) };
    };
    /** A cone about its apex, as most cones are fitted. */
    const apexCone = (s: Extract<FitSurface, { type: 'cone' }>): Parameterized => {
        const t = tilt(s.axis);
        return {
            x0: [...s.apex, 0, 0, s.semiAngle],
            make: (x) => (x[5] > 0 && x[5] < Math.PI / 2 ? { type: 'cone', apex: [x[0], x[1], x[2]], axis: t.at(x[3], x[4]), semiAngle: x[5] } : null),
            row: (x, f, p, J, at) => {
                const c = f as Extract<FitSurface, { type: 'cone' }>;
                const { q, h, rho, out } = polar(p, c.apex, c.axis);
                const co = libm.cos(c.semiAngle), si = libm.sin(c.semiAngle);
                for (let i = 0; i < 3; i++) J[at + i] = -co * out[i] + si * c.axis[i];
                const [du, dv] = t.slope(x[3], x[4], c.axis);
                J[at + 3] = -co * h * dot(out, du) - si * dot(q, du);
                J[at + 4] = -co * h * dot(out, dv) - si * dot(q, dv);
                J[at + 5] = -rho * si - h * co;
                return rho * co - h * si;
            },
        };
    };
    switch (s.type) {
        case 'plane': {
            const t = tilt(s.normal);
            return {
                x0: [0, 0, 0],
                make: (x) => ({ type: 'plane', origin: add(s.origin, scale(s.normal, x[0])), normal: t.at(x[1], x[2]) }),
                row: (x, f, p, J, at) => {
                    const pl = f as Extract<FitSurface, { type: 'plane' }>;
                    const q = sub(p, pl.origin);
                    const [du, dv] = t.slope(x[1], x[2], pl.normal);
                    J[at] = -dot(s.normal, pl.normal); J[at + 1] = dot(q, du); J[at + 2] = dot(q, dv);
                    return dot(q, pl.normal);
                },
            };
        }
        case 'sphere':
            return {
                x0: [...s.center, s.radius],
                make: (x) => (x[3] > 0 ? { type: 'sphere', center: [x[0], x[1], x[2]], radius: x[3] } : null),
                row: (_x, f, p, J, at) => {
                    const sp = f as Extract<FitSurface, { type: 'sphere' }>;
                    const q = sub(p, sp.center), l = len(q);
                    for (let i = 0; i < 3; i++) J[at + i] = l > 0 ? -q[i] / l : 0;
                    J[at + 3] = -1;
                    return l - sp.radius;
                },
            };
        case 'cylinder': {
            const t = tilt(s.axis);
            return {
                x0: [0, 0, s.radius, 0, 0],
                make: (x) => (x[2] > 0 ? { type: 'cylinder', origin: add(s.origin, add(scale(t.e1, x[0]), scale(t.e2, x[1]))), axis: t.at(x[3], x[4]), radius: x[2] } : null),
                row: (x, f, p, J, at) => {
                    const c = f as Extract<FitSurface, { type: 'cylinder' }>;
                    const { h, rho, out } = polar(p, c.origin, c.axis);
                    const [du, dv] = t.slope(x[3], x[4], c.axis);
                    J[at] = -dot(out, t.e1); J[at + 1] = -dot(out, t.e2); J[at + 2] = -1;
                    J[at + 3] = -h * dot(out, du); J[at + 4] = -h * dot(out, dv);
                    return rho - c.radius;
                },
            };
        }
        case 'cone': {
            if (!levelWith) return apexCone(s);
            // About a point on the axis level with the points (their mean height above the apex), with the radius
            // there, not about the apex: a slender cone's apex stands far off its points, and a step that turns the
            // axis about the apex throws every point by its whole distance from it, so the fit crawls.
            const t = tilt(s.axis);
            const ta0 = libm.tan(s.semiAngle);
            const height = levelWith.reduce((sum, p) => sum + dot(sub(p, s.apex), s.axis), 0) / levelWith.length;
            const base = add(s.apex, scale(s.axis, height));
            const make = (x: number[]): FitSurface | null => {
                const a = x[5];
                if (!(a > 0 && a < Math.PI / 2) || !(x[2] >= 0)) return null;
                const axis = t.at(x[3], x[4]);
                const origin = add(base, add(scale(t.e1, x[0]), scale(t.e2, x[1])));
                return { type: 'cone', apex: sub(origin, scale(axis, x[2] / libm.tan(a))), axis, semiAngle: a };
            };
            return {
                x0: [0, 0, ta0 * height, 0, 0, s.semiAngle],
                make,
                row: (x, f, p, J, at) => {
                    const c = f as Extract<FitSurface, { type: 'cone' }>;
                    const origin = add(base, add(scale(t.e1, x[0]), scale(t.e2, x[1])));
                    const { q, h, rho, out } = polar(p, origin, c.axis);
                    const co = libm.cos(c.semiAngle), si = libm.sin(c.semiAngle), ta = si / co, R = x[2];
                    J[at] = (-dot(out, t.e1) + ta * dot(c.axis, t.e1)) * co;
                    J[at + 1] = (-dot(out, t.e2) + ta * dot(c.axis, t.e2)) * co;
                    J[at + 2] = -co;
                    const [du, dv] = t.slope(x[3], x[4], c.axis);
                    J[at + 3] = (-h * dot(out, du) - ta * dot(q, du)) * co;
                    J[at + 4] = (-h * dot(out, dv) - ta * dot(q, dv)) * co;
                    const f0 = rho - R - h * ta;
                    J[at + 5] = -f0 * si - h / co;
                    return f0 * co;
                },
            };
        }
        case 'torus': {
            const t = tilt(s.axis);
            return {
                x0: [...s.center, s.major, s.minor, 0, 0],
                make: (x) => (x[4] > 0 && x[3] > x[4] ? { type: 'torus', center: [x[0], x[1], x[2]], axis: t.at(x[5], x[6]), major: x[3], minor: x[4] } : null),
                row: (x, f, p, J, at) => {
                    const tr = f as Extract<FitSurface, { type: 'torus' }>;
                    const { q, h, rho, out } = polar(p, tr.center, tr.axis);
                    const d = hypot2(rho - tr.major, h);
                    const gr = d > 0 ? (rho - tr.major) / d : 0, gh = d > 0 ? h / d : 0;
                    for (let i = 0; i < 3; i++) J[at + i] = -gr * out[i] - gh * tr.axis[i];
                    J[at + 3] = -gr; J[at + 4] = -1;
                    const [du, dv] = t.slope(x[5], x[6], tr.axis);
                    J[at + 5] = -gr * h * dot(out, du) + gh * dot(q, du);
                    J[at + 6] = -gr * h * dot(out, dv) + gh * dot(q, dv);
                    return d - tr.minor;
                },
            };
        }
    }
}

/**
 * Levenberg–Marquardt on the points' signed distances, with the Jacobian
 * of the distances in closed form. Returns the best surface met (the start
 * when no step improves on it).
 */
function refine(start: FitSurface, points: V3[], size: number): FitSurface | null {
    if (start.type === 'plane') return start;
    const first = levenbergMarquardt(parameterize(start), points, size);
    // A slender cone's apex stands far off its points, and turning the axis about it throws them all: the run
    // crawls, out of steps while each still gains. It goes on about the point of the axis level with them.
    if (first.crawled && first.surface?.type === 'cone') return levenbergMarquardt(parameterize(first.surface, points), points, size).surface;
    return first.surface;
}

/** A Levenberg–Marquardt run over the parameters; `crawled` when it ran out of steps still gaining. */
function levenbergMarquardt({ x0, make, row }: Parameterized, points: V3[], size: number): { surface: FitSurface | null; crawled: boolean } {
    const k = x0.length, n = points.length;
    const residuals = (x: number[]): Float64Array | null => {
        const s = make(x);
        if (!s) return null;
        const r = new Float64Array(n);
        for (let i = 0; i < n; i++) r[i] = signedDistance(s, points[i]);
        return r;
    };
    const cost = (r: Float64Array) => { let c = 0; for (const v of r) c += v * v; return c; };
    let x = x0.slice();
    let r = residuals(x);
    if (!r) return { surface: null, crawled: false };
    let c = cost(r);
    let lambda = 0.001; // the damping a Levenberg–Marquardt run starts from (Marquardt, 1963), not a tolerance
    const J = new Float64Array(n * k);
    for (let it = 0; it < STL_FIT_ITERATIONS; it++) {
        const f = make(x)!;
        for (let i = 0; i < n; i++) row(x, f, points[i], J, i * k);
        const JtJ = new Float64Array(k * k), Jtr = new Float64Array(k);
        for (let i = 0; i < n; i++) {
            for (let a = 0; a < k; a++) {
                const ja = J[i * k + a];
                Jtr[a] += ja * r[i];
                for (let b = 0; b < k; b++) JtJ[a * k + b] += ja * J[i * k + b];
            }
        }
        let improved = false;
        for (let tries = 0; tries < 12; tries++) {
            const A = JtJ.slice();
            for (let a = 0; a < k; a++) A[a * k + a] += lambda * (JtJ[a * k + a] || 1);
            const d = solveSmall(A, Jtr, k);
            if (!d) { lambda *= 10; continue; }
            const xn = x.map((v, i) => v - d[i]);
            const rn = residuals(xn);
            if (rn && cost(rn) < c) {
                const gain = c - cost(rn);
                x = xn; r = rn; c = cost(rn); lambda = Math.max(lambda / 10, UNIT_ZERO);
                improved = gain > Math.max(UNIT_ZERO * UNIT_ZERO * n * size * size, STL_FIT_PROGRESS * c);
                break;
            }
            lambda *= 10;
        }
        if (!improved) return { surface: make(x), crawled: false };
    }
    return { surface: make(x), crawled: true };
}

function solveSmall(A: Float64Array, b: Float64Array, k: number): number[] | null {
    return solveDense(A, b, k);
}
