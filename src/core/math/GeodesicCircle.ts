/**
 * ADR-108 D7 — geodesic circles on a rail-pair surface: the points at a
 * fixed on-surface (geodesic) distance from a center, computed by the
 * exponential map.
 *
 * The surface is `S(u, v) = (1 − v)·A(u) + v·B(u)` (the `SurfaceTrim`
 * chart, rail B already read at the surface `u`). A geodesic leaving the
 * center at unit speed in the tangent direction `d` solves, in `(u, v)`,
 *
 *   `S_u·u″ + S_v·v″ + W = κ·N`,   `W = S_uu·u′² + 2·S_uv·u′v′`
 *
 * (`S_vv = 0` on a ruled surface): the acceleration has no tangential
 * part. Projecting onto `S_u` and `S_v` gives the 2×2 system
 * `[E F; F G]·[u″; v″] = −[W·S_u; W·S_v]` — the Christoffel form of the
 * geodesic equations, read straight off the first fundamental form
 * without forming the symbols. It is integrated in arc length with
 * classical RK4 for the radius `r`; the end is the ring point at polar
 * angle `φ` (`φ` measured from `+S_u` at the center, counter-clockwise
 * about the front `S_u × S_v`, as a developed arc's angles are).
 *
 * ## The certificate
 *
 * The step count is chosen per ring by step doubling on eight probe rays:
 * it doubles until two successive counts agree on every probe end to
 * `TOLERANCES.geodesicRingRel × scale` (analytic rail derivatives) or
 * `geodesicRingSampledRel × scale` (finite-difference ones). RK4's error
 * at the finer count is then about a sixteenth of that difference, which
 * is what {@link GeodesicRing.certifiedError} reports.
 *
 * ## Why the ring is the boundary of an embedded disc
 *
 * A ruled surface has `S_vv = 0`, so its second fundamental form has
 * `N = 0` and its Gaussian curvature is `K = −M²/(EG − F²) ≤ 0`. A Jacobi
 * field `J″ + K·J = 0` with `J(0) = 0`, `J′(0) = 1` then never returns to
 * zero (Sturm comparison: `J(s) ≥ s`), so the exponential map has no
 * conjugate points: it is a local diffeomorphism on every disc whose rays
 * meet no degenerate metric. A local diffeomorphism of a closed disc into
 * the plane of `(u, v)` (the universal cover's chart) whose boundary
 * circle goes to a simple closed curve is a diffeomorphism onto that
 * curve's interior. So {@link checkGeodesicDisc} certifies the disc by
 * checking the ring: it is simple, winds once about the center, stays
 * inside the domain (then so does its interior: the domain is a square
 * or a strip), and on a closed band clears its own copy one period over.
 * Where two geodesics from the center meet before reaching `r` (past the
 * cut locus), the ring crosses itself or its copy, and the disc is
 * refused. The ring is checked at a finite density (a sampled claim).
 *
 * Pure math: no mesh, no topology. Off the first-paint path (it rides in
 * the developed-arc chunk).
 *
 * @see ADR-108 D7
 * @see ADR-026 §4c.5 (4c-G)
 * @internal
 */
import { TOLERANCES } from './KernelTolerances';
import { TINY } from './tolerances/basis';
import { hypot2, hypot3 } from './hypot';

// ─── The surface ────────────────────────────────────────────────

/**
 * A rail at surface parameter `u`: writes its point, first and second
 * derivative (9 numbers: `p`, `p′`, `p″`) into `out`.
 * @internal
 */
export type RailJet = (u: number, out: Float64Array) => void;

/**
 * A rail-pair surface for the geodesic integrator.
 * @internal
 */
export interface GeodesicSurface {
    /** Rail A at the surface `u`. */
    a: RailJet;
    /** Rail B at the surface `u` (the point paired with `A(u)`). */
    b: RailJet;
    /** Both rails close: `u` has period 1. */
    closed: boolean;
    /** The rails' AABB diagonal — the tolerance anchor. */
    scale: number;
    /** Rail derivatives are analytic (the tight certificate) rather than finite differences. */
    exactDerivatives: boolean;
}

/**
 * Work counters, for cost tests (evaluation counts, not wall clock).
 * @internal
 */
export const geodesicCounters = { rays: 0, steps: 0, jets: 0 };

/** Reset {@link geodesicCounters}.
 * @internal */
export function resetGeodesicCounters(): void {
    geodesicCounters.rays = 0;
    geodesicCounters.steps = 0;
    geodesicCounters.jets = 0;
}

const JA = new Float64Array(9);
const JB = new Float64Array(9);
/** `S`, `S_u`, `S_v`, `S_uu`, `S_uv` (3 numbers each). */
const J = new Float64Array(15);

/** Fill {@link J} at `(u, v)`. */
function jet(s: GeodesicSurface, u: number, v: number): void {
    geodesicCounters.jets++;
    s.a(u, JA);
    s.b(u, JB);
    const w = 1 - v;
    for (let k = 0; k < 3; k++) {
        J[k] = w * JA[k] + v * JB[k];
        J[3 + k] = w * JA[3 + k] + v * JB[3 + k];
        J[6 + k] = JB[k] - JA[k];
        J[9 + k] = w * JA[6 + k] + v * JB[6 + k];
        J[12 + k] = JB[3 + k] - JA[3 + k];
    }
}

