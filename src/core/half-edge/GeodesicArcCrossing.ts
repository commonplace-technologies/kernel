/**
 * ADR-026 4c-X on a wall that does not unroll (ADR-108 K1, D7) — where a
 * geodesic circle meets a curve lying on its wall, and which stretches of
 * it lie on the wall.
 *
 * A `geodesic-circle` trim IS its ring: the ends of the geodesics shot
 * from the center for the radius (`math/GeodesicCircle.ts`), each read at
 * its own polar angle, with a certified step count. So the circle's point
 * at curve parameter `t` is `ring(t)` in `(u, v)`, exact to the ring's
 * certificate, and a crossing with another curve on the wall — that
 * curve's `(u, v)` at its own parameter `s`, read by the wall's inverse
 * polished onto `S(u, v)` — solves `ring(t) = path(s)` in the chart, a
 * 2 × 2 Newton seeded where the two `(u, v)` polylines cross. Both are in
 * the one chart every trim uses, so a crossing in `(u, v)` is the crossing
 * on the wall, and Newton settles it to rounding (the derivatives are
 * differences; they only steer).
 *
 * A tangent contact (the curve touches the circle without crossing it) is
 * a local minimum of the distance between the two that falls within
 * `tol`: found from the sampled polylines and polished by Gauss–Newton on
 * the 3D distance.
 *
 * The stretches on the wall are where the ring is inside the domain:
 * `v(t) = 0`, `v(t) = 1` and, on an open band, `u(t) = 0`, `u(t) = 1` are
 * solved along the ring (1D, to rounding).
 *
 * The geodesic analog of `DevelopedArcCrossing` (the developed circle's
 * crossings are read in its development, where it is `|P − C| = r`). In
 * the developed-arc chunk.
 * @internal
 */
import type { Vector3 } from '../math/linear';
import type { Face } from './HalfEdgeMesh';
import type { GeodesicCircleTrim } from './EdgeCurve';
import type { RailAccess } from './DevelopedArcCore';
import { TOLERANCES } from '../math/KernelTolerances';
import { geodesicSurfacePoint, type GeodesicRing } from '../math/GeodesicCircle';
import { geodesicHostSurface, geodesicRingOfTrim, geodesicSubArc } from './GeodesicCircleTrim';
import { uvPathOnWall } from './DevelopedArcCrossing';
import { FLOAT64_EPSILON } from '../math/tolerances/basis';
import { hypot2, hypot3 } from '../math/hypot';

/**
 * A crossing of a geodesic circle with a curve on its wall: the circle's
 * own `t` (`tA`), the curve's parameter `s` (`tB`), and a tangent flag.
 * @internal
 */
export interface GeodesicPathCrossing {
    tA: number;
    tB: number;
    tangent: boolean;
}

/** Samples a curve is read at before its crossings are seeded. */
const PATH_SAMPLES = 96;
/** Newton iterations for one crossing (it converges in a handful). */
const NEWTON_STEPS = 40;
/** Finite-difference step of the Newton Jacobian, in curve parameters. */
const DIFF_STEP = 1 / (1 << 22);
/** A Newton step this small (in curve parameters) has settled to rounding. */
const SETTLE_STEP = 64 * FLOAT64_EPSILON;

/** Is this a full ring (a self-loop's sweep)? */
function isFull(ring: GeodesicRing): boolean {
    return ring.isFull();
}

/** The ring sampled for seeding: `n` uniform curve parameters (the last `t = 1`). */
function ringSamples(ring: GeodesicRing): { ts: number[]; uv: Array<[number, number]> } | null {
    const n = ring.sampleCount(TOLERANCES.geodesicRingCheckRel * ring.spec.radius);
    if (n === null) return null;
    const ts = Array.from({ length: n }, (_, i) => i / (n - 1));
    const uv = ring.uvAt(ts);
    return uv ? { ts, uv } : null;
}

/** `(u, v)` of the ring at `t` (`t` wrapped on a full ring; clamped on an arc). */
function ringAt(ring: GeodesicRing, t: number): [number, number] | null {
    const full = isFull(ring);
    const tt = full ? t - Math.floor(t) : Math.min(1, Math.max(0, t));
    const r = ring.uvAt([tt]);
    if (!r) return null;
    // A full ring read past `t = 1` continues its `u` (it is closed).
    return [r[0][0], r[0][1]];
}

