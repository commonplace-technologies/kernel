/**
 * ADR-026 §4c.2, the `torsal` row — the forward development of a general
 * developable rail-pair surface, by quadrature. The first half of slice
 * 4c-T (the bracketed inverse, and decals on these hosts, are the second).
 *
 * `RuledDevelopment` recognizes the right circular cylinder and cone and
 * develops them in closed form. Every other developable rail pair —
 * oblique cylinders and cones, cylinders and cones over Bézier rails,
 * Lang–Röschel `developable-bezier` patches — is `torsal`: developable
 * (`det[A′, B′, B − A] ≡ 0`), but with no closed form. Its development is
 * the ADR's one general formula,
 *
 *     D(u, v) = X(u) + v·ℓ(u)·e(ψ(u) + β(u)),
 *     X′ = |A′|·e(ψ),   ψ′ = κ_g·|A′|,
 *
 * with `e(θ) = (cos θ, sin θ)`, `ℓ = |B − A|`, `β` the angle from `A′` to
 * the ruling `B − A` in the tangent plane, and `κ_g` the geodesic
 * curvature of rail A on the surface. The closed forms are this formula
 * integrated by hand for constant-speed arc rails.
 *
 * ## Orientation
 *
 * The tangent plane is oriented by the chart normal `n = S_u × S_v =
 * A′ × (B − A)` at `v = 0`, so `β ∈ (0, π)` and `D` is orientation-
 * preserving: the developed `(u, v)` square is counter-clockwise, as in
 * `RuledDevelopment` with no outward sample (`σ = +1`).
 *
 * ## Numerics
 *
 * `(X, ψ)` and the two rails' arc lengths are integrated with classical
 * RK4 on a uniform `u` grid, doubling the step count until the endpoint
 * state agrees with the previous pass to `TORSAL_REL · scale` (a
 * Richardson-style convergence test; RK4's error falls as `h⁴`). The
 * converged nodes are the table. Between nodes `X` and `ψ` are cubic
 * Hermite — both derivatives are known at every node — so interpolation
 * keeps the same order. Rail derivatives are finite differences of the
 * kernel's own rail samplers (second-order, one-sided at the ends so no
 * sample leaves `[0, 1]`): the rails are smooth, and the resulting error
 * sits orders of magnitude below any chord budget.
 *
 * ## Failure is typed
 *
 * A collapsed ruling or a degenerate tangent plane (`|A′ × (B − A)|`
 * vanishing — the edge of regression, a cone's apex on the domain) is a
 * typed failure, never a sentinel inside the success type.
 *
 * @see ADR-026 §4c.2
 * @internal
 */
import { say, sentences } from '../messages/say';
import { Vector3 } from './linear';
import { RESIDUAL_REL, magnitudeFor, relativeCoincidenceTolerance, scaleFor } from './ScaleRelativeTolerance';
import { hypot2 } from './hypot';
import * as libm from './fdlibm';

/**
 * Relative convergence tolerance for the table (of the rails' scale).
 * Far below any render or pattern chord budget; above double-precision
 * noise on the finite-difference derivatives.
 */
const TORSAL_REL = RESIDUAL_REL;
/**
 * The torsal test's band on the volume sine `|det[A′, B′, W]|/(|A′||B′||W|)`
 * when derivatives are finite differences: far above their noise (~1e-9),
 * far below any real twist (a hypar's is O(1)).
 */
const TORSAL_TEST_REL = RESIDUAL_REL;
/** Initial and maximum RK4 step counts. */
const MIN_STEPS = 64;
const MAX_STEPS = 1 << 14;
/**
 * Finite-difference steps in `u`: second-order stencils, so the first
 * derivative's error is `~h²·|f‴|` (tiny at `2⁻²⁰`) plus roundoff
 * `~ε·|f|/h`; the second derivative's roundoff grows as `ε·|f|/h²`, so it
 * takes a wider step.
 */
const FD_STEP_1 = 1 / (1 << 20);
const FD_STEP_2 = 1 / (1 << 13);
/** Step for `D_u`, a difference of `D` itself (see {@link torsalPartials}). */
const FD_STEP_PARTIAL = 1 / (1 << 12);

/**
 * A rail pair in SURFACE parameterization: `a(u)` is rail A at `u`,
 * `b(u)` rail B at `u` (its `1 − u` read already applied), `u ∈ [0, 1]`.
 * @internal
 */
export interface TorsalRails {
    a: (u: number) => Vector3;
    b: (u: number) => Vector3;
    /**
     * Where `a` and `b` are measured from, when not the world origin: rails
     * far from the origin sampled relative to a point near them carry
     * their own size's rounding, not the coordinates'. Surface points
     * come back in world coordinates.
     */
    origin?: Vector3;
}

