/**
 * ADR-026 Phase 4c, slice 4c-1 — the development substrate for the
 * developed-circle trim.
 *
 * A rail-pair host `S(u, v) = (1 − v)·A(u) + v·B(u)` is **developable**
 * (Gaussian curvature `K ≡ 0`) exactly when it is *torsal*:
 *
 *     det[ A′(u), B′(u), B(u) − A(u) ] = 0   for every u.
 *
 * A developable host has an isometric unroll `D : (u, v) → (x, y)` into
 * the plane — the coordinate system in which a "circle of on-surface
 * radius r" is an honest circle. This module classifies a rail pair and,
 * for the two closed-form classes v1 admits (decision 2026-09-24:
 * right circular cylinder and cone/frustum), gives the forward map `D`,
 * its inverse `D⁻¹`, the orientation sign `σ`, the band's period, and a
 * disc admissibility predicate.
 *
 * | class | `D(u, v)` |
 * |---|---|
 * | `cylindrical` | `(σ·R·|Θ|·u, h·v)` |
 * | `conical` | `ρ(v)·(cos φ(u), sin φ(u))`, `ρ` = slant distance from the apex, `φ = k·u` |
 *
 * The `torsal` class (oblique cylinders, Bézier-rail cylinders,
 * Lang–Röschel patches, oblique cones) is **recognized** but returned as
 * `torsal-deferred` — it needs the quadrature table of slice 4c-T.
 * Anything that fails the torsal test is `non-developable` and has no
 * development at all; the caller refuses it (ADR-026 §4c.5).
 *
 * ## Input convention
 *
 * This module is pure math: no mesh, no half-edges. Each rail is handed
 * in already parameterized by the SURFACE `u` — i.e. `railB` is the
 * curve `u ↦ B(u)` that the surface formula reads, with the ADR-002
 * `B(1 − u)` boundary-walk reversal (or the monogon un-flipped pairing)
 * already applied by the adapter. {@link reverseArc} is the helper for
 * that reversal on an arc rail.
 *
 * ## Tolerances
 *
 * Every test is scale-relative (ADR-083 D2). Lengths are compared
 * against `DEVELOPMENT_REL · L`, where `L` is the AABB diagonal of the
 * rails' own samples; unit vectors, angles and the torsal residual are
 * dimensionless and compared against `DEVELOPMENT_REL` directly. The
 * torsal residual is normalized to a volume sine,
 * `|det[A′, B′, W]| / (|A′|·|B′|·|W|)`, so it is independent of the
 * host's size and of the rails' parameter speed.
 *
 * ## Failure is typed
 *
 * Classification returns a discriminated union; the inverse returns a
 * discriminated union; admissibility returns a discriminated union. No
 * zero / NaN / sentinel value is ever returned inside a success type.
 *
 * @see ADR-026 §4c.2, §4c.5
 * @see plan 026 slice 4c-1
 */

import { Vector3 } from './linear';
import type { ArcCurve } from '../half-edge/EdgeCurve';
import { TOLERANCES } from './KernelTolerances';
import { relativeCoincidenceTolerance, scaleFor } from './ScaleRelativeTolerance';
import { pointOnArc } from './ArcMath';
import {
    checkTorsalDiscAdmissible,
    developTorsalPoint,
    torsalPartials,
    undevelopTorsal,
    type TorsalDevelopment,
} from './TorsalDevelopment';
import { hypot2 } from './hypot';

// ─── Constants ──────────────────────────────────────────────────

/**
 * The dimensionless classification tolerance — the kernel's existing
 * scale-invariant developability threshold, `TOLERANCES.developability`
 * (`1e-9`, ADR-041), which already gates the Lang–Röschel verdict. One
 * developability band for the whole kernel: a patch the Bézier path calls
 * developable must not be refused here, nor the reverse.
 *
 * It is ~5 orders above double-precision noise (rail pairs authored in a
 * tilted, translated frame reproduce radii / axis directions to ~1e-14
 * relative) and far below any render budget: a host accepted at this
 * residual carries a metric error of ~1e-9·L, 50 nm on a 50 m building.
 * @internal
 */
export const DEVELOPMENT_REL: number = TOLERANCES.developability;

/** Rail samples used for every "for all u" test. Arc rails are analytic
 * (trigonometric in u), so a fixed dense sample is decisive for the
 * closed-form recognizers; general curve rails are only screened. */
const CLASSIFY_SAMPLES = 17;