/** The 3D point of the chart at `(u, v)`. */
function chart(ring: GeodesicRing, uv: readonly [number, number]): [number, number, number] {
    const o = [0, 0, 0];
    geodesicSurfacePoint(ring.surface, uv[0], uv[1], o);
    return o as [number, number, number];
}

/** Where segments `p q` and `r s` cross: the parameters along each, or `null`. */
function segmentParams(
    p: readonly number[], q: readonly number[], r: readonly number[], s: readonly number[],
): [number, number] | null {
    const d1x = q[0] - p[0], d1y = q[1] - p[1], d2x = s[0] - r[0], d2y = s[1] - r[1];
    const den = d1x * d2y - d1y * d2x;
    if (den === 0) return null;
    const a = ((r[0] - p[0]) * d2y - (r[1] - p[1]) * d2x) / den;
    const b = ((r[0] - p[0]) * d1y - (r[1] - p[1]) * d1x) / den;
    if (a < 0 || a > 1 || b < 0 || b > 1) return null;
    return [a, b];
}

/**
 * Where the geodesic circle `trim` meets a curve on its wall, given as the
 * curve's `(u, v)` at its parameter `s ∈ [0, 1]` (`null` where it cannot
 * be read). `null` when the ring cannot be evaluated or the curve cannot
 * be read. See the module header.
 * @internal
 */