/**
 * A rail pair with the difference steps its samples can carry. A sampler's output is rounded to its coordinates' ulp, so far
 * from the origin a difference over a fixed step reads that rounding as
 * shape: at 4.5e6 a 5 m cylinder's curvature came out 5e-4 off. The noise
 * relative to the rails' size grows as `k = max(1, magnitude / scale)`;
 * the steps grow with it. A first difference balances truncation against
 * roundoff at `k^⅓`; a second difference would at `k^¼`, but the one-sided
 * stencils at an open rail's ends carry about ten times the truncation of
 * the central one, and `k^⅙` measured best there (a 5 m cylinder's κ within
 * 5e-5 from the origin to 4.5e6, against 3e-4 at `k^¼` and 5e-4 fixed). At
 * `k = 1`, which is every part near the origin, they are the fixed steps.
 */
interface SampledRails extends TorsalRails {
    h1: number;
    h2: number;
    hp: number;
}

/** The widest difference step: the one-sided stencils' 3h stays well inside [0, 1]. */
const FD_STEP_MAX = 1 / (1 << 6);

function sampledRails(rails: TorsalRails, k: number): SampledRails {
    return {
        a: rails.a,
        b: rails.b,
        origin: rails.origin,
        h1: Math.min(FD_STEP_MAX, FD_STEP_1 * libm.cbrt(k)),
        h2: Math.min(FD_STEP_MAX, FD_STEP_2 * Math.pow(k, 1 / 6)),
        hp: Math.min(FD_STEP_MAX, FD_STEP_PARTIAL * Math.pow(k, 1 / 6)),
    };
}

/**
 * The developed table of a torsal surface.
 * @internal
 */
export interface TorsalDevelopment {
    class: 'torsal';
    /** Always `+1`: the chart normal `S_u × S_v` is the front (no outward sample). */
    sigma: 1;
    /** Both rails are self-loops: `u` wraps, and `D(u + 1) = T(D(u))` for a rigid motion `T`. */
    closed: boolean;
    /** The rails' AABB diagonal — the tolerance anchor. */
    scale: number;
    /**
     * The largest normal curvature over the surface (the non-zero
     * principal curvature, sampled): the ring tessellation's `κ_max`.
     */
    maxNormalCurvature: number;
    /** Developed lengths of rail A (v = 0) and rail B (v = 1). */
    railALength: number;
    railBLength: number;
    /** Table nodes (uniform in `u`), for sampling developed rails. */
    nodes: number;
    /** @internal table data */
    readonly table: TorsalTable;
}

/** @internal */
interface TorsalTable {
    n: number;
    x: Float64Array;
    y: Float64Array;
    psi: Float64Array;
    /** |A′| at each node (X′ = |A′|·e(ψ)). */
    speed: Float64Array;
    /** ψ′ at each node. */
    dpsi: Float64Array;
    /** ℓ(u) and β(u) at each node (for the ruling at a node). */
    ell: Float64Array;
    beta: Float64Array;
    rails: SampledRails;
}

/**
 * Why a torsal development could not be built.
 * @internal
 */
export type TorsalFailure =
    | { ok: false; reason: 'degenerate'; detail: string }
    | { ok: false; reason: 'rulings-cross'; detail: string }
    | { ok: false; reason: 'not-torsal'; detail: string }
    | { ok: false; reason: 'no-convergence'; detail: string };

/** @internal */
export type TorsalResult = { ok: true; development: TorsalDevelopment } | TorsalFailure;

// ─── Derivatives ────────────────────────────────────────────────

/** Second-order first derivative, staying inside [0, 1]. */
function d1(f: (u: number) => Vector3, u: number, h: number): Vector3 {
    if (u - h < 0) {
        return f(u).multiplyScalar(-3).addScaledVector(f(u + h), 4).addScaledVector(f(u + 2 * h), -1).divideScalar(2 * h);
    }
    if (u + h > 1) {
        return f(u).multiplyScalar(3).addScaledVector(f(u - h), -4).addScaledVector(f(u - 2 * h), 1).divideScalar(2 * h);
    }
    return f(u + h).sub(f(u - h)).divideScalar(2 * h);
}

/** Second-order second derivative, staying inside [0, 1]. */
function d2(f: (u: number) => Vector3, u: number, h: number): Vector3 {
    if (u - h < 0) {
        return f(u).multiplyScalar(2).addScaledVector(f(u + h), -5).addScaledVector(f(u + 2 * h), 4)
            .addScaledVector(f(u + 3 * h), -1).divideScalar(h * h);
    }
    if (u + h > 1) {
        return f(u).multiplyScalar(2).addScaledVector(f(u - h), -5).addScaledVector(f(u - 2 * h), 4)
            .addScaledVector(f(u - 3 * h), -1).divideScalar(h * h);
    }
    return f(u + h).addScaledVector(f(u), -2).add(f(u - h)).divideScalar(h * h);
}

/** Local geometry at `u`: rail speeds, ψ′, ruling length and angle. */
interface Local {
    speedA: number;
    speedB: number;
    dpsi: number;
    ell: number;
    beta: number;
    /** |A′ × W| / (|A′|·|W|): the sine of the rail/ruling angle. */
    sin: number;
}

