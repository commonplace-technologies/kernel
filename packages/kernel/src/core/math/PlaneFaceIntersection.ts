/**
 * ADR-108 K3.1 — where a plane meets a face.
 *
 * {@link intersectPlaneFace} is the one answer for a plane against a face
 * (ADR-108 D1): every curve where the plane meets the face's surface,
 * clipped to the TRIMMED face (outer loop minus holes); every isolated
 * point where the plane only touches it (D4); and, when the face lies in
 * the plane, the face's own region, flagged `coplanar` (D3). Nothing is
 * tessellated: the curves are the surfaces' own sections, and the clip
 * reads each loop in its own form (`FaceTrimRegion.ts`), through the
 * face reading K2 uses (`CurveSurfaceIntersection.faceModel`).
 *
 * ## The records
 *
 * Every curve carries `point(s)` and `uv(s)` for `s ∈ [0, 1]`, a
 * `tangent` flag (the plane touches the surface somewhere along it) and a
 * `closed` flag (a whole loop). `(u, v)` is the face's own, as K2 reports
 * it (the plane frame of a flat face).
 *
 * | Record | When | Representation | `s` |
 * |---|---|---|---|
 * | `segment` | plane × flat face | its two ends | linear |
 * | `ellipse` | plane × right circular cylinder; plane × cone where the section is an ellipse | ADR-107: center, conjugate semi-diameters `U`, `V`, an angle interval | `θ = startAngle + s·sweepAngle` |
 * | `circle` | the ellipse with `|U| = |V|`, `U ⟂ V` (a plane square to the axis) | the same fields, plus `radius` | as the ellipse |
 * | `conic-rational-bezier` | plane × cone, a parabola or hyperbola arc | rational quadratic Béziers, weights `[1, w, 1]`, exact | piecewise, equal angle steps of the source circle per piece |
 * | `ruling` | a rail-pair ruling lying in the plane | its `u` and its `v` interval | linear in `v` |
 * | `traced` | every other rail pair and the tangent developable (`per-u`); the patch kinds and a lifted patch (`march`) | an exact evaluator; `nodes` are points of it | see below |
 *
 * ## Methods
 *
 * - **Flat face** (`planar`, an ADR-003 quad): the line of the two planes,
 *   cut where it crosses the face's loops (`regionLineCrossings`, closed
 *   form for straight, arc and Bézier edges). Where the line runs along a
 *   straight edge of the face (within `tol`), that stretch is on the face
 *   and ends at the edge's ends (`regionLineClip`): which side of the edge
 *   the line falls on is rounding, and depends on the frame.
 * - **Rail pair** (`ruled`, `developable-bezier`, `trimmed-rail`, a
 *   `host-patch` on its host, a lifted patch whose offset is again a rail
 *   pair): with `f_A(u) = n·A(u) − d`, `f_B(u) = n·B(u) − d`, ruling `u`
 *   meets the plane at `v(u) = f_A / (f_A − f_B)`, inside the face where
 *   `f_A·f_B ≤ 0`. The breaks are the rails' own plane crossings (closed
 *   form for arc, Bézier and straight rails), and a ruling with `f_A = f_B
 *   = 0` lies in the plane (a `ruling` record; tangent when both are double
 *   roots). `S(u, v(u))` is on the plane by construction, so the `per-u`
 *   evaluator is exact. Where `classifyDevelopment` certifies a right
 *   circular cylinder or cone, the same stretch is written in closed form:
 *   the cone's section is the projective image of the rail circle,
 *   `P(φ) = (N₀ + N_c cos φ + N_s sin φ) / (w₀ + w_c cos φ + w_s sin φ)`,
 *   an ellipse when the denominator keeps its sign (principal axes of the
 *   image conic), otherwise the image of the rational circle arcs. Each
 *   closed form is checked against the rail pair at sample points and
 *   gives way to `per-u` if it disagrees.
 * - **Tangent developable** (`c(t) + s·c′(t)`): ruled and linear in `s`,
 *   so it is the rail-pair solve with the generators' two ends as rails
 *   (sampled roots, two resolutions); a plane tangent along a generator
 *   is a tangent `ruling`.
 * - **Patch kinds** (`rational-bezier-bicubic-patch`,
 *   `nurbs-surface-bicubic`) **and a lifted patch** whose offset is not
 *   again a rail pair: marching squares on
 *   `f = n·S(u, v) − d` over the parameter domain, each crossing bisected
 *   onto `f = 0`, chained into branches, at two resolutions that must agree
 *   on the branches (16, 32, 64, 128 per side). The evaluator interpolates
 *   the chain in `(u, v)` and projects onto `f = 0` by Newton, so points are
 *   exact to rounding; topology is the trace's (ADR-106 D7). If two
 *   resolutions never agree the curves are returned with `certified: false`.
 *   Isolated contacts are the critical points of `f` where `|f| ≤ tol`.
 *
 * ## Clipping
 *
 * Each stretch is cut where it crosses the region's boundary: for a flat
 * face, the line's closed-form crossings; on a rail pair, every loop
 * piece's own plane crossings (a root of `n·S(piece(s)) − d`, sampled at
 * two resolutions and bisected), read at their `u`; on a marched patch, the
 * changes of the inside test along the curve, sampled at two resolutions
 * and bisected. Every piece is then classified by its midpoint, and a rail
 * pair's pieces are re-sampled as a guard; a piece within `tol` of a point is left out.
 *
 * ## Tolerance and refusals (ADR-108 D9)
 *
 * `tol` defaults to `TOLERANCES.railSurfaceIncidenceRel` times the face's
 * extent. Two refusals, both a statement that there is nothing to meet:
 * `degenerate-plane` (a zero or non-finite normal, a non-finite point) and
 * `surface-unresolved` (K2's: a `host-patch` whose host cannot be found, a
 * face with no boundary or no plane). Unreadable loops are counted in
 * `unreadableLoops` and skipped, as in K2.
 * @internal
 */
import { say, sentences } from '../messages/say';
import { Vector3 } from './linear';
import { bezierWeights, type ArcCurve } from '../half-edge/EdgeCurve';
import type { Face } from '../half-edge/HalfEdgeMesh';
import { TOLERANCES } from './KernelTolerances';
import type { RailCurveValue } from './RailPairSurface';
import {
    CURVE_SURFACE_TANGENT_SIN, arcCurve, arcParamOfAngle, bernsteinCurve, boxDiag, curvePlaneRoots, ellipseCurve,
    type Box3, type CurveEval, type QuadricOfRevolution, type SurfaceEval,
} from './CurveSurfaceSolve';
import { faceModel, splitStretch, toFrame, type FaceModel } from './CurveSurfaceIntersection';
import { marchGrids, marchWindow, piecesAcross } from './PlaneMarchWindow';
import { cachedFaceModel } from './FaceModelCache';
import { piecePoint, regionContains, regionLineClip, regionLineCrossings, type Region } from './FaceTrimRegion';
import { projectiveSectionEllipse } from './PlaneRailSection';
import { conicCylinderRecord } from './ConicCylinderSection';
import { absorbAlong, keptBoundaryNear, settledAlong } from './BoundaryAlong';
import { pointLike, spanOf } from './CurveExtent';
import { FLOAT64_EPSILON, TINY } from './tolerances/basis';
import { ellipseRecord, sphereTorusSection } from './SphereTorusSection';
import { sectionNewtonLeast, sectionNewtonSquare } from './SectionNewton';
import { chainCuts, keptLoopPlaneCrossings } from './MarchLoopCuts';
import { bisect, sampledRoots, type Root } from './SampledRoots';
import { criticalPoint, splitAtCrossing } from './PlaneSectionCrossing';
import { marchWindow as regionWindow } from './MarchWindow'; import * as libm from './fdlibm';

