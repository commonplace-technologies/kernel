/**
 * The flat pattern of a cone tip: a three-sided face whose one curved
 * side (the rim) lies across from the vertex both straight sides run to
 * (the apex) — a `trimmed-rail` face whose one rail is a point
 * (`RevolvePoleFaces.poleFaceSurface`). The exact Revolve's tips are
 * such faces, and so are the cone pieces of a Developable Brush chain
 * (ADR-031 §6).
 *
 * Its rail view would be a band between a curve and a point, which the
 * rail-view builder does not make (one rail closed, the other not), so
 * `developFace` had no development for it. A cone needs none of the
 * rail machinery: with the apex `X` at the page's origin, the surface
 * point `S(u, v) = (1 − v)·R(u) + v·X` develops to
 *
 *     D(u, v) = (1 − v)·ρ(u)·(cos θ(u), sin θ(u)),
 *     ρ(u) = |R(u) − X|,   θ(u) = ∫₀ᵘ |ê′(s)| ds,   ê = (R − X)/ρ,
 *
 * the distance from the apex kept along each ruling and the angle between
 * rulings kept as the arc length of their directions on the unit sphere —
 * the isometry of any cone. `θ` is integrated by Gauss–Legendre
 * quadrature on the rim's own parameter.
 * @internal
 */