const TWO_PI = 2 * Math.PI;

/** The outward reference must make at least this cosine (60°) with the
 * chart normal, either sign, to decide σ. The reference is meant to be
 * the true surface normal (`RuledSurface.normalAt`, |cos| ≈ 1); anything
 * near the tangent plane is not an orientation vote. */
const ORIENTATION_MIN_COS = 0.5;

// ─── Input types ────────────────────────────────────────────────

/**
 * One rail, parameterized by the surface `u ∈ [0, 1]`.
 *
 * - `arc`: a circular arc whose parameter `t` IS the surface `u`. The
 *   closed-form recognizers only fire on arc rails.
 * - `curve`: any other rail (a line, a Bézier). Only screened by the
 *   torsal test, so it can at best classify `torsal-deferred`.
 *   `tangent` is the analytic derivative w.r.t. `u` (not normalized) —
 *   required, because a finite-difference tangent's truncation error
 *   would sit on top of the residual the torsal test thresholds.
 * @internal
 */
export type DevelopmentRail =
    | { kind: 'arc'; arc: ArcCurve }
    | { kind: 'curve'; at: (u: number) => Vector3; tangent: (u: number) => Vector3 };

/**
 * A rail pair for {@link classifyDevelopment}.
 * @internal
 */
export interface DevelopmentRails {
    railA: DevelopmentRail;
    /** Rail B, read at the SURFACE `u` (the `1 − u` reversal already applied). */
    railB: DevelopmentRail;
    /**
     * One sample of the host's OUTWARD normal (e.g. `RuledSurface.normalAt`
     * at a reference parameter). Fixes `σ = sign((S_u × S_v)·N_out)`, so
     * developed angles run counter-clockwise seen from outside. Omitted,
     * `S_u × S_v` itself is taken as outward (`σ = +1`).
     */
    outward?: { u: number; v: number; normal: Vector3 };
}

// ─── Result types ───────────────────────────────────────────────

/** Fields shared by both closed-form developments. @internal */
interface DevelopmentBase {
    /** `+1` / `−1`: the developed plane's orientation relative to the chart. */
    sigma: 1 | -1;
    /** Both rails are full circles: `u` wraps, `u` and `u + 1` are one ruling. */
    closed: boolean;
    /** The rails' own length scale `L` (AABB diagonal), the tolerance anchor. */
    scale: number;
    /**
     * The largest normal curvature of the host (ADR-026 §4c.3):
     * `1/R` on a cylinder, `cos α / min(R_A, R_B)` on a cone. Drives the
     * ring's tessellation density in 4c-2.
     */
    maxNormalCurvature: number;
}

/**
 * A right circular cylinder band. `D(u, v) = (σ·width·u, height·v)`.
 * @internal
 */
export interface CylindricalDevelopment extends DevelopmentBase {
    class: 'cylindrical';
    radius: number;
    /** `|Θ|`, the rails' angular sweep. */
    sweep: number;
    /** Ruling length `h`. */
    height: number;
    /** Developed width `R·|Θ|` (the arc length of a rail). */
    width: number;
    /** On a closed band, the developed period `2πR` along x; else `null`. */
    period: number | null;
}

/**
 * A frustum band of a right circular cone.
 * `D(u, v) = ρ(v)·(cos(k·u), sin(k·u))`, `ρ(v) = ρ_A + v·(ρ_B − ρ_A)`.
 * @internal
 */
export interface ConicalDevelopment extends DevelopmentBase {
    class: 'conical';
    radiusA: number;
    radiusB: number;
    /** `|Θ|`, the rails' angular sweep. */
    sweep: number;
    /** Ruling (slant) length `ℓ = |B − A|`. */
    slant: number;
    /** `sin α = |R_B − R_A| / ℓ`, α the cone's half-angle. */
    sinAlpha: number;
    /** Slant distance from the apex to rail A / rail B. */
    rhoA: number;
    rhoB: number;
    /** Signed developed angular rate `dφ/du`; `|k| = |Θ|·sin α`. */
    phiRate: number;
    /** On a closed band, the developed sector angle `2π·sin α`; else `null`. */
    period: number | null;
}

/** @internal */
export type RuledDevelopment = CylindricalDevelopment | ConicalDevelopment;

/**
 * Any development a host can have: the two closed forms, or the torsal
 * quadrature table (`TorsalDevelopment`, slice 4c-T). `developPoint`,
 * `developedPartials`, `undevelopPoint`, `canonicalU` and
 * `checkDiscAdmissible` take either.
 * @internal
 */