// ─── Public types ────────────────────────────────────────────────────

/**
 * A plane: a point on it and its normal (normalized here).
 * @internal
 */
export interface PlaneInput {
    point: Vector3;
    normal: Vector3;
}

/**
 * What every curve record carries.
 * @internal
 */
export interface PlaneFaceCurveBase {
    /** The point at `s ∈ [0, 1]`, on the plane and on the face's surface. */
    point(s: number): Vector3;
    /** The face's `(u, v)` at `s`. */
    uv(s: number): [number, number];
    /** The plane touches the surface somewhere along the record (ADR-108 D4). */
    tangent: boolean;
    /** The record is a whole loop (`point(0)` = `point(1)`). */
    closed: boolean;
}

/** @internal */
export interface PlaneFaceSegment extends PlaneFaceCurveBase {
    kind: 'segment';
    start: Vector3;
    end: Vector3;
}

/**
 * An ellipse arc in ADR-107's form: `P(θ) = C + cos θ·U + sin θ·V`,
 * `θ = startAngle + s·sweepAngle`. `U`, `V` are conjugate semi-diameters
 * (for a cylinder, the images of the rail's radii; for a cone, the
 * principal axes).
 * @internal
 */
export interface PlaneFaceEllipse extends PlaneFaceCurveBase {
    kind: 'ellipse';
    center: Vector3;
    axisU: Vector3;
    axisV: Vector3;
    startAngle: number;
    sweepAngle: number;
}

/**
 * An ellipse with equal, perpendicular semi-diameters: a circle (ADR-107
 * D5's test). The fields are the ellipse's; `radius = |U|`.
 * @internal
 */
export interface PlaneFaceCircle extends PlaneFaceCurveBase {
    kind: 'circle';
    center: Vector3;
    axisU: Vector3;
    axisV: Vector3;
    startAngle: number;
    sweepAngle: number;
    radius: number;
}

/**
 * One rational quadratic Bézier piece, end weights 1.
 * @internal
 */
export interface RationalQuadratic {
    controls: [Vector3, Vector3, Vector3];
    weights: [number, number, number];
}

/**
 * A parabola or hyperbola arc on a cone, as rational quadratic Béziers
 * (the exact image of the rail circle's rational arcs).
 * @internal
 */
export interface PlaneFaceConic extends PlaneFaceCurveBase {
    kind: 'conic-rational-bezier';
    conic: 'parabola' | 'hyperbola';
    pieces: RationalQuadratic[];
}

/**
 * A stretch of a rail-pair ruling lying in the plane.
 * @internal
 */
export interface PlaneFaceRuling extends PlaneFaceCurveBase {
    kind: 'ruling';
    u: number;
    v0: number;
    v1: number;
    start: Vector3;
    end: Vector3;
}

/**
 * A general section. `per-u`: `S(u, v(u))` with `v(u)` solved per ruling
 * (exact by construction), `s` linear in `u`. `march`: the trace's chain
 * interpolated in `(u, v)` and projected onto the plane by Newton; `s`
 * follows the chain's length.
 * @internal
 */
export interface PlaneFaceTraced extends PlaneFaceCurveBase {
    kind: 'traced';
    method: 'per-u' | 'march';
    /** Two resolutions agreed on the branches this record comes from. */
    certified: boolean;
    /** Points of the curve, in `(u, v)`, in order. */
    nodes: Array<[number, number]>;
}

/** @internal */
export type PlaneFaceCurve =
    | PlaneFaceSegment
    | PlaneFaceEllipse
    | PlaneFaceCircle
    | PlaneFaceConic
    | PlaneFaceRuling
    | PlaneFaceTraced;

/**
 * An isolated point where the plane touches the face (ADR-108 D4).
 * @internal
 */
export interface PlaneFaceContact {
    point: Vector3;
    u: number;
    v: number;
    tangent: true;
}

/**
 * The face lies in the plane: its region (ADR-108 D3).
 * @internal
 */
export interface PlaneFaceOverlap {
    coplanar: true;
    /** The region's 2D domain: the plane frame (`frame`) or the face's `(u, v)`. */
    space: 'plane' | 'uv';
    region: Region;
    frame: { origin: Vector3; e1: Vector3; e2: Vector3; normal: Vector3 } | null;
}

/**
 * Which solver answered.
 * @internal
 */
export type PlaneFaceMethod = 'plane-line' | 'rail-pair' | 'march';

/** @internal */
export type PlaneFaceRefusal = 'degenerate-plane' | 'surface-unresolved';

/**
 * The outcome of {@link intersectPlaneFace}.
 * @internal
 */
export type PlaneFaceIntersection =
    | {
        kind: 'intersection';
        curves: PlaneFaceCurve[];
        contacts: PlaneFaceContact[];
        coplanar: PlaneFaceOverlap | null;
        method: PlaneFaceMethod;
        /** Every trace and root search agreed at two resolutions. */
        certified: boolean;
        unreadableLoops: number;
    }
    | { kind: 'refused'; reason: PlaneFaceRefusal; message: string };

/** @internal */
export interface IntersectPlaneFaceOptions {
    /** Incidence band in world units. */
    tol?: number;
    /** The mesh's faces, to resolve a `host-patch`'s host. */
    faces?: ReadonlyMap<string, Face>;
}

// ─── Constants ───────────────────────────────────────────────────────

const INCIDENCE_REL = TOLERANCES.railSurfaceIncidenceRel;
/** Parameter slack: breaks closer than this are one. */
const PARAM_EPS = TOLERANCES.railSurfaceParam;
const AGREE_REL = TOLERANCES.curveSurfaceAgreementRel;
const TWO_PI = 2 * Math.PI;
/** Central-difference step, relative: `∛ε`. */
const FD_STEP = libm.cbrt(FLOAT64_EPSILON);
/** Marching resolutions, per side of the domain. */
const MARCH_LEVELS = [16, 32, 64, 128];
/** Samples of a stretch for the tangent flag, the closed-form check and the clip guard. */
const CHECK_SAMPLES = 8;

// ─── Small helpers ───────────────────────────────────────────────────

interface Ctx {
    n: Vector3;
    d: number;
    tol: number;
    scale: number;
    /** The flat face's box, a face × face solve's: only the section within it is wanted ({@link marchWindow}). */
    within?: Box3;
}

function sinToNormal(surf: SurfaceEval, n: Vector3, u: number, v: number): number {
    const { su, sv } = surf.partials(u, v);
    const N = su.cross(sv);
    const l = N.length();
    if (!(l > 0)) return 0;
    return N.divideScalar(l).cross(n).length();
}

/** Does the plane touch the surface somewhere along `uvAt`? */
function touchesAlong(surf: SurfaceEval, n: Vector3, uvAt: (s: number) => [number, number]): boolean {
    for (let i = 0; i <= CHECK_SAMPLES; i++) {
        const [u, v] = uvAt(i / CHECK_SAMPLES);
        if (sinToNormal(surf, n, u, v) <= CURVE_SURFACE_TANGENT_SIN) return true;
    }
    return false;
}

/** `null` for a rail with no closed form here (a trim rim, ADR-108 K4):
 * it is sampled instead. */
function railEval(c: RailCurveValue): CurveEval | null {
    if (c.type === 'arc') return arcCurve(c);
    if (c.type === 'ellipse') return ellipseCurve(c);
    if (c.type === 'segment') return bernsteinCurve([c.a, c.b]);
    if (c.type === 'trim-rim' || c.type === 'patch-intersection') return null;
    return bernsteinCurve(c.controls, bezierWeights(c) ?? undefined);
}

