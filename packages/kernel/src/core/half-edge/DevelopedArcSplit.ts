/**
 * ADR-026 4c-X — a developed arc cut at a point of it.
 *
 * A `developed-arc` trim is a circle in its host's development (ADR-026
 * §4c.3): center `(u, v)`, radius, and the stretch `[startAngle,
 * startAngle + sweepAngle]` of its developed angle. A piece of it is the
 * same circle over a shorter stretch, so a split is a sweep span — no
 * refit, both pieces exactly the original curve (as for a geodesic arc,
 * `GeodesicCircleTrim.splitGeodesicTrimAt`).
 *
 * Where to cut is read in the development: a point `P` of the wall goes
 * to `(u, v)` by the wall's inverse, polished by Newton on the wall's own
 * `S(u, v)` (`polishOntoHost`), then to `D(u, v)`, and the parameter is
 * its polar angle about `D(center)`, measured from the developed `+∂S/∂u`
 * there. Exact for a point on the circle (a crossing), which a
 * nearest-point search is not.
 *
 * Pure, in the developed-arc chunk (no mesh state).
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { Face } from './HalfEdgeMesh';
import { bindSurfaceTrimHost, surfaceTrimHostCache, type DevelopedArc, type DevelopedArcTrim, type IntrinsicCircleTrim } from './EdgeCurve';
import { projectPointToRuledUV } from './PointLocation';
import { TOLERANCES } from '../math/KernelTolerances';
import { developPoint, developedPartials, type AnyDevelopment } from '../math/RuledDevelopment';
import { hypot2 } from '../math/hypot';
import * as libm from '../math/fdlibm';

/**
 * A developed trim cut at its curve parameter `t`: `[0, t]` then `[t, 1]`
 * of the sweep, both bound to the trim's host. `null` for a lifted trim,
 * or `t` not strictly inside.
 * @internal
 */
export function splitDevelopedTrimAt(trim: DevelopedArcTrim, t: number): [DevelopedArcTrim, DevelopedArcTrim] | null {
    if ((trim.offset ?? 0) !== 0 || !(t > 0 && t < 1)) return null;
    const c = trim.uvCurve;
    const first = developedSubArc(trim, c.startAngle, c.sweepAngle * t);
    const second = developedSubArc(trim, c.startAngle + c.sweepAngle * t, c.sweepAngle * (1 - t));
    return [first, second];
}

/**
 * The same circle as `trim` over the developed angles `[startAngle,
 * startAngle + sweepAngle]`, bound to `trim`'s host. A geodesic circle's
 * piece is read the same way (its polar angles).
 * @internal
 */
export function developedSubArc<T extends IntrinsicCircleTrim>(trim: T, startAngle: number, sweepAngle: number): T {
    const c = trim.uvCurve;
    // (A geodesic circle's piece likewise: ADR-108 D7, the same four fields.)
    const piece = {
        type: 'surface-trim',
        hostFaceId: trim.hostFaceId,
        uvCurve: { type: c.type, center: [c.center[0], c.center[1]], radius: c.radius, startAngle, sweepAngle },
    } as IntrinsicCircleTrim as T;
    const host = surfaceTrimHostCache(trim);
    if (host) bindSurfaceTrimHost(piece, host);
    return piece;
}

/** `x` measured from `start` the way `sweep` runs, in `[0, 2π)`. */
function angleAlong(x: number, start: number, sweep: number): number {
    const d = sweep >= 0 ? x - start : start - x;
    const t = d % (2 * Math.PI);
    return t < 0 ? t + 2 * Math.PI : t;
}

/**
 * The developed frame of a circle about `(uc, vc)`: `D(center)` and the
 * angle of the developed `+∂S/∂u` there. `null` where `∂S/∂u` vanishes.
 * @internal
 */