/** `S(u, v)` into `out[0..2]`.
 * @internal */
export function geodesicSurfacePoint(s: GeodesicSurface, u: number, v: number, out: Float64Array | number[]): void {
    jet(s, u, v);
    out[0] = J[0]; out[1] = J[1]; out[2] = J[2];
}

/**
 * The first fundamental form `E, F, G` at `(u, v)`.
 * @internal
 */
export function geodesicMetric(s: GeodesicSurface, u: number, v: number): { E: number; F: number; G: number } {
    jet(s, u, v);
    return metricOfJet();
}

function metricOfJet(): { E: number; F: number; G: number } {
    const E = J[3] * J[3] + J[4] * J[4] + J[5] * J[5];
    const F = J[3] * J[6] + J[4] * J[7] + J[5] * J[8];
    const G = J[6] * J[6] + J[7] * J[7] + J[8] * J[8];
    return { E, F, G };
}

/**
 * Gaussian curvature at `(u, v)`: `K = −M²/(EG − F²)`, `M = S_uv·n`
 * (`N = S_vv·n = 0` on a ruled surface). For tests and diagnostics.
 * @internal
 */
export function geodesicGaussianCurvature(s: GeodesicSurface, u: number, v: number): number {
    jet(s, u, v);
    const { E, F, G } = metricOfJet();
    const nx = J[4] * J[8] - J[5] * J[7];
    const ny = J[5] * J[6] - J[3] * J[8];
    const nz = J[3] * J[7] - J[4] * J[6];
    const nl = hypot3(nx, ny, nz);
    if (!(nl > 0)) return NaN;
    const M = (J[12] * nx + J[13] * ny + J[14] * nz) / nl;
    return -(M * M) / (E * G - F * F);
}

/**
 * The unit FRONT normal `(S_u × S_v)/|…|` at `(u, v)` into `out[0..2]`;
 * `false` (and `out` untouched) where the tangent plane degenerates. The
 * normal an Offset lifts a geodesic ring along (ADR-108 D7, the bump).
 * @internal
 */
export function geodesicFrontNormal(s: GeodesicSurface, u: number, v: number, out: Float64Array | number[]): boolean {
    jet(s, u, v);
    const nx = J[4] * J[8] - J[5] * J[7];
    const ny = J[5] * J[6] - J[3] * J[8];
    const nz = J[3] * J[7] - J[4] * J[6];
    const nl = hypot3(nx, ny, nz);
    if (!(nl > 0)) return false;
    out[0] = nx / nl; out[1] = ny / nl; out[2] = nz / nl;
    return true;
}

/**
 * The principal curvatures at `(u, v)`, signed against the FRONT normal
 * (`II = S_xx·n̂`, so a surface curving away from its front reads
 * negative, as `HostDevelopment.signedNormalCurvature` does): the roots of
 * `det(II − κ·I) = 0`. With `N = S_vv·n̂ = 0` on a ruled surface that is
 * `(EG − F²)·κ² − (LG − 2MF)·κ − M² = 0`, so the product is
 * `K = −M²/(EG − F²) ≤ 0`: on a wall that does not unroll the two have
 * opposite signs, and the offset surface `S + d·n̂` folds on BOTH sides,
 * at `d = 1/κ` for each (the area element of the offset surface is
 * `(1 − d·κ₁)(1 − d·κ₂)` times the surface's). `null` on a degenerate
 * metric.
 * @internal
 */
export function geodesicPrincipalCurvatures(s: GeodesicSurface, u: number, v: number): [number, number] | null {
    jet(s, u, v);
    const { E, F, G } = metricOfJet();
    const det = E * G - F * F;
    if (!(det > TOLERANCES.geodesicMetricSinSq * E * G)) return null;
    const nx = J[4] * J[8] - J[5] * J[7];
    const ny = J[5] * J[6] - J[3] * J[8];
    const nz = J[3] * J[7] - J[4] * J[6];
    const nl = hypot3(nx, ny, nz);
    if (!(nl > 0)) return null;
    const L = (J[9] * nx + J[10] * ny + J[11] * nz) / nl;
    const M = (J[12] * nx + J[13] * ny + J[14] * nz) / nl;
    const b = L * G - 2 * M * F;
    const disc = Math.sqrt(b * b + 4 * det * M * M);
    // Stable roots: the larger-magnitude one first, the other from the product.
    const big = b >= 0 ? (b + disc) / (2 * det) : (b - disc) / (2 * det);
    const small = big !== 0 ? -(M * M) / (det * big) : 0;
    return big >= small ? [small, big] : [big, small];
}

