/**
 * Fitting one developable surface to a patch of a mesh: a plane, a
 * cylinder or a cone, the surfaces the kernel builds exactly and that
 * D-Charts (Julius, Kraevoy and Sheffer, 2005) segments a mesh into.
 *
 * - Plane: the area-weighted mean normal through the mean point.
 * - Cylinder: every normal is square to the axis, so the axis is the
 *   eigenvector of Σ w·n·nᵀ with the least eigenvalue; the section is a
 *   circle fitted to the points projected along the axis (Kåsa's algebraic
 *   fit).
 * - Cone: every normal makes one angle with the axis, so the axis is the
 *   eigenvector of the normals' covariance with the least eigenvalue
 *   (D-Charts' proxy); every tangent plane passes through the apex, which is
 *   the least-squares point of those planes.
 *
 * The measure is the largest distance from the patch's vertices to the
 * fitted surface, which is the gap the part will have.
 */
import { APPROXIMATION_REL, RESOLUTION_REL, TINY, UNIT_ZERO } from '@commonplace-technologies/kernel/step-support';
import { PAPER_ANGLE_STEP } from '@commonplace-technologies/kernel/step-support';
import { hypot2, hypot3 } from '@commonplace-technologies/kernel/step-support';
import { len, cross, dot, scale, solveDense, sub, symmetricEigen, unit, type V3 } from '../stlMath';
import { minimaxFit } from '../stlMinimax';
import { subsample } from '../stlFit';
import type { FitSurface } from '../stlSurface';
import { libm } from '@commonplace-technologies/kernel/step-support';
import { maxOf } from '@commonplace-technologies/kernel/step-support';

/** @internal */
export type Developable =
    | { kind: 'plane'; normal: V3; d: number }
    | { kind: 'cylinder'; axis: V3; center: V3; radius: number }
    | { kind: 'cone'; axis: V3; apex: V3; halfAngle: number };

/** @internal */
export interface Fit { surface: Developable; gap: number }

/**
 * A patch to fit: points (its vertices) and its triangles' normals, centroids and areas.
 * @internal
 */
export interface Patch { points: V3[]; normals: V3[]; centroids: V3[]; areas: number[] }

type M3 = [number, number, number, number, number, number, number, number, number];

/** Eigenvalues ascending, with their unit vectors, of a symmetric 3 × 3 (`symmetricEigen`, the cyclic Jacobi eigenvalue method). */
function eigenSym3(m: M3): { values: [number, number, number]; vectors: [V3, V3, V3] } {
    const e = symmetricEigen(m, 3);
    return { values: e.values as [number, number, number], vectors: e.vectors as [V3, V3, V3] };
}

function solve3(m: M3, b: V3): V3 | null {
    const [a, bb, c, d, e, f, g, h, i] = m;
    const det = a * (e * i - f * h) - bb * (d * i - f * g) + c * (d * h - e * g);
    if (!Number.isFinite(det) || Math.abs(det) < TINY) return null;
    return [
        (b[0] * (e * i - f * h) - bb * (b[1] * i - f * b[2]) + c * (b[1] * h - e * b[2])) / det,
        (a * (b[1] * i - f * b[2]) - b[0] * (d * i - f * g) + c * (d * b[2] - b[1] * g)) / det,
        (a * (e * b[2] - b[1] * h) - bb * (d * b[2] - b[1] * g) + b[0] * (d * h - e * g)) / det,
    ];
}

/**
 * p projected onto the surface (its nearest point, for points near it).
 * @internal
 */
