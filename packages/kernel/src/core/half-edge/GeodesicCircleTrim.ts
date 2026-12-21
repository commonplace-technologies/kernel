/**
 * ADR-108 D7 — the `geodesic-circle` {@link SurfaceTrim}: a circle drawn
 * on a rail-pair wall that does not unroll, evaluated by the exponential
 * map (`math/GeodesicCircle.ts`).
 *
 * Four pieces live here, all in the developed-arc chunk (off first
 * paint; `DevelopedArcTrim.ts` imports this module):
 *
 *  1. **The host adapter** ({@link geodesicSurfaceOf}): a rail-pair face
 *     as the {@link GeodesicSurface} the integrator reads, in exactly the
 *     chart the other trims use (`S(u, v) = (1 − v)·A(u) + v·B(1 − u)`,
 *     each rail walked its own way). Arc and line rails get analytic
 *     derivatives; cubic and general Bézier rails finite differences of
 *     the rail sampler (a looser certificate). Memoized by rail geometry.
 *  2. **The evaluator**: `(u, v)` and points at curve parameters, sample
 *     counts and polylines under a chord budget. Points are read through
 *     the same rail sampler every other trim uses, so the ring lands on
 *     the drawn wall; only the `(u, v)` comes from the integrator. Rings
 *     are memoized by host geometry and descriptor.
 *  3. **Rule 15** for the kind ({@link checkGeodesicCircleDescriptor}).
 *  4. **Admission** of a new circle ({@link admitGeodesicCircle}), the
 *     disc test the picks read, and the radius under the cursor.
 *
 * @see ADR-108 D7
 * @internal
 */
import { say, sentences } from '../messages/say';
import { Vector3 } from '../math/linear';
import type { ArcCurve, GeodesicCircle, GeodesicCircleTrim } from './EdgeCurve';
import { SurfaceTrimUnresolved, bindSurfaceTrimHost, surfaceTrimHostCache } from './EdgeCurve';
import type { Face, HalfEdge } from './HalfEdgeMesh';
import type { RailAccess } from './DevelopedArcCore';
import { hasRails } from './FaceSurface';
import { checkLiftedRingFaces, checkRingOrientation } from './TrimSideRule';
import { TOLERANCES } from '../math/KernelTolerances';
import { reverseArc } from '../math/RuledDevelopment';
import {
    buildGeodesicRing,
    checkGeodesicArc,
    checkGeodesicDisc,
    geodesicCircleThrough,
    geodesicFrontNormal,
    geodesicPrincipalCurvatures,
    geodesicLog,
    geodesicMetric,
    geodesicRingPolygon,
    pointInGeodesicRing,
    type GeodesicCircleSpec,
    type GeodesicRing,
    type GeodesicSurface,
    type RailJet,
} from '../math/GeodesicCircle';
import * as libm from '../math/fdlibm';

// ─── Rail jets ──────────────────────────────────────────────────

function arcJet(arc: ArcCurve): RailJet {
    const c = arc.center, r = arc.radius, a0 = arc.startAngle, sw = arc.sweepAngle;
    const ref = arc.refAxis;
    const bin = new Vector3().crossVectors(arc.normal, arc.refAxis);
    return (u, out) => {
        const a = a0 + u * sw;
        const cs = libm.cos(a), sn = libm.sin(a);
        out[0] = c.x + r * (cs * ref.x + sn * bin.x);
        out[1] = c.y + r * (cs * ref.y + sn * bin.y);
        out[2] = c.z + r * (cs * ref.z + sn * bin.z);
        const k1 = r * sw;
        out[3] = k1 * (-sn * ref.x + cs * bin.x);
        out[4] = k1 * (-sn * ref.y + cs * bin.y);
        out[5] = k1 * (-sn * ref.z + cs * bin.z);
        const k2 = -r * sw * sw;
        out[6] = k2 * (cs * ref.x + sn * bin.x);
        out[7] = k2 * (cs * ref.y + sn * bin.y);
        out[8] = k2 * (cs * ref.z + sn * bin.z);
    };
}

function lineJet(o: Vector3, d: Vector3): RailJet {
    return (u, out) => {
        out[0] = o.x + u * d.x; out[1] = o.y + u * d.y; out[2] = o.z + u * d.z;
        out[3] = d.x; out[4] = d.y; out[5] = d.z;
        out[6] = 0; out[7] = 0; out[8] = 0;
    };
}

/** Finite-difference steps: second-order stencils, as `TorsalDevelopment` takes them. */
const FD_STEP_1 = 1 / (1 << 20);
const FD_STEP_2 = 1 / (1 << 13);