function local(rails: SampledRails, u: number): Local {
    const a1 = d1(rails.a, u, rails.h1);
    const a2 = d2(rails.a, u, rails.h2);
    const b1 = d1(rails.b, u, rails.h1);
    const w = rails.b(u).sub(rails.a(u));
    const n = new Vector3().crossVectors(a1, w);
    const speedA = a1.length();
    const ell = w.length();
    const nLen = n.length();
    const sin = speedA > 0 && ell > 0 ? nLen / (speedA * ell) : 0;
    // β: from A′ to W, counter-clockwise about n (so in (0, π)).
    const beta = libm.atan2(nLen, a1.dot(w));
    // κ_g·|A′| = A″·(n̂ × A′) / |A′|².
    let dpsi = 0;
    if (nLen > 0 && speedA > 0) {
        const nh = n.divideScalar(nLen);
        dpsi = a2.dot(new Vector3().crossVectors(nh, a1)) / (speedA * speedA);
    }
    return { speedA, speedB: b1.length(), dpsi, ell, beta, sin };
}

// ─── Build ──────────────────────────────────────────────────────

/** State integrated along u: X, ψ, and the two rails' arc lengths. */
type State = [number, number, number, number, number];

function deriv(rails: SampledRails, u: number, s: State): State {
    const l = local(rails, u);
    return [l.speedA * libm.cos(s[2]), l.speedA * libm.sin(s[2]), l.dpsi, l.speedA, l.speedB];
}

function rk4(rails: SampledRails, steps: number): State[] {
    const h = 1 / steps;
    const out: State[] = [[0, 0, 0, 0, 0]];
    let s: State = [0, 0, 0, 0, 0];
    for (let i = 0; i < steps; i++) {
        const u = i * h;
        const k1 = deriv(rails, u, s);
        const k2 = deriv(rails, u + h / 2, s.map((v, j) => v + (h / 2) * k1[j]) as State);
        const k3 = deriv(rails, u + h / 2, s.map((v, j) => v + (h / 2) * k2[j]) as State);
        const k4 = deriv(rails, u + h, s.map((v, j) => v + h * k3[j]) as State);
        s = s.map((v, j) => v + (h / 6) * (k1[j] + 2 * k2[j] + 2 * k3[j] + k4[j])) as State;
        out.push(s);
    }
    return out;
}

/**
 * Build the developed table of a torsal rail pair. The caller has
 * already established that the pair IS developable (the torsal test, or
 * a face kind developable by construction); this integrates it.
 * @internal
 */
export function developTorsal(input: TorsalRails, opts: { closed?: boolean } = {}): TorsalResult {
    let rails = sampledRails(input, 1);
    const probe: Vector3[] = [];
    for (let i = 0; i <= 16; i++) { probe.push(rails.a(i / 16), rails.b(i / 16)); }
    if (probe.some((p) => !Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isFinite(p.z))) {
        return { ok: false, reason: 'degenerate', detail: /* internal */ 'a rail evaluates to a non-finite point' };
    }
    const scale = scaleFor(probe);
    if (!(scale > 0)) return { ok: false, reason: 'degenerate', detail: /* internal */ 'the rails have no extent' };
    rails = sampledRails(input, Math.max(1, magnitudeFor(probe) / scale));

    // The tangent plane must exist along rail A: no collapsed ruling, no
    // ruling tangent to the rail (the edge of regression). And the
    // rulings must not cross between the rails: along a ruling
    // `S_u × S_v = (1 − v)·(A′ × W) + v·(B′ × W)`, two parallel vectors on a
    // torsal surface, so it vanishes inside the band iff they point
    // opposite ways.
    let maxNormalCurvature = 0;
    for (let i = 0; i <= 64; i++) {
        const u = i / 64;
        const l = local(rails, u);
        if (!(l.ell > scale * TORSAL_REL) || !(l.sin > TORSAL_REL)) {
            return { ok: false, reason: 'degenerate', detail: /* internal */ `no tangent plane at u = ${u}` };
        }
        const w = rails.b(u).sub(rails.a(u));
        const a1 = d1(rails.a, u, rails.h1), b1 = d1(rails.b, u, rails.h1);
        const n0 = new Vector3().crossVectors(a1, w);
        const n1 = new Vector3().crossVectors(b1, w);
        // The torsal test itself, det[A′, B′, W] = 0, normalized to a
        // volume sine. The closed-form classifier runs it exactly on arc
        // and line rails; this screens every other rail (Bézier) at a
        // finite-difference-aware band.
        const vol = Math.abs(a1.dot(new Vector3().crossVectors(b1, w)));
        const norm = a1.length() * b1.length() * w.length();
        if (norm > 0 && vol / norm > TORSAL_TEST_REL) {
            return { ok: false, reason: 'not-torsal', detail: /* internal */ `the surface is not developable near u = ${u} (residual ${vol / norm})` };
        }
        if (!(n0.dot(n1) > 0)) {
            return { ok: false, reason: 'rulings-cross', detail: /* internal */ `the rulings meet between the rails near u = ${u}` };
        }
        maxNormalCurvature = Math.max(maxNormalCurvature, normalCurvature(rails, u, 0), normalCurvature(rails, u, 1));
    }

    let steps = MIN_STEPS;
    let prev = rk4(rails, steps);
    for (;;) {
        const next = rk4(rails, steps * 2);
        const a = prev[prev.length - 1];
        const b = next[next.length - 1];
        const err = Math.max(hypot2(a[0] - b[0], a[1] - b[1]), Math.abs(a[2] - b[2]) * scale);
        steps *= 2;
        prev = next;
        if (err <= TORSAL_REL * scale) break;
        if (steps >= MAX_STEPS) {
            return { ok: false, reason: 'no-convergence', detail: /* internal */ `table did not converge (err ${err})` };
        }
    }

    const n = steps + 1;
    const table: TorsalTable = {
        n,
        x: new Float64Array(n), y: new Float64Array(n), psi: new Float64Array(n),
        speed: new Float64Array(n), dpsi: new Float64Array(n),
        ell: new Float64Array(n), beta: new Float64Array(n),
        rails,
    };
    for (let i = 0; i < n; i++) {
        const l = local(rails, i / steps);
        table.x[i] = prev[i][0];
        table.y[i] = prev[i][1];
        table.psi[i] = prev[i][2];
        table.speed[i] = l.speedA;
        table.dpsi[i] = l.dpsi;
        table.ell[i] = l.ell;
        table.beta[i] = l.beta;
    }
    const last = prev[prev.length - 1];
    return {
        ok: true,
        development: {
            class: 'torsal', sigma: 1, closed: opts.closed ?? false, scale, maxNormalCurvature,
            railALength: last[3], railBLength: last[4], nodes: n, table,
        },
    };
}