export function crossGeodesicArcWithPath(
    trim: GeodesicCircleTrim,
    host: Face,
    access: RailAccess,
    uvAt: (s: number) => readonly [number, number] | null,
    tol: number,
): GeodesicPathCrossing[] | null {
    if ((trim.offset ?? 0) !== 0) return null;
    // An ARC is crossed as its whole circle, and each crossing read back
    // on the arc's sweep (one just past an end, by rounding, is that end):
    // a stretch of a circle cut at a rim ends exactly ON the rim, which a
    // test against the arc's own polyline would miss.
    const c = trim.uvCurve;
    if (Math.abs(Math.abs(c.sweepAngle) - 2 * Math.PI) > TOLERANCES.developedFullSweep) {
        const whole = geodesicSubArc(trim, c.startAngle, Math.sign(c.sweepAngle) * 2 * Math.PI);
        const r = crossGeodesicArcWithPath(whole, host, access, uvAt, tol);
        if (!r) return null;
        const k = (2 * Math.PI) / Math.abs(c.sweepAngle);
        const slack = TOLERANCES.curveSplitParamInset;
        const out: GeodesicPathCrossing[] = [];
        for (const x of r) {
            const t = x.tA * k;
            if (t <= 1 + slack) out.push({ ...x, tA: Math.min(1, t) });
            else if (k - t <= slack) out.push({ ...x, tA: 0 });
        }
        return out.sort((x, y) => x.tA - y.tA);
    }
    const ring = geodesicRingOfTrim(trim, host, access);
    if (!ring) return null;
    const closed = ring.surface.closed;
    const full = isFull(ring);
    const rs = ringSamples(ring);
    if (!rs) return null;
    // The curve, sampled, `u` unwrapped along it.
    const ss: number[] = [];
    const path: Array<[number, number]> = [];
    for (let i = 0; i <= PATH_SAMPLES; i++) {
        const s = i / PATH_SAMPLES;
        const uv = uvAt(s);
        if (!uv) return null;
        let u = uv[0];
        if (closed && path.length > 0) u += Math.round(path[path.length - 1][0] - u);
        ss.push(s);
        path.push([u, uv[1]]);
    }
    // The curve's point at `s`, `u` next to `uRef`.
    const pathAt = (s: number, uRef: number): [number, number] | null => {
        const uv = uvAt(Math.min(1, Math.max(0, s)));
        if (!uv) return null;
        return [closed ? uv[0] + Math.round(uRef - uv[0]) : uv[0], uv[1]];
    };
    // On a closed band the curve is tried a period either way of each
    // stretch of the ring it can reach.
    let rLo = Infinity, rHi = -Infinity, pLo = Infinity, pHi = -Infinity;
    for (const [u] of rs.uv) { rLo = Math.min(rLo, u); rHi = Math.max(rHi, u); }
    for (const [u] of path) { pLo = Math.min(pLo, u); pHi = Math.max(pHi, u); }
    const shifts: number[] = [];
    if (closed) for (let k = Math.floor(rLo - pHi) - 1; k <= Math.ceil(rHi - pLo) + 1; k++) shifts.push(k);
    else shifts.push(0);

    const out: GeodesicPathCrossing[] = [];
    const seen: Array<{ t: number; s: number; p: [number, number, number] }> = [];
    // Newton's step in `t` and `s` at which a crossing is settled.
    const settle = SETTLE_STEP;
    const ringN = rs.uv.length;
    const addCrossing = (t: number, s: number, tangent: boolean): void => {
        const tc = full ? t - Math.floor(t) : t;
        if (!full && (tc < -TOLERANCES.curveSplitParamInset || tc > 1 + TOLERANCES.curveSplitParamInset)) return;
        if (s < -TOLERANCES.curveSplitParamInset || s > 1 + TOLERANCES.curveSplitParamInset) return;
        const tA = full ? (tc >= 1 ? 0 : tc) : Math.min(1, Math.max(0, tc));
        const tB = Math.min(1, Math.max(0, s));
        const r = ringAt(ring, tA);
        if (!r) return;
        const p = chart(ring, r);
        for (const e of seen) {
            if (hypot3(p[0] - e.p[0], p[1] - e.p[1], p[2] - e.p[2]) <= tol) return;
        }
        seen.push({ t: tA, s: tB, p });
        out.push({ tA, tB, tangent });
    };

    for (const k of shifts) {
        // 1. Crossings: seeded where the polylines cross, then Newton on
        //    ring(t) − path(s) = 0 in `(u, v)`.
        for (let j = 0; j < PATH_SAMPLES; j++) {
            const p0: [number, number] = [path[j][0] + k, path[j][1]];
            const p1: [number, number] = [path[j + 1][0] + k, path[j + 1][1]];
            const loU = Math.min(p0[0], p1[0]), hiU = Math.max(p0[0], p1[0]);
            const loV = Math.min(p0[1], p1[1]), hiV = Math.max(p0[1], p1[1]);
            for (let i = 0; i + 1 < ringN; i++) {
                const a = rs.uv[i], b = rs.uv[i + 1];
                if (Math.max(a[0], b[0]) < loU || Math.min(a[0], b[0]) > hiU) continue;
                if (Math.max(a[1], b[1]) < loV || Math.min(a[1], b[1]) > hiV) continue;
                const hit = segmentParams(a, b, p0, p1);
                if (!hit) continue;
                const t0 = rs.ts[i] + hit[0] * (rs.ts[i + 1] - rs.ts[i]);
                const s0 = ss[j] + hit[1] * (ss[j + 1] - ss[j]);
                const sol = newtonCross(ring, pathAt, t0, s0, k, settle);
                if (sol) addCrossing(sol.t, sol.s, false);
            }
        }
    }
    // A root where the two curves meet at so small an angle that they
    // part by less than `tol` over the circle (the chord of a circle of
    // radius `r` crossing at angle θ sags `r·θ²/2`) is a touch: Newton
    // settles on a double root too, and two roots closer than `tol` are
    // one point (ADR-108 D4, a tangency within the tolerance).
    const touchSin = Math.sqrt((2 * tol) / ring.spec.radius);
    for (const x of out) {
        if (x.tangent) continue;
        const sin = crossingSine(ring, pathAt, x.tA, x.tB);
        if (sin !== null && sin <= touchSin) x.tangent = true;
    }
    // Two crossings with the curves never more than `tol` apart between
    // them are one touch (ADR-108 D4: a tangency within the tolerance),
    // whichever side of exact tangency the rounding put the circle.
    out.sort((x, y) => x.tB - y.tB);
    for (let i = 0; i + 1 < out.length; i++) {
        const a = out[i], b = out[i + 1];
        if (a.tangent || b.tangent || b.tB - a.tB > 2 / PATH_SAMPLES) continue;
        let dt = b.tA - a.tA;
        if (full) dt -= Math.round(dt);
        const sm = 0.5 * (a.tB + b.tB);
        const m = closestApproach(ring, pathAt, a.tA + 0.5 * dt, sm, 0);
        if (!m || m.dist > tol) continue;
        const tm = full ? m.t - Math.floor(m.t) : Math.min(1, Math.max(0, m.t));
        out.splice(i, 2, { tA: tm >= 1 ? 0 : tm, tB: Math.min(1, Math.max(0, m.s)), tangent: true });
    }
    // 2. Tangent contacts: the curve comes within reach of the ring between
    //    samples without crossing it. (Read in space, where every copy of
    //    the ring round a closed band is the same ring: once, after every
    //    crossing is known, so a crossing is never taken for a touch.)
    const near = { ts: rs.ts, xyz: rs.uv.map((q) => chart(ring, q)) };
    for (let j = 1; j < PATH_SAMPLES; j++) {
        const d = (q: [number, number]) => nearestOnRing(ring, near, q);
        const dm = d(path[j - 1]), d0 = d(path[j]), dp = d(path[j + 1]);
        if (!(d0.dist <= dm.dist && d0.dist <= dp.dist)) continue;
        // Only a near approach can be a contact (the polylines' own sag is
        // far below a sample spacing).
        const spacing = Math.max(segLen(ring, path[j - 1], path[j]), segLen(ring, path[j], path[j + 1]));
        if (d0.dist > Math.max(tol, 0.25 * spacing)) continue;
        const m = closestApproach(ring, pathAt, d0.t, ss[j], 0);
        if (!m || m.dist > tol) continue;
        // A real crossing nearby is not a touch.
        if (out.some((c) => !c.tangent && Math.abs(c.tB - m.s) <= 2 / PATH_SAMPLES)) continue;
        addCrossing(m.t, m.s, true);
    }
    return out.sort((x, y) => x.tA - y.tA);
}