/** Geodesic acceleration at `(u, v)` with velocity `(p, q)`; `false` on a degenerate metric. */
function accel(s: GeodesicSurface, u: number, v: number, p: number, q: number, out: Float64Array): boolean {
    jet(s, u, v);
    const E = J[3] * J[3] + J[4] * J[4] + J[5] * J[5];
    const F = J[3] * J[6] + J[4] * J[7] + J[5] * J[8];
    const G = J[6] * J[6] + J[7] * J[7] + J[8] * J[8];
    const det = E * G - F * F;
    if (!(det > TOLERANCES.geodesicMetricSinSq * E * G)) return false;
    const pp = p * p, pq2 = 2 * p * q;
    const wx = J[9] * pp + J[12] * pq2;
    const wy = J[10] * pp + J[13] * pq2;
    const wz = J[11] * pp + J[14] * pq2;
    const r1 = -(wx * J[3] + wy * J[4] + wz * J[5]);
    const r2 = -(wx * J[6] + wy * J[7] + wz * J[8]);
    out[0] = (G * r1 - F * r2) / det;
    out[1] = (E * r2 - F * r1) / det;
    return true;
}

// ─── The frame at the center ────────────────────────────────────

/** The orthonormal tangent frame at the center, as `(u, v)` velocities. */
interface CenterFrame {
    /** `(u′, v′)` of the unit tangent `ê₁ = S_u/|S_u|`. */
    e1: [number, number];
    /** `(u′, v′)` of `ê₂`, 90° counter-clockwise about `S_u × S_v`. */
    e2: [number, number];
    /** The center's point, `ê₁`, `ê₂` and the unit front normal (3D). */
    point: [number, number, number];
    e1World: [number, number, number];
    e2World: [number, number, number];
    normal: [number, number, number];
}

function centerFrame(s: GeodesicSurface, uc: number, vc: number): CenterFrame | null {
    jet(s, uc, vc);
    const { E, F, G } = metricOfJet();
    const det = E * G - F * F;
    if (!(det > TOLERANCES.geodesicMetricSinSq * E * G) || !(E > 0)) return null;
    const su = [J[3], J[4], J[5]];
    const sv = [J[6], J[7], J[8]];
    const n = [su[1] * sv[2] - su[2] * sv[1], su[2] * sv[0] - su[0] * sv[2], su[0] * sv[1] - su[1] * sv[0]];
    const nl = hypot3(n[0], n[1], n[2]);
    const sul = Math.sqrt(E);
    const e1 = su.map((x) => x / sul) as [number, number, number];
    const nn = n.map((x) => x / nl) as [number, number, number];
    const e2 = [
        nn[1] * e1[2] - nn[2] * e1[1],
        nn[2] * e1[0] - nn[0] * e1[2],
        nn[0] * e1[1] - nn[1] * e1[0],
    ] as [number, number, number];
    // Velocity (p, q) of a tangent vector d: solve [E F; F G]·[p; q] = [d·S_u; d·S_v].
    const vel = (d: number[]): [number, number] => {
        const b1 = d[0] * su[0] + d[1] * su[1] + d[2] * su[2];
        const b2 = d[0] * sv[0] + d[1] * sv[1] + d[2] * sv[2];
        return [(G * b1 - F * b2) / det, (E * b2 - F * b1) / det];
    };
    return {
        e1: vel(e1),
        e2: vel(e2),
        point: [J[0], J[1], J[2]],
        e1World: e1,
        e2World: e2,
        normal: nn,
    };
}

// ─── Shooting ───────────────────────────────────────────────────

/** The end of one ray: `(u, v)` and the velocity there. */
interface RayEnd {
    u: number;
    v: number;
    p: number;
    q: number;
}

const K1 = new Float64Array(2), K2 = new Float64Array(2), K3 = new Float64Array(2), K4 = new Float64Array(2);

/**
 * Integrate the geodesic from `(u0, v0)` with initial velocity `(p0, q0)`
 * for arc length `length` in `steps` RK4 steps. `null` when a step meets
 * a degenerate metric.
 */
function shoot(
    s: GeodesicSurface, u0: number, v0: number, p0: number, q0: number, length: number, steps: number,
): RayEnd | null {
    geodesicCounters.rays++;
    const h = length / steps;
    let u = u0, v = v0, p = p0, q = q0;
    for (let i = 0; i < steps; i++) {
        geodesicCounters.steps++;
        if (!accel(s, u, v, p, q, K1)) return null;
        const p2 = p + 0.5 * h * K1[0], q2 = q + 0.5 * h * K1[1];
        if (!accel(s, u + 0.5 * h * p, v + 0.5 * h * q, p2, q2, K2)) return null;
        const p3 = p + 0.5 * h * K2[0], q3 = q + 0.5 * h * K2[1];
        if (!accel(s, u + 0.5 * h * p2, v + 0.5 * h * q2, p3, q3, K3)) return null;
        const p4 = p + h * K3[0], q4 = q + h * K3[1];
        if (!accel(s, u + h * p3, v + h * q3, p4, q4, K4)) return null;
        u += (h / 6) * (p + 2 * p2 + 2 * p3 + p4);
        v += (h / 6) * (q + 2 * q2 + 2 * q3 + q4);
        p += (h / 6) * (K1[0] + 2 * K2[0] + 2 * K3[0] + K4[0]);
        q += (h / 6) * (K1[1] + 2 * K2[1] + 2 * K3[1] + K4[1]);
        if (!Number.isFinite(u) || !Number.isFinite(v)) return null;
    }
    return { u, v, p, q };
}

// ─── The ring ───────────────────────────────────────────────────

/**
 * A geodesic circle (or arc) by its intrinsic data, as stored on a
 * `geodesic-circle` trim.
 * @internal
 */