export type AnyDevelopment = RuledDevelopment | TorsalDevelopment;

/**
 * Why a rail pair has no development in v1.
 *
 * - `torsal-deferred`: developable, but not closed form (oblique
 *   cylinders / cones, Bézier-rail cylinders, Lang–Röschel patches).
 *   Slice 4c-T.
 * - `non-developable` / `not-torsal`: `K ≠ 0` somewhere (hypar /
 *   twisted quad / hyperboloid / a ruled surface between tilted circles).
 * - `non-developable` / `rulings-cross`: torsal, but the rulings meet
 *   inside the domain (a coaxial double cone whose apex sits between
 *   the rails), so no injective development exists.
 * - `degenerate`: the input is not a usable rail pair (collapsed ruling,
 *   zero-radius or over-wound arc, non-finite geometry, or an outward
 *   reference perpendicular to the surface).
 * @internal
 */
export type DevelopmentFailure =
    | { ok: false; class: 'torsal-deferred'; residual: number; detail: string }
    | {
          ok: false;
          class: 'non-developable';
          reason: 'not-torsal' | 'rulings-cross';
          residual: number;
          detail: string;
      }
    | {
          ok: false;
          class: 'degenerate';
          reason: 'degenerate-rail' | 'degenerate-ruling' | 'orientation-ambiguous';
          detail: string;
      };

/** @internal */
export type DevelopmentClassification =
    | { ok: true; development: RuledDevelopment }
    | DevelopmentFailure;

/**
 * A developed-plane point.
 * @internal
 */
export interface DevelopedPoint {
    x: number;
    y: number;
}

/** @internal */
export type DevelopmentInverse =
    | { ok: true; u: number; v: number }
    | { ok: false; reason: 'at-apex' | 'non-finite' | 'outside-domain' };

/**
 * Disc admissibility (ADR-026 §4c.4 rule 15(f), §4c.6).
 *
 * - `invalid-radius`: `r` is not a finite positive length above the
 *   scale-relative floor.
 * - `exits-host-face`: the developed disc reaches a rail (`v = 0 / 1`),
 *   or on an open band a boundary ruling (`u = 0 / 1`), or its center is
 *   outside the domain.
 * - `wraps-band`: on a closed band the disc meets its own periodic copy
 *   (`2r ≥ 2πR` on a cylinder; angular width `≥` the sector on a cone).
 * @internal
 */
export type DiscAdmissibility =
    | { ok: true }
    | {
          ok: false;
          reason: 'invalid-radius' | 'exits-host-face' | 'wraps-band';
          detail: string;
      };

// ─── Rail evaluation ────────────────────────────────────────────

function arcBinormal(arc: ArcCurve): Vector3 {
    return new Vector3().crossVectors(arc.normal, arc.refAxis);
}

function evalArc(arc: ArcCurve, u: number): Vector3 {
    const a = arc.startAngle + u * arc.sweepAngle;
    return new Vector3()
        .addScaledVector(arc.refAxis, Math.cos(a))
        .addScaledVector(arcBinormal(arc), Math.sin(a))
        .multiplyScalar(arc.radius)
        .add(arc.center);
}

/** d/du of {@link evalArc} — NOT normalized (speed `R·|Θ|`). */
function arcDerivative(arc: ArcCurve, u: number): Vector3 {
    const a = arc.startAngle + u * arc.sweepAngle;
    return new Vector3()
        .addScaledVector(arc.refAxis, -Math.sin(a))
        .addScaledVector(arcBinormal(arc), Math.cos(a))
        .multiplyScalar(arc.radius * arc.sweepAngle);
}

function railPoint(rail: DevelopmentRail, u: number): Vector3 {
    return rail.kind === 'arc' ? evalArc(rail.arc, u) : rail.at(u);
}

function railDerivative(rail: DevelopmentRail, u: number): Vector3 {
    return rail.kind === 'arc' ? arcDerivative(rail.arc, u) : rail.tangent(u);
}

function isFiniteVec(p: Vector3): boolean {
    return Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z);
}

/**
 * The same arc traversed the other way: `reverseArc(a)(t) = a(1 − t)`.
 * The adapter uses it to hand rail B in at the surface `u`.
 * @internal
 */
