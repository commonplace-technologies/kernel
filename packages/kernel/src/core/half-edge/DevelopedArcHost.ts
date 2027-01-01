/**
 * ADR-026 Phase 4c, slice 4c-2 — evaluation of the `developed-arc`
 * {@link SurfaceTrim}: the decal circle of ADR-026 §4c.3.
 *
 * Three pieces live here:
 *
 *  1. **The host adapter** ({@link developHost}): turn a rail-pair host
 *     face into the {@link DevelopmentRails} that `RuledDevelopment`
 *     classifies, parameterized by exactly the surface
 *     `S(u, v) = (1 − v)·A(u) + v·B(1 − u)` that `tessellateSurfaceTrim`
 *     evaluates (each rail walked in its own traversal direction, rail B
 *     read at `1 − u`). Anything that does not classify `cylindrical` or
 *     `conical` is a typed failure.
 *  2. **The descriptor evaluator** ({@link developedArcUV},
 *     {@link developedArcPoints}, {@link developedArcPolyline}): intrinsic
 *     center / radius / angles → developed plane → `D⁻¹` → rails → 3D,
 *     plus the normal offset.
 *  3. **The self-loop side rule** ({@link selfLoopTrimForward}): which half
 *     of a self-loop trim walks the curve forward. ADR-026 §4c.4.1.
 *
 * ## Orientation convention (a deliberate reading of §4c.2)
 *
 * The ADR fixes the developed plane's orientation by `σ = sign((S_u × S_v)
 * · N_out)` against `RuledSurface.normalAt`. This module passes NO outward
 * sample to `classifyDevelopment`, so `σ = +1` relative to the host's own
 * `S_u × S_v` — which is the host face's LOOP-WINDING normal (the outer
 * loop runs rail A at `u: 0 → 1`, then up the `u = 1` connector, rail B
 * at `u: 1 → 0`, and down the `u = 0` connector: counter-clockwise in the
 * `(u, v)` chart). On every correctly wound face that IS `normalAt`'s
 * outward side. The two differ only where `normalAt` falls back to a
 * geometric heuristic (a monogon wall's corner Newell normal is zero, so
 * it guesses "radially outward"), and there the winding is the honest
 * reference: it is what ADR-006's inner-opposite-outer is stated against,
 * and it cannot flip under a heuristic between write and read. It also
 * keeps this module mesh-free: `normalAt` needs a mesh handle, and the
 * point of the resolved-host cache (§4c.4.2) is that no consumer does.
 *
 * ## Off the first-paint path
 *
 * This module (and `RuledDevelopment` under it) is loaded lazily; see
 * `DevelopedArcCore.ts` for the registry and the load contract. It
 * registers itself when it evaluates.
 *
 * ## Rail access
 *
 * The pure functions take the two rail operations they need (an arc
 * rail's traversal sense, rail sampling with endpoint snapping) as a
 * {@link RailAccess}; {@link RAIL_ACCESS} binds them to the kernel's own
 * samplers. `EdgeTessellation` reaches this module only through
 * `DevelopedArcCore`'s lazy `import()`, so importing `EdgeTessellation`
 * statically here makes no cycle.
 *
 * @see ADR-026 §4c.2–§4c.4
 * @see packages/kernel/src/core/math/RuledDevelopment.ts (slice 4c-1)
 */

import { Vector3 } from '../math/linear';
import type { Face, HalfEdge } from './HalfEdgeMesh';
import type { ArcCurve, DevelopedArc, DevelopedArcTrim, IntrinsicCircleTrim, SurfaceTrim } from './EdgeCurve';
import { SurfaceTrimUnresolved, isGeodesicCircleTrim, isIntrinsicCircleTrim } from './EdgeCurve';
import {
    geodesicCirclePoints,
    geodesicCirclePolyline,
    geodesicCircleUVAt,
    geodesicCircleUVSamples,
    geodesicHostSurface,
} from './GeodesicCircleTrim';
import {
    type HostSurfaceView,
    type RailAccess,
} from './DevelopedArcCore';
import { checkLiftedRingFaces, checkRingOrientation } from './TrimSideRule';
import { hasRails } from './FaceSurface';
import { selfLoopArcForward, sampleHalfEdgeAtParameters } from './EdgeTessellation';
import { TOLERANCES } from '../math/KernelTolerances';
import { RESIDUAL_REL } from '../math/ScaleRelativeTolerance';
import { pointOnArc } from '../math/ArcMath';
import {
    railPairIsClosed,
    railPairScale,
    railPoint,
    type RailCurveValue,
    type RailPairValue,
} from '../math/RailPairEval';
import {
    classifyDevelopmentCached,
    developPoint,
    developedPartials,
    undevelopPoint,
    canonicalU,
    reverseArc,
    checkDiscAdmissible,
    hostFrontNormal,
    type AnyDevelopment,
    type RuledDevelopment,
    type DevelopmentRail,
} from '../math/RuledDevelopment';
import {
    developTorsal,
    torsalFrontNormal,
    torsalSignedNormalCurvature,
    torsalSurfacePoint,
} from '../math/TorsalDevelopment';
import { hypot2 } from '../math/hypot';
import * as libm from '../math/fdlibm';
import { sampleLocal } from './RailSampleLocal';

