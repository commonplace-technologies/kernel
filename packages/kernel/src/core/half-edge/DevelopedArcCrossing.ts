/**
 * ADR-108 K1 — where two developed circles on one host meet, in the
 * host's development.
 *
 * A `developed-arc` trim IS a circle in its host's isometric development
 * `D` (ADR-026 §4c.3): its points are `D(center) + r·(cos φ·ê₁ + sin φ·ê₂)`
 * mapped back through `D⁻¹`. Two of them on one host (at one offset) are
 * therefore two circles in one plane, and they meet where those circles
 * meet: a quadratic, with no sampling. The development is an isometry, so
 * the world tolerance is the tolerance there too.
 *
 * On a closed band the development is periodic up to a rigid motion (a
 * translation for a cylinder, a rotation about the apex for a cone), so
 * the second circle is also tried one period either way.
 *
 * Rides in the developed-arc chunk (`DEVELOPED_ARC_IMPL.crossDevelopedArcs`):
 * a developed circle can only be evaluated once that chunk has loaded.
 * @internal
 */
import type { DevelopedArc, DevelopedArcTrim } from './EdgeCurve';
import type { HostDevelopment } from './DevelopedArcTrim';
import { developPoint, developedPartials, undevelopPoint, type AnyDevelopment } from '../math/RuledDevelopment';
import { developedFrame as developedFrameOf, developedParamAtPoint, polishOntoHost } from './DevelopedArcSplit';
import type { Vector3 } from '../math/linear';
import type { Face } from './HalfEdgeMesh';
import { TOLERANCES } from '../math/KernelTolerances';
import { intersectPlanarArcs, type PlanarArc } from '../math/CurveIntersectionSolver';
import { FLOAT64_EPSILON } from '../math/tolerances/basis';
import { hypot2 } from '../math/hypot';
import * as libm from '../math/fdlibm';

/**
 * Crossings (each circle's own `t`, with a tangent flag) and shared
 * stretches of two developed circles on one host.
 * @internal
 */
export interface DevelopedArcCrossings {
    crossings: Array<{ tA: number; tB: number; tangent: boolean }>;
    overlaps: Array<{ a: [number, number]; b: [number, number] }>;
}

/**
 * Two developed circles on the host `hd` develops, solved in the plane of
 * the development; `null` when the host has no development (the caller
 * then takes the generic path).
 * @internal
 */
export function crossDevelopedArcs(
    a: DevelopedArcTrim,
    b: DevelopedArcTrim,
    hd: HostDevelopment,
    tol: number,
): DevelopedArcCrossings | null {
    if (!hd.ok) return null;
    const dev = hd.development;
    const planar = (trim: DevelopedArcTrim, shift: number): PlanarArc | null => {
        const arc = trim.uvCurve;
        const u = arc.center[0] + shift;
        const v = arc.center[1];
        const c = developPoint(dev, u, v);
        const { du } = developedPartials(dev, u, v);
        if (!(hypot2(du.x, du.y) > 0)) return null;
        return {
            center: [c.x, c.y],
            radius: arc.radius,
            startAngle: arc.startAngle,
            sweepAngle: arc.sweepAngle,
            // Angles are measured from the developed +∂S/∂u at the center.
            frame: libm.atan2(du.y, du.x),
        };
    };
    const A = planar(a, 0);
    if (!A) return null;
    const out: DevelopedArcCrossings = { crossings: [], overlaps: [] };
    for (const shift of dev.closed ? [-1, 0, 1] : [0]) {
        const B = planar(b, shift);
        if (!B) return null;
        const r = intersectPlanarArcs(A, B, tol);
        out.crossings.push(...r.crossings);
        out.overlaps.push(...r.overlaps);
    }
    return out;
}

// ─── A developed circle and any curve on its wall (ADR-026 4c-X) ────

/**
 * Samples a curve is read at, before each bracket is solved. A curve on a
 * wall is smooth; between two samples `g(s) = |D(s) − C| − r` changes sign
 * at most once unless the curve runs within a sample's span of tangent to
 * the circle, which the tangent search below catches.
 */
const PATH_SAMPLES = 96;
/** Bisection steps of the safeguarded secant (Illinois) solve, ample for rounding. */
const ROOT_STEPS = 200;