export function developedFrame(dev: AnyDevelopment, uc: number, vc: number): { cx: number; cy: number; frame: number } | null {
    const c = developPoint(dev, uc, vc);
    const { du } = developedPartials(dev, uc, vc);
    if (!(hypot2(du.x, du.y) > 0)) return null;
    return { cx: c.x, cy: c.y, frame: libm.atan2(du.y, du.x) };
}

/**
 * The curve parameter of the developed circle `arc` at the developed point
 * `(x, y)` (a point of the circle). On a closed band the circle is read on
 * the copy `k` periods along (`k` = 0 by default). For a full circle the
 * parameter is in `[0, 1)`; for an arc, a point just past an end (by
 * rounding) reads that end, and a point off the arc is `null`.
 * @internal
 */
export function developedParamAtPoint(
    dev: AnyDevelopment, arc: DevelopedArc, x: number, y: number, k = 0,
): number | null {
    const f = developedFrame(dev, arc.center[0] + k, arc.center[1]);
    if (!f) return null;
    const angle = libm.atan2(y - f.cy, x - f.cx) - f.frame;
    const t = angleAlong(angle, arc.startAngle, arc.sweepAngle) / Math.abs(arc.sweepAngle);
    const full = Math.abs(Math.abs(arc.sweepAngle) - 2 * Math.PI) <= TOLERANCES.developedFullSweep;
    if (full) return t >= 1 ? 0 : t;
    if (t <= 1) return t;
    const slack = TOLERANCES.curveSplitParamInset;
    if (t - 1 <= slack) return 1;
    if ((2 * Math.PI) / Math.abs(arc.sweepAngle) - t <= slack) return 0;
    return null;
}

/**
 * The curve parameter of the developed circle at the wall point whose
 * `(u, v)` is given, read on the copy of the circle nearest it round a
 * closed band.
 * @internal
 */
export function developedParamAtUV(dev: AnyDevelopment, arc: DevelopedArc, u: number, v: number): number | null {
    const uu = dev.closed ? u + Math.round(arc.center[0] - u) : u;
    const p = developPoint(dev, uu, v);
    return developedParamAtPoint(dev, arc, p.x, p.y);
}

/**
 * `(u, v)` of a point ON the wall, to rounding: the kernel's inverse
 * (`projectPointToRuledUV`, a golden-section search), then Gauss–Newton on
 * the wall's own `surfaceAt` with central-difference partials (the
 * residual is the exact one, so the partials' error only slows the last
 * step). `null` when the inverse fails or the point is not on the wall.
 * `seed` overrides the inverse's start.
 * @internal
 */
export function polishOntoHost(
    surfaceAt: (u: number, v: number) => Vector3,
    host: Face,
    p: Vector3,
    seed?: readonly [number, number],
): { u: number; v: number; gap: number } | null {
    let u: number, v: number;
    if (seed) {
        [u, v] = seed;
    } else {
        const r = projectPointToRuledUV(p, host);
        if (!r) return null;
        u = r.u;
        v = r.v;
    }
    const h = TOLERANCES.developedPolishStep;
    let gap = surfaceAt(u, v).distanceTo(p);
    for (let it = 0; it < 8; it++) {
        const s = surfaceAt(u, v);
        const r = p.clone().sub(s);
        gap = r.length();
        if (gap === 0) break;
        const su = surfaceAt(u + h, v).sub(surfaceAt(u - h, v)).divideScalar(2 * h);
        const sv = surfaceAt(u, v + h).sub(surfaceAt(u, v - h)).divideScalar(2 * h);
        const a = su.dot(su), b = su.dot(sv), c = sv.dot(sv);
        const det = a * c - b * b;
        if (!(Math.abs(det) > 0)) break;
        const gu = su.dot(r), gv = sv.dot(r);
        const du = (c * gu - b * gv) / det;
        const dv = (a * gv - b * gu) / det;
        const nu = u + du, nv = v + dv;
        const ng = surfaceAt(nu, nv).distanceTo(p);
        if (!(ng < gap)) break;
        u = nu;
        v = nv;
        gap = ng;
    }
    return { u, v, gap };
}