// ─── Host development ───────────────────────────────────────────

/**
 * Why a host has no v1 development.
 *
 * - `host-kind-unsupported`: the host exposes no rail pair.
 * - `non-developable-host`: `K ≠ 0` (twisted quad, hypar, hyperboloid),
 *   or the rulings cross inside the domain.
 * - `development-deferred`: developable, but not a right circular
 *   cylinder or cone (oblique / Bézier-rail cylinders, Lang–Röschel
 *   patches, flat quads) — slice 4c-T; or rails of a kind the adapter
 *   does not read yet.
 * - `degenerate-host`: collapsed ruling, zero-radius rail, non-finite
 *   geometry.
 * @internal
 */
export type HostDevelopmentFailureReason =
    | 'host-kind-unsupported'
    | 'non-developable-host'
    | 'development-deferred'
    | 'degenerate-host';

/**
 * A host's development, with the host surface it develops.
 *
 * - `surfaceAt(u, v)` / `frontNormal(u, v)`: `S` and its unit FRONT normal
 *   `(S_u × S_v)/|…|`, `u` in the surface parameterization (unwrapped `u`
 *   accepted on a closed band).
 * - `signedNormalCurvature(u, v)`: the non-zero principal curvature,
 *   signed so that it is negative when the surface curves AWAY from its
 *   front (a cylinder seen from outside) — the Offset focal limit's input.
 * - `arcs`: the two rails as arcs in surface parameterization (`railB`
 *   already read at `1 − u`) on a closed-form host; `null` on a torsal one.
 * @internal
 */
export type HostDevelopment =
    | {
          ok: true;
          development: AnyDevelopment;
          surfaceAt(u: number, v: number): Vector3;
          frontNormal(u: number, v: number): Vector3;
          signedNormalCurvature(u: number, v: number): number;
          arcs: { railA: ArcCurve; railB: ArcCurve } | null;
      }
    | { ok: false; reason: HostDevelopmentFailureReason; detail: string };

/** One rail half-edge as a {@link DevelopmentRail} at the surface `u`. */
function surfaceRail(
    he: HalfEdge,
    readReversed: boolean,
    access: RailAccess,
): DevelopmentRail | null {
    const c = he.curve;
    if (c.type === 'arc') {
        // The half-edge's own walk: `pointOnArc(arc, fwd ? s : 1 − s)` at
        // its parameter s. Rail A reads s = u; rail B reads s = 1 − u.
        const walk = access.arcForward(he) ? c : reverseArc(c);
        return { kind: 'arc', arc: readReversed ? reverseArc(walk) : walk };
    }
    if (c.type === 'line') {
        if (!he.twin) return null;
        const o = he.twin.vertex.position.clone();
        const d = he.vertex.position.clone();
        const dir = d.clone().sub(o);
        return readReversed
            ? { kind: 'curve', at: (u) => o.clone().addScaledVector(dir, 1 - u), tangent: () => dir.clone().negate() }
            : { kind: 'curve', at: (u) => o.clone().addScaledVector(dir, u), tangent: () => dir.clone() };
    }
    return null;
}

/**
 * Classify a rail-pair host's development (ADR-026 §4c.2, v1 scope:
 * `cylindrical` / `conical`). Memoized underneath by rail geometry.
 * @internal
 */
export function developHost(host: Face, access: RailAccess): HostDevelopment {
    if (!hasRails(host.surface)) {
        return {
            ok: false,
            reason: 'host-kind-unsupported',
            detail: /* internal */ `host face has surface kind '${host.surface.kind}', which has no rail pair`,
        };
    }
    const { railA, railB } = host.surface;
    const a = surfaceRail(railA, false, access);
    const b = surfaceRail(railB, true, access);
    if (a && b) {
        const c = classifyDevelopmentCached({ railA: a, railB: b });
        if (c.ok) {
            if (a.kind !== 'arc' || b.kind !== 'arc') {
                // Unreachable: the closed-form recognizers only fire on arcs.
                return { ok: false, reason: 'development-deferred', detail: /* internal */ 'non-arc rails' };
            }
            return closedFormHost(c.development, a.arc, b.arc);
        }
        if (c.class === 'non-developable') {
            return { ok: false, reason: 'non-developable-host', detail: c.detail };
        }
        if (c.class !== 'torsal-deferred') {
            return { ok: false, reason: 'degenerate-host', detail: c.detail };
        }
    }
    // Torsal (or rails the closed-form classifier does not read): the
    // quadrature development, slice 4c-T.
    return torsalHost(host, access);
}