/**
 * A crossing of a developed circle with a curve on its wall: the circle's
 * own `t` (`tA`), the curve's parameter `s` (`tB`), and a tangent flag.
 * @internal
 */
export interface DevelopedPathCrossing {
    tA: number;
    tB: number;
    tangent: boolean;
}

/**
 * Where the developed circle `arc` meets a curve lying on its wall, given
 * as the curve's `(u, v)` at its parameter `s ∈ [0, 1]` (`null` where it
 * cannot be read). Solved in the development, where the circle is
 * `|P − C| = r` exactly: `g(s) = |D(u(s), v(s)) − C| − r` is sampled, each
 * sign change solved to rounding, and each local minimum of `|g|` within
 * `tol` (world units: the development is an isometry) is a tangent
 * contact. On a closed band the curve's `u` is read continuously and the
 * circle is tried on each copy round the band (a circle wider than the
 * band meets a curve on more than one of them).
 * @internal
 */
function crossDevelopedArcWithPath(
    dev: AnyDevelopment,
    arc: DevelopedArc,
    uvAt: (s: number) => readonly [number, number] | null,
    tol: number,
): DevelopedPathCrossing[] | null {
    // The curve, sampled, `u` unwrapped along it.
    const ss: number[] = [];
    const pts: Array<{ x: number; y: number; u: number }> = [];
    let prevU: number | null = null;
    for (let i = 0; i <= PATH_SAMPLES; i++) {
        const s = i / PATH_SAMPLES;
        const uv = uvAt(s);
        if (!uv) return null;
        let u = uv[0];
        if (dev.closed && prevU !== null) u += Math.round(prevU - u);
        prevU = u;
        const p = developPoint(dev, u, uv[1]);
        ss.push(s);
        pts.push({ x: p.x, y: p.y, u });
    }
    // The point at `s`, its `u` taken next to a nearby sample's.
    const pointAt = (s: number, uRef: number): { x: number; y: number } | null => {
        const uv = uvAt(s);
        if (!uv) return null;
        const u = dev.closed ? uv[0] + Math.round(uRef - uv[0]) : uv[0];
        return developPoint(dev, u, uv[1]);
    };
    const copies = dev.closed ? closedCopies(arc, pts) : [0];
    const out: DevelopedPathCrossing[] = [];
    for (const k of copies) {
        const c = developPoint(dev, arc.center[0] + k, arc.center[1]);
        const g = (p: { x: number; y: number }) => hypot2(p.x - c.x, p.y - c.y) - arc.radius;
        const gs = pts.map(g);
        const add = (s: number, uRef: number, tangent: boolean) => {
            const p = pointAt(s, uRef);
            if (!p) return;
            const tA = developedParamAtPoint(dev, arc, p.x, p.y, k);
            if (tA === null) return;
            // The circle's point there must be the curve's point on the
            // wall: a cone's development is not a covering past a whole
            // turn about the apex, so a copy rotated that far meets the
            // curve where the wall does not (a circle wider than the band).
            const c = ringUV(dev, arc, tA), q = uvAt(s);
            if (!c || !q) return;
            const du = dev.closed ? c[0] - q[0] - Math.round(c[0] - q[0]) : c[0] - q[0];
            if (!(Math.abs(du) <= TOLERANCES.curveSplitParamInset && Math.abs(c[1] - q[1]) <= TOLERANCES.curveSplitParamInset)) return;
            out.push({ tA, tB: s, tangent });
        };
        for (let i = 0; i < PATH_SAMPLES; i++) {
            const g0 = gs[i], g1 = gs[i + 1];
            if (g0 === 0) { add(ss[i], pts[i].u, false); continue; }
            if (i === PATH_SAMPLES - 1 && g1 === 0) { add(ss[i + 1], pts[i + 1].u, false); continue; }
            if ((g0 < 0) !== (g1 < 0) && g1 !== 0) {
                const s = solveRoot((s) => { const p = pointAt(s, pts[i].u); return p ? g(p) : NaN; }, ss[i], ss[i + 1], g0, g1);
                if (s !== null) add(s, pts[i].u, false);
                continue;
            }
            // A tangent contact: |g| dips to within `tol` between samples
            // without changing sign.
            if (i > 0 && Math.abs(g0) <= Math.abs(gs[i - 1]) && Math.abs(g0) <= Math.abs(g1) && (g0 < 0) === (g1 < 0) && (g0 < 0) === (gs[i - 1] < 0)) {
                const m = minimizeAbs((s) => { const p = pointAt(s, pts[i].u); return p ? Math.abs(g(p)) : Infinity; }, ss[i - 1], ss[i + 1]);
                if (m.value <= tol) add(m.s, pts[i].u, true);
            }
        }
    }
    return out;
}