/** A rail known only by its sampler: derivatives are central differences (shifted inside `[0, 1]` on an open rail). */
function sampledJet(at: (u: number) => Vector3, closed: boolean): RailJet {
    const f = (u: number) => at(closed ? u - Math.floor(u) : Math.min(1, Math.max(0, u)));
    const center = (u: number, h: number) => (closed ? u : Math.min(1 - h, Math.max(h, u)));
    return (u, out) => {
        const p = f(u);
        const c1 = center(u, FD_STEP_1);
        const d1 = f(c1 + FD_STEP_1).sub(f(c1 - FD_STEP_1)).divideScalar(2 * FD_STEP_1);
        const c2 = center(u, FD_STEP_2);
        const d2 = f(c2 + FD_STEP_2).add(f(c2 - FD_STEP_2)).addScaledVector(f(c2), -2).divideScalar(FD_STEP_2 * FD_STEP_2);
        out[0] = p.x; out[1] = p.y; out[2] = p.z;
        out[3] = d1.x; out[4] = d1.y; out[5] = d1.z;
        out[6] = d2.x; out[7] = d2.y; out[8] = d2.z;
    };
}

/** Rail kinds the adapter reads. */
function isReadableRail(he: HalfEdge): boolean {
    const t = he.curve.type;
    return t === 'arc' || t === 'ellipse' || t === 'line' || t === 'bezier-cubic' || t === 'bezier-general' || t === 'rational-bezier-cubic';
}

/** One rail half-edge as a jet at the surface `u` (`readReversed`: rail B, read at `1 − u`). */
function railJetOf(he: HalfEdge, readReversed: boolean, closed: boolean, access: RailAccess): { jet: RailJet; exact: boolean } | null {
    const c = he.curve;
    if (c.type === 'arc') {
        const walk = access.arcForward(he) ? c : reverseArc(c);
        return { jet: arcJet(readReversed ? reverseArc(walk) : walk), exact: true };
    }
    if (c.type === 'line') {
        if (!he.twin) return null;
        const o = he.twin.vertex.position.clone();
        const d = he.vertex.position.clone().sub(o);
        return readReversed
            ? { jet: lineJet(he.vertex.position.clone(), d.clone().negate()), exact: true }
            : { jet: lineJet(o, d), exact: true };
    }
    if (!isReadableRail(he)) return null;
    const at = (u: number) => access.sampleRail(he, [readReversed ? 1 - u : u])[0];
    return { jet: sampledJet(at, closed), exact: false };
}

function railKey(he: HalfEdge): string {
    const o = he.twin?.vertex.position;
    const d = he.vertex.position;
    return JSON.stringify([he.curve, o ? [o.x, o.y, o.z] : null, [d.x, d.y, d.z]]);
}

/** A small LRU over a `Map` (insertion order). */
function lruGet<K, V>(m: Map<K, V>, k: K): V | undefined {
    const v = m.get(k);
    if (v !== undefined) {
        m.delete(k);
        m.set(k, v);
    }
    return v;
}

function lruSet<K, V>(m: Map<K, V>, k: K, v: V, cap: number): void {
    m.set(k, v);
    if (m.size > cap) m.delete(m.keys().next().value as K);
}

const surfaceCache = new Map<string, { surface: GeodesicSurface | null }>();
const ringCache = new Map<string, GeodesicRing>();
const SURFACE_CACHE_CAP = 64;
const RING_CACHE_CAP = 256;

/**
 * Empty the surface and ring caches, so the next read of a circle builds
 * its ring again. For cost tests that count a first build's evaluations:
 * the caches are module state, and a test file run earlier in the same
 * worker may already have built the same ring.
 * @internal
 */
export function resetGeodesicRingCaches(): void {
    surfaceCache.clear();
    ringCache.clear();
}

/**
 * The rail-pair host `host` as a {@link GeodesicSurface}, with its key;
 * `null` when it has no rails, or rails the adapter does not read.
 * @internal
 */
export function geodesicSurfaceOf(host: Face, access: RailAccess): { surface: GeodesicSurface; key: string } | null {
    if (!hasRails(host.surface)) return null;
    const { railA, railB } = host.surface;
    const key = railKey(railA) + '|' + railKey(railB);
    const hit = lruGet(surfaceCache, key);
    if (hit) return hit.surface ? { surface: hit.surface, key } : null;
    const closed = railA.twin?.vertex === railA.vertex && railB.twin?.vertex === railB.vertex;
    const a = railJetOf(railA, false, closed, access);
    const b = railJetOf(railB, true, closed, access);
    let surface: GeodesicSurface | null = null;
    if (a && b) {
        const us = Array.from({ length: 17 }, (_, i) => i / 16);
        const pts = [...access.sampleRail(railA, us), ...access.sampleRail(railB, us)];
        const lo = new Vector3(Infinity, Infinity, Infinity), hi = new Vector3(-Infinity, -Infinity, -Infinity);
        for (const p of pts) { lo.min(p); hi.max(p); }
        const scale = hi.distanceTo(lo);
        if (Number.isFinite(scale) && scale > 0) {
            surface = { a: a.jet, b: b.jet, closed, scale, exactDerivatives: a.exact && b.exact };
        }
    }
    lruSet(surfaceCache, key, { surface }, SURFACE_CACHE_CAP);
    return surface ? { surface, key } : null;
}

