/**
 * Closed forms for a rail pair that is a right circular cylinder or cone:
 * two coaxial circles (or a circle and a point on its axis, a cone's
 * apex) whose rulings run in step, every ruling in one half-plane through
 * the axis. The projection the iterative search finds (a sweep over 97
 * rulings, then Gauss–Newton) is here a few products and one `atan2`.
 *
 * Recognized only when the rails say so to rounding (`MATCH`), so the
 * surface is the one the rails define, not one near it; anything else
 * returns `null` and takes the general path. A caller that needs the
 * surface only to the kernel's resolution (a projection) may ask for the
 * second rail to match to `RESOLUTION_REL` instead (`within`).
 *
 * Pure math, no allocation beyond the frame: this module is on first
 * paint with `RailPairEval`.
 * @internal
 */
import type { Vector3 } from './linear';
import type { ArcCurve } from '../half-edge/EdgeCurve';
import type { RailCurveValue, RailPairProjection, RailPairValue } from './RailPairEval';
import { TOLERANCES } from './KernelTolerances';
import { FLOAT64_EPSILON, RESOLUTION_REL } from './tolerances/basis';
import { hypot2, hypot3 } from './hypot';
import * as libm from './fdlibm';

/** Rounding band of the recognition, relative to the surface's size (or to 1 for unit vectors and angles). */
const MATCH = 1024 * FLOAT64_EPSILON;
const TWO_PI = 2 * Math.PI;
/** How near a closed band's seam (in `u`) a foot is read on both of its rulings: the search's one coarse step (`RailPairEval`). */
const SEAM_REACH = 1 / 96;

/**
 * A rail pair as a surface of revolution of one ruling. The frame is the
 * frame rail's: origin its center, `n` its unit normal, `e` its reference
 * axis, `f = n × e`. Rail `A` at `u` is the circle of radius `rA` at
 * height `zA` at angle `a0 + w·u`; rail `B` likewise (`r = 0`: the apex).
 * @internal
 */
export interface CircularRailPair {
    ox: number; oy: number; oz: number;
    nx: number; ny: number; nz: number;
    ex: number; ey: number; ez: number;
    fx: number; fy: number; fz: number;
    a0: number;
    w: number;
    rA: number; zA: number;
    rB: number; zB: number;
    /** The rulings close round the axis: `u = 0` and `u = 1` are one ruling. */
    full: boolean;
}

/** `x` reduced to `[0, 2π)`. */
function wrap(x: number): number {
    const r = x % TWO_PI;
    return r < 0 ? r + TWO_PI : r;
}

/**
 * The rail pair as a circular cylinder or cone, or `null`. Both rails are
 * read as they are now: a by-value surface moved in place is read again.
 *
 * `within: 'resolution'` also takes a second rail that is off the frame
 * rail's ring by no more than `RESOLUTION_REL` of the surface's size, at
 * any parameter (off its axis, tilted, or out of step in start or sweep):
 * the answer is then the frame rail's surface, which is the stored one to
 * the resolution. A cone or cylinder built from a far apex or an origin
 * far along its axis has its circles' centers that far off by rounding.
 * @internal
 */
export function circularRailPair(s: RailPairValue, within: 'rounding' | 'resolution' = 'rounding'): CircularRailPair | null {
    const a = s.railA, b = s.railB;
    const frame = a.type === 'arc' ? a : b.type === 'arc' ? b : null;
    if (!frame || !(frame.radius > 0)) return null;
    const other = frame === a ? b : a;
    const { center: c, normal: n, refAxis: e } = frame;
    const nl = hypot3(n.x, n.y, n.z), el = hypot3(e.x, e.y, e.z);
    if (Math.abs(nl - 1) > MATCH || Math.abs(el - 1) > MATCH || Math.abs(n.x * e.x + n.y * e.y + n.z * e.z) > MATCH) return null;
    const fx = n.y * e.z - n.z * e.y, fy = n.z * e.x - n.x * e.z, fz = n.x * e.y - n.y * e.x;
    const ring = ringOf(other, c, n, e, fx, fy, fz, frame, within === 'resolution');
    if (!ring) return null;
    const size = frame.radius + ring.r + Math.abs(ring.z);
    if (!(Math.abs(ring.z) > MATCH * size || Math.abs(ring.r - frame.radius) > MATCH * size)) return null;
    const own = { r: frame.radius, z: 0 };
    const [ra, rb] = frame === a ? [own, ring] : [ring, own];
    return {
        ox: c.x, oy: c.y, oz: c.z,
        nx: n.x, ny: n.y, nz: n.z,
        ex: e.x, ey: e.y, ez: e.z,
        fx, fy, fz,
        a0: frame.startAngle,
        w: frame.sweepAngle,
        rA: ra.r, zA: ra.z, rB: rb.r, zB: rb.z,
        full: Math.abs(frame.sweepAngle) >= TWO_PI * (1 - MATCH),
    };
}