export interface GeodesicCircleSpec {
    center: readonly [number, number];
    radius: number;
    startAngle: number;
    sweepAngle: number;
}

/** First and largest step counts the certificate tries. */
const MIN_STEPS = 8;
const MAX_STEPS = 1 << 13;
/** Probe rays the certificate checks. */
const PROBES = 8;
/** First and largest ring sample counts (both `2^k + 1`). */
const MIN_RING_SAMPLES = 17;
const MAX_RING_SAMPLES = (1 << 14) + 1;
/** The inverse map's finite-difference step in the polar angle (radians). */
const LOG_ANGLE_STEP = 1 / (1 << 23);

/**
 * Why a ring could not be built.
 * @internal
 */
export type GeodesicRingFailure =
    | { ok: false; reason: 'invalid'; detail: string }
    | { ok: false; reason: 'degenerate-metric'; detail: string }
    | { ok: false; reason: 'unconverged'; detail: string };

/**
 * A geodesic circle on a surface: its certified step count, and the ring
 * evaluated (and memoized) at any curve parameter.
 * @internal
 */
export class GeodesicRing {
    /** RK4 steps per ray, certified (see the module header). */
    readonly steps: number;
    /** Estimated integration error of a ring point, world units. */
    readonly certifiedError: number;
    private readonly frame: CenterFrame;
    private readonly memo = new Map<number, RayEnd>();
    private readonly counts = new Map<string, number>();

    /** The surface the ring lies on. */
    readonly surface: GeodesicSurface;
    /** The descriptor. */
    readonly spec: GeodesicCircleSpec;

    /** @internal */
    constructor(
        surface: GeodesicSurface,
        spec: GeodesicCircleSpec,
        frame: CenterFrame,
        steps: number,
        certifiedError: number,
    ) {
        this.surface = surface;
        this.spec = spec;
        this.frame = frame;
        this.steps = steps;
        this.certifiedError = certifiedError;
    }

    /** Curve parameter → memo key: a full circle's `t = 1` is its `t = 0`. */
    private key(t: number): number {
        return this.isFull() && t === 1 ? 0 : t;
    }

    /** Is this the full circle (`|sweep| = 2π`)? */
    isFull(): boolean {
        return Math.abs(Math.abs(this.spec.sweepAngle) - 2 * Math.PI) <= TOLERANCES.developedFullSweep;
    }

    /** The ray end at curve parameter `t`; `null` when it meets a degenerate metric. */
    private end(t: number): RayEnd | null {
        const k = this.key(t);
        const hit = this.memo.get(k);
        if (hit) return hit;
        const phi = this.spec.startAngle + k * this.spec.sweepAngle;
        const c = Math.cos(phi), sn = Math.sin(phi);
        const p0 = c * this.frame.e1[0] + sn * this.frame.e2[0];
        const q0 = c * this.frame.e1[1] + sn * this.frame.e2[1];
        const e = shoot(this.surface, this.spec.center[0], this.spec.center[1], p0, q0, this.spec.radius, this.steps);
        if (e) this.memo.set(k, e);
        return e;
    }

    /**
     * `(u, v)` at curve parameters `ts`; `u` UNWRAPPED (continuous along
     * each ray from the center's `u`). `null` when a ray meets a
     * degenerate metric.
     */
    uvAt(ts: readonly number[]): Array<[number, number]> | null {
        const out: Array<[number, number]> = [];
        for (const t of ts) {
            const e = this.end(t);
            if (!e) return null;
            out.push([e.u, e.v]);
        }
        return out;
    }

    /** `S + offset·n̂` at a ray end; `null` where the normal degenerates. */
    private point(e: RayEnd, offset = 0): [number, number, number] | null {
        const o = [0, 0, 0];
        geodesicSurfacePoint(this.surface, e.u, e.v, o);
        if (offset !== 0) {
            const n = [0, 0, 0];
            if (!geodesicFrontNormal(this.surface, e.u, e.v, n)) return null;
            o[0] += offset * n[0]; o[1] += offset * n[1]; o[2] += offset * n[2];
        }
        return o as [number, number, number];
    }

    /**
     * The number of uniform curve parameters (`2^k + 1`) at which the ring's
     * chords stay within `maxDeviation` of it: each chord's sag is measured
     * at its midpoint ray, and the count doubles (the midpoints becoming
     * samples) until every sag is within budget. `offset` measures the
     * sags on the lifted ring `S + offset·n̂` instead (an Offset bump's rim,
     * ADR-108 D7). `null` on a degenerate metric.
     */
    sampleCount(maxDeviation: number, offset = 0): number | null {
        const key = offset === 0 ? String(maxDeviation) : `${maxDeviation}@${offset}`;
        const cached = this.counts.get(key);
        if (cached !== undefined) return cached;
        let n = MIN_RING_SAMPLES;
        for (;;) {
            if (n >= MAX_RING_SAMPLES || !(maxDeviation > 0)) break;
            let worst = 0;
            let prev = this.end(0);
            if (!prev) return null;
            let pp = this.point(prev, offset);
            for (let i = 1; i < n; i++) {
                const cur = this.end(i / (n - 1));
                const mid = this.end((i - 0.5) / (n - 1));
                if (!cur || !mid) return null;
                const pc = this.point(cur, offset);
                const pm = this.point(mid, offset);
                if (!pc || !pm || !pp) return null;
                worst = Math.max(worst, distanceToSegment(pm, pp, pc));
                pp = pc;
                prev = cur;
            }
            if (worst <= maxDeviation) break;
            n = 2 * n - 1;
        }
        this.counts.set(key, n);
        return n;
    }