/** The copies of a circle round a closed band that the sampled curve can reach. */
function closedCopies(arc: DevelopedArc, pts: ReadonlyArray<{ u: number }>): number[] {
    let lo = Infinity, hi = -Infinity;
    for (const p of pts) { lo = Math.min(lo, p.u); hi = Math.max(hi, p.u); }
    // The circle's `u` reach is at most its radius over the narrowest
    // developed width of one period; two periods either side is ample for
    // any circle the band can hold, and a copy the curve cannot reach adds
    // no root.
    const span = 2;
    const out: number[] = [];
    for (let k = Math.floor(lo - arc.center[0]) - span; k <= Math.ceil(hi - arc.center[0]) + span; k++) out.push(k);
    return out;
}

/** A sign change of `f` on `[a, b]` solved to rounding (Illinois). */
function solveRoot(f: (s: number) => number, a: number, b: number, fa: number, fb: number): number | null {
    let lo = a, hi = b, flo = fa, fhi = fb;
    let side = 0;
    for (let i = 0; i < ROOT_STEPS; i++) {
        let m = (lo * fhi - hi * flo) / (fhi - flo);
        if (!(m > lo && m < hi)) m = 0.5 * (lo + hi);
        const fm = f(m);
        if (!Number.isFinite(fm)) return null;
        if (fm === 0) return m;
        if ((fm < 0) === (flo < 0)) {
            lo = m; flo = fm;
            if (side === -1) fhi /= 2;
            side = -1;
        } else {
            hi = m; fhi = fm;
            if (side === 1) flo /= 2;
            side = 1;
        }
        if (!(hi - lo > FLOAT64_EPSILON * Math.max(1, Math.abs(hi)))) break;
    }
    return Math.abs(flo) <= Math.abs(fhi) ? lo : hi;
}

/** The minimum of a unimodal `f` on `[a, b]` (golden section). */
function minimizeAbs(f: (s: number) => number, a: number, b: number): { s: number; value: number } {
    const phi = (Math.sqrt(5) - 1) / 2;
    let lo = a, hi = b;
    for (let k = 0; k < 80; k++) {
        const x1 = hi - phi * (hi - lo), x2 = lo + phi * (hi - lo);
        if (f(x1) <= f(x2)) hi = x2; else lo = x1;
    }
    const s = 0.5 * (lo + hi);
    return { s, value: f(s) };
}

/**
 * A curve given in space (`pointAt(s)`, `s ∈ [0, 1]`) read as a path in
 * its wall's `(u, v)`: each point by the wall's inverse, polished onto
 * `S(u, v)` to rounding (`polishOntoHost`), seeded from the nearest point
 * already read so the path stays on one sheet of `u`. A point farther
 * than `onTol` from the wall reads `null` (the curve does not lie on it).
 * @internal
 */
export function uvPathOnWall(
    surfaceAt: (u: number, v: number) => Vector3,
    host: Face,
    pointAt: (s: number) => Vector3,
    onTol: number,
): (s: number) => readonly [number, number] | null {
    const seen: Array<{ s: number; u: number; v: number }> = [];
    return (s) => {
        const p = pointAt(s);
        let seed: { s: number; u: number; v: number } | null = null;
        for (const e of seen) if (!seed || Math.abs(e.s - s) < Math.abs(seed.s - s)) seed = e;
        let r = seed ? polishOntoHost(surfaceAt, host, p, [seed.u, seed.v]) : null;
        if (!r || !(r.gap <= onTol)) r = polishOntoHost(surfaceAt, host, p);
        if (!r || !(r.gap <= onTol)) return null;
        seen.push({ s, u: r.u, v: r.v });
        return [r.u, r.v];
    };
}