/**
 * The other rail as a ring of the frame (radius, height), in step with the
 * frame rail; `null` when it is not one. Strict: each reading to rounding.
 * Loose (`resolution`): the readings' displacements of the rail, summed,
 * within `RESOLUTION_REL` of the size.
 */
function ringOf(
    c: RailCurveValue, o: Vector3, n: Vector3, e: Vector3, fx: number, fy: number, fz: number, frame: ArcCurve, loose: boolean,
): { r: number; z: number } | null {
    if (c.type === 'segment') {
        if (!c.a.equals(c.b)) return null;
        const dx = c.a.x - o.x, dy = c.a.y - o.y, dz = c.a.z - o.z;
        const z = dx * n.x + dy * n.y + dz * n.z;
        const px = dx - z * n.x, py = dy - z * n.y, pz = dz - z * n.z;
        if (hypot3(px, py, pz) > (loose ? RESOLUTION_REL : MATCH) * (frame.radius + Math.abs(z))) return null;
        return { r: 0, z };
    }
    if (c.type !== 'arc' || !(c.radius > 0)) return null;
    const cn = c.normal, ce = c.refAxis;
    const dot = cn.x * n.x + cn.y * n.y + cn.z * n.z;
    const dx = c.center.x - o.x, dy = c.center.y - o.y, dz = c.center.z - o.z;
    const z = dx * n.x + dy * n.y + dz * n.z;
    const size = frame.radius + c.radius + Math.abs(z);
    // Its angle at `u = 0` and its rate, in the frame's angle.
    const cs = libm.cos(c.startAngle), sn = libm.sin(c.startAngle);
    const gx = cn.y * ce.z - cn.z * ce.y, gy = cn.z * ce.x - cn.x * ce.z, gz = cn.x * ce.y - cn.y * ce.x;
    const rx = cs * ce.x + sn * gx, ry = cs * ce.y + sn * gy, rz = cs * ce.z + sn * gz;
    const start = libm.atan2(rx * fx + ry * fy + rz * fz, rx * e.x + ry * e.y + rz * e.z);
    const rate = Math.sign(dot) * c.sweepAngle;
    const off = wrap(start - frame.startAngle);
    // Off the axis; tilted (normal, and its start out of the frame's plane); out of step at u = 0; out of step by u = 1.
    const axisOff = hypot3(dx - z * n.x, dy - z * n.y, dz - z * n.z);
    // The tilt's sine from the cross product: from the dot product, one rounding in `1 − |cos|` reads as √ε.
    const tilt = hypot3(cn.y * n.z - cn.z * n.y, cn.z * n.x - cn.x * n.z, cn.x * n.y - cn.y * n.x), lift = Math.abs(rx * n.x + ry * n.y + rz * n.z);
    const late = Math.min(off, TWO_PI - off), drift = Math.abs(rate - frame.sweepAngle);
    if (loose) {
        if (!(Math.abs(dot) > 0.5)) return null;
        return axisOff + c.radius * (tilt + lift + late + drift) <= RESOLUTION_REL * size ? { r: c.radius, z } : null;
    }
    if (Math.abs(Math.abs(dot) - 1) > MATCH || axisOff > MATCH * size || lift > MATCH) return null;
    if (drift > MATCH * Math.max(1, Math.abs(rate)) || late > MATCH * Math.max(1, Math.abs(frame.startAngle))) return null;
    return { r: c.radius, z };
}