// ─── Evaluate ───────────────────────────────────────────────────

/** Cubic Hermite on [0, 1] with node spacing `h`. */
function hermite(p0: number, p1: number, m0: number, m1: number, t: number, h: number): number {
    const t2 = t * t, t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * p0 + (t3 - 2 * t2 + t) * h * m0 + (-2 * t3 + 3 * t2) * p1 + (t3 - t2) * h * m1;
}

/**
 * The cosine and sine of each node's `ψ` and of its ruling's angle `ψ + β`,
 * read once per table (`libm`'s, so the same bits as reading them at each
 * use): a point read off the development asks for them at every node it
 * scans.
 */
interface NodeAngles { cosPsi: Float64Array; sinPsi: Float64Array; cosRuling: Float64Array; sinRuling: Float64Array }
const nodeAngleTables = new WeakMap<TorsalTable, NodeAngles>();

function nodeAngles(t: TorsalTable): NodeAngles {
    let a = nodeAngleTables.get(t);
    if (a) return a;
    a = { cosPsi: new Float64Array(t.n), sinPsi: new Float64Array(t.n), cosRuling: new Float64Array(t.n), sinRuling: new Float64Array(t.n) };
    for (let i = 0; i < t.n; i++) {
        let sc = libm.sinCos(t.psi[i]);
        a.sinPsi[i] = sc[0]; a.cosPsi[i] = sc[1];
        sc = libm.sinCos(t.psi[i] + t.beta[i]);
        a.sinRuling[i] = sc[0]; a.cosRuling[i] = sc[1];
    }
    nodeAngleTables.set(t, a);
    return a;
}

/** `X(u)` and `ψ(u)` for `u ∈ [0, 1]`, by Hermite between table nodes. */
function frameAt(t: TorsalTable, u: number): { x: number; y: number; psi: number } {
    const steps = t.n - 1;
    const h = 1 / steps;
    const i = Math.min(steps - 1, Math.max(0, Math.floor(u * steps)));
    const s = (u - i * h) / h;
    const na = nodeAngles(t);
    const c0 = na.cosPsi[i], s0 = na.sinPsi[i];
    const c1 = na.cosPsi[i + 1], s1 = na.sinPsi[i + 1];
    return {
        x: hermite(t.x[i], t.x[i + 1], t.speed[i] * c0, t.speed[i + 1] * c1, s, h),
        y: hermite(t.y[i], t.y[i + 1], t.speed[i] * s0, t.speed[i + 1] * s1, s, h),
        psi: hermite(t.psi[i], t.psi[i + 1], t.dpsi[i], t.dpsi[i + 1], s, h),
    };
}

/** `D(u, v)` on the base period, `u ∈ [0, 1]` (clamped). */
function basePoint(t: TorsalTable, u: number, v: number): { x: number; y: number } {
    const uu = Math.min(1, Math.max(0, u));
    const f = frameAt(t, uu);
    // The ruling at u itself: exact, not interpolated.
    const l = local(t.rails, uu);
    const ang = f.psi + l.beta;
    return { x: f.x + v * l.ell * libm.cos(ang), y: f.y + v * l.ell * libm.sin(ang) };
}