/** Roots of `n·rail(u) − d` on `[0, 1]`: closed form by value, else sampled. */
function railRoots(
    value: RailCurveValue | null, at: (u: number) => Vector3, cx: Ctx,
): { roots: Root[]; overlap: boolean; certified: boolean } {
    const ev = value ? railEval(value) : null;
    if (ev) {
        const r = curvePlaneRoots(ev, cx.n, cx.d, cx.tol);
        return { roots: r.roots.map((x) => ({ t: x.t, touch: x.touch })), overlap: r.overlap, certified: !r.exhausted };
    }
    const f = (u: number) => cx.n.dot(at(u)) - cx.d;
    const r = sampledRoots(f, 0, 1, cx.tol, 64);
    let all = true;
    for (let i = 0; i <= 16 && all; i++) all = Math.abs(f(i / 16)) <= cx.tol;
    return { roots: all ? [] : r.roots, overlap: all, certified: r.certified };
}

/** `x` on the closed band's period, `[0, 1)`. */
function wrap01(x: number): number {
    return x - Math.floor(x);
}

// ─── Flat faces ──────────────────────────────────────────────────────

function solvePlanar(m: FaceModel, cx: Ctx): PlaneFaceIntersection {
    const f = m.plane!;
    const { n, d, tol } = cx;
    // The face lies inside its box, so its projection onto its own plane
    // lies inside the projected corners: if they are all within the band,
    // so is the face.
    const corners: Vector3[] = [];
    for (let i = 0; i < 8; i++) {
        const c = new Vector3(i & 1 ? m.bounds.hi[0] : m.bounds.lo[0], i & 2 ? m.bounds.hi[1] : m.bounds.lo[1], i & 4 ? m.bounds.hi[2] : m.bounds.lo[2]);
        corners.push(c.addScaledVector(f.n, -(f.n.dot(c) - f.d)));
    }
    const base = { contacts: [], method: 'plane-line' as const, certified: true, unreadableLoops: m.unreadable };
    if (corners.every((c) => Math.abs(n.dot(c) - d) <= tol)) {
        return {
            kind: 'intersection', curves: [], ...base,
            coplanar: { coplanar: true, space: 'plane', region: m.region, frame: { origin: f.origin.clone(), e1: f.e1.clone(), e2: f.e2.clone(), normal: f.n.clone() } },
        };
    }
    // The line: α·x + β·y = γ in the plane frame.
    const al = n.dot(f.e1), be = n.dot(f.e2), ga = d - n.dot(f.origin);
    const nn = al * al + be * be;
    if (!(nn > 0)) return { kind: 'intersection', curves: [], coplanar: null, ...base };
    const ln = Math.sqrt(nn);
    const dir: [number, number] = [-be / ln, al / ln];
    const p0: [number, number] = [(al * ga) / nn, (be * ga) / nn];
    let lam0 = Infinity, lam1 = -Infinity;
    for (const c of corners) {
        const q = toFrame(f, c);
        const l = (q[0] - p0[0]) * dir[0] + (q[1] - p0[1]) * dir[1];
        lam0 = Math.min(lam0, l); lam1 = Math.max(lam1, l);
    }
    const pad = boxDiag(m.bounds) + tol;
    lam0 -= pad; lam1 += pad;
    const at2 = (l: number): [number, number] => [p0[0] + l * dir[0], p0[1] + l * dir[1]];
    const at3 = (l: number) => {
        const q = at2(l);
        return f.origin.clone().addScaledVector(f.e1, q[0]).addScaledVector(f.e2, q[1]);
    };
    // A plane through an edge of the face meets it along that edge (the
    // face is closed): read so, not by which side of the edge the line's
    // last bit falls on.
    const clip = regionLineClip(m.region, p0, dir, lam0, lam1, tol);
    const pieces = splitStretch(lam0, lam1, clip.cuts, clip.inside);
    const curves: PlaneFaceCurve[] = [];
    for (const p of pieces) {
        if (!p.inside) continue;
        const la = p.s0, lb = p.s1;
        const point = (s: number) => at3(la + s * (lb - la));
        curves.push({
            kind: 'segment', start: point(0), end: point(1), point,
            uv: m.uvOfPlanePoint && m.surf ? (s) => m.uvOfPlanePoint!(point(s)) : (s) => at2(la + s * (lb - la)),
            tangent: false, closed: false,
        });
    }
    return { kind: 'intersection', curves, coplanar: null, ...base };
}

// ─── Rail pairs ──────────────────────────────────────────────────────

interface RailBranch {
    /** `u` range; past 1 on a closed band. */
    p: number;
    q: number;
    /** A whole loop round a closed band. */
    loop: boolean;
}

/**
 * `v(u)` of the section, and the section point. The rails are the
 * surface's `v0` and `v1` edges (`[0, 1]` for a rail pair, the face's
 * `s` range for a tangent developable); `V` maps the fraction along the
 * ruling to the surface's `v`.
 */
function railSection(m: FaceModel, cx: Ctx) {
    const surf = m.surf!, rails = m.rails!;
    const closed = surf.closedU;
    const W = (u: number) => (closed ? wrap01(u) : u);
    const V = (w: number) => surf.v0 + w * (surf.v1 - surf.v0);
    const fa = (u: number) => cx.n.dot(rails.a(W(u))) - cx.d;
    const fb = (u: number) => cx.n.dot(rails.b(W(u))) - cx.d;
    const deriv = (g: (u: number) => number, u: number) => {
        const lo = closed ? u - FD_STEP : Math.max(0, u - FD_STEP), hi = closed ? u + FD_STEP : Math.min(1, u + FD_STEP);
        return (g(hi) - g(lo)) / (hi - lo);
    };
    const vOf = (u: number): number => {
        const a = fa(u), b = fb(u);
        let v: number;
        if (Math.abs(a) <= cx.tol && Math.abs(b) <= cx.tol) {
            // On a ruling that lies in the plane: the section's limit there.
            const da = deriv(fa, u), db = deriv(fb, u);
            v = da !== db ? da / (da - db) : 0.5;
        } else v = a / (a - b);
        return V(Math.min(1, Math.max(0, v)));
    };
    const point = (u: number) => surf.point(W(u), vOf(u));
    return { fa, fb, vOf, point, W, V };
}

