/**
 * ADR-108 K4 — a trim rim carried BY VALUE (`RailTrimRim`): the rails of an
 * Offset bump's side wall, and the surface of its lifted cap, as a Boolean
 * and the live re-fit carry them.
 *
 * An Offset bump (ADR-026 4c-7) is three faces on a wall: a side wall whose
 * two rails are `surface-trim` rims (the developed circle on the wall and
 * its copy lifted along the wall's normal), and a cap, a `host-patch` at
 * that offset. Both name their wall by face id, and read its rails off its
 * edges; a Boolean has no such face after the cut. So the wall's surface
 * goes along by value (its rail pair, in the trims' own `(u, v)`), and:
 *
 * - each rim is `{ host, uvCurve, offset }`, evaluated exactly as the mesh
 *   trim is: `S(uv(t)) + offset·N(uv(t))`, a developed arc's `uv(t)` read
 *   through the host's development (`developedArcUV`, `canonicalU`) and
 *   `N` its front normal, the same evaluators `DevelopedArcTrim` uses;
 * - the cap's surface is the pair of the host's rows `v = 0` and `v = 1`
 *   lifted by the offset. On a developable host (every host a developed
 *   circle lives on) the normal is constant along each ruling, so that
 *   pair IS the offset surface `S + d·N`; it is checked, not assumed.
 *
 * Capture refuses (returns `null`) whenever the value does not reproduce
 * the mesh's own reading of the rim to the fit tolerance, and the source
 * then stays faceted as before (validate or bail).
 *
 * Lazy: the developed-arc chunk (`DevelopedArcTrim` registers
 * {@link TRIM_RIM_IMPL} as `trimRim`).
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge } from './HalfEdgeMesh';
import { SurfaceTrimUnresolved, surfaceTrimHostCache, type SurfaceTrim } from './EdgeCurve';
import { hasRails } from './FaceSurface';
import { isTrimRailWall } from './HostPatchCore';
import { sampleHalfEdgeAtParameters } from './EdgeTessellation';
import { developRailPairValue, developedArcUV, type HostDevelopment } from './DevelopedArcHost';
import { canonicalU } from '../math/RuledDevelopment';
import {
    cloneRailPair,
    fitRailToSamples,
    railPairIsClosed,
    railPairNormal,
    railPairPoint,
    railPairScale,
    railPoint,
    type RailCurveValue,
    type RailPairValue,
    type RailTrimRim,
} from '../math/RailPairSurface';
import type { TrimRimEvaluator } from '../math/RailPairScale';
import { TOLERANCES } from '../math/KernelTolerances';
import { trimRimImage } from '../math/RailValueTransform';
import { TINY } from '../math/tolerances/basis';
import { uvCurveAt } from './CurveCarrier';

/** What the developed-arc chunk registers for trim rims.
 * @internal */
export interface TrimRimImpl extends TrimRimEvaluator {
    /**
     * The surface of an Offset bump's side wall (rails = its two rims) or
     * of a lifted cap (`host-patch`, offset ≠ 0), by value; `null` for any
     * other face, or one whose value does not reproduce the mesh.
     */
    railsOfFace(face: Face): RailPairValue | null;
    /** A trim rim under a similarity (`RailValueTransform.trimRimImage`). */
    image: typeof trimRimImage;
    /** A host's size (`railPairScale`), here so a row edge's eager readers do not load it. */
    scale: typeof railPairScale;
}

// ─── Evaluation ─────────────────────────────────────────────────────

/** A host value's development and closedness, per host object. */
interface HostMemo {
    a: RailCurveValue;
    b: RailCurveValue;
    hd: HostDevelopment | null;
    closed: boolean;
}
const hostMemo = new WeakMap<RailPairValue, HostMemo>();

function hostOf(host: RailPairValue): HostMemo {
    let m = hostMemo.get(host);
    if (!m || m.a !== host.railA || m.b !== host.railB) {
        const tol = TOLERANCES.railSurfaceIncidenceRel * railPairScale(host);
        m = { a: host.railA, b: host.railB, hd: null, closed: railPairIsClosed(host, tol) };
        hostMemo.set(host, m);
    }
    return m;
}