/**
 * K1 for a developed arc and a curve given in space that lies on the
 * arc's wall: {@link crossDevelopedArcWithPath} over the curve read in the
 * wall's `(u, v)` ({@link uvPathOnWall}). `null` when the host has no
 * development, or the curve does not lie on the wall (the caller then
 * takes the generic path).
 * @internal
 */
export function crossDevelopedArcWithCurve(
    arc: DevelopedArcTrim,
    hd: HostDevelopment,
    host: Face,
    pointAt: (s: number) => Vector3,
    tol: number,
): DevelopedPathCrossing[] | null {
    if (!hd.ok || (arc.offset ?? 0) !== 0) return null;
    const onTol = Math.max(tol, TOLERANCES.railSurfaceIncidenceRel * hd.development.scale);
    return crossDevelopedArcWithPath(hd.development, arc.uvCurve, uvPathOnWall(hd.surfaceAt, host, pointAt, onTol), tol);
}

/**
 * ADR-026 4c-X — the stretches of the developed circle `arc` (a full
 * ring) that lie inside its wall's domain, as `[t0, t1]` intervals of its
 * parameter in ring order (`t1` may pass 1: the stretch runs on through
 * the ring's start). The domain's edges are the rails (`v = 0`, `v = 1`)
 * and, on an open band, the end rulings (`u = 0`, `u = 1`); the circle is
 * crossed with each in the development. `'whole'` when the ring is inside
 * with no crossing, `[]` when it is wholly outside, `null` when a point
 * cannot be read.
 * @internal
 */
export function developedRingInDomain(
    dev: AnyDevelopment, arc: DevelopedArc, tol: number,
): Array<[number, number]> | 'whole' | null {
    const paths: Array<(s: number) => readonly [number, number]> = [(s) => [s, 0], (s) => [s, 1]];
    if (!dev.closed) paths.push((s) => [0, s], (s) => [1, s]);
    const ts: number[] = [];
    for (const path of paths) {
        const r = crossDevelopedArcWithPath(dev, arc, path, tol);
        if (!r) return null;
        for (const c of r) ts.push(c.tA);
    }
    ts.sort((a, b) => a - b);
    const cuts: number[] = [];
    for (const t of ts) if (cuts.length === 0 || t - cuts[cuts.length - 1] > TOLERANCES.curveSplitParamInset) cuts.push(t);
    if (cuts.length > 1 && cuts[0] + 1 - cuts[cuts.length - 1] <= TOLERANCES.curveSplitParamInset) cuts.pop();
    // A point with no pre-image (past a torsal wall's table, a cone's
    // apex) is off the wall.
    const inside = (t: number): boolean | null => {
        const uv = ringUV(dev, arc, t);
        if (!uv) return false;
        return uv[1] > 0 && uv[1] < 1 && (dev.closed || (uv[0] > 0 && uv[0] < 1));
    };
    if (cuts.length === 0) {
        const m = inside(0.5);
        if (m === null) return null;
        return m ? 'whole' : [];
    }
    const out: Array<[number, number]> = [];
    for (let i = 0; i < cuts.length; i++) {
        const t0 = cuts[i];
        const t1 = i + 1 < cuts.length ? cuts[i + 1] : cuts[0] + 1;
        const m = inside(((t0 + t1) / 2) % 1);
        if (m === null) return null;
        if (m) out.push([t0, t1]);
    }
    return out;
}

/** The `(u, v)` of the developed circle at `t` (`u` near the center's), or `null` (no pre-image). */
function ringUV(dev: AnyDevelopment, arc: DevelopedArc, t: number): [number, number] | null {
    const f = developedFrameOf(dev, arc.center[0], arc.center[1]);
    if (!f) return null;
    const phi = arc.startAngle + t * arc.sweepAngle + f.frame;
    const inv = undevelopPoint(dev, { x: f.cx + arc.radius * libm.cos(phi), y: f.cy + arc.radius * libm.sin(phi) }, arc.center[0]);
    return inv.ok ? [inv.u, inv.v] : null;
}