/**
 * The host surface a geodesic circle lies on, as the Offset bump and the
 * drill read it (ADR-108 D7): `S(u, v)` through the rail sampler every trim
 * uses (so it is the point a ring sample lands on), the unit FRONT normal
 * and the principal curvatures from the integrator's rail jets. `u` may be
 * unwrapped on a closed band. `null` when the wall's rails are not curves
 * the adapter reads.
 * @internal
 */
export function geodesicHostSurface(host: Face, access: RailAccess): {
    surfaceAt(u: number, v: number): Vector3;
    frontNormal(u: number, v: number): Vector3;
    principalCurvatures(u: number, v: number): [number, number] | null;
} | null {
    const sk = geodesicSurfaceOf(host, access);
    if (!sk || !hasRails(host.surface)) return null;
    const { railA, railB } = host.surface;
    const surface = sk.surface;
    const wrap = (u: number) => (surface.closed ? u - Math.floor(u) : u);
    return {
        surfaceAt(u, v) {
            const w = wrap(u);
            const [a] = access.sampleRail(railA, [w]);
            const [b] = access.sampleRail(railB, [1 - w]);
            return a.multiplyScalar(1 - v).addScaledVector(b, v);
        },
        frontNormal(u, v) {
            const n = [0, 0, 0];
            return geodesicFrontNormal(surface, u, v, n) ? new Vector3(n[0], n[1], n[2]) : new Vector3();
        },
        principalCurvatures: (u, v) => geodesicPrincipalCurvatures(surface, u, v),
    };
}

/** Why a ring could not be built, as a typed result. */
type RingOf = { ok: true; ring: GeodesicRing; surface: GeodesicSurface } | { ok: false; reason: 'host-has-no-rails' | 'geodesic-unresolved'; detail: string };

function specOf(c: GeodesicCircle | GeodesicCircleSpec): GeodesicCircleSpec {
    return { center: [c.center[0], c.center[1]], radius: c.radius, startAngle: c.startAngle, sweepAngle: c.sweepAngle };
}

/** The (memoized) ring of a descriptor on `host`. */
function ringOn(host: Face, spec: GeodesicCircleSpec, access: RailAccess): RingOf {
    const sk = geodesicSurfaceOf(host, access);
    if (!sk) {
        return hasRails(host.surface)
            ? { ok: false, reason: 'geodesic-unresolved', detail: /* internal */ 'the wall’s rails are not curves the geodesic evaluator reads' }
            : { ok: false, reason: 'host-has-no-rails', detail: /* internal */ `surface kind '${host.surface.kind}'` };
    }
    const key = sk.key + '#' + JSON.stringify([spec.center[0], spec.center[1], spec.radius, spec.startAngle, spec.sweepAngle]);
    const hit = lruGet(ringCache, key);
    if (hit) return { ok: true, ring: hit, surface: sk.surface };
    const built = buildGeodesicRing(sk.surface, spec);
    if (!built.ok) return { ok: false, reason: 'geodesic-unresolved', detail: `${built.reason}: ${built.detail}` };
    lruSet(ringCache, key, built.ring, RING_CACHE_CAP);
    return { ok: true, ring: built.ring, surface: sk.surface };
}

/** {@link ringOn} for a trim (lifted or not: the ring is the same), or a typed throw. */
function requireRing(trim: GeodesicCircleTrim, host: Face, access: RailAccess): GeodesicRing {
    const r = ringOn(host, specOf(trim.uvCurve), access);
    if (!r.ok) throw new SurfaceTrimUnresolved(r.reason, trim.hostFaceId, r.detail);
    return r.ring;
}

/**
 * The (memoized) ring of a geodesic trim on `host`, or `null` when it
 * cannot be built (ADR-026 4c-X for geodesic circles: the crossing solve
 * reads the ring itself).
 * @internal
 */
export function geodesicRingOfTrim(trim: GeodesicCircleTrim, host: Face, access: RailAccess): GeodesicRing | null {
    const r = ringOn(host, specOf(trim.uvCurve), access);
    return r.ok ? r.ring : null;
}

// ─── Evaluation ─────────────────────────────────────────────────

/**
 * `(u, v)` of a geodesic circle at curve parameters `ts` (canonical `t`
 * order), `u` UNWRAPPED about the center.
 * @throws {SurfaceTrimUnresolved} when the ring cannot be evaluated.
 * @internal
 */
export function geodesicCircleUVAt(
    trim: GeodesicCircleTrim, host: Face, access: RailAccess, ts: readonly number[],
): Array<[number, number]> {
    const uv = requireRing(trim, host, access).uvAt(ts);
    if (!uv) throw new SurfaceTrimUnresolved('geodesic-unresolved', trim.hostFaceId, /* internal */ 'a ray meets a point with no tangent plane');
    return uv;
}

/**
 * Points of a geodesic circle at curve parameters `ts`: the integrator's
 * `(u, v)`, then `S(u, v)` through the rail sampler every trim uses, lifted
 * by the trim's `offset` along the wall's unit front normal at that
 * `(u, v)` (an Offset bump's rim: `S + d·n̂`, ADR-108 D7).
 * @throws {SurfaceTrimUnresolved} when the ring cannot be evaluated.
 * @internal
 */