function developmentOf(host: RailPairValue): HostDevelopment & { ok: true } {
    const m = hostOf(host);
    m.hd ??= developRailPairValue(host);
    if (!m.hd.ok) {
        throw new SurfaceTrimUnresolved('host-not-developable', '', `${m.hd.reason}: ${m.hd.detail}`);
    }
    return m.hd;
}

/** Points already read, per rim (the coarse sweeps read the same `t`s
 * over and over). Keyed on the rim's fields, so a rim changed in place is
 * read afresh. */
interface PointMemo {
    key: number[];
    points: Map<number, Vector3>;
}
const pointMemo = new WeakMap<RailTrimRim, PointMemo>();
const POINT_MEMO_MAX = 4096;

/** The rim's fields as numbers (compared, not formatted: this is read on every point). */
function memoKey(c: RailTrimRim): number[] {
    const uv = c.uvCurve;
    return uv.type === 'uv-line'
        ? [0, c.offset, uv.start[0], uv.start[1], uv.end[0], uv.end[1]]
        : [uv.type === 'uv-arc' ? 1 : 2, c.offset, uv.center[0], uv.center[1], uv.radius, uv.startAngle, uv.sweepAngle];
}

function sameKey(a: readonly number[], b: readonly number[]): boolean {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false;
    return true;
}

/** `S(uv(t)) + offset·N(uv(t))`. */
function evaluate(c: RailTrimRim, t: number): Vector3 {
    const uv = c.uvCurve;
    const host = c.host;
    let u: number, v: number;
    let normalAt: ((u: number, v: number) => Vector3) | null = null;
    if (uv.type === 'developed-arc') {
        const hd = developmentOf(host);
        const at = developedArcUV(hd.development, uv, t);
        if (!at) throw new SurfaceTrimUnresolved('host-not-developable', '', /* internal */ 'a rim sample has no pre-image');
        u = canonicalU(hd.development, at.u);
        v = at.v;
        normalAt = hd.frontNormal;
    } else {
        [u, v] = uvCurveAt(uv, t);
        // A row of a closed host runs on past `u = 1`: read it on the band.
        if ((u < 0 || u > 1) && hostOf(host).closed) u -= Math.floor(u);
    }
    const p = railPairPoint(host, u, v);
    if (c.offset !== 0) {
        let n = normalAt ? normalAt(u, v) : railPairNormal(host, u, v);
        // A row on a point rail (a cone's apex) has no tangent plane of its
        // own; on a developable host the normal is constant along each
        // ruling, so the ruling's normal is the row's (the apex lifted is a
        // curve, `P + d·N(u)`).
        if (!normalAt && n.lengthSq() === 0) n = railPairNormal(host, u, 0.5);
        p.addScaledVector(n, c.offset);
    }
    return p;
}

function point(c: RailTrimRim, t: number): Vector3 {
    const key = memoKey(c);
    let m = pointMemo.get(c);
    if (!m || !sameKey(m.key, key)) {
        m = { key, points: new Map() };
        pointMemo.set(c, m);
    }
    const hit = m.points.get(t);
    if (hit) return hit.clone();
    const p = evaluate(c, t);
    if (m.points.size >= POINT_MEMO_MAX) m.points.clear();
    m.points.set(t, p.clone());
    return p;
}

function derivative(c: RailTrimRim, t: number): Vector3 {
    const h = TOLERANCES.railDerivativeStep;
    return point(c, t + h).sub(point(c, t - h)).divideScalar(2 * h);
}

// ─── Capture ────────────────────────────────────────────────────────

/** Samples per rail when a rim is captured and checked. */
const CAPTURE_SAMPLES = 33;

/**
 * The host face's surface by value, in the parameters its trims are read
 * in (rail A at `u`, rail B at `1 − u`): a `trimmed-rail` face's own rails,
 * or a fit to a rail-pair face's rail edges.
 */