function closedFormHost(development: RuledDevelopment, railA: ArcCurve, railB: ArcCurve): HostDevelopment {
    const surfaceAt = (u: number, v: number) => pointOnArc(railA, u).multiplyScalar(1 - v).addScaledVector(pointOnArc(railB, u), v);
    const frontNormal = (u: number, v: number) => hostFrontNormal(railA, railB, u, v);
    return {
        ok: true,
        development,
        surfaceAt,
        frontNormal,
        signedNormalCurvature: (u, v) => {
            // Closed form: ±κ where κ is the development's bound on a
            // cylinder, and cos α / R(v) on a cone; the sign is which way
            // the axis lies from the front.
            const axis = railA.normal.clone().normalize();
            const q = surfaceAt(u, v).sub(railA.center);
            q.addScaledVector(axis, -q.dot(axis));
            const rho = q.length();
            const n = frontNormal(u, v);
            const nr = rho > 0 ? n.dot(q) / rho : 0;
            if (!(rho > 0) || nr === 0) return 0;
            return -nr / rho;
        },
        arcs: { railA, railB },
    };
}

/** Rail kinds the torsal development reads (a trim-railed bump wall is not a torsal host). */
function isTorsalRailCurve(he: HalfEdge): boolean {
    const t = he.curve.type;
    // (A row edge is read by evaluation like any other.)
    return t === 'arc' || t === 'ellipse' || t === 'line' || t === 'bezier-cubic' || t === 'bezier-general' || t === 'rational-bezier-cubic'
        || t === 'trim-rim';
}

/**
 * Does the development read `host`'s rails: a closed form or the torsal
 * table can answer for it, so a `development-deferred` verdict on it
 * means developable (flat), not "rails of a kind it does not read"?
 * @internal
 */
export function developmentReadsRails(host: Face): boolean {
    return hasRails(host.surface) && isTorsalRailCurve(host.surface.railA) && isTorsalRailCurve(host.surface.railB);
}

/**
 * The development's verdict on a rail-pair face (a review follow-up):
 * developable when it develops, or defers on rails it reads (a flat
 * face); not when the host is non-developable; `null` when it cannot
 * answer (rails it does not read, a degenerate host). Buildability, the
 * flat pattern and the ruled-face edit guard all read this one verdict.
 * @internal
 */
export function ruledDevelopmentVerdict(face: Face): boolean | null {
    const hd = developSurfaceTrimHost(face);
    if (hd.ok) return true;
    if (hd.reason === 'non-developable-host') return false;
    if (hd.reason === 'development-deferred' && developmentReadsRails(face)) return true;
    return null;
}

/**
 * Torsal hosts, memoized per face and keyed by the rails' geometry (the
 * table costs a quadrature; every ring evaluation reads it).
 */
const torsalCache = new WeakMap<Face, { key: string; result: HostDevelopment }>();

function railKey(he: HalfEdge): string {
    const o = he.twin?.vertex.position;
    const d = he.vertex.position;
    return JSON.stringify([he.curve, o ? [o.x, o.y, o.z] : null, [d.x, d.y, d.z]]);
}

/** Every sample of both rails within the kernel's residual band of one plane. */
function railPairIsFlat(railA: HalfEdge, railB: HalfEdge, access: RailAccess): boolean {
    const us = Array.from({ length: 17 }, (_, i) => i / 16);
    return pointsAreFlat([...access.sampleRail(railA, us), ...access.sampleRail(railB, us)]);
}

/** Every point within the kernel's residual band of one plane (the walk
 * order is rail A's samples, then rail B's). */
function pointsAreFlat(pts: readonly Vector3[]): boolean {
    const c = pts.reduce((acc, p) => acc.add(p), new Vector3()).divideScalar(pts.length);
    const n = new Vector3();
    for (let i = 0; i < pts.length; i++) {
        const a = pts[i].clone().sub(c), b = pts[(i + 1) % pts.length].clone().sub(c);
        n.add(a.cross(b));
    }
    let extent = 0;
    for (const p of pts) extent = Math.max(extent, p.distanceTo(c));
    if (!(n.lengthSq() > 0) || !(extent > 0)) return false;
    n.normalize();
    const band = RESIDUAL_REL * extent;
    return pts.every((p) => Math.abs(p.clone().sub(c).dot(n)) <= band);
}