export function geodesicCirclePoints(
    trim: GeodesicCircleTrim, host: Face, access: RailAccess, ts: readonly number[],
): Vector3[] {
    const ring = requireRing(trim, host, access);
    const uvs = ring.uvAt(ts);
    if (!uvs) throw new SurfaceTrimUnresolved('geodesic-unresolved', trim.hostFaceId, /* internal */ 'a ray meets a point with no tangent plane');
    if (!hasRails(host.surface)) throw new SurfaceTrimUnresolved('host-has-no-rails', trim.hostFaceId, /* internal */ 'no rails');
    const closed = host.surface.railA.twin?.vertex === host.surface.railA.vertex
        && host.surface.railB.twin?.vertex === host.surface.railB.vertex;
    const us = uvs.map(([u]) => (closed ? u - Math.floor(u) : u));
    const aPts = access.sampleRail(host.surface.railA, us);
    const bPts = access.sampleRail(host.surface.railB, us.map((u) => 1 - u));
    const offset = trim.offset ?? 0;
    const n = [0, 0, 0];
    return uvs.map(([u, v], i) => {
        const p = new Vector3(
            (1 - v) * aPts[i].x + v * bPts[i].x,
            (1 - v) * aPts[i].y + v * bPts[i].y,
            (1 - v) * aPts[i].z + v * bPts[i].z,
        );
        if (offset !== 0) {
            if (!geodesicFrontNormal(ring.surface, u, v, n)) {
                throw new SurfaceTrimUnresolved('geodesic-unresolved', trim.hostFaceId, /* internal */ 'the wall has no normal at a ring point');
            }
            p.x += offset * n[0]; p.y += offset * n[1]; p.z += offset * n[2];
        }
        return p;
    });
}

/**
 * Uniform sample count (`2^k + 1`) for a chord budget: every chord's sag,
 * measured at its midpoint ray, within `maxDeviation` — on the ring at
 * offset 0 AND on the ring lifted to `densityOffset` (default: the trim's
 * own offset). A bump's wall pairs its two rims sample for sample, and the
 * render path samples the host's rim at the largest offset in its stack,
 * so the count must be the same whichever of the two asks: the larger of
 * the two counts (both are `2^k + 1` on one doubling sequence).
 * @throws {SurfaceTrimUnresolved} when the ring cannot be evaluated.
 * @internal
 */
export function geodesicCircleSampleCount(
    trim: GeodesicCircleTrim, host: Face, access: RailAccess, maxDeviation: number,
    densityOffset: number = trim.offset ?? 0,
): number {
    const ring = requireRing(trim, host, access);
    const n0 = ring.sampleCount(maxDeviation);
    const n1 = densityOffset === 0 ? n0 : ring.sampleCount(maxDeviation, densityOffset);
    if (n0 === null || n1 === null) {
        throw new SurfaceTrimUnresolved('geodesic-unresolved', trim.hostFaceId, /* internal */ 'a ray meets a point with no tangent plane');
    }
    return Math.max(n0, n1);
}

function uniform(n: number): number[] {
    return Array.from({ length: n }, (_, i) => i / (n - 1));
}

/** The ring under a chord budget, canonical `t` order (first and last points coincide).
 * @internal */
export function geodesicCirclePolyline(
    trim: GeodesicCircleTrim, host: Face, access: RailAccess, maxDeviation: number,
): Vector3[] {
    return geodesicCirclePoints(trim, host, access, uniform(geodesicCircleSampleCount(trim, host, access, maxDeviation)));
}

/** The `(u, v)` pre-images of {@link geodesicCirclePolyline}'s points;
 * `densityOffset` as for {@link geodesicCircleSampleCount}.
 * @internal */
export function geodesicCircleUVSamples(
    trim: GeodesicCircleTrim, host: Face, access: RailAccess, maxDeviation: number,
    densityOffset: number = trim.offset ?? 0,
): Array<[number, number]> {
    return geodesicCircleUVAt(trim, host, access, uniform(geodesicCircleSampleCount(trim, host, access, maxDeviation, densityOffset)));
}

/** The ring's certified step count and integration error (diagnostics, tests).
 * @internal */
export function geodesicCircleCertificate(
    trim: GeodesicCircleTrim, host: Face, access: RailAccess,
): { steps: number; error: number } {
    const ring = requireRing(trim, host, access);
    return { steps: ring.steps, error: ring.certifiedError };
}

// ─── Rule 15 ────────────────────────────────────────────────────

/**
 * Validator rule 15 for one `geodesic-circle` trim: (d) the ring can be
 * evaluated on its host; (e) a self-loop edge carries the full sweep and
 * an open edge less (a geodesic arc, the Arc tools); (f) a full circle's
 * disc is embedded in the host's domain ({@link checkGeodesicDisc}), an
 * arc lies inside the domain without crossing itself
 * ({@link checkGeodesicArc}); (i) a ring lifted by an `offset` is the rim
 * of an Offset bump (a cap at that offset or a bump wall), as for a
 * developed arc; (g) the self-loop's orientation, as for a developed arc.
 * Pushes into `errors`; returns `false` when the trim cannot be evaluated.
 * @internal
 */