function hostRailsOf(host: Face): RailPairValue | null {
    const s = host.surface;
    if (s.kind === 'trimmed-rail') return cloneRailPair(s.rails);
    if (!hasRails(s)) return null;
    const us = Array.from({ length: CAPTURE_SAMPLES }, (_, i) => i / (CAPTURE_SAMPLES - 1));
    const a = sampleHalfEdgeAtParameters(s.railA, us);
    const b = sampleHalfEdgeAtParameters(s.railB, us.map((u) => 1 - u));
    let extent = 0;
    for (const p of [...a, ...b]) extent = Math.max(extent, p.distanceTo(a[0]));
    const tol = 0.1 * TOLERANCES.railSurfaceIncidenceRel * Math.max(extent, TINY);
    const railA = fitRailToSamples(s.railA.curve, a, tol);
    const railB = fitRailToSamples(s.railB.curve, b, tol);
    return railA && railB ? { railA, railB } : null;
}

/** The same `(u, v)` curve walked the other way. */
function reversed(uv: RailTrimRim['uvCurve']): RailTrimRim['uvCurve'] {
    if (uv.type === 'uv-line') return { type: 'uv-line', start: [uv.end[0], uv.end[1]], end: [uv.start[0], uv.start[1]] };
    return { ...uv, center: [uv.center[0], uv.center[1]], startAngle: uv.startAngle + uv.sweepAngle, sweepAngle: -uv.sweepAngle };
}

/**
 * The rim on `he` (a `surface-trim` half-edge) as a value whose parameter
 * `u` reads the mesh's sample at `paramOf(u)`, or `null`.
 */
function rimOf(he: HalfEdge, host: RailPairValue, paramOf: (u: number) => number, tol: number): RailTrimRim | null {
    const trim = he.curve as SurfaceTrim;
    const uv = trim.uvCurve;
    if (uv.type === 'geodesic-circle') return null;
    const us = Array.from({ length: CAPTURE_SAMPLES }, (_, i) => i / (CAPTURE_SAMPLES - 1));
    let samples: Vector3[];
    try {
        samples = sampleHalfEdgeAtParameters(he, us.map(paramOf));
    } catch {
        return null;
    }
    const base: RailTrimRim['uvCurve'] = uv.type === 'uv-line'
        ? { type: 'uv-line', start: [uv.start[0], uv.start[1]], end: [uv.end[0], uv.end[1]] }
        : { ...uv, center: [uv.center[0], uv.center[1]] };
    for (const cand of [base, reversed(base)]) {
        const c: RailTrimRim = { type: 'trim-rim', host, uvCurve: cand, offset: trim.offset ?? 0 };
        try {
            if (samples.every((p, k) => railPoint(c, us[k]).distanceTo(p) <= tol)) return c;
        } catch {
            return null;
        }
    }
    return null;
}

/** An Offset bump's side wall: its two rims, by value. */
function wallRails(face: Face): RailPairValue | null {
    const s = face.surface;
    if (!hasRails(s) || s.railA.curve.type !== 'surface-trim' || s.railB.curve.type !== 'surface-trim') return null;
    const hostFace = surfaceTrimHostCache(s.railA.curve);
    if (!hostFace || hostFace !== surfaceTrimHostCache(s.railB.curve)) return null;
    const host = hostRailsOf(hostFace);
    if (!host) return null;
    const offsets = [s.railA.curve.offset ?? 0, s.railB.curve.offset ?? 0];
    const tol = 0.1 * TOLERANCES.railSurfaceIncidenceRel
        * (railPairScale(host) + 2 * Math.max(...offsets.map(Math.abs)));
    const railA = rimOf(s.railA, host, (u) => u, tol);
    const railB = railA ? rimOf(s.railB, host, (u) => 1 - u, tol) : null;
    return railA && railB ? { railA, railB } : null;
}