/**
 * An open band's development continued past its end ruling `u = end` as
 * the plane beyond it: `D(u, v) = D(end, 0) + v·r + (u − end)·L·n̂`, with
 * `r` the developed end ruling, `n̂` the unit normal to it on the side `u`
 * grows to, and `L` the normal part of `X′(end)`. Affine, so one-to-one
 * onto that half-plane, and equal to `D` along the ruling itself. It
 * places a point off the wall (the center of a circle that runs on to
 * this wall from the one across the ruling); nothing on the wall is read
 * through it.
 */
interface Beyond { end: 0 | 1; p0: { x: number; y: number }; r: { x: number; y: number }; n: { x: number; y: number }; len: number }

function beyondFrame(t: TorsalTable, end: 0 | 1): Beyond {
    const p0 = basePoint(t, end, 0);
    const p1 = basePoint(t, end, 1);
    const r = { x: p1.x - p0.x, y: p1.y - p0.y };
    const i = end === 1 ? t.n - 1 : 0;
    const du = { x: t.speed[i] * libm.cos(t.psi[i]), y: t.speed[i] * libm.sin(t.psi[i]) };
    const rl = hypot2(r.x, r.y);
    let n = { x: -r.y / rl, y: r.x / rl };
    if (n.x * du.x + n.y * du.y < 0) n = { x: -n.x, y: -n.y };
    return { end, p0, r, n, len: n.x * du.x + n.y * du.y };
}

function beyondPoint(b: Beyond, u: number, v: number): { x: number; y: number } {
    const s = (u - b.end) * b.len;
    return { x: b.p0.x + v * b.r.x + s * b.n.x, y: b.p0.y + v * b.r.y + s * b.n.y };
}

/**
 * The inverse of an open band's development past its end rulings
 * ({@link beyondFrame}): the `(u, v)` of a developed point beyond one of
 * them, `u < 0` or `u > 1`; `null` on a closed band, or for a point
 * between the two end rulings' lines on neither side.
 * @internal
 */
export function undevelopTorsalBeyond(dev: TorsalDevelopment, p: { x: number; y: number }): { u: number; v: number } | null {
    if (dev.closed) return null;
    for (const end of [1, 0] as const) {
        const b = beyondFrame(dev.table, end);
        if (!(b.len > 0)) continue;
        const wx = p.x - b.p0.x, wy = p.y - b.p0.y;
        const s = (wx * b.n.x + wy * b.n.y) / b.len;
        if (end === 1 ? !(s > 0) : !(s < 0)) continue;
        const v = (wx * b.r.x + wy * b.r.y) / (b.r.x * b.r.x + b.r.y * b.r.y);
        return { u: end + s, v };
    }
    return null;
}

/**
 * The period of a closed band: `D(u + 1) = T(D(u))` with
 * `T(p) = X(1) + R(Δψ)·p` (`X(0) = 0`, `ψ(0) = 0`). Applied `k` times
 * (negative `k` inverts it).
 */
function applyPeriod(t: TorsalTable, p: { x: number; y: number }, k: number): { x: number; y: number } {
    const n = t.n - 1;
    const tx = t.x[n], ty = t.y[n];
    const c = libm.cos(t.psi[n]), s = libm.sin(t.psi[n]);
    let { x, y } = p;
    for (let i = 0; i < k; i++) {
        [x, y] = [tx + c * x - s * y, ty + s * x + c * y];
    }
    for (let i = 0; i < -k; i++) {
        const dx = x - tx, dy = y - ty;
        [x, y] = [c * dx + s * dy, -s * dx + c * dy];
    }
    return { x, y };
}

/**
 * `D(u, v)`. Exact at the table's tolerance: `X`, `ψ` by Hermite between
 * nodes, the ruling's length and angle evaluated at `u` itself. On a
 * closed band any real `u` is accepted (the period is a rigid motion);
 * on an open band a `u` past an end ruling is the plane beyond that
 * ruling ({@link beyondFrame}): where a circle drawn across the ruling
 * from the wall next door has its center.
 * @internal
 */
export function developTorsalPoint(dev: TorsalDevelopment, u: number, v: number): { x: number; y: number } {
    if (!dev.closed && (u < 0 || u > 1)) return beyondPoint(beyondFrame(dev.table, u > 1 ? 1 : 0), u, v);
    if (!dev.closed || (u >= 0 && u <= 1)) return basePoint(dev.table, u, v);
    const k = Math.floor(u);
    return applyPeriod(dev.table, basePoint(dev.table, u - k, v), k);
}

// ─── Surface geometry ───────────────────────────────────────────