/** The sine of the angle the ring (at `t`) and the curve (at `s`) cross at, in space; `null` where a tangent cannot be read. */
function crossingSine(
    ring: GeodesicRing, pathAt: (s: number, uRef: number) => [number, number] | null, t: number, s: number,
): number | null {
    const r0 = ringAt(ring, t - DIFF_STEP), r1 = ringAt(ring, t + DIFF_STEP);
    if (!r0 || !r1) return null;
    const p0 = pathAt(s - DIFF_STEP, r0[0]), p1 = pathAt(s + DIFF_STEP, r0[0]);
    if (!p0 || !p1) return null;
    const a0 = chart(ring, r0), a1 = chart(ring, r1), b0 = chart(ring, p0), b1 = chart(ring, p1);
    const a = [a1[0] - a0[0], a1[1] - a0[1], a1[2] - a0[2]];
    const b = [b1[0] - b0[0], b1[1] - b0[1], b1[2] - b0[2]];
    const la = norm(a), lb = norm(b);
    if (!(la > 0) || !(lb > 0)) return null;
    const c = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    return norm(c) / (la * lb);
}

/** The 3D length of the chart segment between two `(u, v)`. */
function segLen(ring: GeodesicRing, a: readonly [number, number], b: readonly [number, number]): number {
    const p = chart(ring, a), q = chart(ring, b);
    return hypot3(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
}

/** The ring sample nearest the point at `uv` (3D distance), with its `t`. */
function nearestOnRing(
    ring: GeodesicRing, rs: { ts: number[]; xyz: Array<[number, number, number]> }, uv: readonly [number, number],
): { t: number; dist: number } {
    const p = chart(ring, uv);
    let best = { t: 0, dist: Infinity };
    for (let i = 0; i < rs.xyz.length; i++) {
        const q = rs.xyz[i];
        const d = hypot3(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
        if (d < best.dist) best = { t: rs.ts[i], dist: d };
    }
    return best;
}

/** Newton on `ring(t) − path(s) − (k, 0) = 0` in `(u, v)`. */
function newtonCross(
    ring: GeodesicRing,
    pathAt: (s: number, uRef: number) => [number, number] | null,
    t0: number,
    s0: number,
    k: number,
    settle: number,
): { t: number; s: number } | null {
    let t = t0, s = s0;
    for (let it = 0; it < NEWTON_STEPS; it++) {
        const R = ringAt(ring, t);
        if (!R) return null;
        const P = pathAt(s, R[0] - k);
        if (!P) return null;
        const fu = R[0] - (P[0] + k), fv = R[1] - P[1];
        const Rt = ringAt(ring, t + DIFF_STEP), Rb = ringAt(ring, t - DIFF_STEP);
        const Ps = pathAt(s + DIFF_STEP, R[0] - k), Pb = pathAt(s - DIFF_STEP, R[0] - k);
        if (!Rt || !Rb || !Ps || !Pb) return null;
        const a11 = (Rt[0] - Rb[0]) / (2 * DIFF_STEP), a21 = (Rt[1] - Rb[1]) / (2 * DIFF_STEP);
        const a12 = -(Ps[0] - Pb[0]) / (2 * DIFF_STEP), a22 = -(Ps[1] - Pb[1]) / (2 * DIFF_STEP);
        const det = a11 * a22 - a12 * a21;
        if (!(Math.abs(det) > 0) || !Number.isFinite(det)) return null;
        const dt = -(a22 * fu - a12 * fv) / det;
        const ds = -(-a21 * fu + a11 * fv) / det;
        t += dt;
        s += ds;
        if (!Number.isFinite(t) || !Number.isFinite(s)) return null;
        if (Math.abs(dt) <= settle && Math.abs(ds) <= settle) return { t, s };
    }
    // Not settled to the step: accept when the residual is at rounding.
    const R = ringAt(ring, t);
    const P = R ? pathAt(s, R[0] - k) : null;
    if (!R || !P) return null;
    const gap = hypot2(R[0] - (P[0] + k), R[1] - P[1]);
    return gap <= 64 * FLOAT64_EPSILON * Math.max(1, Math.abs(R[0]), Math.abs(R[1])) ? { t, s } : null;
}

/** Gauss–Newton on the 3D distance between `ring(t)` and `path(s)` (a touch). */
function closestApproach(
    ring: GeodesicRing,
    pathAt: (s: number, uRef: number) => [number, number] | null,
    t0: number,
    s0: number,
    k: number,
): { t: number; s: number; dist: number } | null {
    let t = t0, s = s0;
    const at = (tt: number, sv: number): { r: number[]; R: [number, number] } | null => {
        const R = ringAt(ring, tt);
        if (!R) return null;
        const P = pathAt(sv, R[0] - k);
        if (!P) return null;
        const a = chart(ring, R), b = chart(ring, [P[0] + k, P[1]]);
        return { r: [a[0] - b[0], a[1] - b[1], a[2] - b[2]], R };
    };
    let cur = at(t, s);
    if (!cur) return null;
    for (let it = 0; it < NEWTON_STEPS; it++) {
        const ft = at(t + DIFF_STEP, s), fb = at(t - DIFF_STEP, s);
        const gs = at(t, s + DIFF_STEP), gb = at(t, s - DIFF_STEP);
        if (!ft || !fb || !gs || !gb) break;
        const jt = [0, 1, 2].map((i) => (ft.r[i] - fb.r[i]) / (2 * DIFF_STEP));
        const js = [0, 1, 2].map((i) => (gs.r[i] - gb.r[i]) / (2 * DIFF_STEP));
        const a = jt[0] * jt[0] + jt[1] * jt[1] + jt[2] * jt[2];
        const b = jt[0] * js[0] + jt[1] * js[1] + jt[2] * js[2];
        const c = js[0] * js[0] + js[1] * js[1] + js[2] * js[2];
        const gt = jt[0] * cur.r[0] + jt[1] * cur.r[1] + jt[2] * cur.r[2];
        const gsv = js[0] * cur.r[0] + js[1] * cur.r[1] + js[2] * cur.r[2];
        const det = a * c - b * b;
        if (!(Math.abs(det) > 0)) break;
        const dt = -(c * gt - b * gsv) / det;
        const ds = -(a * gsv - b * gt) / det;
        const next = at(t + dt, s + ds);
        if (!next || !(norm(next.r) < norm(cur.r))) break;
        t += dt;
        s += ds;
        cur = next;
        if (Math.abs(dt) < SETTLE_STEP && Math.abs(ds) < SETTLE_STEP) break;
    }
    return { t, s, dist: norm(cur.r) };
}

function norm(r: readonly number[]): number {
    return hypot3(r[0], r[1], r[2]);
}

/**
 * K1 for a geodesic circle and a curve given in space that lies on its
 * wall: {@link crossGeodesicArcWithPath} over the curve read in the wall's
 * `(u, v)`. `null` when the ring cannot be evaluated or the curve does not
 * lie on the wall (the caller then takes the generic path).
 * @internal
 */
export function crossGeodesicArcWithCurve(
    trim: GeodesicCircleTrim,
    host: Face,
    access: RailAccess,
    pointAt: (s: number) => Vector3,
    tol: number,
): GeodesicPathCrossing[] | null {
    if ((trim.offset ?? 0) !== 0) return null;
    const hs = geodesicHostSurface(host, access);
    const ring = geodesicRingOfTrim(trim, host, access);
    if (!hs || !ring) return null;
    const onTol = Math.max(tol, TOLERANCES.railSurfaceIncidenceRel * ring.surface.scale);
    return crossGeodesicArcWithPath(trim, host, access, uvPathOnWall(hs.surfaceAt, host, pointAt, onTol), tol);
}

/**
 * ADR-026 4c-X on a wall that does not unroll — the stretches of the
 * geodesic circle `trim` (a full ring) inside its wall's domain, as
 * `[t0, t1]` intervals in ring order (`t1` may pass 1). The domain's edges
 * are `v = 0`, `v = 1` and, on an open band, `u = 0`, `u = 1`; each is
 * solved along the ring (`v(t) = 0`, …, to rounding). `'whole'` when the
 * ring is inside with no crossing, `[]` when it is wholly outside, `null`
 * when the ring cannot be evaluated.
 * @internal
 */
export function geodesicRingInDomain(
    trim: GeodesicCircleTrim, host: Face, access: RailAccess,
): Array<[number, number]> | 'whole' | null {
    const ring = geodesicRingOfTrim(trim, host, access);
    if (!ring) return null;
    const rs = ringSamples(ring);
    if (!rs) return null;
    const closed = ring.surface.closed;
    const fns: Array<(uv: readonly [number, number]) => number> = [(uv) => uv[1], (uv) => uv[1] - 1];
    if (!closed) fns.push((uv) => uv[0], (uv) => uv[0] - 1);
    const cuts: number[] = [];
    for (const g of fns) {
        const gs = rs.uv.map(g);
        for (let i = 0; i + 1 < gs.length; i++) {
            const g0 = gs[i], g1 = gs[i + 1];
            if (g0 === 0) { cuts.push(rs.ts[i]); continue; }
            if ((g0 < 0) === (g1 < 0) || g1 === 0) continue;
            const t = solveRoot((t) => { const r = ringAt(ring, t); return r ? g(r) : NaN; }, rs.ts[i], rs.ts[i + 1], g0, g1);
            if (t !== null) cuts.push(t);
        }
    }
    cuts.sort((a, b) => a - b);
    const uniq: number[] = [];
    for (const t of cuts) if (uniq.length === 0 || t - uniq[uniq.length - 1] > TOLERANCES.curveSplitParamInset) uniq.push(t);
    if (uniq.length > 1 && uniq[0] + 1 - uniq[uniq.length - 1] <= TOLERANCES.curveSplitParamInset) uniq.pop();
    const inside = (t: number): boolean | null => {
        const uv = ringAt(ring, t);
        if (!uv) return null;
        return uv[1] > 0 && uv[1] < 1 && (closed || (uv[0] > 0 && uv[0] < 1));
    };
    if (uniq.length === 0) {
        const m = inside(0.5);
        if (m === null) return null;
        return m ? 'whole' : [];
    }
    const out: Array<[number, number]> = [];
    for (let i = 0; i < uniq.length; i++) {
        const t0 = uniq[i];
        const t1 = i + 1 < uniq.length ? uniq[i + 1] : uniq[0] + 1;
        const m = inside(((t0 + t1) / 2) % 1);
        if (m === null) return null;
        if (m) out.push([t0, t1]);
    }
    return out;
}

/** A sign change of `f` on `[a, b]` solved to rounding (Illinois). */
function solveRoot(f: (s: number) => number, a: number, b: number, fa: number, fb: number): number | null {
    let lo = a, hi = b, flo = fa, fhi = fb;
    let side = 0;
    for (let i = 0; i < 200; i++) {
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