export function reverseArc(arc: ArcCurve): ArcCurve {
    return {
        type: 'arc',
        center: arc.center.clone(),
        normal: arc.normal.clone(),
        radius: arc.radius,
        startAngle: arc.startAngle + arc.sweepAngle,
        sweepAngle: -arc.sweepAngle,
        refAxis: arc.refAxis.clone(),
    };
}

// ─── Classification ─────────────────────────────────────────────

function degenerate(
    reason: 'degenerate-rail' | 'degenerate-ruling' | 'orientation-ambiguous',
    detail: string,
): DevelopmentFailure {
    return { ok: false, class: 'degenerate', reason, detail };
}

/** Check an arc rail is a usable circle arc: finite, a non-degenerate
 * basis, radius above the floor, sweep in `(0, 2π]`. (The basis is not
 * re-orthonormalized here: evaluation follows `ArcMath.pointOnArc`
 * exactly, drift included, and the recognizers test the evaluated
 * points, so a drifted basis shows up as a failed recognizer rather than
 * a wrong development.) */
function arcRailProblem(arc: ArcCurve, scale: number, rel: number): string | null {
    if (!isFiniteVec(arc.center) || !isFiniteVec(arc.normal) || !isFiniteVec(arc.refAxis)) {
        return 'arc rail has non-finite geometry';
    }
    if (!Number.isFinite(arc.radius) || !Number.isFinite(arc.sweepAngle) || !Number.isFinite(arc.startAngle)) {
        return 'arc rail has non-finite parameters';
    }
    const zero = TOLERANCES.zeroVectorLength;
    if (arc.normal.length() <= zero || arcBinormal(arc).length() <= zero) {
        return 'arc rail has a degenerate basis';
    }
    if (!(arc.radius > rel * scale)) return 'arc rail radius is below the scale floor';
    const sweep = Math.abs(arc.sweepAngle);
    if (!(sweep > rel)) return 'arc rail has no sweep';
    if (sweep > TWO_PI * (1 + rel)) return 'arc rail winds more than once';
    return null;
}

/**
 * The normalized torsal residual `|det[A′, B′, W]| / (|A′|·|B′|·|W|)` at
 * `u` — a volume sine in `[0, 1]`, zero exactly where the surface is
 * torsal. A rail with vanishing derivative (a point rail: a cone to its
 * apex) makes the determinant vanish identically; it reads 0.
 */
function torsalResidualAt(rails: DevelopmentRails, u: number, scaleLen: number): number {
    const dA = railDerivative(rails.railA, u);
    const dB = railDerivative(rails.railB, u);
    const w = new Vector3().subVectors(railPoint(rails.railB, u), railPoint(rails.railA, u));
    const la = dA.length();
    const lb = dB.length();
    const lw = w.length();
    // Derivative floor: a rail whose speed is below rel·L per unit u is
    // a point for this purpose (the determinant vanishes with it).
    if (la <= DEVELOPMENT_REL * scaleLen || lb <= DEVELOPMENT_REL * scaleLen) return 0;
    const det = new Vector3().crossVectors(dA, dB).dot(w);
    return Math.abs(det) / (la * lb * lw);
}

/** Interior sample abscissae for the torsal screen (a rail's endpoint
 * tangent may be one-sided). */
function interiorSamples(): number[] {
    const out: number[] = [];
    for (let i = 0; i < CLASSIFY_SAMPLES; i++) out.push((i + 0.5) / CLASSIFY_SAMPLES);
    return out;
}

/** Endpoint-inclusive sample abscissae for the closed-form recognizers. */
function closedSamples(): number[] {
    const out: number[] = [];
    for (let i = 0; i < CLASSIFY_SAMPLES; i++) out.push(i / (CLASSIFY_SAMPLES - 1));
    return out;
}

function chartNormal(rails: DevelopmentRails, u: number, v: number): Vector3 {
    const su = new Vector3()
        .addScaledVector(railDerivative(rails.railA, u), 1 - v)
        .addScaledVector(railDerivative(rails.railB, u), v);
    const sv = new Vector3().subVectors(railPoint(rails.railB, u), railPoint(rails.railA, u));
    return su.cross(sv);
}

/**
 * Classify a rail pair's development (ADR-026 §4c.2).
 *
 * Order: input sanity → the closed-form recognizers (cylinder, then
 * cone — including the rulings-cross double cone) → the generic torsal
 * screen (`torsal-deferred` vs `non-developable / not-torsal`).
 *
 * @param rails The rail pair at the surface `u` (see the module doc).
 * @param rel Dimensionless tolerance; defaults to {@link DEVELOPMENT_REL}.
 * @internal
 */