function solveRailPair(m: FaceModel, cx: Ctx): PlaneFaceIntersection {
    const surf = m.surf!;
    const closed = surf.closedU;
    const sec = railSection(m, cx);
    const { fa, fb } = sec;
    const value = m.railValue;
    const rA = railRoots(value ? value.railA : null, m.rails!.a, cx);
    const rB = railRoots(value ? value.railB : null, m.rails!.b, cx);
    let certified = rA.certified && rB.certified;
    const curves: PlaneFaceCurve[] = [];

    // Breaks: the domain's ends and the rails' crossings. Two touches
    // closer than a touch's own uncertainty (√tol) are one place: a
    // ruling the plane is tangent along touches both rails there.
    interface Break { u: number; touchA: boolean; touchB: boolean }
    const clamp01 = (u: number) => Math.min(1, Math.max(0, u));
    const cand: Break[] = [
        { u: 0, touchA: false, touchB: false }, { u: 1, touchA: false, touchB: false },
        ...rA.roots.map((r) => ({ u: r.t, touchA: r.touch, touchB: false })),
        ...rB.roots.map((r) => ({ u: r.t, touchA: false, touchB: r.touch })),
    ].filter((b) => b.u >= -PARAM_EPS && b.u <= 1 + PARAM_EPS).map((b) => ({ ...b, u: clamp01(b.u) })).sort((a, b) => a.u - b.u);
    const mergeR = TOLERANCES.curveSurfaceTangentMergeRel * cx.scale;
    const mid = (u: number) => surf.point(sec.W(u), sec.V(0.5));
    const off = (u: number) => Math.abs(fa(u)) + Math.abs(fb(u));
    const breaks: Break[] = [];
    for (const b of cand) {
        const last = breaks[breaks.length - 1];
        const touching = !!last && (last.touchA || last.touchB) && (b.touchA || b.touchB) && mid(last.u).distanceTo(mid(b.u)) <= mergeR;
        if (last && (b.u - last.u <= PARAM_EPS || touching)) {
            if (last.u !== 0 && last.u !== 1 && (b.u === 0 || b.u === 1 || off(b.u) < off(last.u))) last.u = b.u;
            last.touchA ||= b.touchA; last.touchB ||= b.touchB;
            continue;
        }
        breaks.push({ ...b });
    }
    const inPlane = (u: number) => Math.abs(fa(u)) <= cx.tol && Math.abs(fb(u)) <= cx.tol;

    // Rulings in the plane.
    for (const b of breaks) {
        const u = b.u;
        if (closed && u === 1 && breaks[0].u === 0 && inPlane(0)) continue; // the seam is u = 0
        if (!inPlane(u)) continue;
        const tangent = (b.touchA && b.touchB) || sinToNormal(surf, cx.n, sec.W(u), sec.V(0.5)) <= CURVE_SURFACE_TANGENT_SIN;
        curves.push(...rulingRecords(m, u, tangent));
    }

    // Stretches where the section crosses the face: the rulings' ends lie
    // either side of the plane, or one whole rail lies in it.
    const isCurve = (p: number, q: number) => {
        const a = fa((p + q) / 2), b = fb((p + q) / 2);
        if (rA.overlap && rB.overlap) return false;
        if (rA.overlap) return Math.abs(b) > cx.tol;
        if (rB.overlap) return Math.abs(a) > cx.tol;
        return a * b < 0;
    };
    const runs: RailBranch[] = [];
    for (let i = 0; i + 1 < breaks.length; i++) {
        const p = breaks[i].u, q = breaks[i + 1].u;
        if (!isCurve(p, q)) continue;
        const last = runs[runs.length - 1];
        if (last && last.q === p && !inPlane(p)) last.q = q;
        else runs.push({ p, q, loop: false });
    }
    if (closed && runs.length > 0) {
        const first = runs[0], last = runs[runs.length - 1];
        if (first.p === 0 && last.q === 1 && !inPlane(0)) {
            if (runs.length === 1) first.loop = true;
            else { last.q = 1 + first.q; runs.shift(); }
        }
    }

    for (const run of runs) {
        const { pieces, certified: clipCertified } = clipRun(m, cx, run, sec);
        certified &&= clipCertified;
        for (const piece of pieces) {
            const rec = closedFormRecord(m, cx, piece.a, piece.b, piece.closed)
                ?? conicCylinderRecord(m, cx, piece.a, piece.b, piece.closed, sec, touchesAlong)
                ?? perURecord(m, cx, piece.a, piece.b, piece.closed, sec);
            curves.push(rec);
        }
    }
    return {
        kind: 'intersection', curves, contacts: [], coplanar: null, method: 'rail-pair', certified,
        unreadableLoops: m.unreadable,
    };
}

/** The stretches of the ruling at `u` inside the trimmed face. */
function rulingRecords(m: FaceModel, u: number, tangent: boolean): PlaneFaceRuling[] {
    const surf = m.surf!;
    const uu = surf.closedU ? wrap01(u) : u;
    const V = (w: number) => surf.v0 + w * (surf.v1 - surf.v0);
    const cuts = regionLineCrossings(m.region, [uu, surf.v0], [0, surf.v1 - surf.v0], 0, 1);
    const out: PlaneFaceRuling[] = [];
    for (const p of splitStretch(0, 1, cuts, (w) => regionContains(m.region, uu, V(w)))) {
        if (!p.inside) continue;
        const v0 = V(p.s0), v1 = V(p.s1);
        const point = (s: number) => surf.point(uu, v0 + s * (v1 - v0));
        out.push({
            kind: 'ruling', u: uu, v0, v1, start: point(0), end: point(1), point,
            uv: (s) => [uu, v0 + s * (v1 - v0)], tangent, closed: false,
        });
    }
    return out;
}

/** Cut a run of the section where it crosses the region's loops; keep what is inside. */
function clipRun(
    m: FaceModel, cx: Ctx, run: RailBranch, sec: ReturnType<typeof railSection>,
): { pieces: Array<{ a: number; b: number; closed: boolean }>; certified: boolean } {
    const { p, q } = run;
    const surf = m.surf!;
    const r = m.region;
    const inside = (u: number) => regionContains(r, u, sec.vOf(u));
    const loops = [...(r.outer ? [r.outer] : []), ...r.holes];
    if (loops.length === 0) return { pieces: [{ a: p, b: q, closed: run.loop }], certified: true };
    const cuts: number[] = [];
    let certified = true;
    const place = (u: number) => {
        const ks = surf.closedU ? [-1, 0, 1, 2] : [0];
        for (const k of ks) {
            const x = u + k;
            if (x > p + PARAM_EPS && x < q - PARAM_EPS) cuts.push(x);
        }
    };
    for (const loop of loops) {
        if (loop.kind === 'disc') {
            const ss = splitStretch(p, q, null, (u) => loop.inside(u, sec.vOf(u)));
            for (const s of ss.slice(1)) cuts.push(s.s0);
            continue;
        }
        for (const piece of loop.pieces) {
            const h = (s: number) => {
                const w = piecePoint(piece, s);
                return cx.n.dot(surf.point(surf.closedU ? wrap01(w[0]) : w[0], w[1])) - cx.d;
            };
            const rs = sampledRoots(h, 0, 1, cx.tol);
            certified &&= rs.certified;
            for (const root of rs.roots) place(piecePoint(piece, root.t)[0]);
        }
    }
    let pieces = splitStretch(p, q, cuts, inside);
    // Guard: every piece's interior agrees with its class, or the cut set
    // missed a crossing and the stretch is re-cut by sampling.
    const consistent = pieces.every((pc) => {
        for (let i = 1; i < CHECK_SAMPLES; i++) if (inside(pc.s0 + ((pc.s1 - pc.s0) * i) / CHECK_SAMPLES) !== pc.inside) return false;
        return true;
    });
    if (!consistent) pieces = splitStretch(p, q, null, inside);
    // A stretch along the face's boundary is on it: one piece, not slivers cut at rounding.
    const near = surfaceBoundaryNear(m, cx);
    pieces = absorbAlong(pieces, (u) => inside(u) || near(sec.point(u)));
    const ins = pieces.filter((pc) => pc.inside).map((pc) => ({ a: pc.s0, b: pc.s1, closed: false }));
    if (run.loop) {
        if (ins.length === 1 && ins[0].a === p && ins[0].b === q) return { pieces: [{ a: p, b: q, closed: true }], certified };
        // Across the seam, the last piece runs on into the first.
        if (ins.length > 1 && ins[0].a === p && ins[ins.length - 1].b === q) {
            const first = ins.shift()!;
            ins[ins.length - 1].b = q + (first.b - p);
        }
    }
    return { pieces: ins, certified };
}