function torsalHost(host: Face, access: RailAccess): HostDevelopment {
    if (!hasRails(host.surface)) {
        return { ok: false, reason: 'host-kind-unsupported', detail: /* internal */ 'no rail pair' };
    }
    const { railA, railB } = host.surface;
    if (!isTorsalRailCurve(railA) || !isTorsalRailCurve(railB)) {
        return { ok: false, reason: 'development-deferred', detail: /* internal */ 'the host rails are not curves the torsal development reads' };
    }
    const key = railKey(railA) + '|' + railKey(railB);
    const hit = torsalCache.get(host);
    if (hit && hit.key === key) return hit.result;
    const closed = railA.twin?.vertex === railA.vertex && railB.twin?.vertex === railB.vertex;
    // A flat rail pair (a planar ruled quad) is torsal too, but a circle on
    // a flat face is the planar imprint's (`imprintMonogon`), not a
    // developed arc: one representation per circle.
    if (railPairIsFlat(railA, railB, access)) {
        const result: HostDevelopment = {
            ok: false, reason: 'development-deferred', detail: /* internal */ 'the host is flat: a circle on it is a planar imprint',
        };
        torsalCache.set(host, { key, result });
        return result;
    }
    // Sampled relative to a corner of the host (`RailSampleLocal.ts`):
    // far from the origin the differences read the rails, not rounding.
    const origin = access.sampleRail(railA, [0])[0];
    const t = developTorsal(
        { a: (u) => sampleLocal(railA, [u], origin, access.sampleRail)[0], b: (u) => sampleLocal(railB, [1 - u], origin, access.sampleRail)[0], origin },
        { closed },
    );
    const result = torsalResult(t);
    torsalCache.set(host, { key, result });
    return result;
}

/** A torsal development's outcome as a {@link HostDevelopment}. */
function torsalResult(t: ReturnType<typeof developTorsal>): HostDevelopment {
    let result: HostDevelopment;
    if (t.ok) {
        const dev = t.development;
        result = {
            ok: true,
            development: dev,
            surfaceAt: (u, v) => torsalSurfacePoint(dev, u, v),
            frontNormal: (u, v) => torsalFrontNormal(dev, u, v),
            signedNormalCurvature: (u, v) => torsalSignedNormalCurvature(dev, u, v),
            arcs: null,
        };
    } else if (t.reason === 'not-torsal' || t.reason === 'rulings-cross') {
        result = { ok: false, reason: 'non-developable-host', detail: t.detail };
    } else {
        result = { ok: false, reason: 'degenerate-host', detail: t.detail };
    }
    return result;
}

/**
 * ADR-108 K4 — the development of a rail pair carried BY VALUE (a trim
 * rim's host, `RailTrimRim`): the classification and evaluators of
 * {@link developHost}, read off the value's own rails (rail B already
 * paired, `B(u)` the far end of the ruling through `A(u)`). Not memoized
 * here: the trim-rim evaluator holds one per host value.
 * @internal
 */
export function developRailPairValue(rails: RailPairValue): HostDevelopment {
    const toDev = (c: RailCurveValue): DevelopmentRail | null => {
        if (c.type === 'arc') return { kind: 'arc', arc: c };
        if (c.type === 'segment') {
            const dir = c.b.clone().sub(c.a);
            return { kind: 'curve', at: (u) => c.a.clone().addScaledVector(dir, u), tangent: () => dir.clone() };
        }
        return null;
    };
    const a = toDev(rails.railA), b = toDev(rails.railB);
    if (a && b) {
        const c = classifyDevelopmentCached({ railA: a, railB: b });
        if (c.ok) {
            if (a.kind !== 'arc' || b.kind !== 'arc') {
                return { ok: false, reason: 'development-deferred', detail: /* internal */ 'non-arc rails' };
            }
            return closedFormHost(c.development, a.arc, b.arc);
        }
        if (c.class === 'non-developable') return { ok: false, reason: 'non-developable-host', detail: c.detail };
        if (c.class !== 'torsal-deferred') return { ok: false, reason: 'degenerate-host', detail: c.detail };
    }
    const torsalKind = (c: RailCurveValue) => c.type === 'arc' || c.type === 'segment' || c.type === 'bezier-cubic'
        || c.type === 'bezier-general' || c.type === 'rational-bezier-cubic' || c.type === 'trim-rim';
    if (!torsalKind(rails.railA) || !torsalKind(rails.railB)) {
        return { ok: false, reason: 'development-deferred', detail: /* internal */ 'the host rails are not curves the torsal development reads' };
    }
    const us = Array.from({ length: 17 }, (_, i) => i / 16);
    if (pointsAreFlat([...us.map((u) => railPoint(rails.railA, u)), ...us.map((u) => railPoint(rails.railB, 1 - u))])) {
        return { ok: false, reason: 'development-deferred', detail: /* internal */ 'the host is flat: a circle on it is a planar imprint' };
    }
    const closed = railPairIsClosed(rails, TOLERANCES.railSurfaceIncidenceRel * railPairScale(rails));
    return torsalResult(developTorsal(
        { a: (u) => railPoint(rails.railA, u), b: (u) => railPoint(rails.railB, u) },
        { closed },
    ));
}