/** `S(u, v) = (1 − v)·a(u) + v·b(u)`. */
function surfacePoint(rails: SampledRails, u: number, v: number): Vector3 {
    const p = rails.a(u).multiplyScalar(1 - v).addScaledVector(rails.b(u), v);
    return rails.origin ? p.add(rails.origin) : p;
}

/**
 * The non-zero principal curvature at `(u, v)`. A developable surface has
 * `K = 0` and `M = N = 0` (the normal is constant along a ruling), so the
 * other principal curvature is `L·G / (EG − F²)`.
 */
function normalCurvature(rails: SampledRails, u: number, v: number): number {
    const su = d1(rails.a, u, rails.h1).multiplyScalar(1 - v).addScaledVector(d1(rails.b, u, rails.h1), v);
    const suu = d2(rails.a, u, rails.h2).multiplyScalar(1 - v).addScaledVector(d2(rails.b, u, rails.h2), v);
    const sv = rails.b(u).sub(rails.a(u));
    const n = new Vector3().crossVectors(su, sv);
    const nLen = n.length();
    const E = su.dot(su), F = su.dot(sv), G = sv.dot(sv);
    const det = E * G - F * F;
    if (!(nLen > 0) || !(det > 0)) return 0;
    return Math.abs((suu.dot(n) / nLen) * G / det);
}

/**
 * The non-zero principal curvature at `(u, v)`, signed against the FRONT
 * normal: negative when the surface curves away from its front (a
 * cylinder seen from outside), so the center of curvature lies at
 * `S + N/κ`. `u` is wrapped on a closed band.
 * @internal
 */
export function torsalSignedNormalCurvature(dev: TorsalDevelopment, u: number, v: number): number {
    const r = dev.table.rails;
    const uu = wrapU(dev, u);
    const su = d1(r.a, uu, r.h1).multiplyScalar(1 - v).addScaledVector(d1(r.b, uu, r.h1), v);
    const suu = d2(r.a, uu, r.h2).multiplyScalar(1 - v).addScaledVector(d2(r.b, uu, r.h2), v);
    const sv = r.b(uu).sub(r.a(uu));
    const n = new Vector3().crossVectors(su, sv);
    const nLen = n.length();
    const E = su.dot(su), F = su.dot(sv), G = sv.dot(sv);
    const det = E * G - F * F;
    if (!(nLen > 0) || !(det > 0)) return 0;
    return ((suu.dot(n) / nLen) * G) / det;
}

/**
 * The unit FRONT normal `(S_u × S_v) / |S_u × S_v|` at `(u, v)` — the
 * torsal counterpart of `RuledDevelopment.hostFrontNormal`. Zero on a
 * degenerate point. `u` is wrapped on a closed band.
 * @internal
 */
export function torsalFrontNormal(dev: TorsalDevelopment, u: number, v: number): Vector3 {
    const r = dev.table.rails;
    const uu = wrapU(dev, u);
    const su = d1(r.a, uu, r.h1).multiplyScalar(1 - v).addScaledVector(d1(r.b, uu, r.h1), v);
    const sv = r.b(uu).sub(r.a(uu));
    const n = su.cross(sv);
    const len = n.length();
    return len > 0 ? n.divideScalar(len) : n;
}

/**
 * `S(u, v)` on the host, `u` wrapped on a closed band.
 * @internal
 */
export function torsalSurfacePoint(dev: TorsalDevelopment, u: number, v: number): Vector3 {
    return surfacePoint(dev.table.rails, wrapU(dev, u), v);
}

function wrapU(dev: TorsalDevelopment, u: number): number {
    if (!dev.closed) return Math.min(1, Math.max(0, u));
    const w = u - Math.floor(u);
    return w >= 1 ? 0 : w;
}

// ─── Partials ───────────────────────────────────────────────────

/**
 * `D_u`, `D_v` at `(u, v)`. `D_v` is the developed ruling `ℓ·e(ψ + β)`,
 * exact; `D_u` is a central difference of `D` (one-sided at an open
 * band's ends).
 * @internal
 */
export function torsalPartials(
    dev: TorsalDevelopment,
    u: number,
    v: number,
): { du: { x: number; y: number }; dv: { x: number; y: number } } {
    const t = dev.table;
    if (!dev.closed && (u < 0 || u > 1)) {
        const b = beyondFrame(t, u > 1 ? 1 : 0);
        return { du: { x: b.len * b.n.x, y: b.len * b.n.y }, dv: { ...b.r } };
    }
    const uu = wrapU(dev, u);
    const f = frameAt(t, uu);
    const l = local(t.rails, uu);
    let p = developTorsalPoint(dev, u, v);
    // Rotate the base-period frame into u's own period.
    const k = dev.closed ? Math.floor(u) : 0;
    const rot = k * t.psi[t.n - 1];
    const ang = f.psi + l.beta + rot;
    const dv = { x: l.ell * libm.cos(ang), y: l.ell * libm.sin(ang) };
    // D itself carries the rails' finite-difference derivatives (roundoff
    // ~1e-11 relative), so a second difference over it takes a wider step:
    // truncation ~(h²/6)·|D‴|/|D′| ≈ 4e-7 at h = 2⁻¹², noise ~1e-11/h.
    const h = t.rails.hp;
    let lo = u - h, hi = u + h;
    if (!dev.closed) { lo = Math.max(0, lo); hi = Math.min(1, hi); }
    const pl = lo === u ? p : developTorsalPoint(dev, lo, v);
    const ph = hi === u ? p : developTorsalPoint(dev, hi, v);
    p = { x: (ph.x - pl.x) / (hi - lo), y: (ph.y - pl.y) / (hi - lo) };
    return { du: p, dv };
}