    /** The unit-speed tangent frame at the center (3D), for tests and the log map. */
    center(): { point: [number, number, number]; e1: [number, number, number]; e2: [number, number, number]; normal: [number, number, number] } {
        return { point: this.frame.point, e1: this.frame.e1World, e2: this.frame.e2World, normal: this.frame.normal };
    }
}

function distanceToSegment(p: number[], a: number[], b: number[]): number {
    const abx = b[0] - a[0], aby = b[1] - a[1], abz = b[2] - a[2];
    const len2 = abx * abx + aby * aby + abz * abz;
    let t = len2 > 0 ? ((p[0] - a[0]) * abx + (p[1] - a[1]) * aby + (p[2] - a[2]) * abz) / len2 : 0;
    t = Math.max(0, Math.min(1, t));
    return hypot3(p[0] - (a[0] + t * abx), p[1] - (a[1] + t * aby), p[2] - (a[2] + t * abz));
}

/** Tolerance of the certificate for `s` (world units). */
function certificateTolerance(s: GeodesicSurface): number {
    const rel = s.exactDerivatives ? TOLERANCES.geodesicRingRel : TOLERANCES.geodesicRingSampledRel;
    return rel * s.scale;
}

/**
 * Build the ring of `spec` on `s`: the center frame and the certified
 * step count. Every ring evaluation reads the step count chosen here, so
 * every consumer reads the same points.
 * @internal
 */
export function buildGeodesicRing(s: GeodesicSurface, spec: GeodesicCircleSpec): { ok: true; ring: GeodesicRing } | GeodesicRingFailure {
    const [uc, vc] = spec.center;
    if (![uc, vc, spec.radius, spec.startAngle, spec.sweepAngle].every(Number.isFinite) || !(spec.radius > 0)) {
        return { ok: false, reason: 'invalid', detail: 'a non-finite or non-positive parameter' };
    }
    const frame = centerFrame(s, uc, vc);
    if (!frame) return { ok: false, reason: 'degenerate-metric', detail: 'the surface has no tangent plane at the center' };
    const tol = certificateTolerance(s);
    const ends = (steps: number): Array<[number, number, number]> | null => {
        const out: Array<[number, number, number]> = [];
        for (let k = 0; k < PROBES; k++) {
            const phi = spec.startAngle + (2 * Math.PI * k) / PROBES;
            const c = Math.cos(phi), sn = Math.sin(phi);
            const e = shoot(s, uc, vc, c * frame.e1[0] + sn * frame.e2[0], c * frame.e1[1] + sn * frame.e2[1], spec.radius, steps);
            if (!e) return null;
            const o = [0, 0, 0];
            geodesicSurfacePoint(s, e.u, e.v, o);
            out.push(o as [number, number, number]);
        }
        return out;
    };
    let n = MIN_STEPS;
    let coarse = ends(n);
    while (n < MAX_STEPS) {
        const fine = ends(2 * n);
        if (!coarse || !fine) {
            return { ok: false, reason: 'degenerate-metric', detail: 'a geodesic from the center meets a point where the surface has no tangent plane' };
        }
        let diff = 0;
        for (let k = 0; k < PROBES; k++) {
            diff = Math.max(diff, hypot3(fine[k][0] - coarse[k][0], fine[k][1] - coarse[k][1], fine[k][2] - coarse[k][2]));
        }
        if (diff <= tol) return { ok: true, ring: new GeodesicRing(s, spec, frame, 2 * n, diff / 15) };
        n *= 2;
        coarse = fine;
    }
    return { ok: false, reason: 'unconverged', detail: `the geodesics did not settle within ${MAX_STEPS} steps` };
}

// ─── Admissibility ──────────────────────────────────────────────

/**
 * Why a geodesic disc is not admitted.
 * @internal
 */
export type GeodesicDiscFailure =
    | GeodesicRingFailure
    | { ok: false; reason: 'exits-host-face'; detail: string }
    | { ok: false; reason: 'wraps-band'; detail: string }
    | { ok: false; reason: 'past-cut-locus'; detail: string };


/**
 * The ring's `(u, v)` polygon at the check density (closing point
 * dropped), `null` on a degenerate metric.
 * @internal
 */
export function geodesicRingPolygon(ring: GeodesicRing, maxDeviation?: number): Array<[number, number]> | null {
    const n = ring.sampleCount(maxDeviation ?? TOLERANCES.geodesicRingCheckRel * ring.spec.radius);
    if (n === null) return null;
    const ts: number[] = [];
    for (let i = 0; i < n - 1; i++) ts.push(i / (n - 1));
    return ring.uvAt(ts);
}

/**
 * Is the full geodesic circle `ring` the boundary of an embedded disc
 * inside the surface's domain? See the module header for why checking
 * the ring is enough. `{ ok: true }` or the reason it is not.
 * @internal
 */