// ─── Descriptor evaluation ──────────────────────────────────────

/**
 * The `(u, v)` of a developed arc at parameter `t` (ADR-026 §4c.3). The
 * returned `u` is UNWRAPPED (continuous about the center's `u`); wrap it
 * with `canonicalU` before reading the rails. `null` when the developed
 * point has no pre-image (the apex of a cone).
 * @internal
 */
export function developedArcUV(
    dev: AnyDevelopment,
    arc: DevelopedArc,
    t: number,
): { u: number; v: number } | null {
    const [uc, vc] = arc.center;
    const c = developPoint(dev, uc, vc);
    const { du } = developedPartials(dev, uc, vc);
    const len = hypot2(du.x, du.y);
    if (!(len > 0)) return null;
    const e1x = du.x / len;
    const e1y = du.y / len;
    // ê₂ = ê₁ rotated +90° (CCW in the developed plane, i.e. CCW about
    // the host's front — see the module header).
    const e2x = -e1y;
    const e2y = e1x;
    const phi = arc.startAngle + t * arc.sweepAngle;
    const cos = libm.cos(phi);
    const sin = libm.sin(phi);
    const p = {
        x: c.x + arc.radius * (cos * e1x + sin * e2x),
        y: c.y + arc.radius * (cos * e1y + sin * e2y),
    };
    const inv = undevelopPoint(dev, p, uc);
    return inv.ok ? { u: inv.u, v: inv.v } : null;
}

/** Floor on a developed arc's sample count (a full circle gets ≥ 8 chords). */
const DEVELOPED_ARC_MIN_SAMPLES = 9;
/** Ceiling, so a pathological chord budget cannot allocate without bound. */
const DEVELOPED_ARC_MAX_SAMPLES = 1 << 14;

/**
 * Sample count for a developed arc under a chord budget (ADR-026 §4c.3).
 *
 * The ring's 3D curvature is `κ² = κ_g² + κ_n²` with `κ_g = 1/r` (the
 * developed circle) and `|κ_n| ≤ κ_max(host)`, so `κ ≤ κ̂ = √(1/r² +
 * κ_max²)`. A chord spanning arc length `s` of a curve whose curvature is
 * at most `κ̂` sags at most `(1 − cos(κ̂·s/2))/κ̂`, so the budget allows a
 * TURNING angle `θ = 2·acos(1 − dev·κ̂)` per chord, i.e. arc length
 * `s = θ/κ̂`. A developed-angle step `Δφ` covers `s = r·Δφ`, hence
 * `Δφ = θ / (r·κ̂)` and the count is `⌈|sweep|·r·κ̂ / θ⌉ + 1`.
 *
 * **Erratum against the ADR text.** §4c.3 writes
 * `⌈|sweep| / (2·acos(1 − dev·κ̂))⌉ + 1`, treating the developed angle as
 * the turning angle. That under-samples by the factor `r·κ̂ = √(1 +
 * (r·κ_max)²) ≥ 1` — measured 1.07 × the budget at `R = 5, r = 1.5` —
 * because the ring turns faster than its developed angle wherever the
 * wall curves it.
 *
 * **A lifted ring (ADR-026 4c-7).** The offset map `S + d·N` stretches the
 * surface by at most `s = 1 + |d|·κ_max` along a principal direction, and
 * a chord's sag grows at most linearly with that stretch while it falls
 * with the square of the step — so a ring evaluated at `|offset| = d`
 * takes `√s` times the samples. (Measured: the offset-0 count left an
 * outward bump's rim at 1.29 × the budget at `R = 5, d = 2`.) A rim a
 * bump's wall pairs with another must share its count, so the render path
 * samples the host's rim at the largest offset in its bump stack.
 * @internal
 */
export function developedArcSampleCount(
    dev: AnyDevelopment,
    arc: DevelopedArc,
    maxDeviation: number,
    offset: number = 0,
): number {
    const r = Math.abs(arc.radius);
    const sweep = Math.abs(arc.sweepAngle);
    if (!(r > 0) || !(sweep > 0) || !(maxDeviation > 0)) return DEVELOPED_ARC_MIN_SAMPLES;
    const kappa = hypot2(1 / r, dev.maxNormalCurvature);
    const ratio = Math.min(1, maxDeviation * kappa);
    const turning = 2 * libm.acos(1 - ratio);
    const perSeg = turning / (r * kappa);
    if (!Number.isFinite(perSeg) || perSeg <= 0) return DEVELOPED_ARC_MAX_SAMPLES;
    const lift = Math.sqrt(1 + Math.abs(offset) * dev.maxNormalCurvature);
    const n = Math.ceil((sweep * lift) / perSeg) + 1;
    return Math.min(DEVELOPED_ARC_MAX_SAMPLES, Math.max(DEVELOPED_ARC_MIN_SAMPLES, n));
}