// ─── Inverse ────────────────────────────────────────────────────

/**
 * A root of `f` in `[a, b]`, where `f(a)` and `f(b)` differ in sign, to
 * within `tol`: false position with the Illinois change (the end that has
 * stayed put twice has its value halved, so neither end sticks), and a
 * bisection whenever the bracket has not halved over the last two steps,
 * so it never does worse than bisection.
 */
function rootInBracket(f: (x: number) => number, a: number, b: number, fa: number, fb: number, tol: number): number {
    let kept: 'a' | 'b' | null = null;
    let widthBefore = Infinity, widthBeforeThat = Infinity;
    for (let iter = 0; iter < 200; iter++) {
        const width = Math.abs(b - a);
        if (width <= tol) break;
        let x = (a * fb - b * fa) / (fb - fa);
        if (!(x > Math.min(a, b) && x < Math.max(a, b)) || width > 0.5 * widthBeforeThat) x = 0.5 * (a + b);
        widthBeforeThat = widthBefore; widthBefore = width;
        if (x === a || x === b) break;
        const fx = f(x);
        if (fx === 0) return x;
        if ((fx < 0) === (fb < 0)) {
            b = x; fb = fx;
            if (kept === 'a') fa *= 0.5;
            kept = 'a';
        } else {
            a = x; fa = fx;
            if (kept === 'b') fb *= 0.5;
            kept = 'b';
        }
    }
    return Math.abs(fa) < Math.abs(fb) ? a : b;
}

/**
 * `D⁻¹(p)`: the `(u, v)` whose developed ruling passes through `p`. The
 * rulings are scanned at the table nodes for a sign change of
 * `e(ψ + β) × (p − X)`, each bracket refined against the exact
 * ruling, and the candidate with `v ∈ [0, 1]` nearest `nearU` kept. On a
 * closed band the neighboring periods are searched too, so the result is
 * UNWRAPPED about `nearU`.
 * @internal
 */
export function undevelopTorsal(
    dev: TorsalDevelopment,
    p: { x: number; y: number },
    nearU: number = 0.5,
): { ok: true; u: number; v: number } | { ok: false; reason: 'non-finite' | 'outside-domain' } {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isFinite(nearU)) return { ok: false, reason: 'non-finite' };
    const t = dev.table;
    const steps = t.n - 1;
    const tolV = RESIDUAL_REL;
    const ks = dev.closed ? [Math.floor(nearU) - 1, Math.floor(nearU), Math.floor(nearU) + 1] : [0];
    let best: { u: number; v: number } | null = null;
    for (const k of ks) {
        const q = dev.closed ? applyPeriod(t, p, -k) : p;
        const na = nodeAngles(t);
        const nodeF = (i: number) => na.cosRuling[i] * (q.y - t.y[i]) - na.sinRuling[i] * (q.x - t.x[i]);
        const exact = (u: number) => {
            const f = frameAt(t, u);
            const a = f.psi + local(t.rails, u).beta;
            return libm.cos(a) * (q.y - f.y) - libm.sin(a) * (q.x - f.x);
        };
        let fPrev = nodeF(0);
        for (let i = 1; i <= steps; i++) {
            const fCur = nodeF(i);
            if (fPrev === 0 || fPrev * fCur < 0 || (i === steps && fCur === 0)) {
                const a = (i - 1) / steps, b = i / steps;
                const fa = exact(a), fb = exact(b);
                let u: number;
                if (fa === 0) u = a; else if (fb === 0) u = b;
                else if (fa * fb < 0) u = rootInBracket(exact, a, b, fa, fb, RESIDUAL_REL * RESIDUAL_REL);
                else { fPrev = fCur; continue; }
                const f = frameAt(t, u);
                const l = local(t.rails, u);
                const ang = f.psi + l.beta;
                const v = ((q.x - f.x) * libm.cos(ang) + (q.y - f.y) * libm.sin(ang)) / l.ell;
                if (v >= -tolV && v <= 1 + tolV) {
                    const cand = { u: u + k, v: Math.min(1, Math.max(0, v)) };
                    if (!best || Math.abs(cand.u - nearU) < Math.abs(best.u - nearU)) best = cand;
                }
            }
            fPrev = fCur;
        }
        // A point on an open band's end ruling, a rounding past it, has no
        // sign change at the last node: read it on that ruling.
        if (!best && !dev.closed) {
            for (const e of [0, 1]) {
                if (!(Math.abs(exact(e)) <= RESIDUAL_REL * dev.scale)) continue;
                const f = frameAt(t, e);
                const l = local(t.rails, e);
                const ang = f.psi + l.beta;
                const v = ((q.x - f.x) * libm.cos(ang) + (q.y - f.y) * libm.sin(ang)) / l.ell;
                if (v >= -tolV && v <= 1 + tolV) best = { u: e, v: Math.min(1, Math.max(0, v)) };
            }
        }
    }
    return best ? { ok: true, ...best } : { ok: false, reason: 'outside-domain' };
}