export function checkGeodesicDisc(ring: GeodesicRing): { ok: true } | GeodesicDiscFailure {
    return checkRing(ring, true);
}

/**
 * {@link checkGeodesicDisc} without the domain: is the ring the boundary
 * of an embedded disc on the surface carried on past its edges (simple,
 * winding once, clear of its copy round a closed band, not a full period
 * wide)? ADR-026 4c-X: a circle that runs off its wall is cut to its
 * stretches on it, and must still be a circle where it is cut.
 * @internal
 */
export function checkGeodesicRingEmbedded(ring: GeodesicRing, opts: { selfOnly?: boolean } = {}): { ok: true } | GeodesicDiscFailure {
    return checkRing(ring, false, opts.selfOnly ?? false);
}

/**
 * `domain`: the ring must lie inside the domain. `selfOnly`: only the ring
 * against itself (not its copy round a closed band, nor its width) — a
 * circle wider than its band is round (ADR-026 4c-X) still has to be a
 * circle where it is drawn.
 */
function checkRing(ring: GeodesicRing, domain: boolean, selfOnly = false): { ok: true } | GeodesicDiscFailure {
    const s = ring.surface;
    const [uc, vc] = ring.spec.center;
    if (domain && (!(vc > 0 && vc < 1) || (!s.closed && !(uc > 0 && uc < 1)))) {
        return { ok: false, reason: 'exits-host-face', detail: 'the center is not inside the face' };
    }
    const poly = geodesicRingPolygon(ring);
    if (!poly) {
        return { ok: false, reason: 'degenerate-metric', detail: 'a geodesic from the center meets a point where the surface has no tangent plane' };
    }
    const n = poly.length;
    // Inside the domain.
    let uMin = Infinity, uMax = -Infinity;
    for (const [u, v] of poly) {
        if (domain && (!(v > 0 && v < 1) || (!s.closed && !(u > 0 && u < 1)))) {
            return { ok: false, reason: 'exits-host-face', detail: 'the circle runs off the face' };
        }
        uMin = Math.min(uMin, u);
        uMax = Math.max(uMax, u);
    }
    // Winds once about the center, the way the sweep runs.
    let turn = 0;
    for (let i = 0; i < n; i++) {
        const a = poly[i], b = poly[(i + 1) % n];
        const a0 = Math.atan2(a[1] - vc, a[0] - uc);
        const b0 = Math.atan2(b[1] - vc, b[0] - uc);
        let d = b0 - a0;
        d -= 2 * Math.PI * Math.round(d / (2 * Math.PI));
        turn += d;
    }
    const winding = Math.round(turn / (2 * Math.PI));
    if (winding !== Math.sign(ring.spec.sweepAngle)) {
        return { ok: false, reason: 'past-cut-locus', detail: 'geodesics from the center meet before reaching the radius (the circle folds over)' };
    }
    // Simple, and clear of its own copy one period over. (A ring that
    // meets its copy has geodesics from the center meeting round the back
    // of the band: the cut locus. Checked before the span below, which it
    // implies.)
    const shifts = s.closed && !selfOnly ? [0, 1, -1] : [0];
    for (const shift of shifts) {
        if (polygonsCross(poly, poly, shift)) {
            return {
                ok: false,
                reason: 'past-cut-locus',
                detail: shift === 0
                    ? 'geodesics from the center meet before reaching the radius (the circle crosses itself)'
                    : 'geodesics from the center meet round the back of the band before reaching the radius',
            };
        }
    }
    // Clear of its copy but still a full period wide (a sheared band): no
    // ruling down the band misses it, so there is nowhere to put a seam.
    if (s.closed && !selfOnly && uMax - uMin >= 1) {
        return { ok: false, reason: 'wraps-band', detail: 'the circle runs all the way round the band' };
    }
    return { ok: true };
}

/** Samples along a geodesic sub-arc for its admissibility check. */
const ARC_CHECK_SAMPLES = 65;

/**
 * Is the geodesic ARC `ring` (a sweep short of a full turn) a curve the
 * wall holds: every sample strictly inside the domain (`margin` in
 * parameter units off its edges; a closed band has no `u` edge; a
 * negative margin admits the edges themselves, where a circle cut at a
 * rim ends, ADR-026 4c-X), and the
 * sampled arc not crossing itself in `(u, v)`. A ruled surface has no
 * conjugate points, so an arc of a ring whose rays reach `r` is only ever
 * refused for leaving the face or for running round onto itself.
 * @internal
 */
export function checkGeodesicArc(ring: GeodesicRing, margin = 0): { ok: true } | GeodesicDiscFailure {
    const s = ring.surface;
    const ts: number[] = [];
    for (let i = 0; i < ARC_CHECK_SAMPLES; i++) ts.push(i / (ARC_CHECK_SAMPLES - 1));
    const uv = ring.uvAt(ts);
    if (!uv) {
        return { ok: false, reason: 'degenerate-metric', detail: 'a geodesic from the center meets a point where the surface has no tangent plane' };
    }
    for (const [u, v] of uv) {
        if (!(v > margin && v < 1 - margin) || (!s.closed && !(u > margin && u < 1 - margin))) {
            return { ok: false, reason: 'exits-host-face', detail: 'the arc runs off the face' };
        }
    }
    for (let i = 0; i + 1 < uv.length; i++) {
        for (let j = i + 2; j + 1 < uv.length; j++) {
            if (segmentsCross(uv[i], uv[i + 1], uv[j], uv[j + 1])) {
                return { ok: false, reason: 'past-cut-locus', detail: 'the arc crosses itself' };
            }
        }
    }
    return { ok: true };
}