function resolveDevelopment(trim: SurfaceTrim, host: Face, access: RailAccess) {
    const hd = developHost(host, access);
    if (!hd.ok) {
        throw new SurfaceTrimUnresolved(
            hd.reason === 'host-kind-unsupported' ? 'host-has-no-rails' : 'host-not-developable',
            trim.hostFaceId,
            `${hd.reason}: ${hd.detail}`,
        );
    }
    return hd;
}

/**
 * Evaluate a developed-arc trim at explicit curve parameters `ts`, in the
 * descriptor's canonical `t` order: `S(uv(t)) + offset·N(uv(t))`. Rails
 * are read through the same endpoint-snapping sampler the ruled-face and
 * `uv-*` trim tessellators use, so the ring lands on the rendered wall.
 *
 * @throws {SurfaceTrimUnresolved} when the host has no rails or no v1
 *         development, or a sample has no pre-image.
 * @internal
 */
export function developedArcPoints(
    trim: IntrinsicCircleTrim,
    host: Face,
    access: RailAccess,
    ts: readonly number[],
): Vector3[] {
    // ADR-108 D7 — a geodesic circle has its own evaluator.
    if (isGeodesicCircleTrim(trim)) return geodesicCirclePoints(trim, host, access, ts);
    const hd = resolveDevelopment(trim, host, access);
    const dev = hd.development;
    if (!hasRails(host.surface)) throw new SurfaceTrimUnresolved('host-has-no-rails', trim.hostFaceId, /* internal */ 'no rails');
    const uvs: Array<{ u: number; v: number }> = [];
    for (const t of ts) {
        const uv = developedArcUV(dev, trim.uvCurve, t);
        if (!uv) {
            throw new SurfaceTrimUnresolved(
                'host-not-developable',
                trim.hostFaceId,
                /* internal */ `developed-arc sample t=${t} has no pre-image (it reaches the cone's apex)`,
            );
        }
        uvs.push({ u: canonicalU(dev, uv.u), v: uv.v });
    }
    const aPts = access.sampleRail(host.surface.railA, uvs.map((p) => p.u));
    const bPts = access.sampleRail(host.surface.railB, uvs.map((p) => 1 - p.u));
    const offset = trim.offset ?? 0;
    const out: Vector3[] = [];
    for (let i = 0; i < uvs.length; i++) {
        const { u, v } = uvs[i];
        const p = new Vector3(
            (1 - v) * aPts[i].x + v * bPts[i].x,
            (1 - v) * aPts[i].y + v * bPts[i].y,
            (1 - v) * aPts[i].z + v * bPts[i].z,
        );
        if (offset !== 0) p.addScaledVector(hd.frontNormal(u, v), offset);
        out.push(p);
    }
    return out;
}

/**
 * Tessellate a developed-arc trim under a chord budget, canonical `t`
 * order (a full circle's first and last points coincide).
 *
 * @throws {SurfaceTrimUnresolved} see {@link developedArcPoints}.
 * @internal
 */
export function developedArcPolyline(
    trim: IntrinsicCircleTrim,
    host: Face,
    access: RailAccess,
    maxDeviation: number,
): Vector3[] {
    if (isGeodesicCircleTrim(trim)) return geodesicCirclePolyline(trim, host, access, maxDeviation);
    const hd = resolveDevelopment(trim, host, access);
    const n = developedArcSampleCount(hd.development, trim.uvCurve, maxDeviation, trim.offset ?? 0);
    const ts: number[] = [];
    for (let i = 0; i < n; i++) ts.push(i / (n - 1));
    return developedArcPoints(trim, host, access, ts);
}

/**
 * ADR-026 4c-3b — the `(u, v)` pre-images of {@link developedArcPolyline}'s
 * points, at the same parameters, in canonical `t` order. `u` is UNWRAPPED
 * (continuous about the center's `u`), so a ring across a closed band's
 * seam reads as one contiguous run. This is what the render path feeds the
 * `(u, v)` triangulator: the descriptor's own values, no inversion.
 * `densityOffset` (4c-7) sets the sample count as for a ring at that
 * offset (default: the trim's own).
 *
 * @throws {SurfaceTrimUnresolved} see {@link developedArcPoints}.
 * @internal
 */
