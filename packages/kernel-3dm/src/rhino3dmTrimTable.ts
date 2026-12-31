/**
 * A Rhino face's trim curves read from the Brep's own archive
 * (`openNurbsBrepTrims.ts`; rhino3dm does not expose them), as chains of
 * rational cubic Béziers in the face's NURBS-form `(u, v)`. They are
 * converted exactly (knot insertion, degree elevation): nothing here is
 * fitted. A trim's parameters are the surface's own; where the NURBS
 * form's parameters differ from them by an affine map in each direction (a
 * revolved surface's NURBS form, reparameterized), the controls are mapped
 * by it, which is exact too. A face whose map is not affine, or whose trim
 * is of a class or a degree not read, is not held exactly. The Rhino
 * reader is this file's only user: the STEP package shares
 * `rhino3dmTrims.ts`, not this.
 * @internal
 */

import { nurbsCurveBeziers, type ImportBezier, type ImportNurbsCurve } from '@commonplace-technologies/kernel/step-support';
import type { Vec3 } from '@commonplace-technologies/kernel/step-support';
import type { Curve2, OnBrepTrimTable } from './openNurbsBrepTrims';
import type { TrimChain } from '@commonplace-technologies/kernel/step-support';
export type { TrimChain };
import { RESOLUTION_REL } from '@commonplace-technologies/kernel/step-support';
import { pushAll } from '@commonplace-technologies/kernel/step-support';

/**
 * An affine map of each direction: `u' = a·u + b`, `v' = c·v + d`.
 * @internal
 */
export type AxisMap = [number, number, number, number];

/**
 * The map from a surface's own parameters to its NURBS form's, when it is
 * affine in each direction; `null` otherwise. `toNurbs(u, v)` is the
 * surface's own `getNurbsFormParameterFromSurfaceParameter`.
 * @internal
 */
export function axisMapOf(toNurbs: (u: number, v: number) => [number, number] | null, du: readonly number[], dv: readonly number[]): AxisMap | null {
    const at = (a: number, b: number) => toNurbs(du[0] + (du[1] - du[0]) * a, dv[0] + (dv[1] - dv[0]) * b);
    const p00 = at(0, 0), p10 = at(1, 0), p01 = at(0, 1);
    if (!p00 || !p10 || !p01) return null;
    const a = (p10[0] - p00[0]) / (du[1] - du[0]), c = (p01[1] - p00[1]) / (dv[1] - dv[0]);
    if (!(Number.isFinite(a) && Number.isFinite(c) && a !== 0 && c !== 0)) return null;
    const map: AxisMap = [a, p00[0] - a * du[0], c, p00[1] - c * dv[0]];
    const span = Math.max(Math.abs(p10[0] - p00[0]), Math.abs(p01[1] - p00[1]));
    for (const [x, y] of [[0.5, 0.5], [0.25, 0.8], [0.9, 0.1], [1, 1], [0.37, 0.61]]) {
        const q = at(x, y);
        if (!q) return null;
        const u = du[0] + (du[1] - du[0]) * x, v = dv[0] + (dv[1] - dv[0]) * y;
        if (Math.abs(q[0] - (map[0] * u + map[1])) > RESOLUTION_REL * span || Math.abs(q[1] - (map[2] * v + map[3])) > RESOLUTION_REL * span) return null;
    }
    return map;
}

/** A 2D curve's whole domain. */
function domainOf(c: Curve2): [number, number] {
    return [c.segments[0].t0, c.segments[c.segments.length - 1].t1];
}

/** The Bézier pieces of a 2D curve over `[a, b]` of its domain, in increasing parameter. */
function curveBeziers(c: Curve2, a: number, b: number): ImportBezier[] | null {
    const out: ImportBezier[] = [];
    for (const s of c.segments) {
        const lo = Math.max(a, s.t0), hi = Math.min(b, s.t1);
        if (!(hi > lo)) continue;
        const h = s.curve;
        const n0 = h.knots[h.p], n1 = h.knots[h.P.length];
        const map = (x: number) => n0 + ((x - s.t0) / (s.t1 - s.t0)) * (n1 - n0);
        const nc: ImportNurbsCurve = {
            degree: h.p, knots: h.knots,
            controls: h.P.map((q) => [q[0] / q[2], q[1] / q[2], 0] as Vec3),
            weights: h.P.map((q) => q[2]),
        };
        const z = nurbsCurveBeziers(nc, map(lo), map(hi));
        if (!z) return null;
        pushAll(out, z);
    }
    return out.length ? out : null;
}