/** Do closed polygons `a` and `b` (shifted by `du` in `u`) cross? With `du = 0` and `a === b`, adjacent edges are skipped. */
function polygonsCross(a: ReadonlyArray<[number, number]>, b: ReadonlyArray<[number, number]>, du: number): boolean {
    const n = a.length, m = b.length;
    const self = a === b && du === 0;
    for (let i = 0; i < n; i++) {
        const p = a[i], q = a[(i + 1) % n];
        const pxMin = Math.min(p[0], q[0]), pxMax = Math.max(p[0], q[0]);
        const pyMin = Math.min(p[1], q[1]), pyMax = Math.max(p[1], q[1]);
        for (let j = self ? i + 2 : 0; j < m; j++) {
            if (self && i === 0 && j === m - 1) continue;
            const r: [number, number] = [b[j][0] + du, b[j][1]];
            const t0 = b[(j + 1) % m];
            const t: [number, number] = [t0[0] + du, t0[1]];
            if (Math.max(r[0], t[0]) < pxMin || Math.min(r[0], t[0]) > pxMax) continue;
            if (Math.max(r[1], t[1]) < pyMin || Math.min(r[1], t[1]) > pyMax) continue;
            if (segmentsCross(p, q, r, t)) return true;
        }
    }
    return false;
}