/**
 * One candidate foot: the ruling at angle `delta` from the point's
 * half-plane. The distance is summed from squares that vanish with it
 * (`ρ² + s² − 2ρs·cos Δ` as `(ρ − s)² + 4ρs·sin²(Δ/2)`), so a point on the
 * surface reads a distance to rounding, not to the square root of it.
 */
function onRuling(m: CircularRailPair, rho: number, z: number, delta: number): { v: number; d: number } {
    const dr = m.rB - m.rA, dz = m.zB - m.zA;
    const len2 = dr * dr + dz * dz;
    // (P − A)·(B − A), with e(θ)·(P − O) = ρ cos(θ − φ).
    const t = ((rho * libm.cos(delta) - m.rA) * dr + (z - m.zA) * dz) / len2;
    const v = t < 0 ? 0 : t > 1 ? 1 : t;
    const sr = m.rA + v * dr, sz = m.zA + v * dz;
    const half = libm.sin(delta / 2);
    return { v, d: Math.sqrt((rho - sr) * (rho - sr) + 4 * rho * sr * half * half + (z - sz) * (z - sz)) };
}

/**
 * The closest point of the patch (`u`, `v` in `[0, 1]`) to `p`: the
 * ruling in `p`'s half-plane through the axis when it is in the sweep,
 * and the two end rulings, chosen by distance with the same tie rule as
 * `projectToRailPair` (`tieBand` read only when a tie is possible).
 * @internal
 */
export function projectToCircularRailPair(
    m: CircularRailPair,
    p: Vector3,
    tieBand: () => number,
    near?: { u: number; v: number },
): RailPairProjection {
    const dx = p.x - m.ox, dy = p.y - m.oy, dz = p.z - m.oz;
    const z = dx * m.nx + dy * m.ny + dz * m.nz;
    const qx = dx * m.ex + dy * m.ey + dz * m.ez, qy = dx * m.fx + dy * m.fy + dz * m.fz;
    const rho = hypot2(qx, qy);
    const phi = libm.atan2(qy, qx);
    const sweep = Math.abs(m.w);
    // The point's angle past the start, along the sweep.
    const delta = wrap(m.w >= 0 ? phi - m.a0 : m.a0 - phi);
    const cands: RailPairProjection[] = [];
    const end = (u: number): void => {
        const r = onRuling(m, rho, z, m.w >= 0 ? delta - u * sweep : u * sweep - delta);
        cands.push({ u, v: r.v, dist: r.d });
    };
    if (m.full || delta <= sweep) {
        const r = onRuling(m, rho, z, 0);
        const u = Math.min(1, delta / sweep);
        cands.push({ u, v: r.v, dist: r.d });
        // On a closed band the seam ruling is `u = 0` and `u = 1`: a foot
        // just inside one end has the other end as its twin, which `near`
        // may prefer (the search's other-end start, clamped there).
        if (m.full && u <= SEAM_REACH) end(1);
        if (m.full && u >= 1 - SEAM_REACH) end(0);
    } else {
        // Past the sweep: the foot is on an end ruling.
        end(0);
        end(1);
    }
    let out = cands[0];
    let outTie = near ? Math.abs(out.u - near.u) + Math.abs(out.v - near.v) : 0;
    let band = -1;
    // An upper bound of the band: `railPairScale` is the diagonal of a box
    // of rail points, all within `max r + max |z|` of the frame's origin.
    const bandBound = TOLERANCES.railSurfaceIncidenceRel * 2 * Math.sqrt(3)
        * (Math.max(m.rA, m.rB) + Math.max(Math.abs(m.zA), Math.abs(m.zB)));
    for (let i = 1; i < cands.length; i++) {
        const r = cands[i];
        const tie = near ? Math.abs(r.u - near.u) + Math.abs(r.v - near.v) : 0;
        // A difference past every scale the band can take needs no band.
        if (r.dist - out.dist > bandBound) continue;
        if (out.dist - r.dist > bandBound) { out = r; outTie = tie; continue; }
        if (band < 0) band = tieBand();
        if (r.dist < out.dist - band || (r.dist <= out.dist + band && tie < outTie)) {
            out = r;
            outTie = tie;
        }
    }
    return out;
}