/** A `per-u` record on `[a, b]`. */
function perURecord(
    m: FaceModel, cx: Ctx, a: number, b: number, closed: boolean, sec: ReturnType<typeof railSection>,
): PlaneFaceTraced {
    const surf = m.surf!;
    const uAt = (s: number) => a + s * (b - a);
    const uv = (s: number): [number, number] => { const u = uAt(s); return [surf.closedU ? wrap01(u) : u, sec.vOf(u)]; };
    const nodes: Array<[number, number]> = [];
    for (let i = 0; i <= 16; i++) nodes.push(uv(i / 16));
    return {
        kind: 'traced', method: 'per-u', certified: true, nodes,
        point: (s) => sec.point(uAt(s)), uv,
        tangent: touchesAlong(surf, cx.n, uv), closed,
    };
}

// ─── Closed forms on a right circular cylinder or cone ───────────────

/**
 * The section of the quadric by the plane as the projective image of the
 * rail circle: `P(φ) = N(φ) / W(φ)`, all linear in `(1, cos φ, sin φ)`.
 */
function quadricSection(q: QuadricOfRevolution, A: ArcCurve, cx: Ctx) {
    const ref = A.refAxis, bin = new Vector3().crossVectors(A.normal, A.refAxis);
    const a = cx.n.dot(ref), b = cx.n.dot(bin), e = cx.n.dot(q.axis), c = cx.d - cx.n.dot(q.base);
    const k = q.k, r0 = q.r0, g = r0 * e + k * c;
    const N0 = q.base.clone().multiplyScalar(e).addScaledVector(q.axis, c);
    const Nc = q.base.clone().multiplyScalar(k * a).addScaledVector(q.axis, -r0 * a).addScaledVector(ref, g);
    const Ns = q.base.clone().multiplyScalar(k * b).addScaledVector(q.axis, -r0 * b).addScaledVector(bin, g);
    const w: [number, number, number] = [e, k * a, k * b];
    return { ref, bin, a, b, e, k, g, N: [N0, Nc, Ns] as const, w };
}

/** `(u, v)` of a point on the quadric: its angle round the axis, its height. */
function quadricUV(q: QuadricOfRevolution, A: ArcCurve, P: Vector3, lo: number, hi: number, closed: boolean): [number, number] {
    const bin = new Vector3().crossVectors(A.normal, A.refAxis);
    const rel = P.clone().sub(q.base);
    const v = rel.dot(q.axis) / q.height;
    const th = libm.atan2(rel.dot(bin), rel.dot(A.refAxis));
    let u = arcParamOfAngle(A, th);
    if (u === null) {
        // Off the sweep by rounding: the nearer end.
        u = Math.abs(lo) < Math.abs(1 - hi) ? 0 : 1;
    }
    if (closed) {
        // The unwrapped copy inside the stretch (or nearest to it).
        let best = u, bestD = Infinity;
        for (const kk of [-1, 0, 1, 2]) {
            const x = u + kk;
            const dd = x < lo ? lo - x : x > hi ? x - hi : 0;
            if (dd < bestD) { bestD = dd; best = x; }
        }
        u = wrap01(best);
    }
    return [u, v];
}

/** The closed-form record for `[ua, ub]`, or `null` when the face is not a certified quadric (or the form disagrees). */
function closedFormRecord(m: FaceModel, cx: Ctx, ua: number, ub: number, closed: boolean): PlaneFaceCurve | null {
    const q = m.quadric, val = m.railValue;
    if (!q || !val || val.railA.type !== 'arc') return null;
    const A = val.railA;
    const surf = m.surf!;
    const qs = quadricSection(q, A, cx);
    const phiOf = (u: number) => A.startAngle + u * A.sweepAngle;
    const uvOf = (P: Vector3) => quadricUV(q, A, P, ua, ub, surf.closedU);
    const scaleW = Math.abs(qs.e) + Math.abs(qs.k) * Math.hypot(qs.a, qs.b); // eslint-disable-line no-restricted-syntax -- file at its size entry; hypot2/hypot3 once it is split
    if (!(Math.abs(qs.g) > INCIDENCE_REL * q.r0 * scaleW) || !(scaleW > 0)) return null;

    let rec: PlaneFaceCurve | null = null;
    if (qs.k === 0) {
        if (!(Math.abs(qs.e) > 0)) return null;
        const C = qs.N[0].clone().divideScalar(qs.e), U = qs.N[1].clone().divideScalar(qs.e), V = qs.N[2].clone().divideScalar(qs.e);
        const start = phiOf(ua), sweep = (ub - ua) * A.sweepAngle;
        rec = ellipseRecord(C, U, V, start, closed ? Math.sign(sweep) * TWO_PI : sweep, closed, (P) => uvOf(P));
    } else {
        const E = qs.e * qs.e - qs.k * qs.k * (qs.a * qs.a + qs.b * qs.b);
        const big = qs.e * qs.e + qs.k * qs.k * (qs.a * qs.a + qs.b * qs.b);
        if (E > TOLERANCES.planeSectionParabolaRel * big) {
            rec = coneEllipseRecord(qs, cx, phiOf(ua), phiOf(ub), closed, uvOf);
        } else {
            rec = conicBezierRecord(qs, phiOf(ua), phiOf(ub), Math.abs(E) <= TOLERANCES.planeSectionParabolaRel * big ? 'parabola' : 'hyperbola', uvOf);
        }
    }
    if (!rec) return null;
    // The closed form must be the rail pair's section: on the plane, and
    // on the surface at its own (u, v).
    for (let i = 0; i <= CHECK_SAMPLES; i++) {
        const s = i / CHECK_SAMPLES;
        const P = rec.point(s);
        const [u, v] = rec.uv(s);
        if (!(Math.abs(cx.n.dot(P) - cx.d) <= cx.tol) || !(surf.point(u, v).distanceTo(P) <= cx.tol)) return null;
    }
    rec.tangent = touchesAlong(surf, cx.n, rec.uv);
    return rec;
}

/**
 * The cone's elliptic section in principal form: the image conic of the
 * unit circle under the 2D projective map `H` (plane frame), its center
 * and principal semi-axes in closed form (`projectiveSectionEllipse`).
 */
function coneEllipseRecord(
    qs: ReturnType<typeof quadricSection>, cx: Ctx, phi0: number, phi1: number, closed: boolean,
    uvOf: (P: Vector3) => [number, number],
): PlaneFaceEllipse | PlaneFaceCircle | null {
    const pe = projectiveSectionEllipse(qs.N, qs.w, cx.n, cx.d);
    if (!pe) return null;
    const { center: C, axisU: U, axisV: V, a1, a2 } = pe;
    const at = (phi: number) => {
        const cs = libm.cos(phi), sn = libm.sin(phi);
        const W = qs.w[0] + qs.w[1] * cs + qs.w[2] * sn;
        return qs.N[0].clone().addScaledVector(qs.N[1], cs).addScaledVector(qs.N[2], sn).divideScalar(W);
    };
    const theta = (P: Vector3) => {
        const r = P.clone().sub(C);
        return libm.atan2(r.dot(V) / (a2 * a2), r.dot(U) / (a1 * a1));
    };
    const th0 = theta(at(phi0));
    const step = theta(at(phi0 + (phi1 - phi0) / 1024));
    let dth = step - th0;
    dth -= TWO_PI * Math.round(dth / TWO_PI);
    const dir = dth >= 0 ? 1 : -1;
    let sweep: number;
    if (closed) sweep = dir * TWO_PI;
    else {
        let delta = theta(at(phi1)) - th0;
        delta = ((delta % TWO_PI) + TWO_PI) % TWO_PI;
        sweep = dir > 0 ? delta : delta - TWO_PI;
        if (delta === 0) sweep = 0;
    }
    return ellipseRecord(C, U, V, th0, sweep, closed, uvOf);
}