export function classifyDevelopment(
    rails: DevelopmentRails,
    rel: number = DEVELOPMENT_REL,
): DevelopmentClassification {
    const us = closedSamples();
    const aPts: Vector3[] = [];
    const bPts: Vector3[] = [];
    for (const u of us) {
        const a = railPoint(rails.railA, u);
        const b = railPoint(rails.railB, u);
        if (!isFiniteVec(a) || !isFiniteVec(b)) {
            return degenerate('degenerate-rail', 'a rail evaluates to a non-finite point');
        }
        aPts.push(a);
        bPts.push(b);
    }
    const scale = scaleFor([...aPts, ...bPts]);
    if (!(scale > 0) || !Number.isFinite(scale)) {
        return degenerate('degenerate-rail', 'the rails have no extent');
    }
    const lenTol = rel * scale;

    for (const rail of [rails.railA, rails.railB]) {
        if (rail.kind !== 'arc') continue;
        const problem = arcRailProblem(rail.arc, scale, rel);
        if (problem) return degenerate('degenerate-rail', problem);
    }

    // A ruling that collapses to a point: the rails touch.
    const ws = us.map((_, i) => new Vector3().subVectors(bPts[i], aPts[i]));
    for (const w of ws) {
        if (w.length() <= lenTol) {
            return degenerate('degenerate-ruling', 'the rails touch: a ruling has zero length');
        }
    }

    // Orientation sign σ, decided once per host from the outward sample.
    let sigma: 1 | -1 = 1;
    if (rails.outward) {
        const { u, v, normal } = rails.outward;
        const n = chartNormal(rails, u, v);
        const nLen = n.length();
        const oLen = normal.length();
        if (!(nLen > 0) || !(oLen > 0)) {
            return degenerate('orientation-ambiguous', 'no surface normal at the outward reference');
        }
        const cos = n.dot(normal) / (nLen * oLen);
        // A reference (nearly) tangent to the surface casts no vote.
        if (!(Math.abs(cos) > ORIENTATION_MIN_COS)) {
            return degenerate(
                'orientation-ambiguous',
                'the outward reference is not close to the surface normal',
            );
        }
        sigma = cos > 0 ? 1 : -1;
    }

    if (rails.railA.kind === 'arc' && rails.railB.kind === 'arc') {
        const recognized = recognizeClosedForm(
            rails.railA.arc,
            rails.railB.arc,
            us,
            aPts,
            bPts,
            ws,
            scale,
            rel,
            sigma,
        );
        if (recognized) return recognized;
    }

    // Generic torsal screen.
    let residual = 0;
    for (const u of interiorSamples()) {
        const r = torsalResidualAt(rails, u, scale);
        if (!Number.isFinite(r)) return degenerate('degenerate-rail', 'torsal residual is non-finite');
        residual = Math.max(residual, r);
    }
    if (residual <= rel) {
        return {
            ok: false,
            class: 'torsal-deferred',
            residual,
            detail:
                'This curved face is developable but not a right circular cylinder or cone; ' +
                'decals on it are not supported yet.',
        };
    }
    return {
        ok: false,
        class: 'non-developable',
        reason: 'not-torsal',
        residual,
        detail: 'This curved face cannot be unrolled flat, so a circle has no exact shape on it.',
    };
}

/**
 * The closed-form recognizers. Returns a classification when the arc
 * pair is a right circular cylinder / cone band (or the rulings-cross
 * double cone), `null` to fall through to the generic torsal screen.
 */