export function projectTo(s: Developable, p: V3): V3 {
    if (s.kind === 'plane') { const e = dot(p, s.normal) - s.d; return [p[0] - e * s.normal[0], p[1] - e * s.normal[1], p[2] - e * s.normal[2]]; }
    const base = s.kind === 'cylinder' ? s.center : s.apex;
    const q = sub(p, base), h = dot(q, s.axis);
    const r: V3 = [q[0] - h * s.axis[0], q[1] - h * s.axis[1], q[2] - h * s.axis[2]];
    const rl = hypot3(r[0], r[1], r[2]);
    const t: V3 = Math.abs(s.axis[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    const rh: V3 = rl > UNIT_ZERO ? [r[0] / rl, r[1] / rl, r[2] / rl] : unit(cross(s.axis, t));
    if (s.kind === 'cylinder') return [base[0] + h * s.axis[0] + s.radius * rh[0], base[1] + h * s.axis[1] + s.radius * rh[1], base[2] + h * s.axis[2] + s.radius * rh[2]];
    // The generator through p's angle, and p's foot on it.
    const sa = libm.sin(s.halfAngle), ca = libm.cos(s.halfAngle);
    const g: V3 = [ca * s.axis[0] + sa * rh[0], ca * s.axis[1] + sa * rh[1], ca * s.axis[2] + sa * rh[2]];
    const d = Math.max(0, dot(q, g));
    return [base[0] + d * g[0], base[1] + d * g[1], base[2] + d * g[2]];
}

/**
 * Distance from p to a developable.
 * @internal
 */
export function distanceTo(s: Developable, p: V3): number {
    if (s.kind === 'plane') return Math.abs(dot(s.normal, p) - s.d);
    if (s.kind === 'cylinder') {
        const q = sub(p, s.center), h = dot(q, s.axis);
        const r = hypot3(q[0] - h * s.axis[0], q[1] - h * s.axis[1], q[2] - h * s.axis[2]);
        return Math.abs(r - s.radius);
    }
    const q = sub(p, s.apex), h = dot(q, s.axis);
    const rho = hypot3(q[0] - h * s.axis[0], q[1] - h * s.axis[1], q[2] - h * s.axis[2]);
    const ca = libm.cos(s.halfAngle), sa = libm.sin(s.halfAngle);
    // The cone is the ray at the half angle from the apex, turned about the axis.
    return h * ca + rho * sa >= 0 ? Math.abs(rho * ca - h * sa) : hypot2(h, rho);
}

/**
 * The unit normal of a developable at (near) p: the gradient of its distance.
 * @internal
 */
export function normalAt(s: Developable, p: V3): V3 {
    if (s.kind === 'plane') return s.normal;
    const base = s.kind === 'cylinder' ? s.center : s.apex;
    const q = sub(p, base), h = dot(q, s.axis);
    const r: V3 = [q[0] - h * s.axis[0], q[1] - h * s.axis[1], q[2] - h * s.axis[2]];
    const rl = hypot3(r[0], r[1], r[2]);
    if (rl === 0) return s.axis;
    const rh: V3 = [r[0] / rl, r[1] / rl, r[2] / rl];
    if (s.kind === 'cylinder') return rh;
    const ca = libm.cos(s.halfAngle), sa = libm.sin(s.halfAngle);
    return [ca * rh[0] - sa * s.axis[0], ca * rh[1] - sa * s.axis[1], ca * rh[2] - sa * s.axis[2]];
}

/**
 * Whether a patch's triangles face one way across the surface: the share
 * of area whose normal is not within about 78° of the surface's, on the
 * side most of the patch faces. A patch that folds back on itself (two
 * sides of a thin wall, a spout's near and far side) fits within the gap
 * but cannot lie flat as one piece.
 * @internal
 */
export function misfacing(s: Developable, pt: Patch): number {
    let pos = 0, neg = 0, total = 0;
    const d = pt.normals.map((n, i) => dot(n, normalAt(s, pt.centroids[i])));
    d.forEach((x, i) => { total += pt.areas[i]; if (x > 0) pos += pt.areas[i]; else neg += pt.areas[i]; });
    const sign = pos >= neg ? 1 : -1;
    let bad = 0;
    d.forEach((x, i) => { if (x * sign < 0.2) bad += pt.areas[i]; });
    return total > 0 ? bad / total : 0;
}

const gapOf = (s: Developable, pts: V3[]): number => {
    let g = 0;
    for (const p of pts) { const d = distanceTo(s, p); if (!(d <= g)) g = d; }
    return g;
};

function fitPlane(pt: Patch): Developable {
    const n: V3 = [0, 0, 0];
    pt.normals.forEach((m, i) => { for (let k = 0; k < 3; k++) n[k] += m[k] * pt.areas[i]; });
    const nn = unit(n);
    let d = 0, w = 0;
    pt.centroids.forEach((c, i) => { d += dot(nn, c) * pt.areas[i]; w += pt.areas[i]; });
    return { kind: 'plane', normal: nn, d: d / (w || 1) };
}

function normalMoment(pt: Patch, centered: boolean): M3 {
    let mean: V3 = [0, 0, 0], w = 0;
    if (centered) {
        pt.normals.forEach((n, i) => { for (let k = 0; k < 3; k++) mean[k] += n[k] * pt.areas[i]; w += pt.areas[i]; });
        mean = [mean[0] / w, mean[1] / w, mean[2] / w];
    }
    const m: M3 = [0, 0, 0, 0, 0, 0, 0, 0, 0];
    pt.normals.forEach((n0, i) => {
        const n = [n0[0] - mean[0], n0[1] - mean[1], n0[2] - mean[2]];
        for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) m[3 * r + c] += pt.areas[i] * n[r] * n[c];
    });
    return m;
}

function fitCylinder(pt: Patch): Developable | null {
    const axis = eigenSym3(normalMoment(pt, false)).vectors[0];
    const u = unit(cross(axis, Math.abs(axis[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0])), v = cross(axis, u);
    // Kåsa: x² + y² + D x + E y + F = 0, least squares over the points.
    const A: M3 = [0, 0, 0, 0, 0, 0, 0, 0, 0];
    const b: V3 = [0, 0, 0];
    for (const p of pt.points) {
        const x = dot(p, u), y = dot(p, v), r = [x, y, 1], z = -(x * x + y * y);
        for (let i = 0; i < 3; i++) { b[i] += r[i] * z; for (let j = 0; j < 3; j++) A[3 * i + j] += r[i] * r[j]; }
    }
    const s = solve3(A, b);
    if (!s) return null;
    const cx = -s[0] / 2, cy = -s[1] / 2, r2 = cx * cx + cy * cy - s[2];
    if (!(r2 > 0)) return null;
    const center: V3 = [cx * u[0] + cy * v[0], cx * u[1] + cy * v[1], cx * u[2] + cy * v[2]];
    return { kind: 'cylinder', axis, center, radius: Math.sqrt(r2) };
}

/** A cone through the tangent planes' apex about a given axis, its half angle the points' mean. */
function coneAbout(pt: Patch, axis0: V3, apex: V3): Developable | null {
    let axis = axis0, hs = 0;
    for (const p of pt.points) hs += dot(sub(p, apex), axis);
    if (hs < 0) axis = [-axis[0], -axis[1], -axis[2]];
    // Mean angle weighted by distance from the apex: near the apex the angle is noise.
    let ang = 0, w = 0;
    for (const p of pt.points) {
        const q = sub(p, apex), h = dot(q, axis), d = hypot3(q[0], q[1], q[2]);
        ang += d * libm.atan2(hypot3(q[0] - h * axis[0], q[1] - h * axis[1], q[2] - h * axis[2]), h);
        w += d;
    }
    const halfAngle = ang / w;
    return Number.isFinite(halfAngle) && apex.every(Number.isFinite) ? { kind: 'cone', axis, apex, halfAngle } : null;
}

/**
 * Cone candidates: the apex is the least-squares point of the tangent
 * planes; the axis is tried as each eigenvector of the normals'
 * covariance, since on a narrow arc of a cone two of its eigenvalues are
 * both near zero and the least one can be the wrong one.
 */
function fitCones(pt: Patch): Developable[] {
    const M = normalMoment(pt, false);
    const { values } = eigenSym3(M);
    if (values[0] < APPROXIMATION_REL * values[2]) return []; // tangent planes share a line: a cylinder or a plane
    const b: V3 = [0, 0, 0];
    pt.normals.forEach((n, i) => { const s = pt.areas[i] * dot(n, pt.centroids[i]); for (let k = 0; k < 3; k++) b[k] += s * n[k]; });
    const apex = solve3(M, b);
    if (!apex) return [];
    return eigenSym3(normalMoment(pt, true)).vectors.map((a) => coneAbout(pt, a, apex)).filter((c): c is Developable => c !== null);
}

/**
 * Gauss–Newton on a cone's six numbers (apex, axis as two angles, half
 * angle) to least squares of the points' distances to it, a few steps from
 * a start. Used only where the closed-form fits miss by a little.
 */
function refineCone(pt: Patch, start: Developable & { kind: 'cone' }, steps = 8): Developable {
    const pts = pt.points.length > 400 ? Array.from({ length: 400 }, (_, i) => pt.points[Math.floor((i * pt.points.length) / 400)]) : pt.points;
    const toCone = (x: number[]): Developable & { kind: 'cone' } => {
        const st = libm.sin(x[3]);
        return { kind: 'cone', apex: [x[0], x[1], x[2]], axis: [st * libm.cos(x[4]), st * libm.sin(x[4]), libm.cos(x[3])], halfAngle: x[5] };
    };
    const res = (x: number[]): number[] => {
        const c = toCone(x), ca = libm.cos(c.halfAngle), sa = libm.sin(c.halfAngle);
        return pts.map((p) => {
            const q = sub(p, c.apex), h = dot(q, c.axis);
            const rho = hypot3(q[0] - h * c.axis[0], q[1] - h * c.axis[1], q[2] - h * c.axis[2]);
            return rho * ca - h * sa;
        });
    };
    const a = start.axis;
    let x = [...start.apex, libm.acos(Math.max(-1, Math.min(1, a[2]))), libm.atan2(a[1], a[0]), start.halfAngle];
    let r = res(x), cost = r.reduce((s, v) => s + v * v, 0);
    let lambda = 0.001; // the damping a Levenberg–Marquardt run starts from (Marquardt, 1963), not a tolerance
    const size = Math.max(RESOLUTION_REL, maxOf(pts.map((p) => len(sub(p, start.apex)))));
    for (let it = 0; it < steps; it++) {
        const eps = [APPROXIMATION_REL * size, APPROXIMATION_REL * size, APPROXIMATION_REL * size, PAPER_ANGLE_STEP, PAPER_ANGLE_STEP, PAPER_ANGLE_STEP];
        const J = eps.map((e, k) => { const y = [...x]; y[k] += e; return res(y).map((v, i) => (v - r[i]) / e); });
        const A = Array.from({ length: 6 }, (_, i) => Array.from({ length: 6 }, (_, j) => J[i].reduce((s, v, n) => s + v * J[j][n], 0)));
        const g = Array.from({ length: 6 }, (_, i) => J[i].reduce((s, v, n) => s + v * r[n], 0));
        let improved = false;
        for (let tries = 0; tries < 6 && !improved; tries++) {
            const B = A.map((row, i) => row.map((v, j) => v + (i === j ? lambda * (A[i][i] + UNIT_ZERO) : 0)));
            const d = solveDense(B.flat(), g.map((v) => -v), 6);
            if (!d) { lambda *= 10; continue; }
            const y = x.map((v, i) => v + d[i]);
            const ry = res(y), cy = ry.reduce((s, v) => s + v * v, 0);
            if (cy < cost) { x = y; r = ry; cost = cy; lambda /= 3; improved = true; } else lambda *= 10;
        }
        if (!improved) break;
    }
    return toCone(x);
}

/** The kernel fitter's form of a developable. */
function toFit(s: Developable): FitSurface {
    if (s.kind === 'plane') return { type: 'plane', origin: scale(s.normal, s.d), normal: s.normal };
    if (s.kind === 'cylinder') return { type: 'cylinder', origin: s.center, axis: s.axis, radius: s.radius };
    return { type: 'cone', apex: s.apex, axis: s.axis, semiAngle: s.halfAngle };
}

/** A developable from the kernel fitter's form; null for a kind that is not one. */
function fromFit(f: FitSurface): Developable | null {
    if (f.type === 'plane') { const n = unit(f.normal); return { kind: 'plane', normal: n, d: dot(f.origin, n) }; }
    if (f.type === 'cylinder') return { kind: 'cylinder', axis: unit(f.axis), center: f.origin, radius: f.radius };
    if (f.type === 'cone') return { kind: 'cone', axis: unit(f.axis), apex: f.apex, halfAngle: f.semiAngle };
    return null;
}

/**
 * The surface of the same kind as `s` that comes closest to the points at
 * their farthest (minimax, not least squares): the STL fitter's minimax
 * fit (`minimaxFit`, the Pólya algorithm). The gap is a largest distance,
 * so this is the fit it asks for; it lets two charts merge that least
 * squares just misses.
 */
function minimax(pt: Pick<Patch, 'points'>, s: Developable): Developable {
    const f = fromFit(minimaxFit(toFit(s), subsample(pt.points)));
    return f && !aroundApex(f, pt.points) ? f : s;
}

/**
 * `s` refit by the minimax fit to hold every point, when that brings its
 * largest distance down; else `s` as it was.
 * @internal
 */
export function tighten(s: Developable, points: V3[]): Fit {
    const gap = (x: Developable): number => points.reduce((g, p) => Math.max(g, distanceTo(x, p)), 0);
    const g0 = gap(s), t = minimax({ points }, s), g1 = gap(t);
    return g1 < g0 ? { surface: t, gap: g1 } : { surface: s, gap: g0 };
}

/**
 * Whether a cone's apex sits among the points: some point is nearer the
 * apex than three tenths of the farthest, or past it. Developing a piece around
 * its apex stretches it, so a fit may not move the apex there.
 */
function aroundApex(s: Developable, pts: V3[]): boolean {
    if (s.kind !== 'cone') return false;
    const ca = libm.cos(s.halfAngle), sa = libm.sin(s.halfAngle);
    let near = Infinity, far = 0;
    for (const p of pts) {
        const q = sub(p, s.apex), h = dot(q, s.axis), d = hypot3(q[0], q[1], q[2]);
        const rho = hypot3(q[0] - h * s.axis[0], q[1] - h * s.axis[1], q[2] - h * s.axis[2]);
        if (h * ca + rho * sa < 0) return true;
        near = Math.min(near, d); far = Math.max(far, d);
    }
    return near < 0.3 * far;
}


/**
 * The best of plane, cylinder and cone for a patch: the one with the
 * smallest gap. With `target`, a best gap over the target but within
 * three times it gets a Gauss–Newton refinement of its nearest cone, and
 * one within twice it the minimax fit (unless `refine` is false).
 */

/**
 * Every kind a piece may be.
 * @internal
 */
const ALL_KINDS: readonly Developable['kind'][] = ['plane', 'cylinder', 'cone'];

/**
 * Where a plane is not allowed, a flat (or nearly flat) patch still has a
 * cylinder and a cone that hold it: bent across its narrower extent, so
 * gently that it stands at most this share of the target off its plane
 * (half on each side), or, with no target, this share of its half-width.
 */
const FLAT_BEND_SHARE = 1 / 4;
/**
 * A flat patch's cone has this half angle (radians), narrow: its apex lies
 * far beyond the patch along it, so near the patch it is all but the
 * cylinder, and a face's sides, lines in (angle, place along the
 * generator), run as near straight as on that cylinder.
 */
const FLAT_CONE_HALF_ANGLE = 0.1;

/**
 * A cylinder and a cone that stand within a small bend of a patch's plane
 * (`FLAT_BEND_SHARE`), for a patch no allowed kind fits as itself: the
 * plane is a cylinder or cone of unbounded radius, and the patch needs
 * only one whose radius is large enough. The cylinder's axis runs along
 * the patch's longer extent (its points' principal direction), so the bend
 * is across the narrower; the cone's one generator through the patch's
 * middle runs the same way, its apex beyond the patch, and its radius of
 * curvature across, which grows along the generator, is the cylinder's
 * radius at least. The cone is narrow (`FLAT_CONE_HALF_ANGLE`), its apex
 * far off: a wide one, near the patch, would draw a face's sides as arcs
 * round its axis.
 */
function flatBent(pt: Patch, target: number | undefined): Developable[] {
    const plane = fitPlane(pt);
    if (plane.kind !== 'plane' || !pt.points.length) return [];
    const n = plane.normal;
    const c: V3 = [0, 0, 0];
    for (const p of pt.points) for (let k = 0; k < 3; k++) c[k] += p[k] / pt.points.length;
    const m: M3 = [0, 0, 0, 0, 0, 0, 0, 0, 0];
    for (const p of pt.points) { const q = sub(p, c), e = dot(q, n), r = [q[0] - e * n[0], q[1] - e * n[1], q[2] - e * n[2]]; for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) m[3 * i + j] += r[i] * r[j]; }
    const u = eigenSym3(m).vectors[2], v = unit(cross(n, u));
    let along = 0, across = 0;
    for (const p of pt.points) { const q = sub(p, c); along = Math.max(along, Math.abs(dot(q, u))); across = Math.max(across, Math.abs(dot(q, v))); }
    if (!(along > 0)) return [];
    const w = Math.max(across, RESOLUTION_REL * along);
    const bend = target !== undefined && target > 0 ? FLAT_BEND_SHARE * target : FLAT_BEND_SHARE * w;
    // The circle through the patch's middle line and its two long edges, sagging `bend` between them; set off half of
    // it from the plane so the patch stands within half the bend either side.
    const R = (w * w + bend * bend) / (2 * bend);
    const mid: V3 = [c[0] - (dot(c, n) - plane.d) * n[0], c[1] - (dot(c, n) - plane.d) * n[1], c[2] - (dot(c, n) - plane.d) * n[2]];
    const low: V3 = [mid[0] - (bend / 2) * n[0], mid[1] - (bend / 2) * n[1], mid[2] - (bend / 2) * n[2]];
    const cylinder: Developable = { kind: 'cylinder', axis: u, center: [low[0] + R * n[0], low[1] + R * n[1], low[2] + R * n[2]], radius: R };
    // The cone's radius of curvature across its generator at g from the apex is g tan(half angle): R at the patch's near end.
    const halfAngle = FLAT_CONE_HALF_ANGLE, D = along + R / libm.tan(halfAngle);
    const apex: V3 = [low[0] - D * u[0], low[1] - D * u[1], low[2] - D * u[2]];
    const axis = unit([libm.cos(halfAngle) * u[0] + libm.sin(halfAngle) * n[0], libm.cos(halfAngle) * u[1] + libm.sin(halfAngle) * n[1], libm.cos(halfAngle) * u[2] + libm.sin(halfAngle) * n[2]]);
    return [cylinder, { kind: 'cone', axis, apex, halfAngle }];
}

/** @internal */
export function fitDevelopable(pt: Patch, target?: number, refine = true, kinds: readonly Developable['kind'][] = ALL_KINDS): Fit {
    let best: Fit = { surface: fitPlane(pt), gap: Infinity };
    if (kinds.includes('plane')) best.gap = gapOf(best.surface, pt.points);
    let bestCone: Fit | null = null;
    // Without a plane, a flat patch is a cylinder or cone bent too little to stand off it (`flatBent`).
    const bent = kinds.includes('plane') ? [] : flatBent(pt, target).filter((s) => kinds.includes(s.kind));
    for (const s of [kinds.includes('cylinder') ? fitCylinder(pt) : null, ...(kinds.includes('cone') ? fitCones(pt) : []), ...bent]) {
        if (!s) continue;
        const g = gapOf(s, pt.points);
        if (s.kind === 'cone' && (!bestCone || g < bestCone.gap)) bestCone = { surface: s, gap: g };
        if (g < best.gap) best = { surface: s, gap: g };
    }
    if (target !== undefined && best.gap > target && best.gap < 3 * target && bestCone && bestCone.surface.kind === 'cone') {
        const s = refineCone(pt, bestCone.surface);
        const g = gapOf(s, pt.points);
        if (g < best.gap) best = { surface: s, gap: g };
    }
    // Still over, but not by much: the minimax fit of the best one.
    if (refine && target !== undefined && best.gap > target && best.gap < 2 * target) {
        const s = minimax(pt, best.surface);
        const g = gapOf(s, pt.points);
        if (g < best.gap) best = { surface: s, gap: g };
    }
    return best;
}