/**
 * A parabola or hyperbola arc: the rail circle's arc `[φ0, φ1]` as
 * rational quadratics (at most a quarter turn each, more pieces until every
 * middle weight is positive), each mapped by the projective section.
 */
function conicBezierRecord(
    qs: ReturnType<typeof quadricSection>, phi0: number, phi1: number, conic: 'parabola' | 'hyperbola',
    uvOf: (P: Vector3) => [number, number],
): PlaneFaceConic | null {
    const build = (count: number): RationalQuadratic[] | null => {
        const out: RationalQuadratic[] = [];
        for (let i = 0; i < count; i++) {
            const fa = phi0 + ((phi1 - phi0) * i) / count, fb = phi0 + ((phi1 - phi0) * (i + 1)) / count;
            const half = (fb - fa) / 2, mid = (fa + fb) / 2;
            const hs: Array<[number, number, number]> = [
                [1, libm.cos(fa), libm.sin(fa)],
                [libm.cos(half), libm.cos(mid), libm.sin(mid)],
                [1, libm.cos(fb), libm.sin(fb)],
            ];
            const X = hs.map((h) => qs.N[0].clone().multiplyScalar(h[0]).addScaledVector(qs.N[1], h[1]).addScaledVector(qs.N[2], h[2]));
            let W = hs.map((h) => qs.w[0] * h[0] + qs.w[1] * h[1] + qs.w[2] * h[2]);
            if (W[0] < 0) { W = W.map((x) => -x); X.forEach((x) => x.negate()); }
            if (!(W[0] > 0) || !(W[2] > 0) || !(W[1] > 0)) return null;
            out.push({
                controls: [X[0].divideScalar(W[0]), X[1].divideScalar(W[1]), X[2].divideScalar(W[2])],
                weights: [1, W[1] / Math.sqrt(W[0] * W[2]), 1],
            });
        }
        return out;
    };
    let count = Math.max(1, Math.ceil(Math.abs(phi1 - phi0) / (Math.PI / 2)));
    let pieces = build(count);
    while (!pieces && count < 64) { count *= 2; pieces = build(count); }
    if (!pieces) return null;
    const ps = pieces;
    const point = (s: number) => {
        const x = Math.min(ps.length, Math.max(0, s * ps.length));
        const i = Math.min(ps.length - 1, Math.floor(x));
        const t = x - i, mt = 1 - t;
        const { controls: [P0, P1, P2], weights: [w0, w1, w2] } = ps[i];
        const b0 = mt * mt * w0, b1 = 2 * mt * t * w1, b2 = t * t * w2;
        return P0.clone().multiplyScalar(b0).addScaledVector(P1, b1).addScaledVector(P2, b2).divideScalar(b0 + b1 + b2);
    };
    return {
        kind: 'conic-rational-bezier', conic, pieces: ps, point, uv: (s) => uvOf(point(s)), tangent: false, closed: false,
    };
}

// ─── Grid kinds: the march ───────────────────────────────────────────

/**
 * @internal
 * A marched section chain: (u, v) nodes, open or closed.
 */
export interface Chain {
    nodes: Array<[number, number]>;
    closed: boolean;
}

/** Marching squares on `f` over the surface's domain at `N` per side. */
function march(surf: SurfaceEval, f: (u: number, v: number) => number, N: number, Nv: number = N): { chains: Chain[]; F: number[][] } {
    const { u0, u1, v0, v1 } = surf;
    const closed = surf.closedU;
    const uAt = (i: number) => u0 + ((u1 - u0) * i) / N, vAt = (j: number) => v0 + ((v1 - v0) * j) / Nv;
    const F: number[][] = [];
    for (let i = 0; i <= N; i++) {
        const row: number[] = [];
        for (let j = 0; j <= Nv; j++) row.push(closed && i === N ? F[0][j] : f(uAt(i), vAt(j)));
        F.push(row);
    }
    const pos = (i: number, j: number) => F[i][j] > 0;
    const node = new Map<string, [number, number]>();
    const hId = (i: number, j: number) => `h${i},${j}`;
    const vId = (i: number, j: number) => `v${closed && i === N ? 0 : i},${j}`;
    const cross = (id: string, i0: number, j0: number, i1: number, j1: number): string => {
        if (!node.has(id)) {
            if (j0 === j1) {
                const v = vAt(j0);
                node.set(id, [bisect((u) => f(u, v), uAt(i0), uAt(i1)), v]);
            } else {
                const u = uAt(i0);
                node.set(id, [u, bisect((v) => f(u, v), vAt(j0), vAt(j1))]);
            }
        }
        return id;
    };
    const adj = new Map<string, string[]>();
    const link = (a: string, b: string) => {
        if (!adj.has(a)) adj.set(a, []);
        if (!adj.has(b)) adj.set(b, []);
        adj.get(a)!.push(b); adj.get(b)!.push(a);
    };
    for (let i = 0; i < N; i++) {
        for (let j = 0; j < Nv; j++) {
            const c0 = pos(i, j), c1 = pos(i + 1, j), c2 = pos(i + 1, j + 1), c3 = pos(i, j + 1);
            const edges: string[] = [];
            const bottom = c0 !== c1 ? cross(hId(i, j), i, j, i + 1, j) : null;
            const right = c1 !== c2 ? cross(vId(i + 1, j), i + 1, j, i + 1, j + 1) : null;
            const top = c3 !== c2 ? cross(hId(i, j + 1), i, j + 1, i + 1, j + 1) : null;
            const left = c0 !== c3 ? cross(vId(i, j), i, j, i, j + 1) : null;
            for (const e of [bottom, right, top, left]) if (e) edges.push(e);
            if (edges.length === 2) link(edges[0], edges[1]);
            else if (edges.length === 4) {
                const center = f((uAt(i) + uAt(i + 1)) / 2, (vAt(j) + vAt(j + 1)) / 2) > 0;
                if (center === c0) { link(bottom!, right!); link(top!, left!); } else { link(left!, bottom!); link(right!, top!); }
            }
        }
    }
    const seen = new Set<string>();
    const chains: Chain[] = [];
    const walk = (start: string): Chain => {
        const ids = [start];
        seen.add(start);
        let prev: string | null = null, cur = start;
        for (;;) {
            const nx: string | undefined = (adj.get(cur) ?? []).find((x) => x !== prev && !seen.has(x));
            if (!nx) break;
            ids.push(nx); seen.add(nx); prev = cur; cur = nx;
        }
        const closedChain = ids.length > 2 && (adj.get(cur) ?? []).includes(start);
        // Unwrap u along the chain on a closed band.
        const nodes: Array<[number, number]> = [];
        for (const id of ids) {
            const p = node.get(id)!;
            let u = p[0];
            if (closed && nodes.length > 0) {
                const pu = nodes[nodes.length - 1][0], per = u1 - u0;
                u += per * Math.round((pu - u) / per);
            }
            nodes.push([u, p[1]]);
        }
        return { nodes, closed: closedChain };
    };
    for (const [id, nb] of adj) if (nb.length === 1 && !seen.has(id)) chains.push(walk(id));
    for (const id of adj.keys()) if (!seen.has(id)) chains.push(walk(id));
    return { chains, F };
}