export function developedArcUVSamples(
    trim: IntrinsicCircleTrim,
    host: Face,
    access: RailAccess,
    maxDeviation: number,
    densityOffset: number = trim.offset ?? 0,
): Array<[number, number]> {
    if (isGeodesicCircleTrim(trim)) return geodesicCircleUVSamples(trim, host, access, maxDeviation, densityOffset);
    const hd = resolveDevelopment(trim, host, access);
    const n = developedArcSampleCount(hd.development, trim.uvCurve, maxDeviation, densityOffset);
    const out: Array<[number, number]> = [];
    for (let i = 0; i < n; i++) {
        const uv = developedArcUV(hd.development, trim.uvCurve, i / (n - 1));
        if (!uv) {
            throw new SurfaceTrimUnresolved('host-not-developable', trim.hostFaceId, /* internal */ 'a ring sample has no pre-image');
        }
        out.push([uv.u, uv.v]);
    }
    return out;
}

/**
 * ADR-026 4c-4 — the `(u, v)` pre-images of {@link developedArcPoints}'s
 * points at explicit curve parameters `ts`, in canonical `t` order, `u`
 * UNWRAPPED about the center. The BSP gateway samples a ring at the
 * per-edge count its shared densification settled on, so it needs the
 * parameters, not a chord budget, to pair each `(u, v)` with the point
 * the edge's polyline carries at the same `t`.
 *
 * @throws {SurfaceTrimUnresolved} see {@link developedArcPoints}.
 * @internal
 */
export function developedArcUVAt(
    trim: IntrinsicCircleTrim,
    host: Face,
    access: RailAccess,
    ts: readonly number[],
): Array<[number, number]> {
    if (isGeodesicCircleTrim(trim)) return geodesicCircleUVAt(trim, host, access, ts);
    const hd = resolveDevelopment(trim, host, access);
    const out: Array<[number, number]> = [];
    for (const t of ts) {
        const uv = developedArcUV(hd.development, trim.uvCurve, t);
        if (!uv) {
            throw new SurfaceTrimUnresolved('host-not-developable', trim.hostFaceId, /* internal */ 'a ring sample has no pre-image');
        }
        out.push([uv.u, uv.v]);
    }
    return out;
}

// ─── The host as a surface ──────────────────────────────────────

/**
 * The host as a {@link HostSurfaceView}: through its development when it
 * unrolls (one non-zero principal curvature, `signedNormalCurvature`), else
 * — a wall that does not unroll, which takes the geodesic circle — through
 * the geodesic integrator's rail jets. `null` for anything else (no rails,
 * a degenerate or deferred host).
 * @internal
 */
export function hostSurfaceView(host: Face, access: RailAccess): HostSurfaceView | null {
    const hd = developHost(host, access);
    if (hd.ok) {
        return {
            developable: true,
            surfaceAt: hd.surfaceAt,
            frontNormal: hd.frontNormal,
            principalCurvatures: (u, v) => {
                const k = hd.signedNormalCurvature(u, v);
                return k < 0 ? [k, 0] : [0, k];
            },
        };
    }
    if (hd.reason !== 'non-developable-host') return null;
    const g = geodesicHostSurface(host, access);
    return g ? { developable: false, ...g } : null;
}

// ─── Mesh-level entry points ────────────────────────────────────

/**
 * ADR-026 §4c.2 — a rail-pair host's v1 development, read through the
 * same rail parameterization `tessellateSurfaceTrim` evaluates.
 * @internal
 */
export function developSurfaceTrimHost(host: Face): HostDevelopment {
    if (!hasRails(host.surface)) {
        return { ok: false, reason: 'host-kind-unsupported', detail: /* internal */ `surface kind '${host.surface.kind}' has no rail pair` };
    }
    return developHost(host, RAIL_ACCESS);
}

/**
 * ADR-026 §4c.3 — evaluate a developed-arc trim on `host` at explicit
 * curve parameters, in the descriptor's canonical `t` order (not a
 * half-edge's walk). The point an imprint places its vertex at is
 * `developedArcTrimPointsAt(trim, host, [0])[0]`.
 *
 * @throws {SurfaceTrimUnresolved} when the host has no v1 development.
 * @internal
 */
export function developedArcTrimPointsAt(
    trim: SurfaceTrim,
    host: Face,
    ts: readonly number[],
): Vector3[] {
    if (!isIntrinsicCircleTrim(trim)) throw new Error('developedArcTrimPointsAt: not a developed-arc or geodesic-circle trim');
    return developedArcPoints(trim, host, RAIL_ACCESS, ts);
}

// ─── Validator rule 15 (d–g) ────────────────────────────────────

/** Samples along a developed SUB-arc for rule 15(f)'s domain check. */
const DEVELOPED_SUBARC_DOMAIN_SAMPLES = 33;

/**
 * Validator rule 15 (d–g) for one `developed-arc` trim (ADR-026 §4c.4).
 * Lives here, not in `MeshValidator`, so the development math stays off
 * the first-paint path. Pushes into `errors`; returns `false` when the
 * trim cannot be evaluated (the caller then skips the endpoint check).
 * @internal
 */