function recognizeClosedForm(
    arcA: ArcCurve,
    arcB: ArcCurve,
    us: number[],
    aPts: Vector3[],
    bPts: Vector3[],
    ws: Vector3[],
    scale: number,
    rel: number,
    sigma: 1 | -1,
): DevelopmentClassification | null {
    const lenTol = rel * scale;
    const nA = arcA.normal.clone().normalize();
    const nB = arcB.normal.clone().normalize();
    // Parallel (or antiparallel — the same circle plane family) normals.
    if (new Vector3().crossVectors(nA, nB).length() > rel) return null;

    const sweep = Math.abs(arcA.sweepAngle);
    const closedA = Math.abs(sweep - TWO_PI) <= rel * TWO_PI;
    const closedB = Math.abs(Math.abs(arcB.sweepAngle) - TWO_PI) <= rel * TWO_PI;
    const closed = closedA && closedB;

    // ── Right circular cylinder: the ruling vector is constant and ∥ axis.
    const w0 = ws[0];
    const constantRuling = ws.every((w) => w.distanceTo(w0) <= lenTol);
    if (constantRuling) {
        const h = w0.length();
        const off = new Vector3().crossVectors(w0, nA).length() / h;
        if (off > rel) return null; // oblique cylinder: torsal, not closed form
        const radius = 0.5 * (arcA.radius + arcB.radius);
        const width = radius * sweep;
        return {
            ok: true,
            development: {
                class: 'cylindrical',
                sigma,
                closed,
                scale,
                maxNormalCurvature: 1 / radius,
                radius,
                sweep,
                height: h,
                width,
                period: closed ? TWO_PI * radius : null,
            },
        };
    }

    // ── Coaxial circles in parallel planes: cone, double cone, or twisted.
    const dc = new Vector3().subVectors(arcB.center, arcA.center);
    if (new Vector3().crossVectors(dc, nA).length() > lenTol) return null; // not coaxial
    const hAxis = dc.dot(nA);
    if (Math.abs(hAxis) <= lenTol) return null; // coplanar rails: not a band

    // Radial unit directions of each rail at the same u.
    let same = true;
    let opposite = true;
    for (let i = 0; i < us.length; i++) {
        const eA = new Vector3().subVectors(aPts[i], arcA.center).divideScalar(arcA.radius);
        const eB = new Vector3().subVectors(bPts[i], arcB.center).divideScalar(arcB.radius);
        if (eA.distanceTo(eB) > rel) same = false;
        if (eA.clone().add(eB).length() > rel) opposite = false;
        if (!same && !opposite) break;
    }
    if (opposite) {
        return {
            ok: false,
            class: 'non-developable',
            reason: 'rulings-cross',
            residual: 0,
            detail:
                'The rulings of this curved face cross the axis inside the face, ' +
                'so it cannot be unrolled flat without overlapping.',
        };
    }
    if (!same) return null; // twisted azimuth: hyperboloid — screened as not-torsal

    const rA = arcA.radius;
    const rB = arcB.radius;
    const dR = rB - rA;
    if (Math.abs(dR) <= lenTol) return null; // (a cylinder would have been caught above)
    const slant = hypot2(dR, hAxis);
    const sinAlpha = Math.abs(dR) / slant;
    const cosAlpha = Math.abs(hAxis) / slant;
    const rhoA = rA / sinAlpha;
    const rhoB = rB / sinAlpha;
    // Orientation: det[D_u, D_v] = −ρ·ρ′·k, ρ′ = ρ_B − ρ_A (sign of dR).
    // Choose the sign of k so that sign(det) = σ.
    const phiRate = -sigma * Math.sign(dR) * sweep * sinAlpha;
    return {
        ok: true,
        development: {
            class: 'conical',
            sigma,
            closed,
            scale,
            maxNormalCurvature: cosAlpha / Math.min(rA, rB),
            radiusA: rA,
            radiusB: rB,
            sweep,
            slant,
            sinAlpha,
            rhoA,
            rhoB,
            phiRate,
            period: closed ? TWO_PI * sinAlpha : null,
        },
    };
}

// ─── Memoization ────────────────────────────────────────────────

const MEMO_CAPACITY = 64;
const memo = new Map<string, DevelopmentClassification>();

function arcKey(arc: ArcCurve): string {
    const { center: c, normal: n, refAxis: r } = arc;
    return [c.x, c.y, c.z, n.x, n.y, n.z, r.x, r.y, r.z, arc.radius, arc.startAngle, arc.sweepAngle].join(',');
}

/**
 * {@link classifyDevelopment}, memoized by the rails' exact geometry
 * (every numeric field of both arcs, plus the outward sample). Only
 * arc/arc pairs are memoized — a `curve` rail is a closure with no
 * value identity, so it is classified afresh. The cache is bounded
 * (FIFO, {@link MEMO_CAPACITY} entries) and keyed by value, so a host
 * face whose rails move gets a fresh classification automatically.
 * @internal
 */