function solveMarch(m: FaceModel, cx: Ctx): PlaneFaceIntersection {
    const region = regionWindow(m), window = cx.within ? marchWindow(m.surf!, cx.within, cx.tol, MARCH_LEVELS[MARCH_LEVELS.length - 1], region) : null, surf = window ?? region;
    const closed = surf.closedU, grids = marchGrids(m.surf!, MARCH_LEVELS, surf); // finer on a face of many pieces, shared out as they are (`PlaneMarchWindow.ts`)
    const pieces = piecesAcross(m.surf!.nodes(), surf);
    // A grid coarser than the pieces steps over what a piece holds: two such grids agree on what both missed.
    const sees = ([nu, nv]: [number, number]) => nu >= pieces.u && nv >= pieces.v;
    const W = (u: number) => (closed ? surf.u0 + wrap01((u - surf.u0) / (surf.u1 - surf.u0)) * (surf.u1 - surf.u0) : u);
    const f = (u: number, v: number) => cx.n.dot(surf.point(W(u), v)) - cx.d;
    const grad = (u: number, v: number): [number, number] => { const { su, sv } = surf.partials(W(u), v); return [cx.n.dot(su), cx.n.dot(sv)]; };

    // The surface lies in the plane (asked of the face's region, never of a window: a window may lie in it where the rest does not).
    let flat = true;
    for (let i = 0; i <= 8 && flat; i++) {
        for (let j = 0; j <= 8 && flat; j++) {
            flat = Math.abs(cx.n.dot(region.point(region.u0 + ((region.u1 - region.u0) * i) / 8, region.v0 + ((region.v1 - region.v0) * j) / 8)) - cx.d) <= cx.tol;
        }
    }
    if (flat) {
        return {
            kind: 'intersection', curves: [], contacts: [], method: 'march', certified: true, unreadableLoops: m.unreadable,
            coplanar: { coplanar: true, space: 'uv', region: m.region, frame: null },
        };
    }

    const pointOf = (u: number, v: number) => surf.point(W(u), v);
    const merge = TOLERANCES.curveSurfaceTangentMergeRel * cx.scale;
    const signature = (chains: Chain[]) => chains.map((c) => ({
        closed: c.closed,
        ends: c.closed ? [] : [pointOf(...c.nodes[0]), pointOf(...c.nodes[c.nodes.length - 1])],
        span: spanOf(c.nodes.map((nd) => pointOf(...nd))),
    }));
    const agree = (a: ReturnType<typeof signature>, b: ReturnType<typeof signature>) => {
        const big = (s: ReturnType<typeof signature>) => s.filter((c) => !c.closed || c.span > merge);
        const A = big(a), B = big(b);
        if (A.filter((c) => c.closed).length !== B.filter((c) => c.closed).length) return false;
        const oa = A.filter((c) => !c.closed), ob = B.filter((c) => !c.closed);
        if (oa.length !== ob.length) return false;
        const near = (p: Vector3, q: Vector3) => p.distanceTo(q) <= AGREE_REL * cx.scale;
        return oa.every((c) => ob.some((o) => (near(c.ends[0], o.ends[0]) && near(c.ends[1], o.ends[1])) || (near(c.ends[0], o.ends[1]) && near(c.ends[1], o.ends[0]))));
    };

    let prev = march(surf, f, ...grids[0]);
    let prevContacts = criticalContacts(surf, f, grad, prev.F, ...grids[0], cx, W);
    let certified = false;
    let cur = prev, curContacts = prevContacts, at = grids[0];
    for (let k = 1; k < grids.length; k++) {
        cur = march(surf, f, ...grids[k]); at = grids[k];
        curContacts = criticalContacts(surf, f, grad, cur.F, ...grids[k], cx, W);
        if (sees(grids[k - 1]) && agree(signature(prev.chains), signature(cur.chains)) && curContacts.length === prevContacts.length) {
            certified = true;
            break;
        }
        prev = cur; prevContacts = curContacts;
    }

    const contacts: PlaneFaceContact[] = [];
    const curves: PlaneFaceCurve[] = [];
    let crossings: Vector3[] | undefined;
    const chains = cur.chains.flatMap((c) => splitAtCrossing(c, surf, f, grad, cx.tol, W, ...at));
    // A loop too small to separate from a point is a touch.
    for (const c of chains) {
        const span = spanOf(c.nodes.map((nd) => pointOf(...nd)));
        if (c.closed && span <= merge) {
            const p = c.nodes[0];
            const crit = criticalPoint(grad, p[0], p[1], surf, W);
            if (crit && Math.abs(f(crit[0], crit[1])) <= cx.tol) curContacts.push(crit);
            continue;
        }
        crossings ??= keptLoopPlaneCrossings(m, pointOf, cx.n, cx.d, (h, grid) => sampledRoots(h, 0, 1, cx.tol, 16, grid).roots.map((r) => r.t), cx.tol, window ?? undefined, m.gridSurf);
        curves.push(...marchRecords(m, cx, c, f, grad, W, certified, crossings));
    }
    for (const [u, v] of curContacts) {
        const P = pointOf(u, v);
        if (contacts.some((c) => c.point.distanceTo(P) <= merge)) continue;
        if (!regionContains(m.region, u, v)) continue;
        contacts.push({ point: P, u: W(u), v, tangent: true });
    }
    return { kind: 'intersection', curves, contacts, coplanar: null, method: 'march', certified, unreadableLoops: m.unreadable };
}

/** Isolated contacts: grid nodes where `f` keeps its sign around a local minimum of `|f|`, refined to `∇f = 0`. */
function criticalContacts(
    surf: SurfaceEval, f: (u: number, v: number) => number, grad: (u: number, v: number) => [number, number],
    F: number[][], N: number, Nv: number, cx: Ctx, W: (u: number) => number,
): Array<[number, number]> {
    const out: Array<[number, number]> = [];
    const uAt = (i: number) => surf.u0 + ((surf.u1 - surf.u0) * i) / N, vAt = (j: number) => surf.v0 + ((surf.v1 - surf.v0) * j) / Nv;
    for (let i = 1; i < N; i++) {
        for (let j = 1; j < Nv; j++) {
            const m = Math.abs(F[i][j]), sg = F[i][j] > 0;
            let ok = true;
            for (let di = -1; di <= 1 && ok; di++) {
                for (let dj = -1; dj <= 1 && ok; dj++) {
                    if (di === 0 && dj === 0) continue;
                    const x = F[i + di][j + dj];
                    ok = (x > 0) === sg && Math.abs(x) >= m;
                }
            }
            if (!ok) continue;
            const c = criticalPoint(grad, uAt(i), vAt(j), surf, W);
            if (!c || !(Math.abs(f(c[0], c[1])) <= cx.tol)) continue;
            const P = surf.point(c[0], c[1]);
            if (out.some((o) => surf.point(o[0], o[1]).distanceTo(P) <= TOLERANCES.curveSurfaceTangentMergeRel * cx.scale)) continue;
            out.push(c);
        }
    }
    return out;
}

/**
 * {@link keptBoundaryNear} for a curved face, in world space at the
 * solve's tolerance: kept per face model, whose region and surface it
 * reads, so the boundary is sampled once for every plane that cuts the
 * face (ABC 00061923's push carve cut each winding patch of a thread body
 * by hundreds of planes, and sampled its boundary afresh for each).
 */
function surfaceBoundaryNear(m: FaceModel, cx: Ctx): (P: Vector3) => boolean {
    const surf = m.surf!;
    return keptBoundaryNear(m, m.region, (q) => surf.point(surf.closedU ? wrap01(q[0]) : q[0], q[1]), cx.tol);
}

/** Probes per step between two nodes of a chain where {@link marchRecords} tries the step least in (u, v). */
const SQUARE_PROBES = 8;