export function checkDevelopedArcDescriptor(
    h: HalfEdge,
    trim: DevelopedArcTrim,
    hostFace: Face,
    access: RailAccess,
    tag: string,
    errors: string[],
): boolean {
    const arc = trim.uvCurve;

    // (d) the host has a v1 development.
    const hd = developHost(hostFace, access);
    if (!hd.ok) {
        errors.push(
            `${tag} 15(d): developed-arc host ${trim.hostFaceId} does not classify ` +
            `cylindrical | conical (${hd.reason}: ${hd.detail})`,
        );
        return false;
    }
    const dev = hd.development;
    if (
        !Number.isFinite(arc.center[0]) || !Number.isFinite(arc.center[1])
        || !Number.isFinite(arc.radius) || !(arc.radius > 0)
        || !Number.isFinite(arc.startAngle) || !Number.isFinite(arc.sweepAngle)
    ) {
        errors.push(`${tag} developed-arc has a non-finite or non-positive parameter`);
        return false;
    }

    // (e) self-loop ⇔ full sweep.
    const selfLoop = !!h.twin && h.twin.vertex === h.vertex;
    const full = Math.abs(Math.abs(arc.sweepAngle) - 2 * Math.PI) <= TOLERANCES.developedFullSweep;
    if (selfLoop !== full) {
        errors.push(
            `${tag} 15(e): ${selfLoop ? 'self-loop' : 'open'} edge carries sweep ` +
            `${arc.sweepAngle.toFixed(12)} (a self-loop edge ⇔ |sweep| = 2π)`,
        );
    }

    // (f) strictly inside the host domain; no periodic self-overlap.
    if (dev.closed && !(arc.center[0] >= 0 && arc.center[0] < 1)) {
        errors.push(`${tag} 15(f): center u=${arc.center[0]} is not canonical [0, 1) on a closed band`);
    }
    if (full) {
        const adm = checkDiscAdmissible(dev, arc.center, arc.radius);
        if (!adm.ok) {
            errors.push(`${tag} 15(f): developed circle is not inside the host (${adm.reason}: ${adm.detail})`);
        }
    } else {
        // ADR-026 4c-X — a sub-arc lies in the CLOSED domain: a circle
        // that runs off the wall over a rim (or an open band's end ruling)
        // is cut there, so its stretches end ON the domain's edge.
        const m = TOLERANCES.railSurfaceParam;
        for (let i = 0; i < DEVELOPED_SUBARC_DOMAIN_SAMPLES; i++) {
            const uv = developedArcUV(dev, arc, i / (DEVELOPED_SUBARC_DOMAIN_SAMPLES - 1));
            const inside = !!uv && uv.v >= -m && uv.v <= 1 + m && (dev.closed || (uv.u >= -m && uv.u <= 1 + m));
            if (!inside) {
                errors.push(`${tag} 15(f): developed sub-arc leaves the host domain`);
                break;
            }
        }
    }

    // (i) ADR-026 4c-7 — a LIFTED ring (offset ≠ 0) is the rim of an
    // Offset bump: each of its faces is a host-patch cap at the same
    // offset or a bump wall carrying it as a rail.
    checkLiftedRingFaces(h, trim, tag, errors);

    // (g) orientation, on a self-loop.
    if (selfLoop) checkRingOrientation(h, arc.sweepAngle, hostFace, tag, errors);
    return true;
}

/**
 * Does an ARC half-edge walk its shared `ArcCurve` at `t = 0 → 1`? The
 * one direction rule every arc sampler in `EdgeTessellation` applies: a
 * self-loop defers to `selfLoopArcForward`; an open arc walks forward iff
 * its origin is (nearer) the curve's `t = 0` point.
 * @internal
 */
export function arcHalfEdgeWalksForward(he: HalfEdge): boolean {
    if (he.curve.type !== 'arc' || !he.twin) return true;
    if (he.twin.vertex === he.vertex) return selfLoopArcForward(he);
    const p0 = pointOnArc(he.curve, 0);
    return p0.distanceToSquared(he.twin.vertex.position) <= p0.distanceToSquared(he.vertex.position);
}

/**
 * The kernel's rail sampler, as the {@link RailAccess} the pure functions
 * above take.
 * @internal
 */
export const RAIL_ACCESS: RailAccess = {
    arcForward: arcHalfEdgeWalksForward,
    sampleRail: (he, params) => sampleHalfEdgeAtParameters(he, params),
};


// Re-exported for callers that already import the heavy module.
export { hostFrontNormal } from '../math/RuledDevelopment';
export { selfLoopTrimForward, DevelopedTrimRejection, type DevelopedTrimRejectionReason, type RailAccess } from './DevelopedArcCore';