// ─── Disc admissibility ─────────────────────────────────────────

/**
 * Distance from `c` to the developed curve `u ↦ D(u, v)` over
 * `[u0, u1]`: the nearest table chord, then a golden-section refinement
 * on the exact curve around it.
 */
function distanceToDevelopedCurve(dev: TorsalDevelopment, c: { x: number; y: number }, v: number, u0: number, u1: number): number {
    const steps = Math.max(64, Math.min(4096, Math.ceil((u1 - u0) * (dev.table.n - 1))));
    let bestI = 0, bestD = Infinity;
    for (let i = 0; i <= steps; i++) {
        const p = developTorsalPoint(dev, u0 + ((u1 - u0) * i) / steps, v);
        const d = hypot2(p.x - c.x, p.y - c.y);
        if (d < bestD) { bestD = d; bestI = i; }
    }
    let a = u0 + ((u1 - u0) * Math.max(0, bestI - 1)) / steps;
    let b = u0 + ((u1 - u0) * Math.min(steps, bestI + 1)) / steps;
    const g = (Math.sqrt(5) - 1) / 2;
    const dist = (u: number) => { const p = developTorsalPoint(dev, u, v); return hypot2(p.x - c.x, p.y - c.y); };
    for (let it = 0; it < 60; it++) {
        const x1 = b - g * (b - a), x2 = a + g * (b - a);
        if (dist(x1) < dist(x2)) b = x2; else a = x1;
    }
    return Math.min(bestD, dist((a + b) / 2));
}

/**
 * Does the developed disc of on-surface radius `radius` about `center`
 * fit the torsal host? The same contract as `checkDiscAdmissible`: strict
 * inside, a scale-relative margin clear of both rails, of both boundary
 * rulings on an open band, and of its own periodic copies on a closed
 * band.
 * @internal
 */
export function checkTorsalDiscAdmissible(
    dev: TorsalDevelopment,
    center: readonly [number, number],
    radius: number,
):
    | { ok: true }
    | { ok: false; reason: 'invalid-radius' | 'exits-host-face' | 'wraps-band'; detail: string } {
    const margin = relativeCoincidenceTolerance(dev.scale);
    const [uc, vc] = center;
    if (!Number.isFinite(radius) || !(radius > margin)) {
        return { ok: false, reason: 'invalid-radius', detail: sentences(say('invalid-radius#radius-positive-length')) };
    }
    const exits = (detail: string) => ({ ok: false as const, reason: 'exits-host-face' as const, detail });
    if (!Number.isFinite(uc) || !Number.isFinite(vc) || !(vc > 0 && vc < 1)) return exits(sentences(say('exits-host-face#center-face')));
    if (!dev.closed && !(uc > 0 && uc < 1)) return exits(sentences(say('exits-host-face#center-face')));
    const c = developTorsalPoint(dev, uc, vc);
    const [u0, u1] = dev.closed ? [uc - 1, uc + 1] : [0, 1];
    for (const v of [0, 1]) {
        if (!(distanceToDevelopedCurve(dev, c, v, u0, u1) > radius + margin)) {
            return exits(sentences(say('exits-host-face#crosses-edge')));
        }
    }
    if (dev.closed) {
        for (const k of [-1, 1]) {
            const q = applyPeriod(dev.table, c, k);
            if (!(hypot2(q.x - c.x, q.y - c.y) > 2 * radius + margin)) {
                return {
                    ok: false, reason: 'wraps-band',
                    detail: sentences(say('wraps-band#circle-too-large')),
                };
            }
        }
    } else {
        for (const ue of [0, 1]) {
            const a = developTorsalPoint(dev, ue, 0), b = developTorsalPoint(dev, ue, 1);
            const abx = b.x - a.x, aby = b.y - a.y;
            const tt = Math.max(0, Math.min(1, ((c.x - a.x) * abx + (c.y - a.y) * aby) / (abx * abx + aby * aby)));
            const d = hypot2(c.x - a.x - tt * abx, c.y - a.y - tt * aby);
            if (!(d > radius + margin)) return exits(sentences(say('exits-host-face#crosses-edge')));
        }
    }
    return { ok: true };
}