/** The traced records of one chain: its exact evaluator, clipped to the region. */
function marchRecords(
    m: FaceModel, cx: Ctx, chain: Chain, f: (u: number, v: number) => number,
    grad: (u: number, v: number) => [number, number], W: (u: number) => number, certified: boolean, crossings: Vector3[],
): PlaneFaceTraced[] {
    const surf = m.surf!;
    const nodes = chain.closed ? [...chain.nodes, chain.nodes[0]] : chain.nodes;
    const pts = nodes.map(([u, v]) => surf.point(W(u), v));
    const cum = [0];
    for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + pts[i].distanceTo(pts[i - 1]));
    const total = cum[cum.length - 1] || 1;
    const stop = 4 * FLOAT64_EPSILON * cx.scale;
    const between = (i: number, t: number): [number, number] =>
        [nodes[i - 1][0] + t * (nodes[i][0] - nodes[i - 1][0]), nodes[i - 1][1] + t * (nodes[i][1] - nodes[i - 1][1])];
    // A point between two nodes goes back on the plane by the step least in
    // (u, v); where that misses it anywhere along the chain (an imported
    // patch whose parameters run at very different rates, ABC 00068334),
    // the whole chain takes the step square to the curve instead, so that
    // its points keep their order along it. Probed at eighths: at quarters,
    // ABC 0007 00078866's least steps missed it by 6.8e-7 (a band of 8e-11)
    // between the probes, and its section left the plane.
    let square = false;
    for (let i = 1; i < nodes.length && !square; i++) {
        for (let k = 1; k < SQUARE_PROBES; k++) square ||= sectionNewtonLeast(surf, f, grad, ...between(i, k / SQUARE_PROBES), stop).miss > cx.tol;
    }
    const uvOn = (s: number): [number, number] => {
        const x = Math.min(1, Math.max(0, s)) * total;
        let i = 1;
        while (i < cum.length - 1 && cum[i] < x) i++;
        const seg = cum[i] - cum[i - 1];
        const [u, v] = between(i, seg > 0 ? (x - cum[i - 1]) / seg : 0);
        if (square) return sectionNewtonSquare(surf, f, grad, W, u, v, Math.max(seg, stop), stop);
        const r = sectionNewtonLeast(surf, f, grad, u, v, stop);
        return [r.u, r.v];
    };
    const wrapUV = (p: [number, number]): [number, number] => [W(p[0]), p[1]];
    const r = m.region;
    const hasLoops = !!r.outer || r.holes.length > 0;
    let pieces: Array<{ s0: number; s1: number; inside: boolean }> = [{ s0: 0, s1: 1, inside: true }];
    if (hasLoops) {
        const inside = (s: number) => { const p = uvOn(s); return regionContains(r, p[0], p[1]); };
        // A stretch along the face's boundary is on it: one piece, not slivers cut at rounding.
        const near = surfaceBoundaryNear(m, cx);
        // Cut also where the face's loops cross the plane on this chain (`MarchLoopCuts.ts`).
        const sampled = splitStretch(0, 1, null, inside, settledAlong((s) => { const p = uvOn(s); return near(surf.point(W(p[0]), p[1])); })), at = (s: number) => { const p = uvOn(s); return surf.point(W(p[0]), p[1]); };
        const cuts = chainCuts(at, pts, cum, crossings, sampled.slice(1).map((p) => p.s0), cx.tol);
        pieces = absorbAlong(cuts.length >= sampled.length ? splitStretch(0, 1, cuts, inside) : sampled, (s) => {
            if (inside(s)) return true;
            const p = uvOn(s);
            return near(surf.point(W(p[0]), p[1]));
        });
    }
    const ins = pieces.filter((p) => p.inside).map((p) => ({ a: p.s0, b: p.s1 }));
    let wrapAt: { a: number; b: number } | null = null;
    if (chain.closed && ins.length > 1 && ins[0].a === 0 && ins[ins.length - 1].b === 1) {
        // Across the loop's start, the last piece runs on into the first.
        const first = ins.shift()!;
        wrapAt = { a: ins[ins.length - 1].a, b: 1 + first.b };
        ins.pop();
    }
    const spans = wrapAt ? [...ins, wrapAt] : ins;
    return spans.map(({ a, b }) => {
        const sOf = (s: number) => { const x = a + s * (b - a); return x > 1 ? x - 1 : x; };
        const uv = (s: number) => wrapUV(uvOn(sOf(s)));
        const sub: Array<[number, number]> = [];
        for (let i = 0; i <= 16; i++) sub.push(uv(i / 16));
        const whole = chain.closed && a === 0 && b === 1;
        return {
            kind: 'traced' as const, method: 'march' as const, certified, nodes: sub,
            point: (s: number) => { const p = uvOn(sOf(s)); return surf.point(W(p[0]), p[1]); },
            uv, tangent: touchesAlong(surf, cx.n, uv), closed: whole,
        };
    });
}

// ─── The entry point ─────────────────────────────────────────────────

/**
 * Where `plane` meets `face` (ADR-108 K3.1). See the module doc for the
 * records, the methods, the clip, the tolerance and the two refusals.
 * @internal
 */
export function intersectPlaneFace(
    plane: PlaneInput,
    face: Face,
    opts: IntersectPlaneFaceOptions = {},
): PlaneFaceIntersection {
    const len = plane.normal.length();
    const finite = [plane.point.x, plane.point.y, plane.point.z].every(Number.isFinite);
    if (!(len > 0) || !Number.isFinite(len) || !finite) return { kind: 'refused', reason: 'degenerate-plane', message: sentences(say('degenerate-plane')) };
    const model = cachedFaceModel(face, { faces: opts.faces }, faceModel);
    if (typeof model === 'string') return { kind: 'refused', reason: 'surface-unresolved', message: model };
    return intersectPlaneFaceModel(plane, model, face.surface.kind, opts.tol);
}

/**
 * {@link intersectPlaneFace} on a face already read by `faceModel` (the
 * face × face solve, ADR-108 K3.2, reads each face once and counts its
 * evaluations). `surfaceKind` is the face's `surface.kind`.
 * @internal
 */
export function intersectPlaneFaceModel(
    plane: PlaneInput,
    model: FaceModel,
    surfaceKind: Face['surface']['kind'],
    tolIn?: number, within?: Box3,
): PlaneFaceIntersection {
    const len = plane.normal.length();
    const finite = [plane.point.x, plane.point.y, plane.point.z].every(Number.isFinite);
    if (!(len > 0) || !Number.isFinite(len) || !finite) return { kind: 'refused', reason: 'degenerate-plane', message: sentences(say('degenerate-plane')) };
    const n = plane.normal.clone().divideScalar(len);
    const scale = Math.max(model.surf ? model.surf.scale : boxDiag(model.bounds), TINY);
    const cx: Ctx = { n, d: n.dot(plane.point), tol: tolIn ?? INCIDENCE_REL * scale, scale, within };
    const res = solvePlaneFace(model, surfaceKind, cx);
    return res.kind === 'intersection' ? { ...res, curves: res.curves.filter((c) => !pointLike(c.point, cx.tol)) } : res;
}

function solvePlaneFace(model: FaceModel, surfaceKind: Face['surface']['kind'], cx: Ctx): PlaneFaceIntersection {
    if (model.plane) return solvePlanar(model, cx);
    if (model.rails) return solveRailPair(model, cx);
    if (surfaceKind === 'tangent-developable' && model.surf) {
        // `c(t) + s·c′(t)` is ruled, linear in `s`: its rails are the
        // generators' two ends, and the section is solved per ruling.
        const surf = model.surf;
        return solveRailPair({
            ...model, quadric: null, railValue: null,
            rails: { a: (u) => surf.point(u, surf.v0), b: (u) => surf.point(u, surf.v1) },
        }, cx);
    }
    return (model.grid && model.surf ? sphereTorusSection(model, cx, surfaceBoundaryNear(model, cx)) : null) ?? solveMarch(model, cx);
}