export function checkGeodesicCircleDescriptor(
    h: HalfEdge,
    trim: GeodesicCircleTrim,
    hostFace: Face,
    access: RailAccess,
    tag: string,
    errors: string[],
): boolean {
    const c = trim.uvCurve;
    if (![c.center[0], c.center[1], c.radius, c.startAngle, c.sweepAngle].every(Number.isFinite) || !(c.radius > 0)) {
        errors.push(`${tag} geodesic-circle has a non-finite or non-positive parameter`);
        return false;
    }
    const r = ringOn(hostFace, specOf(c), access);
    if (!r.ok) {
        errors.push(`${tag} 15(d): geodesic-circle on host ${trim.hostFaceId} cannot be evaluated (${r.detail})`);
        return false;
    }
    const selfLoop = !!h.twin && h.twin.vertex === h.vertex;
    const full = Math.abs(Math.abs(c.sweepAngle) - 2 * Math.PI) <= TOLERANCES.developedFullSweep;
    if (selfLoop !== full || !(Math.abs(c.sweepAngle) > 0)) {
        errors.push(
            `${tag} 15(e): ${selfLoop ? 'self-loop' : 'open'} edge carries sweep ` +
            `${c.sweepAngle.toFixed(12)} (a self-loop edge ⇔ |sweep| = 2π)`,
        );
    }
    if (r.surface.closed && !(c.center[0] >= 0 && c.center[0] < 1)) {
        errors.push(`${tag} 15(f): center u=${c.center[0]} is not canonical [0, 1) on a closed band`);
    }
    if (full) {
        const adm = checkGeodesicDisc(r.ring);
        if (!adm.ok) errors.push(`${tag} 15(f): geodesic circle is not an embedded disc on its host (${adm.reason}: ${adm.detail})`);
    } else {
        // A geodesic ARC (ADR-108 D7, the Arc tools): inside the domain,
        // not crossing itself. The domain is CLOSED here (ADR-026 4c-X): a
        // circle that runs off the wall over a rim is cut there, so its
        // stretches end ON the domain's edge.
        const adm = checkGeodesicArc(r.ring, -TOLERANCES.railSurfaceParam);
        if (!adm.ok) errors.push(`${tag} 15(f): geodesic arc is not on its host (${adm.reason}: ${adm.detail})`);
    }
    checkLiftedRingFaces(h, trim, tag, errors);
    if (selfLoop) checkRingOrientation(h, c.sweepAngle, hostFace, tag, errors);
    return true;
}

// ─── Admission, picking, the tool ───────────────────────────────

/**
 * Why a geodesic circle is not admitted on a host: one of the developed
 * circle's refusal reasons (`DevelopedTrimRejectionReason`), or
 * `past-cut-locus` / `geodesic-unconverged`.
 * @internal
 */
export type GeodesicAdmissionFailure = {
    ok: false;
    reason: 'host-kind-unsupported' | 'degenerate-host' | 'invalid-radius' | 'exits-host-face' | 'wraps-band'
        | 'past-cut-locus' | 'geodesic-unconverged';
    detail: string;
};

/**
 * Would a full geodesic circle of radius `radius` about `center` (`u`
 * canonical on a closed band) be an embedded disc on `host`? Returns the
 * ring when it would.
 * @internal
 */
export function admitGeodesicCircle(
    host: Face,
    center: readonly [number, number],
    radius: number,
    access: RailAccess,
    startAngle = 0,
): { ok: true; ring: GeodesicRing } | GeodesicAdmissionFailure {
    if (!Number.isFinite(radius) || !(radius > 0)) {
        return { ok: false, reason: 'invalid-radius', detail: sentences(say('invalid-radius#radius-positive-number')) };
    }
    const r = ringOn(host, { center, radius, startAngle, sweepAngle: 2 * Math.PI }, access);
    if (!r.ok) {
        if (r.reason === 'host-has-no-rails') return { ok: false, reason: 'host-kind-unsupported', detail: r.detail };
        const unconverged = r.detail.startsWith('unconverged');
        return unconverged
            ? { ok: false, reason: 'geodesic-unconverged', detail: sentences(say('geodesic-unconverged#circle-computed-model')) }
            : { ok: false, reason: 'degenerate-host', detail: sentences(say('degenerate-host#wall-folds-pinches')) };
    }
    const adm = checkGeodesicDisc(r.ring);
    if (adm.ok) return { ok: true, ring: r.ring };
    switch (adm.reason) {
        case 'exits-host-face':
            return { ok: false, reason: 'exits-host-face', detail: sentences(say('exits-host-face#circle-runs-off')) };
        case 'wraps-band':
            return { ok: false, reason: 'wraps-band', detail: sentences(say('wraps-band#circle-runs-all')) };
        case 'past-cut-locus':
            return {
                ok: false,
                reason: 'past-cut-locus',
                detail: sentences(say('past-cut-locus#radius-circle-meets')),
            };
        case 'unconverged':
            return { ok: false, reason: 'geodesic-unconverged', detail: sentences(say('geodesic-unconverged#circle-computed-model')) };
        default:
            return { ok: false, reason: 'degenerate-host', detail: sentences(say('degenerate-host#wall-folds-pinches')) };
    }
}