function orient(a: readonly number[], b: readonly number[], c: readonly number[]): number {
    return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

function segmentsCross(p: readonly number[], q: readonly number[], r: readonly number[], t: readonly number[]): boolean {
    const d1 = orient(r, t, p), d2 = orient(r, t, q), d3 = orient(p, q, r), d4 = orient(p, q, t);
    return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

/**
 * Even-odd: is `(u, v)` inside the ring polygon (the closed band's copies
 * one period either side included)?
 * @internal
 */
export function pointInGeodesicRing(poly: ReadonlyArray<[number, number]>, closed: boolean, u: number, v: number): boolean {
    const inside = (x: number): boolean => {
        let odd = false;
        for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
            const [ui, vi] = poly[i];
            const [uj, vj] = poly[j];
            if ((vi > v) !== (vj > v) && x < ((uj - ui) * (v - vi)) / (vj - vi) + ui) odd = !odd;
        }
        return odd;
    };
    return closed ? inside(u) || inside(u - 1) || inside(u + 1) : inside(u);
}

// ─── The log map ────────────────────────────────────────────────

/**
 * The geodesic distance from `center` to `target` (both `(u, v)`; on a
 * closed band `target`'s `u` is taken on the copy nearest the center),
 * and the polar angle it leaves at: the inverse of the exponential map,
 * by Newton on `(φ, ℓ)`. `∂/∂ℓ` is the ray's end velocity; `∂/∂φ` a
 * finite difference. `null` when it does not converge (past the cut
 * locus the answer is not unique; this returns the one Newton reaches
 * from the tangent-plane guess). `end` is the geodesic's unit velocity
 * `(u′, v′)` where it reaches the target: the gradient of the distance
 * with respect to the target is that direction (the first variation).
 * @internal
 */
export function geodesicLog(
    s: GeodesicSurface,
    center: readonly [number, number],
    target: readonly [number, number],
): { distance: number; angle: number; end: [number, number] } | null {
    const [uc, vc] = center;
    const frame = centerFrame(s, uc, vc);
    if (!frame) return null;
    const ut = s.closed ? target[0] + Math.round(uc - target[0]) : target[0];
    const vt = target[1];
    const tp = [0, 0, 0];
    geodesicSurfacePoint(s, ut, vt, tp);
    const dx = tp[0] - frame.point[0], dy = tp[1] - frame.point[1], dz = tp[2] - frame.point[2];
    const x = dx * frame.e1World[0] + dy * frame.e1World[1] + dz * frame.e1World[2];
    const y = dx * frame.e2World[0] + dy * frame.e2World[1] + dz * frame.e2World[2];
    let phi = Math.atan2(y, x);
    let len = hypot3(dx, dy, dz);
    if (!(len > 0)) return { distance: 0, angle: 0, end: [0, 0] };
    const tol = TOLERANCES.geodesicLogParam * Math.max(1, Math.abs(uc), Math.abs(ut));
    const ray = (ph: number, l: number, n: number): RayEnd | null => {
        const c = Math.cos(ph), sn = Math.sin(ph);
        return shoot(s, uc, vc, c * frame.e1[0] + sn * frame.e2[0], c * frame.e1[1] + sn * frame.e2[1], l, n);
    };
    // The step count of the certificate (one probe: this ray), re-checked
    // at the answer; Newton runs again if the answer needs more steps.
    const certify = (ph: number, l: number): number | null => {
        const ctol = certificateTolerance(s);
        let n = MIN_STEPS;
        let a = ray(ph, l, n);
        while (n < MAX_STEPS) {
            const b = ray(ph, l, 2 * n);
            if (!a || !b) return null;
            const pa = [0, 0, 0], pb = [0, 0, 0];
            geodesicSurfacePoint(s, a.u, a.v, pa);
            geodesicSurfacePoint(s, b.u, b.v, pb);
            if (hypot3(pa[0] - pb[0], pa[1] - pb[1], pa[2] - pb[2]) <= ctol) return 2 * n;
            n *= 2;
            a = b;
        }
        return null;
    };
    let steps = certify(phi, len);
    for (let round = 0; round < 3 && steps !== null; round++) {
        let done: RayEnd | null = null;
        for (let it = 0; it < 40; it++) {
            const e = ray(phi, len, steps);
            if (!e) return null;
            const fu = e.u - ut, fv = e.v - vt;
            if (hypot2(fu, fv) <= tol) { done = e; break; }
            const dphi = LOG_ANGLE_STEP;
            const e2 = ray(phi + dphi, len, steps);
            if (!e2) return null;
            // Columns: ∂/∂φ (difference), ∂/∂ℓ (end velocity).
            const a11 = (e2.u - e.u) / dphi, a21 = (e2.v - e.v) / dphi;
            const a12 = e.p, a22 = e.q;
            const det = a11 * a22 - a12 * a21;
            if (!Number.isFinite(det) || det === 0) return null;
            let sPhi = -(a22 * fu - a12 * fv) / det;
            let sLen = -(-a21 * fu + a11 * fv) / det;
            // Damp: keep ℓ positive and φ steps under a quarter turn.
            const k = Math.min(1, (Math.PI / 4) / Math.max(Math.abs(sPhi), TINY), sLen < 0 ? (0.5 * len) / -sLen : 1);
            sPhi *= k;
            sLen *= k;
            phi += sPhi;
            len += sLen;
        }
        if (!done) return null;
        const again = certify(phi, len);
        if (again === null) return null;
        if (again <= steps) return { distance: len, angle: phi, end: [done.p, done.q] };
        steps = again;
    }
    return null;
}

// ─── The circle through three points ────────────────────────────

/**
 * The geodesic circle through three surface points (ADR-108 D7, the Arc
 * tools on a wall that does not unroll): the center `c` at the same
 * geodesic distance from all three, and that distance. Newton on `c` in
 * `(u, v)`: with `d_i = d(c, p_i)` from the log map, the gradient of `d_i`
 * with respect to `c` is minus the unit direction the geodesic to `p_i`
 * leaves `c` at (the first variation), so `F = (d₀ − d₁, d₀ − d₂)` has the
 * Jacobian `(t₁ − t₀, t₂ − t₀)` in the tangent frame at `c`. `guess` is a
 * starting center (the circumcenter of the three points, carried onto the
 * surface). Returns the center (`u` unwrapped as `guess`'s), the radius
 * and the polar angle at which each point is reached, or `null` when the
 * iteration does not settle (the points are near one geodesic, or the
 * circle runs past the cut locus).
 * @internal
 */
export function geodesicCircleThrough(
    s: GeodesicSurface,
    points: readonly [readonly [number, number], readonly [number, number], readonly [number, number]],
    guess: readonly [number, number],
): { center: [number, number]; radius: number; angles: [number, number, number] } | null {
    let u = guess[0], v = guess[1];
    // The radii agree to the ring's own certificate.
    const tol = certificateTolerance(s);
    for (let it = 0; it < 40; it++) {
        const frame = centerFrame(s, u, v);
        if (!frame) return null;
        const logs = points.map((p) => geodesicLog(s, [u, v], p));
        if (logs.some((l) => !l)) return null;
        const [l0, l1, l2] = logs as Array<{ distance: number; angle: number }>;
        const f1 = l0.distance - l1.distance;
        const f2 = l0.distance - l2.distance;
        if (Math.abs(f1) <= tol && Math.abs(f2) <= tol) {
            const radius = (l0.distance + l1.distance + l2.distance) / 3;
            return { center: [u, v], radius, angles: [l0.angle, l1.angle, l2.angle] };
        }
        // Gradients of F in the tangent frame at c: ∇d_i = −(cos φ_i, sin φ_i).
        const g = (l: { angle: number }): [number, number] => [-Math.cos(l.angle), -Math.sin(l.angle)];
        const [g0, g1, g2] = [g(l0), g(l1), g(l2)];
        const a11 = g0[0] - g1[0], a12 = g0[1] - g1[1];
        const a21 = g0[0] - g2[0], a22 = g0[1] - g2[1];
        const det = a11 * a22 - a12 * a21;
        if (!(Math.abs(det) > TOLERANCES.geodesicThreePointDet)) return null;
        let x = -(a22 * f1 - a12 * f2) / det;
        let y = -(-a21 * f1 + a11 * f2) / det;
        // Damp: a step no longer than half the current radius.
        const step = hypot2(x, y);
        const cap = 0.5 * Math.max(l0.distance, TINY);
        if (step > cap) { x *= cap / step; y *= cap / step; }
        u += x * frame.e1[0] + y * frame.e2[0];
        v += x * frame.e1[1] + y * frame.e2[1];
        if (!Number.isFinite(u) || !Number.isFinite(v)) return null;
    }
    return null;
}