export function classifyDevelopmentCached(
    rails: DevelopmentRails,
    rel: number = DEVELOPMENT_REL,
): DevelopmentClassification {
    if (rails.railA.kind !== 'arc' || rails.railB.kind !== 'arc') {
        return classifyDevelopment(rails, rel);
    }
    const o = rails.outward;
    const key = [
        arcKey(rails.railA.arc),
        arcKey(rails.railB.arc),
        o ? [o.u, o.v, o.normal.x, o.normal.y, o.normal.z].join(',') : '-',
        rel,
    ].join('|');
    const hit = memo.get(key);
    if (hit) return hit;
    const result = classifyDevelopment(rails, rel);
    if (memo.size >= MEMO_CAPACITY) {
        const oldest = memo.keys().next().value;
        if (oldest !== undefined) memo.delete(oldest);
    }
    memo.set(key, result);
    return result;
}

// ─── Forward / inverse ──────────────────────────────────────────

/**
 * The forward development `D(u, v)`. On a closed band any real `u` is
 * accepted (the developed plane is unrolled continuously past the seam);
 * on an open band `u` outside `[0, 1]` extrapolates the same formula.
 * @internal
 */
export function developPoint(dev: AnyDevelopment, u: number, v: number): DevelopedPoint {
    if (dev.class === 'torsal') return developTorsalPoint(dev, u, v);
    if (dev.class === 'cylindrical') {
        return { x: dev.sigma * dev.width * u, y: dev.height * v };
    }
    const rho = dev.rhoA + v * (dev.rhoB - dev.rhoA);
    const phi = dev.phiRate * u;
    return { x: rho * Math.cos(phi), y: rho * Math.sin(phi) };
}

/**
 * The partials `D_u`, `D_v` at `(u, v)` — the developed images of
 * `S_u`, `S_v`. Isometry means `|D_u|² = |S_u|²`, `D_u·D_v = S_u·S_v`,
 * `|D_v|² = |S_v|²`. 4c-2 uses `D_u / |D_u|` as the descriptor's
 * angle-0 direction.
 * @internal
 */
export function developedPartials(
    dev: AnyDevelopment,
    u: number,
    v: number,
): { du: DevelopedPoint; dv: DevelopedPoint } {
    if (dev.class === 'torsal') return torsalPartials(dev, u, v);
    if (dev.class === 'cylindrical') {
        return { du: { x: dev.sigma * dev.width, y: 0 }, dv: { x: 0, y: dev.height } };
    }
    const rho = dev.rhoA + v * (dev.rhoB - dev.rhoA);
    const drho = dev.rhoB - dev.rhoA;
    const phi = dev.phiRate * u;
    const c = Math.cos(phi);
    const s = Math.sin(phi);
    return {
        du: { x: -rho * dev.phiRate * s, y: rho * dev.phiRate * c },
        dv: { x: drho * c, y: drho * s },
    };
}

/**
 * The inverse development `D⁻¹(p)`.
 *
 * On a cone the developed angle is only known modulo 2π, so the result
 * is the pre-image whose `u` lies nearest `nearU` (default: the middle of
 * the domain, `0.5`). Pass the decal center's `u` when inverting ring
 * samples so a ring straddling the seam of a closed band comes back as
 * one continuous (unwrapped) `u` run; {@link canonicalU} then wraps it.
 * The cylinder's inverse is linear and ignores `nearU`.
 * @internal
 */
export function undevelopPoint(
    dev: AnyDevelopment,
    p: DevelopedPoint,
    nearU: number = 0.5,
): DevelopmentInverse {
    if (dev.class === 'torsal') return undevelopTorsal(dev, p, nearU);
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isFinite(nearU)) {
        return { ok: false, reason: 'non-finite' };
    }
    if (dev.class === 'cylindrical') {
        return { ok: true, u: p.x / (dev.sigma * dev.width), v: p.y / dev.height };
    }
    const rho = hypot2(p.x, p.y);
    if (!(rho > relativeCoincidenceTolerance(dev.scale))) return { ok: false, reason: 'at-apex' };
    let phi = Math.atan2(p.y, p.x);
    const phiNear = dev.phiRate * nearU;
    phi += TWO_PI * Math.round((phiNear - phi) / TWO_PI);
    return { ok: true, u: phi / dev.phiRate, v: (rho - dev.rhoA) / (dev.rhoB - dev.rhoA) };
}

/**
 * `u` in canonical form: wrapped into `[0, 1)` on a closed band,
 * unchanged on an open one.
 * @internal
 */
export function canonicalU(dev: AnyDevelopment, u: number): number {
    if (!dev.closed) return u;
    const w = u - Math.floor(u);
    return w >= 1 ? 0 : w;
}