/** How near `|cos|` may come to 1 before a root is left to the iterative solve: there two roots merge and `acos` loses half its digits. */
const TANGENT_COS = 1 - 1048576 * FLOAT64_EPSILON;

/**
 * The ruling of the circular surface `m` that is coplanar with the line
 * `P + λ·D`, as the ruling parameter `x` in `[lo, hi]`: the one root of
 * `g(x) = (S(x) − P) · (D × R(x))` there, with `S(x)` the ruling's start on
 * rail `A` and `R(x)` its vector to rail `B` (`RuledRuledIntersection`'s
 * residual, either way round: swapping the surfaces swaps two columns of
 * the determinant twice).
 *
 * With `e(θ)` the frame's radial direction at `θ = a0 + w·x`, `S − P` is
 * `K + rA·e(θ)` and `R` is `dr·e(θ) + dz·n`, so `g` is linear in `cos θ`
 * and `sin θ`: `g = V·e(θ) + γ`, with `V = dr·(K × D) + rA·dz·(D × n)` and
 * `γ = dz·(K × D)·n`. Its roots are `θ = atan2(V_f, V_e) ± acos(−γ/|V|)`.
 *
 * `null` when no root, or more than one, falls in the bracket, and near a
 * double root (the line touching the surface), where the caller's
 * iterative solve is better conditioned.
 * @internal
 */
export function circularCoplanarRoot(m: CircularRailPair, P: Vector3, D: Vector3, lo: number, hi: number): number | null {
    const kx = m.ox + m.zA * m.nx - P.x, ky = m.oy + m.zA * m.ny - P.y, kz = m.oz + m.zA * m.nz - P.z;
    // K × D, D × n.
    const cx = ky * D.z - kz * D.y, cy = kz * D.x - kx * D.z, cz = kx * D.y - ky * D.x;
    const qx = D.y * m.nz - D.z * m.ny, qy = D.z * m.nx - D.x * m.nz, qz = D.x * m.ny - D.y * m.nx;
    const dr = m.rB - m.rA, dz = m.zB - m.zA;
    const ra = m.rA * dz;
    const vx = dr * cx + ra * qx, vy = dr * cy + ra * qy, vz = dr * cz + ra * qz;
    const alpha = vx * m.ex + vy * m.ey + vz * m.ez;
    const beta = vx * m.fx + vy * m.fy + vz * m.fz;
    const gamma = dz * (cx * m.nx + cy * m.ny + cz * m.nz);
    const rho = hypot2(alpha, beta);
    if (!(rho > 0)) return null;
    const c = -gamma / rho;
    if (!(Math.abs(c) < TANGENT_COS)) return null;
    const phi = libm.atan2(beta, alpha), d = libm.acos(c);
    const period = TWO_PI / Math.abs(m.w);
    const pad = 64 * FLOAT64_EPSILON * Math.max(1, Math.abs(lo), Math.abs(hi));
    const mid = 0.5 * (lo + hi);
    let found: number | null = null;
    for (const theta of [phi + d, phi - d]) {
        const x0 = (theta - m.a0) / m.w;
        const k0 = Math.round((mid - x0) / period);
        for (let k = k0 - 1; k <= k0 + 1; k++) {
            const x = x0 + k * period;
            if (x < lo - pad || x > hi + pad) continue;
            if (found !== null) return null;
            found = x < lo ? lo : x > hi ? hi : x;
        }
    }
    return found;
}

/**
 * {@link circularCoplanarRoot} for a held solve whose residual is `f`:
 * the bracket's end where `f` is zero, else the closed-form root when `f`
 * changes sign across `[lo, hi]`; `null` leaves the solve to iteration.
 * @internal
 */
export function circularHeldRoot(
    m: CircularRailPair, f: (x: number) => number, P: Vector3, D: Vector3, lo: number, hi: number,
): number | null {
    const fa = f(lo), fb = f(hi);
    if (fa === 0) return lo;
    if (fb === 0) return hi;
    if ((fa >= 0) === (fb >= 0)) return null;
    return circularCoplanarRoot(m, P, D, lo, hi);
}