/**
 * The ring's `(u, v)` polygon at the render density, for a disc test:
 * `(u, v) ↦ inside?`, `u` read on the copy nearest the center on a closed
 * band. `null` when the ring cannot be evaluated.
 * @internal
 */
export function geodesicDiscTest(
    trim: GeodesicCircleTrim, host: Face, access: RailAccess, maxDeviation: number,
): ((u: number, v: number) => boolean) | null {
    let ring: GeodesicRing;
    try {
        ring = requireRing(trim, host, access);
    } catch {
        return null;
    }
    const poly = geodesicRingPolygon(ring, maxDeviation);
    if (!poly) return null;
    const closed = ring.surface.closed;
    return (u, v) => pointInGeodesicRing(poly, closed, u, v);
}

/**
 * The geodesic distance on `host` from `center` to the surface point at
 * `target` (both `(u, v)`) — the radius the Circle tool's drag sets.
 * `null` when it cannot be computed.
 * @internal
 */
export function geodesicRadiusTo(
    host: Face, center: readonly [number, number], target: readonly [number, number], access: RailAccess,
): number | null {
    const sk = geodesicSurfaceOf(host, access);
    if (!sk) return null;
    return geodesicLog(sk.surface, center, target)?.distance ?? null;
}

// ─── Arcs: through three points, split, crossed ─────────────────

/**
 * The geodesic arc through three points of `host` (their `(u, v)`; on a
 * closed band, unwrapped so they are near one another), from the first
 * through the second to the third (ADR-108 D7, the Arc tools on a wall
 * that does not unroll): the center at equal geodesic distance from all
 * three (`geodesicCircleThrough`), canonical on a closed band, with the
 * sweep that passes the second point. `guess` starts the center's
 * iteration. The arc must lie strictly inside the domain by `margin` and
 * not cross itself. A typed failure otherwise.
 * @internal
 */
export function geodesicArcThrough(
    host: Face,
    points: readonly [readonly [number, number], readonly [number, number], readonly [number, number]],
    guess: readonly [number, number],
    access: RailAccess,
    margin = 0,
): { ok: true; uvCurve: GeodesicCircle; ring: GeodesicRing }
    | { ok: false; reason: 'host-kind-unsupported' | 'degenerate' | 'exits-host-face' | 'past-cut-locus'; detail: string } {
    const sk = geodesicSurfaceOf(host, access);
    if (!sk) return { ok: false, reason: 'host-kind-unsupported', detail: /* internal */ 'the wall’s rails are not curves the geodesic evaluator reads' };
    const sol = geodesicCircleThrough(sk.surface, points, guess);
    if (!sol) return { ok: false, reason: 'degenerate', detail: /* internal */ 'no geodesic circle runs through the three points' };
    const [a0, a1, a2] = sol.angles;
    const wrap = (x: number) => { const t = x % (2 * Math.PI); return t < 0 ? t + 2 * Math.PI : t; };
    const d01 = wrap(a1 - a0), d02 = wrap(a2 - a0);
    const sweepAngle = d01 < d02 ? d02 : d02 - 2 * Math.PI;
    if (!(Math.abs(sweepAngle) > 0)) return { ok: false, reason: 'degenerate', detail: /* internal */ 'the arc has no length' };
    const u = sk.surface.closed ? sol.center[0] - Math.floor(sol.center[0]) : sol.center[0];
    const uvCurve: GeodesicCircle = {
        type: 'geodesic-circle', center: [u, sol.center[1]], radius: sol.radius, startAngle: a0, sweepAngle,
    };
    const r = ringOn(host, specOf(uvCurve), access);
    if (!r.ok) return { ok: false, reason: 'degenerate', detail: r.detail };
    const adm = checkGeodesicArc(r.ring, margin);
    if (!adm.ok) {
        return adm.reason === 'exits-host-face'
            ? { ok: false, reason: 'exits-host-face', detail: adm.detail }
            : { ok: false, reason: adm.reason === 'past-cut-locus' ? 'past-cut-locus' : 'degenerate', detail: adm.detail };
    }
    return { ok: true, uvCurve, ring: r.ring };
}

/**
 * A geodesic trim cut at its curve parameter `t`: two arcs of the same
 * circle, `[0, t]` then `[t, 1]` of the sweep (a sweep span; the center
 * and radius are kept, so both pieces are exactly the original curve).
 * `null` for a lifted trim. The pieces are bound to the trim's host.
 * @internal
 */