// ─── Admissibility ──────────────────────────────────────────────

/** Distance from `p` (polar `rho`, `phi`) to the ray from the origin at angle `psi`. */
function distanceToRay(rho: number, phi: number, psi: number): number {
    const along = rho * Math.cos(phi - psi);
    return along >= 0 ? rho * Math.abs(Math.sin(phi - psi)) : rho;
}

/**
 * Does the developed disc of on-surface radius `radius` about the
 * surface parameter `center` fit the host (ADR-026 §4c.4 rule 15(f))?
 *
 * Strict inside: the disc must clear every domain boundary by a
 * scale-relative margin. On an open band that is both rails and both
 * boundary rulings; on a closed band the rails, plus no overlap with
 * the disc's own periodic copy.
 * @internal
 */
export function checkDiscAdmissible(
    dev: AnyDevelopment,
    center: readonly [number, number],
    radius: number,
): DiscAdmissibility {
    if (dev.class === 'torsal') return checkTorsalDiscAdmissible(dev, center, radius);
    const margin = relativeCoincidenceTolerance(dev.scale);
    const [uc, vc] = center;
    if (!Number.isFinite(radius) || !(radius > margin)) {
        return { ok: false, reason: 'invalid-radius', detail: 'The radius must be a positive length.' };
    }
    if (!Number.isFinite(uc) || !Number.isFinite(vc)) {
        return { ok: false, reason: 'exits-host-face', detail: 'The center is not on the face.' };
    }
    const exits = (detail: string): DiscAdmissibility => ({ ok: false, reason: 'exits-host-face', detail });
    const wraps: DiscAdmissibility = {
        ok: false,
        reason: 'wraps-band',
        detail: 'The circle is too large: it would overlap itself around the curved face.',
    };
    if (!(vc > 0 && vc < 1)) return exits('The center is not on the face.');
    if (!dev.closed && !(uc > 0 && uc < 1)) return exits('The center is not on the face.');

    if (dev.class === 'cylindrical') {
        const yc = vc * dev.height;
        if (!(yc - radius > margin && yc + radius < dev.height - margin)) {
            return exits('The circle crosses the edge of the curved face.');
        }
        if (dev.closed) {
            if (!(2 * radius < (dev.period as number) - margin)) return wraps;
        } else {
            const xc = uc * dev.width;
            if (!(xc - radius > margin && xc + radius < dev.width - margin)) {
                return exits('The circle crosses the edge of the curved face.');
            }
        }
        return { ok: true };
    }

    const rhoC = dev.rhoA + vc * (dev.rhoB - dev.rhoA);
    const rhoMin = Math.min(dev.rhoA, dev.rhoB);
    const rhoMax = Math.max(dev.rhoA, dev.rhoB);
    if (!(rhoC - radius > rhoMin + margin && rhoC + radius < rhoMax - margin)) {
        return exits('The circle crosses the edge of the curved face.');
    }
    // Work in the un-mirrored wedge [0, |k|]: distances are mirror-invariant.
    const sector = Math.abs(dev.phiRate);
    if (dev.closed) {
        // The disc's widest angular extent seen from the apex is
        // 2·asin(r/ρc); the band identifies angles `sector` apart.
        const width = 2 * Math.asin(radius / rhoC);
        if (!(width < sector - margin / rhoC)) return wraps;
    } else {
        const phiC = uc * sector;
        if (!(distanceToRay(rhoC, phiC, 0) > radius + margin && distanceToRay(rhoC, phiC, sector) > radius + margin)) {
            return exits('The circle crosses the edge of the curved face.');
        }
    }
    return { ok: true };
}

// ─── Host front normal (ADR-026 4c-2; moved here for 4c-7) ─────

/**
 * The host's unit FRONT normal `(S_u × S_v)/|S_u × S_v|` at `(u, v)`,
 * from the surface-parameterized arc rails. Zero on a degenerate point.
 * @internal
 */
export function hostFrontNormal(railA: ArcCurve, railB: ArcCurve, u: number, v: number): Vector3 {
    const su = arcDerivative(railA, u).multiplyScalar(1 - v).addScaledVector(arcDerivative(railB, u), v);
    const sv = pointOnArc(railB, u).sub(pointOnArc(railA, u));
    const n = su.cross(sv);
    const len = n.length();
    return len > 0 ? n.divideScalar(len) : n;
}