const reverseBezier = (z: ImportBezier): ImportBezier => ({
    controls: [z.controls[3], z.controls[2], z.controls[1], z.controls[0]],
    weights: [z.weights[3], z.weights[2], z.weights[1], z.weights[0]],
});

/**
 * Trim `ti`'s curve in the NURBS form's `(u, v)`, in the trim's direction,
 * or `null` when it is not read (no curve, a class or degree not read).
 * @internal
 */
export function trimChain(table: OnBrepTrimTable, ti: number, map: AxisMap): TrimChain | null {
    const t = table.trims[ti];
    const c = t && t.curve >= 0 ? table.curves[t.curve] : null;
    if (!c) return null;
    const [d0, d1] = domainOf(c);
    const a = Math.max(d0, Math.min(t.proxy[0], t.proxy[1])), b = Math.min(d1, Math.max(t.proxy[0], t.proxy[1]));
    const z = curveBeziers(c, a, b);
    if (!z) return null;
    const mapped = z.map((p) => ({
        controls: p.controls.map((q) => [map[0] * q[0] + map[1], map[2] * q[1] + map[3], 0]) as ImportBezier['controls'],
        weights: p.weights,
    }));
    return t.proxyReversed ? mapped.reverse().map(reverseBezier) : mapped;
}

/**
 * Trim `ti`'s curve on a surface whose NURBS form's parameters are not an
 * affine map of its own (`toNurbs`, the surface's
 * `getNurbsFormParameterFromSurfaceParameter`), or `null`. Exact only for
 * a straight trim along a parameter line: the map re-spaces a parameter
 * line of a revolved surface's NURBS form (its angle becomes a rational
 * arc's parameter) but does not bend it, so the trim is the straight line
 * between its ends' images. Checked: the trim's controls lie on one
 * parameter line, in order, and the images of points along it lie on the
 * line between the ends' images, in order.
 * @internal
 */
export function isoTrimChain(table: OnBrepTrimTable, ti: number, toNurbs: (u: number, v: number) => [number, number] | null): TrimChain | null {
    const own = trimChain(table, ti, [1, 0, 1, 0]);
    if (!own) return null;
    const pts = own.flatMap((z) => z.controls);
    const a = pts[0], b = pts[pts.length - 1];
    // The coordinate that stays put, and the one that runs.
    const fixed = Math.abs(b[0] - a[0]) < Math.abs(b[1] - a[1]) ? 0 : 1, runs = 1 - fixed;
    const len = Math.abs(b[runs] - a[runs]);
    if (!(len > 0)) return null;
    const sign = Math.sign(b[runs] - a[runs]);
    for (let i = 0; i < pts.length; i++) {
        if (Math.abs(pts[i][fixed] - a[fixed]) > RESOLUTION_REL * len) return null;
        if (i > 0 && sign * (pts[i][runs] - pts[i - 1][runs]) < -RESOLUTION_REL * len) return null;
    }
    const A = toNurbs(a[0], a[1]), B = toNurbs(b[0], b[1]);
    if (!A || !B) return null;
    const lenN = Math.abs(B[runs] - A[runs]);
    if (!(lenN > 0) || Math.abs(B[fixed] - A[fixed]) > RESOLUTION_REL * lenN) return null;
    let prev = A[runs];
    for (const f of [0.25, 0.5, 0.75]) {
        const p: [number, number] = [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
        const q = toNurbs(p[0], p[1]);
        if (!q || Math.abs(q[fixed] - A[fixed]) > RESOLUTION_REL * lenN) return null;
        if (Math.sign(q[runs] - prev) !== Math.sign(B[runs] - A[runs])) return null;
        prev = q[runs];
    }
    if (Math.sign(B[runs] - prev) !== Math.sign(B[runs] - A[runs])) return null;
    const at = (f: number): Vec3 => [A[0] + (B[0] - A[0]) * f, A[1] + (B[1] - A[1]) * f, 0];
    return [{ controls: [at(0), at(1 / 3), at(2 / 3), at(1)], weights: [1, 1, 1, 1] }];
}