/** A lifted cap (`host-patch`, offset ≠ 0): its host's rows, lifted. */
function capRails(face: Face): RailPairValue | null {
    const s = face.surface;
    if (s.kind !== 'host-patch' || s.offset === 0 || !face.outerLoop) return null;
    // The host, mesh-free: the face every rim trim on the cap is bound to.
    let hostFace: Face | undefined;
    let h: HalfEdge | null = face.outerLoop;
    for (let i = 0; h && i < 1 << 16; i++) {
        if (h.curve.type === 'surface-trim') {
            hostFace = surfaceTrimHostCache(h.curve);
            break;
        }
        h = h.next;
        if (h === face.outerLoop) break;
    }
    if (!hostFace || hostFace.id !== s.hostFaceId) return null;
    const host = hostRailsOf(hostFace);
    if (!host) return null;
    const row = (v: number): RailTrimRim => ({
        type: 'trim-rim', host, offset: s.offset, uvCurve: { type: 'uv-line', start: [0, v], end: [1, v] },
    });
    const rails: RailPairValue = { railA: row(0), railB: row(1) };
    // The rows' blend is the offset surface only where the normal is
    // constant along each ruling: check it.
    const tol = 0.1 * TOLERANCES.railSurfaceIncidenceRel * (railPairScale(host) + 2 * Math.abs(s.offset));
    try {
        const hd = developmentOf(host);
        for (const u of [0, 0.13, 0.37, 0.5, 0.71, 0.94, 1]) {
            for (const v of [0, 0.29, 0.5, 0.83, 1]) {
                const want = railPairPoint(host, u, v).addScaledVector(hd.frontNormal(u, v), s.offset);
                if (railPairPoint(rails, u, v).distanceTo(want) > tol) return null;
            }
        }
    } catch {
        return null;
    }
    return rails;
}

/**
 * `dC/dt` of a Bézier of any degree, rational (`weights`) or not, by
 * homogeneous de Casteljau: `H(t) = (N, D)` and its hodograph, then the
 * quotient rule `(N′D − ND′) / D²`. Exact (no difference quotient).
 * @internal
 */
export function homogeneousBezierDerivative(
    controls: readonly Vector3[],
    weights: readonly number[] | null,
    t: number,
): Vector3 {
    const n = controls.length - 1;
    if (n < 1) return new Vector3();
    // Homogeneous control points (w·P, w), in a scratch array: the rail
    // pair's partials read this per step of every march (no arrays a call).
    if (4 * (n + 1) > HOMOGENEOUS.length) HOMOGENEOUS = new Float64Array(8 * (n + 1));
    const L = HOMOGENEOUS;
    for (let i = 0; i <= n; i++) {
        const p = controls[i], w = weights ? weights[i] : 1;
        L[4 * i] = p.x * w; L[4 * i + 1] = p.y * w; L[4 * i + 2] = p.z * w; L[4 * i + 3] = w;
    }
    const s = 1 - t;
    // de Casteljau down to two points, in place: their difference times n
    // is H′(t), their blend is H(t).
    for (let len = n + 1; len > 2; len--) {
        for (let i = 0; i + 1 < len; i++) for (let k = 0; k < 4; k++) L[4 * i + k] = s * L[4 * i + k] + t * L[4 * i + 4 + k];
    }
    const H0 = s * L[0] + t * L[4], H1 = s * L[1] + t * L[5], H2 = s * L[2] + t * L[6], D = s * L[3] + t * L[7];
    const d0 = n * (L[4] - L[0]), d1 = n * (L[5] - L[1]), d2 = n * (L[6] - L[2]), d3 = n * (L[7] - L[3]);
    if (!(Math.abs(D) > 0)) return new Vector3();
    const D2 = D * D;
    return new Vector3((d0 * D - H0 * d3) / D2, (d1 * D - H1 * d3) / D2, (d2 * D - H2 * d3) / D2);
}
let HOMOGENEOUS = new Float64Array(32);

/** @internal */
export const TRIM_RIM_IMPL: TrimRimImpl = {
    point,
    derivative,
    image: trimRimImage,
    scale: railPairScale,
    bezierDerivative: homogeneousBezierDerivative,
    railsOfFace(face) {
        if (isTrimRailWall(face)) return wallRails(face);
        if (face.surface.kind === 'host-patch' && face.surface.offset !== 0) return capRails(face);
        return null;
    },
};