import { Vector2, Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import {
    railIsPoint, railPairPoint, railPairSignature, railPoint, type RailCurveValue, type RailPairValue,
} from '../math/RailPairSurface';
import type { RailTrimRim } from '../math/RailPairEval';
import { isIntrinsicCircleUV, type EdgeCurve, type UVArc, type UVLine } from '../half-edge/EdgeCurve';
import { uvCurveAt } from '../half-edge/CurveCarrier';
import { TOLERANCES } from '../math/KernelTolerances';
import { vertexGlueGap } from '../half-edge/GluedSeam';
import type { DevelopedFace } from './FaceDevelopment';

/** Five-point Gauss–Legendre nodes and weights on [−1, 1]. */
const GL_X = [0, -0.5384693101056831, 0.5384693101056831, -0.9061798459386640, 0.9061798459386640];
const GL_W = [0.5688888888888889, 0.4786286704993665, 0.4786286704993665, 0.2369268850561891, 0.2369268850561891];
/** Quadrature panels over the whole rim. */
const PANELS = 64;
/** Bisection depth and starting intervals of the rim's page samples. */
const RIM_START = 8;
const RIM_DEPTH = 12;
/** Rulings drawn as guides. */
const GUIDE_RULINGS = 9;

/** The rim's derivative at `u`, by central differences on the rail. */
function rimDerivative(r: RailCurveValue, u: number): Vector3 {
    const h = TOLERANCES.railDerivativeStep;
    const a = Math.max(0, u - h), b = Math.min(1, u + h);
    return railPoint(r, b).sub(railPoint(r, a)).divideScalar(b - a);
}

/** `|ê′(u)|` — how fast the ruling's direction turns. */
function turnRate(r: RailCurveValue, apex: Vector3, u: number): number {
    const d = railPoint(r, u).sub(apex);
    const rho = d.length();
    if (!(rho > 0)) return 0;
    const e = d.divideScalar(rho);
    const dr = rimDerivative(r, u);
    return dr.addScaledVector(e, -dr.dot(e)).length() / rho;
}

/** `∫ₐᵇ g` by `PANELS`-panel Gauss–Legendre, the panels scaled to `[a, b]`. */
function integrate(g: (u: number) => number, a: number, b: number): number {
    if (b <= a) return 0;
    const n = Math.max(1, Math.ceil(PANELS * (b - a)));
    const h = (b - a) / n;
    let sum = 0;
    for (let k = 0; k < n; k++) {
        const mid = a + (k + 0.5) * h;
        for (let i = 0; i < GL_X.length; i++) sum += GL_W[i] * g(mid + 0.5 * h * GL_X[i]);
    }
    return 0.5 * h * sum;
}

/** Scan steps, and golden-section steps after, of a rim vertex's parameter. */
const RIM_PARAM_SCAN = 64;
const RIM_PARAM_REFINE = 60;

/** The parameter in `[lo, hi]` of the rim's point nearest `p`, and its distance. */
function rimParamOf(r: RailCurveValue, p: Vector3, lo: number, hi: number): { u: number; dist: number } {
    const d = (u: number) => railPoint(r, u).distanceTo(p);
    let best = lo, bestD = d(lo);
    for (let i = 1; i <= RIM_PARAM_SCAN; i++) {
        const u = lo + ((hi - lo) * i) / RIM_PARAM_SCAN;
        const du = d(u);
        if (du < bestD) { best = u; bestD = du; }
    }
    const step = (hi - lo) / RIM_PARAM_SCAN;
    let a = Math.max(lo, best - step), b = Math.min(hi, best + step);
    const g = (Math.sqrt(5) - 1) / 2;
    let x1 = b - g * (b - a), x2 = a + g * (b - a);
    let f1 = d(x1), f2 = d(x2);
    for (let n = 0; n < RIM_PARAM_REFINE; n++) {
        if (f1 <= f2) { b = x2; x2 = x1; f2 = f1; x1 = b - g * (b - a); f1 = d(x1); }
        else { a = x1; x1 = x2; f1 = f2; x2 = a + g * (b - a); f2 = d(x2); }
    }
    const u = (a + b) / 2, du = d(u);
    return du <= bestD ? { u, dist: du } : { u: best, dist: bestD };
}

/** A rim edge drawn on the face's own cone: a trim whose host is the
 * face's rails by value, on the surface (no offset), in plain `(u, v)`. */
function ownTrim(c: EdgeCurve, rails: RailPairValue): c is RailTrimRim {
    return c.type === 'trim-rim' && c.offset === 0 && !isIntrinsicCircleUV(c.uvCurve)
        && railPairSignature(c.host) === railPairSignature(rails);
}

/**
 * The rim as runs of the rail: its page samples bisected until each chord
 * is within `deviation`, split at the runs' corners. `null` when a corner
 * is off the rail.
 */
function railRunPages(
    runs: readonly HalfEdge[],
    rim: RailCurveValue,
    pointB: boolean,
    page: (u: number) => Vector2,
    deviation: number,
): Vector2[][] | null {
    const params: number[] = [0];
    const walk = (a: number, b: number, pa: Vector2, pb: Vector2, depth: number) => {
        const m = 0.5 * (a + b);
        const pm = page(m);
        if (depth < RIM_DEPTH && pm.distanceTo(pa.clone().add(pb).multiplyScalar(0.5)) > deviation) {
            walk(a, m, pa, pm, depth + 1);
            walk(m, b, pm, pb, depth + 1);
        } else params.push(b);
    };
    for (let i = 0; i < RIM_START; i++) {
        const a = i / RIM_START, b = (i + 1) / RIM_START;
        walk(a, b, page(a), page(b), 0);
    }
    // The face walks the rim forward when the apex is rail B
    // (`poleFaceSurface`'s convention), backward when it is rail A. Each
    // run's ends, as rim parameters in walking order.
    const u0 = pointB ? 0 : 1, u1 = pointB ? 1 : 0;
    const breaks = [u0];
    for (let i = 0; i + 1 < runs.length; i++) {
        const prev = breaks[breaks.length - 1];
        const r = rimParamOf(rim, runs[i].vertex.position, Math.min(prev, u1), Math.max(prev, u1));
        if (r.dist > deviation) return null;
        breaks.push(r.u);
    }
    breaks.push(u1);
    return runs.map((_, i) => {
        const [a, b] = [breaks[i], breaks[i + 1]];
        const inner = params.filter((u) => u > Math.min(a, b) && u < Math.max(a, b));
        return [a, ...(a < b ? inner : inner.reverse()), b].map(page);
    });
}

/**
 * A rim of trims on the face's own cone (a cone piece cut to an outline
 * that reaches the apex): each run's page samples from its `(u, v)`,
 * `D(u, v) = w(v)·D(u)` (`w` the share of the ruling from the apex, `1 − v`
 * when the apex is rail B, `v` when it is rail A), bisected in the run's
 * own parameter until each chord is within `deviation`. Also the span of
 * the rail the runs cover and the nearest they come to the apex, for the
 * guide rulings. `'failed'` when a run does not meet its corners.
 */
function trimRunPages(
    runs: readonly HalfEdge[],
    rails: RailPairValue,
    pointB: boolean,
    page: (u: number) => Vector2,
    deviation: number,
): { pages: Vector2[][]; uLo: number; uHi: number; wMin: number } | 'failed' {
    let uLo = Infinity, uHi = -Infinity, wMin = Infinity;
    const pages: Vector2[][] = [];
    for (const h of runs) {
        const c = h.curve as RailTrimRim;
        const uv = c.uvCurve as UVLine | UVArc;
        const [s0, s1] = [uvCurveAt(uv, 0), uvCurveAt(uv, 1)];
        const p0 = railPairPoint(rails, s0[0], s0[1]);
        const from = h.twin!.vertex.position, to = h.vertex.position;
        const forward = p0.distanceToSquared(from) <= p0.distanceToSquared(to);
        const [a, b] = forward ? [s0, s1] : [s1, s0];
        // A corner on a glued seam (ADR-308) stands off the face's surface by up to the seam's gap.
        if (railPairPoint(rails, a[0], a[1]).distanceTo(from) > Math.max(deviation, vertexGlueGap(h.twin!.vertex))
            || railPairPoint(rails, b[0], b[1]).distanceTo(to) > Math.max(deviation, vertexGlueGap(h.vertex))) return 'failed';
        const at = (t: number): Vector2 => {
            const [u, v] = uvCurveAt(uv, forward ? t : 1 - t);
            const w = pointB ? 1 - v : v;
            if (u < uLo) uLo = u;
            if (u > uHi) uHi = u;
            if (w < wMin) wMin = w;
            return page(u).multiplyScalar(w);
        };
        const run: Vector2[] = [at(0)];
        const walk = (t0: number, t1: number, q0: Vector2, q1: Vector2, depth: number) => {
            const tm = 0.5 * (t0 + t1);
            const qm = at(tm);
            if (depth < RIM_DEPTH && qm.distanceTo(q0.clone().add(q1).multiplyScalar(0.5)) > deviation) {
                walk(t0, tm, q0, qm, depth + 1);
                walk(tm, t1, qm, q1, depth + 1);
            } else run.push(q1);
        };
        walk(0, 1, run[0], at(1), 0);
        pages.push(run);
    }
    return { pages, uLo, uHi, wMin };
}

/**
 * The cone tip `face`'s flat pattern, `'failed'` when its rim will not
 * develop, or `null` when the face is not a cone tip. The rim may be
 * split into several edges (a neighbor's corner on it: the cone piece
 * at a Developable Brush chain's end); each is a run of the rail. Or
 * the rim may be an outline of trims on the face's own cone (`trim-rim`
 * edges whose host is the face's rails): a piece of a cone cut to an
 * outline that reaches the apex along two rulings.
 * @internal
 */
export function developConeTip(mesh: HalfEdgeMesh, face: Face, deviation: number): DevelopedFace | 'failed' | null {
    const s = face.surface;
    if (s.kind !== 'trimmed-rail' || face.innerLoops.length > 0) return null;
    const pointB = railIsPoint(s.rails.railB);
    if (!pointB && !railIsPoint(s.rails.railA)) return null;
    const rim = pointB ? s.rails.railA : s.rails.railB;
    const apexRail = pointB ? s.rails.railB : s.rails.railA;
    const apex = railPoint(apexRail, 0);
    const hes = mesh.getFaceHalfEdges(face, 'outer');
    if (hes.length < 3 || hes.some((h) => !h.twin)) return null;
    // Two straight sides, to and from the apex, and the rim's runs between.
    const origin = (h: HalfEdge) => h.twin!.vertex;
    const atApex = (v: { position: Vector3 }) => v.position.distanceTo(apex) <= deviation;
    const from = hes.findIndex((h) => h.curve.type === 'line' && atApex(origin(h)));
    if (from < 0) return null;
    const loop = [...hes.slice(from), ...hes.slice(0, from)];
    const toApex = loop[loop.length - 1], fromApex = loop[0];
    const runs = loop.slice(1, -1);
    if (toApex.curve.type !== 'line' || !atApex(toApex.vertex) || runs.length === 0) return null;
    // A straight rim: a flat triangle, not a cone.
    if (runs.length === 1 && runs[0].curve.type === 'line') return null;

    // θ(u) from 0: a table at the quadrature panels' ends, so each sample
    // integrates one panel at most.
    const thetaAt: number[] = [0];
    for (let k = 0; k < PANELS; k++) thetaAt.push(thetaAt[k] + integrate((x) => turnRate(rim, apex, x), k / PANELS, (k + 1) / PANELS));
    const theta = (u: number) => {
        const k = Math.min(PANELS - 1, Math.max(0, Math.floor(u * PANELS)));
        return thetaAt[k] + integrate((x) => turnRate(rim, apex, x), k / PANELS, u);
    };
    const page = (u: number): Vector2 => {
        const rho = railPoint(rim, u).distanceTo(apex);
        const t = theta(u);
        return new Vector2(rho * Math.cos(t), rho * Math.sin(t));
    };
    // A rim drawn as trims on the face's own cone (a piece of a cone cut to
    // an outline): each run develops from its own `(u, v)`. Else the rim is
    // a run of the rail.
    const trimmed = runs.every((h) => ownTrim(h.curve, s.rails))
        ? trimRunPages(runs, s.rails, pointB, page, deviation)
        : null;
    if (trimmed === 'failed') return 'failed';
    const runPages = trimmed ? trimmed.pages : railRunPages(runs, rim, pointB, page, deviation);
    if (!runPages) return 'failed';
    if (runPages.some((run) => run.some((p) => !Number.isFinite(p.x) || !Number.isFinite(p.y)))) return 'failed';

    const walked = runPages.flatMap((run, i) => (i === 0 ? run : run.slice(1)));
    const outer = [...walked, new Vector2(0, 0)];
    // Front up: the page loop counter-clockwise.
    let area = 0;
    for (let i = 0; i < outer.length; i++) {
        const p = outer[i], q = outer[(i + 1) % outer.length];
        area += p.x * q.y - q.x * p.y;
    }
    const flip = area < 0;
    const out = (p: Vector2) => (flip ? new Vector2(p.x, -p.y) : p.clone());
    const tip = new Vector2(0, 0);
    const edgePaths = new Map<string, Vector2[]>();
    edgePaths.set(fromApex.id, [tip.clone(), out(walked[0])]);
    runs.forEach((h, i) => edgePaths.set(h.id, runPages[i].map(out)));
    edgePaths.set(toApex.id, [out(walked[walked.length - 1]), tip.clone()]);
    const anchors = new Map<string, Vector2>();
    anchors.set(origin(fromApex).id, tip.clone());
    for (const h of runs) {
        const path = edgePaths.get(h.id)!;
        anchors.set(origin(h).id, path[0].clone());
        anchors.set(h.vertex.id, path[path.length - 1].clone());
    }
    // Guide rulings: across the rail, out to the rim; on a trimmed piece,
    // across its span of the rail and out to its nearest outline point.
    const guide = trimmed ?? { uLo: 0, uHi: 1, wMin: 1 };
    const rulings: [Vector2, Vector2][] = [];
    for (let i = 0; i < GUIDE_RULINGS; i++) {
        const u = guide.uLo + ((guide.uHi - guide.uLo) * i) / (GUIDE_RULINGS - 1);
        rulings.push([new Vector2(0, 0), out(page(u).multiplyScalar(guide.wMin))]);
    }
    return {
        loops: [outer.map(out)],
        rulings,
        anchors,
        edgePaths,
        railALength: integrate((x) => rimDerivative(rim, x).length(), 0, 1),
        railBLength: 0,
    };
}