export function splitGeodesicTrimAt(trim: GeodesicCircleTrim, t: number): [GeodesicCircleTrim, GeodesicCircleTrim] | null {
    if ((trim.offset ?? 0) !== 0 || !(t > 0 && t < 1)) return null;
    const c = trim.uvCurve;
    return [geodesicSubArc(trim, c.startAngle, c.sweepAngle * t), geodesicSubArc(trim, c.startAngle + c.sweepAngle * t, c.sweepAngle * (1 - t))];
}

/**
 * The same geodesic circle as `trim` over the polar angles `[startAngle,
 * startAngle + sweepAngle]`, bound to `trim`'s host (a sweep span: the
 * center and radius are kept, so the piece is exactly the original curve).
 * @internal
 */
export function geodesicSubArc(trim: GeodesicCircleTrim, startAngle: number, sweepAngle: number): GeodesicCircleTrim {
    const c = trim.uvCurve;
    const piece: GeodesicCircleTrim = {
        type: 'surface-trim',
        hostFaceId: trim.hostFaceId,
        uvCurve: { type: 'geodesic-circle', center: [c.center[0], c.center[1]], radius: c.radius, startAngle, sweepAngle },
    };
    const host = surfaceTrimHostCache(trim);
    if (host) bindSurfaceTrimHost(piece, host);
    return piece;
}

/**
 * The curve parameter of the point of `trim`'s circle at `(u, v)` (a point
 * on the circle: a crossing, a click on the arc): the polar angle the log
 * map reads there, measured along the sweep. Exact where a nearest-point
 * search is not (the vertex a split makes must be ON the curve where it is
 * crossed). `null` when the log map does not settle, or the angle is not
 * on an arc's sweep.
 * @internal
 */
export function geodesicTrimParamAt(
    trim: GeodesicCircleTrim, host: Face, access: RailAccess, uv: readonly [number, number],
): number | null {
    const sk = geodesicSurfaceOf(host, access);
    if (!sk) return null;
    const c = trim.uvCurve;
    const l = geodesicLog(sk.surface, [c.center[0], c.center[1]], uv);
    if (!l) return null;
    const t = angleAlong(l.angle, c.startAngle, c.sweepAngle) / Math.abs(c.sweepAngle);
    const full = Math.abs(Math.abs(c.sweepAngle) - 2 * Math.PI) <= TOLERANCES.developedFullSweep;
    if (full) return t;
    if (t <= 1) return t;
    // Just past an end, by rounding: that end.
    const slack = TOLERANCES.curveSplitParamInset;
    if (t - 1 <= slack) return 1;
    if ((2 * Math.PI) / Math.abs(c.sweepAngle) - t <= slack) return 0;
    return null;
}

/** `x` measured from `start` the way `sweep` runs, in `[0, 2π)`. */
function angleAlong(x: number, start: number, sweep: number): number {
    const d = sweep >= 0 ? x - start : start - x;
    const t = d % (2 * Math.PI);
    return t < 0 ? t + 2 * Math.PI : t;
}

/**
 * K1 for two geodesic trims on one host (ADR-108 D7): their crossings,
 * each solved where the point is at geodesic distance `r_a` from `a`'s
 * center and `r_b` from `b`'s — Newton in `(u, v)` on the log map, the
 * gradient of a distance being the unit direction the geodesic arrives at
 * the point in — seeded where their `(u, v)` polylines cross. `tA`, `tB`
 * are the curve parameters (canonical order). `null` when the pair is not
 * this solve's (lifted trims, different hosts, one circle twice — the
 * generic path then answers).
 * @internal
 */
