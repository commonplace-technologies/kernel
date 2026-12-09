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
import { railIsPoint, railPoint, type RailCurveValue } from '../math/RailPairSurface';
import { TOLERANCES } from '../math/KernelTolerances';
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

/**
 * The cone tip `face`'s flat pattern, `'failed'` when its rim will not
 * develop, or `null` when the face is not a cone tip. The rim may be
 * split into several edges (a neighbor's corner on it: the cone piece
 * at a Developable Brush chain's end); each is a run of the rail.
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

    // θ(u) from 0, cumulative over the samples asked for in order.
    const theta = (u: number) => integrate((x) => turnRate(rim, apex, x), 0, u);
    const page = (u: number): Vector2 => {
        const rho = railPoint(rim, u).distanceTo(apex);
        const t = theta(u);
        return new Vector2(rho * Math.cos(t), rho * Math.sin(t));
    };
    // The rim's samples, bisected until each chord is within `deviation`.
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
        if (r.dist > deviation) return 'failed';
        breaks.push(r.u);
    }
    breaks.push(u1);
    const runParams = runs.map((_, i) => {
        const [a, b] = [breaks[i], breaks[i + 1]];
        const inner = params.filter((u) => u > Math.min(a, b) && u < Math.max(a, b));
        return [a, ...(a < b ? inner : inner.reverse()), b];
    });
    const runPages = runParams.map((us) => us.map(page));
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
    const rulings: [Vector2, Vector2][] = [];
    for (let i = 0; i < GUIDE_RULINGS; i++) rulings.push([new Vector2(0, 0), out(page(i / (GUIDE_RULINGS - 1)))]);
    return {
        loops: [outer.map(out)],
        rulings,
        anchors,
        edgePaths,
        railALength: integrate((x) => rimDerivative(rim, x).length(), 0, 1),
        railBLength: 0,
    };
}