export function crossGeodesicTrims(
    a: GeodesicCircleTrim, b: GeodesicCircleTrim, host: Face, access: RailAccess, tol: number,
): Array<{ tA: number; tB: number; point: Vector3 }> | null {
    if ((a.offset ?? 0) !== 0 || (b.offset ?? 0) !== 0 || a.hostFaceId !== b.hostFaceId) return null;
    const ca = a.uvCurve, cb = b.uvCurve;
    if (ca.center[0] === cb.center[0] && ca.center[1] === cb.center[1] && ca.radius === cb.radius) return null;
    let ra: GeodesicRing, rb: GeodesicRing;
    try {
        ra = requireRing(a, host, access);
        rb = requireRing(b, host, access);
    } catch {
        return null;
    }
    const surf = ra.surface;
    const n = 129;
    const ts = Array.from({ length: n }, (_, i) => i / (n - 1));
    const pa = ra.uvAt(ts), pb0 = rb.uvAt(ts);
    if (!pa || !pb0) return null;
    // On a closed band, B on the copy nearest A's center.
    const shift = surf.closed ? Math.round(ca.center[0] - cb.center[0]) : 0;
    const pb = pb0.map(([u, v]) => [u + shift, v] as [number, number]);
    // Solved to the rings' own certificate; `tol` only merges crossings.
    const ctol = (surf.exactDerivatives ? TOLERANCES.geodesicRingRel : TOLERANCES.geodesicRingSampledRel) * surf.scale;
    const out: Array<{ tA: number; tB: number; point: Vector3 }> = [];
    const centerA: [number, number] = [ca.center[0], ca.center[1]];
    const centerB: [number, number] = [cb.center[0] + shift, cb.center[1]];
    for (let i = 0; i + 1 < n; i++) {
        for (let j = 0; j + 1 < n; j++) {
            const hit = segmentHit(pa[i], pa[i + 1], pb[j], pb[j + 1]);
            if (!hit) continue;
            let u = hit[0], v = hit[1];
            let done: { la: { angle: number }; lb: { angle: number } } | null = null;
            for (let it = 0; it < 30; it++) {
                const la = geodesicLog(surf, centerA, [u, v]);
                const lb = geodesicLog(surf, centerB, [u, v]);
                if (!la || !lb) break;
                const fa = la.distance - ca.radius, fb = lb.distance - cb.radius;
                if (Math.abs(fa) <= ctol && Math.abs(fb) <= ctol) { done = { la, lb }; break; }
                const { E, F, G } = geodesicMetric(surf, u, v);
                const ga = [la.end[0] * E + la.end[1] * F, la.end[0] * F + la.end[1] * G];
                const gb = [lb.end[0] * E + lb.end[1] * F, lb.end[0] * F + lb.end[1] * G];
                const det = ga[0] * gb[1] - ga[1] * gb[0];
                if (!(Math.abs(det) > 0)) break;
                u += -(gb[1] * fa - ga[1] * fb) / det;
                v += -(-gb[0] * fa + ga[0] * fb) / det;
            }
            if (!done) continue;
            const tA = angleAlong(done.la.angle, ca.startAngle, ca.sweepAngle) / Math.abs(ca.sweepAngle);
            const tB = angleAlong(done.lb.angle, cb.startAngle, cb.sweepAngle) / Math.abs(cb.sweepAngle);
            const fullA = Math.abs(Math.abs(ca.sweepAngle) - 2 * Math.PI) <= TOLERANCES.developedFullSweep;
            const fullB = Math.abs(Math.abs(cb.sweepAngle) - 2 * Math.PI) <= TOLERANCES.developedFullSweep;
            if ((!fullA && tA > 1) || (!fullB && tB > 1)) continue;
            const point = geodesicCirclePoints(a, host, access, [tA])[0];
            if (out.some((o) => o.point.distanceTo(point) <= Math.max(tol, 8 * ctol))) continue;
            out.push({ tA, tB, point });
        }
    }
    return out.sort((x, y) => x.tA - y.tA);
}

/** Where segments `p q` and `r s` (in `(u, v)`) cross, or `null`. */
function segmentHit(p: readonly number[], q: readonly number[], r: readonly number[], s: readonly number[]): [number, number] | null {
    const d1x = q[0] - p[0], d1y = q[1] - p[1], d2x = s[0] - r[0], d2y = s[1] - r[1];
    const den = d1x * d2y - d1y * d2x;
    if (den === 0) return null;
    const t = ((r[0] - p[0]) * d2y - (r[1] - p[1]) * d2x) / den;
    const w = ((r[0] - p[0]) * d1y - (r[1] - p[1]) * d1x) / den;
    if (t < 0 || t > 1 || w < 0 || w > 1) return null;
    return [p[0] + t * d1x, p[1] + t * d1y];
}

// ─── Offset of a split circle ───────────────────────────────────

/**
 * The sentence Offset shows for a circle whose geodesic ring has been
 * split ({@link splitGeodesicRimRefusal}).
 * @internal
 */
const SPLIT_GEODESIC_RIM_REFUSAL =
    'This circle has a vertex on its rim (it was split where something crossed it), so it cannot be raised, '
    + 'recessed or cut through yet. Draw it again without the crossing.';

/**
 * ADR-108 D7 — when `face` is a `host-patch` with an OPEN geodesic arc on
 * its boundary (a circle on a wall that does not unroll whose ring has
 * been split, `splitEdge` as a sweep span) — or, ADR-026 4c-X, an open
 * developed arc (a circle imprinted with its crossings, or a piece of a
 * window pane it crossed) — the sentence Offset refuses it
 * with: the disc bump and drill take a single ring only, and the
 * window-pane path would lift its corners off the arcs. `null` otherwise.
 * O(loop).
 * @internal
 */
export function splitGeodesicRimRefusal(face: Face): string | null {
    if (face.surface.kind !== 'host-patch') return null;
    const start = face.outerLoop;
    let h: HalfEdge | null = start;
    for (let i = 0; h && i < 4096; i++) {
        const c = h.curve;
        // (ADR-026 4c-X: a developed circle split where something crossed
        // it — a circle across a window's edge, across another circle — is
        // the same case.)
        if (c.type === 'surface-trim' && (c.uvCurve.type === 'geodesic-circle' || c.uvCurve.type === 'developed-arc')
            && h.twin?.vertex !== h.vertex) {
            return SPLIT_GEODESIC_RIM_REFUSAL;
        }
        h = h.next;
        if (h === start) break;
    }
    return null;
}
