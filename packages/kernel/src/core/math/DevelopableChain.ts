/**
 * ADR-031 §6 — the chain decomposition of a rail pair (ruling,
 * 2026-10-17: "Chain of faces").
 *
 * The classical decomposition that Shelden states (Ch VI.B, p. 178,
 * after Kreyszig; Figs. VI-17 and VI-18): a developable surface can be
 * cut into plane, cylinder, cone and tangent-developable pieces. This
 * module looks for a finite chain of such pieces, glued along shared
 * rulings. The Developable
 * Brush draws two cubic rails `A(u)`, `B(w)`; this module finds the chain
 * of developable pieces that spans them, when there is one, each piece
 * EXACT on a face kind the kernel already has. There is no chain face
 * kind: the Brush builds the pieces as adjacent faces sharing the ruling
 * edges (`half-edge/DevelopableChainBuild.ts`).
 *
 * ## The torsal set
 *
 * A segment from `A(u)` to `B(w)` is a torsal ruling — the tangent plane
 * of a developable through both rails is constant along it — exactly when
 * the ruling and the two rail tangents are coplanar:
 *
 *     F(u, w) = r̂ · (Â'(u) × B̂'(w)) = 0,     r = B(w) − A(u)
 *
 * (`DevelopabilityResidual.rulingResidual` is `|F(u, u)|`, the Brush's
 * same-parameter correspondence.) The zero set `T` of `F` in `[0, 1]²` is
 * where a developable spanning the rails can put its rulings. A spanning
 * developable is a path from `(0, 0)` (the start ruling) to `(1, 1)` (the
 * end ruling), monotone in both parameters (rulings do not cross), made
 * of three kinds of step:
 *
 * - a **strip** along a straight segment of `T` with positive slope:
 *   `w = w₀ + (u − u₀)·Δw/Δu`. Splitting both rails there by de Casteljau
 *   and reading the two pieces at one local parameter `τ` gives the same
 *   rulings, and `F ≡ 0` on the segment makes the piece developable — a
 *   rail-pair face. That is what makes a strip EXACT: the correspondence
 *   is affine, so the pieces' own parameterization carries it.
 * - a **fan** with its apex on rail B, `w` held, `u` running: the cone of
 *   lines from `B(w)` to a stretch of rail A. A cone is developable
 *   whatever its base. Likewise a fan with its apex on rail A.
 *
 * Adjacent pieces share a ruling, and every shared ruling lies on `T`, so
 * the tangent plane is continuous across it: the chain is a G1
 * developable, not a fold. (Two fans alone span ANY pair, with a
 * crease along their shared diagonal; that is folded paper, not the
 * developable through the rails: {@link creasedRailPair} makes it only
 * when asked.)
 *
 * ## Which paths are found
 *
 * `F` is not a polynomial (it is normalized) but its numerator is, so a
 * straight segment of `T` is a line component of `T`'s curve and runs
 * from one side of the square to another. The search therefore reads `T`
 * on the square's four sides (roots by sampling and bisection), tries
 * every pair of side roots as a candidate line (kept when `F ≡ 0` along
 * it), and joins the lines and side roots by fans into the shortest
 * monotone path from `(0, 0)` to `(1, 1)`. Nodes are the side roots, the
 * corners, the lines' crossings, and the points of each line level with a
 * node (so a fan can leave one line for another, or for a corner).
 *
 * ## Each piece's kind
 *
 * A strip is `planar` when its eight controls lie in a plane; else a
 * `developable-bezier` patch when the Lang–Röschel ladder holds (a
 * cylinder, a cone, or a general patch); else a `tangent-developable` face
 * when the two pieces are the `s = const` curves of one cubic directrix
 * (`fitTangentDevelopable`); else a `ruled` face, which is exact too:
 * its surface IS `(1 − v)·A(τ) + v·B(τ)` and `F ≡ 0` makes it
 * developable. A fan is `planar` when its apex lies in the plane of its
 * base, else a cone (`trimmed-rail` with a point rail, the face the exact
 * Revolve's tips already are, `RevolvePoleFaces.poleFaceSurface`).
 *
 * ## What is refused
 *
 * A pair whose torsal set has no straight segment crossing the square,
 * and no corner-to-corner staircase of fans, has no exact chain: its
 * developable (if any) pairs the rails along a CURVED correspondence,
 * which no kernel kind carries exactly. {@link decomposeRailPair} returns
 * `{ ok: false }` with the reason; the Brush says so and makes the one
 * ruled face it always made (`docs/limitations/live/a-rail-pair-with-no-developable-chain-makes-one-ruled-face.md`).
 *
 * Pure math: no mesh, no topology.
 * @internal
 */
import { Matrix3, Vector3 } from './linear';
import type { BezierCurve } from '../half-edge/EdgeCurve';
import { LANG_ROSCHEL_MIN_RULING, LANG_ROSCHEL_TOLERANCE, pointOnBezier, splitBezierAtParameter } from './BezierMath';
import { isDevelopableRailPair } from './DevelopabilityResidual';
import { TOLERANCES } from './KernelTolerances';
import { ANGULAR_RESOLUTION } from './tolerances/basis';
import { acos } from './fdlibm';

// ─── Types ──────────────────────────────────────────────────────────

/**
 * Shelden's four piece classes.
 * @internal
 */
export type ChainPieceClass = 'plane' | 'cylinder' | 'cone' | 'tangent-developable';

/**
 * The face kind a strip is built as. Every one is exact on the strip.
 * @internal
 */
export type ChainStripKind = 'planar' | 'developable-bezier' | 'tangent-developable' | 'ruled';

/**
 * A strip: rail A over `[u0, u1]` against rail B over `[w0, w1]`, read at
 * one local parameter. `railA` / `railB` are the two de Casteljau pieces
 * (their own `t ∈ [0, 1]`).
 * @internal
 */
export interface ChainStrip {
    type: 'strip';
    u0: number;
    u1: number;
    w0: number;
    w1: number;
    railA: BezierCurve;
    railB: BezierCurve;
    pieceClass: ChainPieceClass;
    kind: ChainStripKind;
    /** For `kind: 'tangent-developable'`: the directrix and `[s_min, s_max]` (rail A is `s_max`). */
    tangent?: { directrix: BezierCurve; sRange: [number, number] };
}

/**
 * A fan: the cone of lines from a point of one rail (the apex, at
 * parameter `apex`) to the stretch `[from, to]` of the other (the base).
 * @internal
 */
export interface ChainFan {
    type: 'fan';
    /** Which rail the apex is on. */
    apexOn: 'A' | 'B';
    apex: number;
    from: number;
    to: number;
    /** The base stretch, a de Casteljau piece of the other rail. */
    base: BezierCurve;
    apexPoint: Vector3;
    pieceClass: 'plane' | 'cone';
}

/** @internal */
export type ChainPiece = ChainStrip | ChainFan;

/**
 * A rail pair's chain, in order from the start ruling `A(0)–B(0)` to the
 * end ruling `A(1)–B(1)`. `whole` when the pair is one strip over both
 * whole rails.
 * @internal
 */
export interface ChainDecomposition {
    ok: true;
    pieces: ChainPiece[];
    whole: boolean;
    /** Largest `|F|` sampled along the chain's rulings. */
    worstResidual: number;
}

/**
 * Why a pair has no chain.
 *
 * - `degenerate`: a rail has no length, or a corner ruling has none.
 * - `no-chain`: no exact chain spans the rails (see the module notes).
 * @internal
 */
export interface ChainRefusal {
    ok: false;
    reason: 'degenerate' | 'no-chain';
    /** Largest `|F(u, u)|` — the Brush's own correspondence. */
    worstResidual: number;
}

// ─── Tolerances ─────────────────────────────────────────────────────

/** `|F|` at or below this is torsal — the Brush's own verdict threshold. */
const TORSAL_TOL = LANG_ROSCHEL_TOLERANCE;
/** Two parameters this close are one (also the bisection's stopping width). */
const PARAM_TOL = TOLERANCES.railSurfaceParam;
/** Samples along each side of the square when reading its roots. */
const SIDE_SAMPLES = 96;
/** Samples along a candidate line, and along a strip's own rulings. */
const LINE_SAMPLES = 33;
/** Bisection steps on a side root (the interval halves past `PARAM_TOL`). */
const BISECT_STEPS = 60;

// ─── The torsal residual ────────────────────────────────────────────

/** Control-polygon extent of a cubic (a length scale). */
function curveScale(c: BezierCurve): number {
    let s = 0;
    for (const p of c.controls) s = Math.max(s, p.distanceTo(c.controls[0]));
    return s;
}

/** The derivative of a cubic at `t` (not normalized). */
function derivative(c: BezierCurve, t: number): Vector3 {
    const [P0, P1, P2, P3] = c.controls;
    const s = 1 - t;
    return new Vector3()
        .addScaledVector(new Vector3().subVectors(P1, P0), 3 * s * s)
        .addScaledVector(new Vector3().subVectors(P2, P1), 6 * s * t)
        .addScaledVector(new Vector3().subVectors(P3, P2), 3 * t * t);
}

/**
 * The unit tangent of a cubic at `t`. Where the derivative vanishes (a
 * handle placed on its anchor) the limiting direction is read a step
 * inside, so a cusp at an end does not make a whole side of the square
 * read as torsal.
 */
function unitTangent(c: BezierCurve, t: number, scale: number): Vector3 {
    const d = derivative(c, t);
    if (d.length() > TOLERANCES.minRulingMagnitude * Math.max(scale, 1)) return d.normalize();
    const step = TOLERANCES.railDerivativeStep;
    const inner = derivative(c, t < 0.5 ? t + step : t - step);
    const len = inner.length();
    return len > 0 ? inner.divideScalar(len) : inner;
}

/**
 * The rail pair as the search reads it: both rails and their scales.
 */
interface Pair {
    A: BezierCurve;
    B: BezierCurve;
    sa: number;
    sb: number;
}

/**
 * `F(u, w) = r̂ · (Â'(u) × B̂'(w))`, signed. 0 on a ruling of no length.
 * @internal
 */
export function torsalResidual(railA: BezierCurve, railB: BezierCurve, u: number, w: number): number {
    return residualOf({ A: railA, B: railB, sa: curveScale(railA), sb: curveScale(railB) }, u, w);
}

function residualOf(p: Pair, u: number, w: number): number {
    const r = new Vector3().subVectors(pointOnBezier(p.B, w), pointOnBezier(p.A, u));
    const len = r.length();
    if (len < LANG_ROSCHEL_MIN_RULING) return 0;
    const ta = unitTangent(p.A, u, p.sa);
    const tb = unitTangent(p.B, w, p.sb);
    return r.divideScalar(len).dot(ta.cross(tb));
}

// ─── Reading T on the square's sides ────────────────────────────────

interface UW { u: number; w: number }

/** The four sides of the square, each as `s ↦ (u, w)`, `s ∈ [0, 1]`. */
const SIDES: ReadonlyArray<(s: number) => UW> = [
    (s) => ({ u: s, w: 0 }),
    (s) => ({ u: s, w: 1 }),
    (s) => ({ u: 0, w: s }),
    (s) => ({ u: 1, w: s }),
];

/** The roots of `F` along one side: sign changes bisected, and touching minima. */
function sideRoots(p: Pair, side: (s: number) => UW): UW[] {
    const f = (s: number) => { const q = side(s); return residualOf(p, q.u, q.w); };
    const vals: number[] = [];
    for (let i = 0; i <= SIDE_SAMPLES; i++) vals.push(f(i / SIDE_SAMPLES));
    const out: number[] = [];
    for (let i = 0; i <= SIDE_SAMPLES; i++) {
        const s = i / SIDE_SAMPLES;
        if (Math.abs(vals[i]) <= TORSAL_TOL) { out.push(s); continue; }
        if (i < SIDE_SAMPLES && Math.sign(vals[i]) !== Math.sign(vals[i + 1]) && Math.abs(vals[i + 1]) > TORSAL_TOL) {
            let lo = s, hi = (i + 1) / SIDE_SAMPLES, flo = vals[i];
            for (let k = 0; k < BISECT_STEPS && hi - lo > PARAM_TOL * PARAM_TOL; k++) {
                const mid = 0.5 * (lo + hi);
                const fm = f(mid);
                if (fm === 0) { lo = hi = mid; break; }
                if (Math.sign(fm) === Math.sign(flo)) { lo = mid; flo = fm; } else hi = mid;
            }
            out.push(0.5 * (lo + hi));
            continue;
        }
        // A touching root between samples: a local minimum of |F|, refined
        // by golden section and kept when it reaches the tolerance.
        if (i > 0 && i < SIDE_SAMPLES && Math.abs(vals[i]) < Math.abs(vals[i - 1]) && Math.abs(vals[i]) < Math.abs(vals[i + 1])) {
            const m = goldenMin((x) => Math.abs(f(x)), (i - 1) / SIDE_SAMPLES, (i + 1) / SIDE_SAMPLES);
            if (Math.abs(f(m)) <= TORSAL_TOL) out.push(m);
        }
    }
    // Merge roots closer than the sampling step's tolerance band.
    out.sort((a, b) => a - b);
    const merged: number[] = [];
    for (const s of out) if (merged.length === 0 || s - merged[merged.length - 1] > PARAM_TOL) merged.push(s);
    return merged.map(side);
}

/** Golden-section minimum of a unimodal `g` on `[a, b]`. */
function goldenMin(g: (x: number) => number, a: number, b: number): number {
    const phi = (Math.sqrt(5) - 1) / 2;
    let x1 = b - phi * (b - a), x2 = a + phi * (b - a);
    let g1 = g(x1), g2 = g(x2);
    for (let k = 0; k < BISECT_STEPS && b - a > PARAM_TOL * PARAM_TOL; k++) {
        if (g1 < g2) { b = x2; x2 = x1; g2 = g1; x1 = b - phi * (b - a); g1 = g(x1); }
        else { a = x1; x1 = x2; g1 = g2; x2 = a + phi * (b - a); g2 = g(x2); }
    }
    return 0.5 * (a + b);
}

/** Largest `|F|` along the segment `p → q`. */
function worstAlong(pair: Pair, p: UW, q: UW): number {
    let worst = 0;
    for (let i = 0; i <= LINE_SAMPLES; i++) {
        const t = i / LINE_SAMPLES;
        worst = Math.max(worst, Math.abs(residualOf(pair, p.u + t * (q.u - p.u), p.w + t * (q.w - p.w))));
    }
    return worst;
}

// ─── The path search ────────────────────────────────────────────────

interface Line { p: UW; q: UW }

interface Node extends UW { lines: Set<number> }

const same = (a: number, b: number) => Math.abs(a - b) <= PARAM_TOL;

/** Where line `l` is at `u` (or `w`), when inside its span. */
function lineAtU(l: Line, u: number): UW | null {
    if (u < l.p.u - PARAM_TOL || u > l.q.u + PARAM_TOL) return null;
    const t = (u - l.p.u) / (l.q.u - l.p.u);
    return { u, w: l.p.w + t * (l.q.w - l.p.w) };
}
function lineAtW(l: Line, w: number): UW | null {
    if (w < l.p.w - PARAM_TOL || w > l.q.w + PARAM_TOL) return null;
    const t = (w - l.p.w) / (l.q.w - l.p.w);
    return { u: l.p.u + t * (l.q.u - l.p.u), w };
}
/** Is `n` on line `l`? */
function onLine(l: Line, n: UW): boolean {
    const at = lineAtU(l, n.u);
    return !!at && same(at.w, n.w);
}

type Step = { kind: 'strip'; from: Node; to: Node } | { kind: 'fanB' | 'fanA'; from: Node; to: Node };

/**
 * The fewest-piece monotone path from `(0, 0)` to `(1, 1)` through the
 * torsal set, or `null`.
 */
function findPath(pair: Pair, roots: UW[]): Step[] | null {
    const lines: Line[] = [];
    for (let i = 0; i < roots.length; i++) {
        for (let j = 0; j < roots.length; j++) {
            const p = roots[i], q = roots[j];
            if (!(q.u > p.u + PARAM_TOL && q.w > p.w + PARAM_TOL)) continue;
            if (lines.some((l) => onLine(l, p) && onLine(l, q))) continue;
            if (worstAlong(pair, p, q) <= TORSAL_TOL) lines.push({ p, q });
        }
    }
    // Nodes: the corners, the side roots, the lines' ends and crossings,
    // and each line's points level with any of those.
    const nodes: Node[] = [];
    const addNode = (x: UW): void => {
        if (x.u < -PARAM_TOL || x.u > 1 + PARAM_TOL || x.w < -PARAM_TOL || x.w > 1 + PARAM_TOL) return;
        const c = { u: Math.min(1, Math.max(0, x.u)), w: Math.min(1, Math.max(0, x.w)) };
        if (nodes.some((n) => same(n.u, c.u) && same(n.w, c.w))) return;
        nodes.push({ ...c, lines: new Set() });
    };
    addNode({ u: 0, w: 0 });
    addNode({ u: 1, w: 1 });
    for (const r of roots) addNode(r);
    for (let i = 0; i < lines.length; i++) {
        for (let j = i + 1; j < lines.length; j++) {
            const a = lines[i], b = lines[j];
            const da = { u: a.q.u - a.p.u, w: a.q.w - a.p.w };
            const db = { u: b.q.u - b.p.u, w: b.q.w - b.p.w };
            const den = da.u * db.w - da.w * db.u;
            if (Math.abs(den) <= PARAM_TOL) continue;
            const t = ((b.p.u - a.p.u) * db.w - (b.p.w - a.p.w) * db.u) / den;
            if (t > 0 && t < 1) addNode({ u: a.p.u + t * da.u, w: a.p.w + t * da.w });
        }
    }
    const seeds = nodes.slice();
    for (const l of lines) {
        for (const n of seeds) {
            const atU = lineAtU(l, n.u);
            if (atU) addNode(atU);
            const atW = lineAtW(l, n.w);
            if (atW) addNode(atW);
        }
    }
    for (const n of nodes) lines.forEach((l, k) => { if (onLine(l, n)) n.lines.add(k); });

    const start = nodes[0], end = nodes[1];
    const steps = (a: Node): Step[] => {
        const out: Step[] = [];
        for (const b of nodes) {
            if (b === a || b.u < a.u - PARAM_TOL || b.w < a.w - PARAM_TOL) continue;
            const shared = [...a.lines].some((k) => b.lines.has(k));
            if (shared && b.u > a.u + PARAM_TOL && b.w > a.w + PARAM_TOL) out.push({ kind: 'strip', from: a, to: b });
            else if (same(a.w, b.w) && b.u > a.u + PARAM_TOL) out.push({ kind: 'fanB', from: a, to: b });
            else if (same(a.u, b.u) && b.w > a.w + PARAM_TOL) out.push({ kind: 'fanA', from: a, to: b });
        }
        // Strips first, then the shortest step: a deterministic order.
        return out.sort((x, y) => (x.kind === 'strip' ? 0 : 1) - (y.kind === 'strip' ? 0 : 1)
            || (x.to.u + x.to.w) - (y.to.u + y.to.w));
    };
    // Breadth-first: the fewest pieces.
    const prev = new Map<Node, Step | null>([[start, null]]);
    let frontier: Node[] = [start];
    while (frontier.length > 0 && !prev.has(end)) {
        const next: Node[] = [];
        for (const a of frontier) {
            for (const s of steps(a)) {
                if (prev.has(s.to)) continue;
                prev.set(s.to, s);
                next.push(s.to);
            }
        }
        frontier = next;
    }
    if (!prev.has(end)) return null;
    const path: Step[] = [];
    for (let n: Node = end; prev.get(n);) {
        const s = prev.get(n)!;
        path.unshift(s);
        n = s.from;
    }
    return path;
}

// ─── Pieces ─────────────────────────────────────────────────────────

/** The piece of `c` over `[a, b]`, by de Casteljau, its ends at `pa` / `pb` exactly. */
function subCurve(c: BezierCurve, a: number, b: number, pa: Vector3, pb: Vector3): BezierCurve {
    let piece: BezierCurve = c;
    if (b < 1) piece = splitBezierAtParameter(piece, b)[0];
    if (a > 0) piece = splitBezierAtParameter(piece, a / b)[1];
    const [, c1, c2] = piece.controls;
    return { type: 'bezier-cubic', controls: [pa.clone(), c1.clone(), c2.clone(), pb.clone()] };
}

/** Is every point within the kernel's planarity band of one plane? */
function coplanar(points: readonly Vector3[]): boolean {
    let scale = 0;
    for (const p of points) scale = Math.max(scale, p.distanceTo(points[0]));
    if (!(scale > 0)) return true;
    // The normal: the largest cross product of two spans from the first point.
    let n = new Vector3();
    for (let i = 1; i < points.length; i++) {
        for (let j = i + 1; j < points.length; j++) {
            const c = new Vector3().subVectors(points[i], points[0]).cross(new Vector3().subVectors(points[j], points[0]));
            if (c.lengthSq() > n.lengthSq()) n = c;
        }
    }
    if (!(n.lengthSq() > 0)) return true;
    n.normalize();
    const band = TOLERANCES.facePlanarity * scale;
    return points.every((p) => Math.abs(n.dot(new Vector3().subVectors(p, points[0]))) <= band);
}

/** Do all of a strip's sampled rulings run one way (a cylinder)? */
function rulingsParallel(P: BezierCurve, Q: BezierCurve): boolean {
    const d0 = new Vector3().subVectors(Q.controls[0], P.controls[0]).normalize();
    for (let i = 1; i <= LINE_SAMPLES; i++) {
        const t = i / LINE_SAMPLES;
        const d = new Vector3().subVectors(pointOnBezier(Q, t), pointOnBezier(P, t)).normalize();
        if (d.cross(d0).length() > TORSAL_TOL) return false;
    }
    return true;
}

/** Do all of a strip's sampled rulings meet in one point (a cone)? */
function rulingsConcurrent(P: BezierCurve, Q: BezierCurve): boolean {
    // The least-squares point of the ruling lines, then its distance to each:
    // Σ (I − d dᵀ) X = Σ (I − d dᵀ) o.
    const M = [0, 0, 0, 0, 0, 0, 0, 0, 0];
    const rhs = new Vector3();
    const lines: Array<{ o: Vector3; d: Vector3 }> = [];
    for (let i = 0; i <= LINE_SAMPLES; i++) {
        const t = i / LINE_SAMPLES;
        const o = pointOnBezier(P, t);
        const d = new Vector3().subVectors(pointOnBezier(Q, t), o).normalize();
        lines.push({ o, d });
        const dd = [d.x, d.y, d.z];
        for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) M[r * 3 + c] += (r === c ? 1 : 0) - dd[r] * dd[c];
        rhs.add(o.clone().addScaledVector(d, -d.dot(o)));
    }
    const m3 = new Matrix3().set(M[0], M[1], M[2], M[3], M[4], M[5], M[6], M[7], M[8]);
    // Parallel rulings leave the system singular (the apex is at infinity).
    if (Math.abs(m3.determinant()) <= TOLERANCES.developability * (LINE_SAMPLES + 1) ** 3) return false;
    const X = rhs.clone().applyMatrix3(m3.invert());
    const scale = Math.max(curveScale(P), curveScale(Q), X.distanceTo(P.controls[0]));
    return lines.every(({ o, d }) => {
        const off = new Vector3().subVectors(X, o);
        return off.addScaledVector(d, -off.dot(d)).length() <= TORSAL_TOL * scale;
    });
}

/**
 * The cubic directrix `c` and `s_A`, `s_B` with `P = c + s_A·c′` and
 * `Q = c + s_B·c′` (control by control, `c′` degree-elevated to a cubic),
 * when the two strip pieces are two curves of one tangent developable;
 * else `null`. Linear least squares in `k = 1/(s_B − s_A)` and
 * `m = s_A·k`, kept when the fit is exact to the kernel's incidence
 * band.
 * @internal
 */
export function fitTangentDevelopable(P: BezierCurve, Q: BezierCurve): { directrix: BezierCurve; sA: number; sB: number } | null {
    const p = P.controls, q = Q.controls;
    const D = p.map((pi, i) => new Vector3().subVectors(q[i], pi));
    const dif = (v: readonly Vector3[], i: number) => new Vector3().subVectors(v[i + 1], v[i]);
    // E_i(c) = G-terms in m, H-terms from P (see the module notes on §6).
    const comb = (v: readonly Vector3[]): Vector3[] => [
        dif(v, 0).multiplyScalar(3),
        dif(v, 0).addScaledVector(dif(v, 1), 2),
        dif(v, 1).multiplyScalar(2).add(dif(v, 2)),
        dif(v, 2).multiplyScalar(3),
    ];
    const G = comb(D);
    const H = comb(p);
    // k·D_i + m·G_i = H_i, 12 scalar equations.
    let a11 = 0, a12 = 0, a22 = 0, b1 = 0, b2 = 0;
    for (let i = 0; i < 4; i++) {
        a11 += D[i].dot(D[i]); a12 += D[i].dot(G[i]); a22 += G[i].dot(G[i]);
        b1 += D[i].dot(H[i]); b2 += G[i].dot(H[i]);
    }
    const det = a11 * a22 - a12 * a12;
    if (!(Math.abs(det) > TOLERANCES.developability * a11 * Math.max(a22, 1))) return null;
    const k = (b1 * a22 - b2 * a12) / det;
    const m = (a11 * b2 - a12 * b1) / det;
    if (!(Math.abs(k) > 0) || !Number.isFinite(k) || !Number.isFinite(m)) return null;
    let scale = 0;
    for (const h of H) scale = Math.max(scale, h.length());
    for (let i = 0; i < 4; i++) {
        const res = D[i].clone().multiplyScalar(k).addScaledVector(G[i], m).sub(H[i]).length();
        if (res > TOLERANCES.railSurfaceIncidenceRel * scale) return null;
    }
    const controls = p.map((pi, i) => pi.clone().addScaledVector(D[i], -m)) as [Vector3, Vector3, Vector3, Vector3];
    const sA = m / k;
    return { directrix: { type: 'bezier-cubic', controls }, sA, sB: sA + 1 / k };
}

/** A strip's normal along each sampled ruling keeps one side (no edge of regression inside it). */
function stripRegular(P: BezierCurve, Q: BezierCurve): boolean {
    const sp = curveScale(P), sq = curveScale(Q);
    for (let i = 0; i <= LINE_SAMPLES; i++) {
        const t = i / LINE_SAMPLES;
        const r = new Vector3().subVectors(pointOnBezier(Q, t), pointOnBezier(P, t));
        if (r.length() < LANG_ROSCHEL_MIN_RULING) return false;
        const n0 = derivative(P, t).cross(r);
        const n1 = derivative(Q, t).cross(r);
        // Both ends' normals are parallel on a torsal ruling; a sign change
        // between them puts the edge of regression on the ruling.
        if (n0.dot(n1) < 0) return false;
        if (n0.length() <= TOLERANCES.minRulingMagnitude * sp && n1.length() <= TOLERANCES.minRulingMagnitude * sq) return false;
    }
    return true;
}

function classifyStrip(s: Omit<ChainStrip, 'pieceClass' | 'kind' | 'tangent'>): ChainStrip | null {
    const P = s.railA, Q = s.railB;
    if (!stripRegular(P, Q)) return null;
    if (coplanar([...P.controls, ...Q.controls])) return { ...s, pieceClass: 'plane', kind: 'planar' };
    const pieceClass: ChainPieceClass = rulingsParallel(P, Q) ? 'cylinder' : rulingsConcurrent(P, Q) ? 'cone' : 'tangent-developable';
    if (isDevelopableRailPair(P, Q)) return { ...s, pieceClass, kind: 'developable-bezier' };
    const td = fitTangentDevelopable(P, Q);
    // A tangent-developable face walks its `s_max` curve forward: rail A
    // must be the larger `s`. The other way round, the `ruled` kind
    // carries the same surface exactly.
    if (td && td.sA > td.sB) {
        return { ...s, pieceClass, kind: 'tangent-developable', tangent: { directrix: td.directrix, sRange: [td.sB, td.sA] } };
    }
    return { ...s, pieceClass, kind: 'ruled' };
}

// ─── Public API ─────────────────────────────────────────────────────

/**
 * The chain of developable pieces spanning two cubic rails, each exact on
 * an existing face kind, or why there is none. Rail A runs `u = 0 → 1`,
 * rail B `w = 0 → 1`; the start ruling is `A(0)–B(0)`.
 * @internal
 */
export function decomposeRailPair(railA: BezierCurve, railB: BezierCurve): ChainDecomposition | ChainRefusal {
    const pair: Pair = { A: railA, B: railB, sa: curveScale(railA), sb: curveScale(railB) };
    let diagonal = 0;
    for (let i = 0; i <= LINE_SAMPLES; i++) {
        const t = i / LINE_SAMPLES;
        diagonal = Math.max(diagonal, Math.abs(residualOf(pair, t, t)));
    }
    const minLen = LANG_ROSCHEL_MIN_RULING;
    const [a0, , , a3] = railA.controls;
    const [b0, , , b3] = railB.controls;
    if (pair.sa < minLen || pair.sb < minLen || a0.distanceTo(b0) < minLen || a3.distanceTo(b3) < minLen) {
        return { ok: false, reason: 'degenerate', worstResidual: diagonal };
    }

    const roots: UW[] = [];
    for (const side of SIDES) {
        for (const r of sideRoots(pair, side)) {
            if (!roots.some((x) => same(x.u, r.u) && same(x.w, r.w))) roots.push(r);
        }
    }
    // The whole pair first: one strip over both whole rails is the Brush's
    // own correspondence, unchanged.
    const whole = diagonal <= TORSAL_TOL;
    const path: Step[] | null = whole
        ? [{ kind: 'strip', from: { u: 0, w: 0, lines: new Set() }, to: { u: 1, w: 1, lines: new Set() } }]
        : findPath(pair, roots);
    if (!path) return { ok: false, reason: 'no-chain', worstResidual: diagonal };

    // Snap each step's ends to the rails' exact junction points.
    const pointA = new Map<number, Vector3>();
    const pointB = new Map<number, Vector3>();
    const at = (m: Map<number, Vector3>, c: BezierCurve, t: number): Vector3 => {
        for (const [k, v] of m) if (same(k, t)) return v;
        const p = t === 0 ? c.controls[0].clone() : t === 1 ? c.controls[3].clone() : pointOnBezier(c, t);
        m.set(t, p);
        return p;
    };
    const pieces: ChainPiece[] = [];
    let worst = 0;
    for (const step of path) {
        const { u: u0, w: w0 } = step.from;
        const { u: u1, w: w1 } = step.to;
        if (step.kind === 'strip') {
            const P = subCurve(railA, u0, u1, at(pointA, railA, u0), at(pointA, railA, u1));
            const Q = subCurve(railB, w0, w1, at(pointB, railB, w0), at(pointB, railB, w1));
            const piece = classifyStrip({ type: 'strip', u0, u1, w0, w1, railA: P, railB: Q });
            if (!piece) return { ok: false, reason: 'no-chain', worstResidual: diagonal };
            pieces.push(piece);
            worst = Math.max(worst, worstAlong(pair, step.from, step.to));
        } else {
            const onB = step.kind === 'fanB';
            const base = onB
                ? subCurve(railA, u0, u1, at(pointA, railA, u0), at(pointA, railA, u1))
                : subCurve(railB, w0, w1, at(pointB, railB, w0), at(pointB, railB, w1));
            const apexPoint = onB ? at(pointB, railB, w0) : at(pointA, railA, u0);
            const flat = coplanar([apexPoint, ...base.controls]);
            pieces.push({
                type: 'fan', apexOn: onB ? 'B' : 'A', apex: onB ? w0 : u0,
                from: onB ? u0 : w0, to: onB ? u1 : w1, base, apexPoint, pieceClass: flat ? 'plane' : 'cone',
            });
            // A fan is developable whatever its base; its two side rulings
            // are what join it to its neighbors.
            worst = Math.max(worst,
                step.from.u === 0 && step.from.w === 0 ? 0 : Math.abs(residualOf(pair, u0, w0)),
                step.to.u === 1 && step.to.w === 1 ? 0 : Math.abs(residualOf(pair, u1, w1)));
        }
    }
    return { ok: true, pieces, whole: whole && pieces.length === 1, worstResidual: worst };
}

/**
 * A creased pair: fans that span the rails exactly, folded along the
 * rulings they share. The rails are cut at `n` equal parameter steps and
 * the fans alternate along the staircase of the `(u, w)` square: from
 * `B(wₖ)` over `A[uₖ, uₖ₊₁]`, then from `A(uₖ₊₁)` over `B[wₖ, wₖ₊₁]`
 * (or the same with the rails' roles swapped). Both rails are kept
 * exactly (their de Casteljau pieces, end to end) and every piece is a
 * cone or flat, so the pair is paper, folded at the shared rulings. With
 * one step this is two fans and one fold along a diagonal; a rail that
 * turns back as seen from the far corner (an arch) needs more steps for
 * every fan to be regular (each ruling turning one way along its base,
 * so no cone folds over itself).
 *
 * Every shared ruling folds unless it is torsal (`F = 0` there), and a
 * pair with no torsal path has none, so a creased pair folds at each of
 * its `2n − 1` shared rulings; the fold there is the angle between the
 * planes of the ruling with each rail's tangent, which `F` measures. More
 * steps bring the fold rulings nearer the pair's least-folding ones, down
 * to a floor set by the twist. `n` starts at the fewest steps with a
 * regular staircase and doubles, up to {@link CREASE_MAX_STEPS}, while
 * each doubling takes at least a quarter off the largest fold; of the two
 * staircases the one with the smaller largest fold is taken. `fold` is
 * that largest fold in radians, `folds` how many shared rulings fold by
 * more than {@link ANGULAR_RESOLUTION}. `null` when no staircase is regular.
 * @internal
 */
export function creasedRailPair(railA: BezierCurve, railB: BezierCurve): { chain: ChainDecomposition; fold: number; folds: number } | null {
    let best: { chain: ChainDecomposition; fold: number; folds: number } | null = null;
    for (let n = 1; n <= CREASE_MAX_STEPS; n *= 2) {
        const tries = [staircase(railA, railB, n, 'B'), staircase(railA, railB, n, 'A')].filter((c) => c !== null);
        if (tries.length === 0) {
            if (best) break;
            continue;
        }
        const here = tries.reduce((b, c) => (c.fold < b.fold ? c : b));
        // Halving the steps moves each fold's ruling nearer the pair's own
        // least-folding rulings; once a halving no longer takes a quarter
        // off the largest fold, the folds are the twist's, and more steps
        // would only add folds.
        if (best && here.fold > best.fold * CREASE_PROGRESS) break;
        best = here;
    }
    return best;
}

/** A halving of the steps is kept when the largest fold falls to this share of the last, or below. */
const CREASE_PROGRESS = 0.75;

/** The most steps a creased pair may take (each step two fans). */
const CREASE_MAX_STEPS = 64;

/**
 * The staircase of `n` steps whose first fan has its apex on rail `first`
 * (`'B'`: from `B(0)` over `A[0, 1/n]`), or `null` when a fan is not
 * regular or a ruling has no length.
 */
function staircase(railA: BezierCurve, railB: BezierCurve, n: number, first: 'A' | 'B'): { chain: ChainDecomposition; fold: number; folds: number } | null {
    const u = Array.from({ length: n + 1 }, (_, k) => k / n);
    const cut = (c: BezierCurve, ts: readonly number[]): BezierCurve[] => {
        const pts = ts.map((t, k) => (k === 0 ? c.controls[0].clone() : k === ts.length - 1 ? c.controls[3].clone() : pointOnBezier(c, t)));
        const out: BezierCurve[] = [];
        for (let k = 0; k + 1 < ts.length; k++) {
            out.push(subCurve(c, ts[k], ts[k + 1], pts[k], pts[k + 1]));
        }
        return out;
    };
    const piecesOf = { A: cut(railA, u), B: cut(railB, u) };
    const second: 'A' | 'B' = first === 'B' ? 'A' : 'B';
    const pieces: ChainFan[] = [];
    for (let k = 0; k < n; k++) {
        // Apex on `first` at its k-th node over the other rail's k-th
        // piece, then apex on `second` at its (k+1)-th node over the
        // `first` rail's k-th piece.
        for (const [apexOn, apexIdx, baseRail] of [[first, k, second], [second, k + 1, first]] as const) {
            const apexPieces = piecesOf[apexOn];
            const apexPoint = apexIdx < n ? apexPieces[apexIdx].controls[0] : apexPieces[n - 1].controls[3];
            const base = piecesOf[baseRail][k];
            if (!fanRegular(apexPoint, base)) return null;
            pieces.push({
                type: 'fan', apexOn, apex: apexIdx / n, from: k / n, to: (k + 1) / n, base,
                apexPoint: apexPoint.clone(),
                pieceClass: coplanar([apexPoint, ...base.controls]) ? 'plane' : 'cone',
            });
        }
    }
    let fold = 0;
    let folds = 0;
    for (let i = 0; i + 1 < pieces.length; i++) {
        const p = pieces[i], q = pieces[i + 1];
        const d = p.base.controls[3].clone().sub(p.apexPoint);
        const f = foldAngle(d, derivative(p.base, 1), derivative(q.base, 0));
        fold = Math.max(fold, f);
        if (f > ANGULAR_RESOLUTION) folds++;
    }
    return { chain: { ok: true, pieces, whole: false, worstResidual: 0 }, fold, folds };
}

/**
 * The cone from `apex` over `base` does not fold over itself: the normal
 * `(base(t) − apex) × base′(t)` keeps one side along the base and never
 * vanishes (a ruling tangent to the base, or the apex on it).
 */
function fanRegular(apex: Vector3, base: BezierCurve): boolean {
    let first: Vector3 | null = null;
    const scale = curveScale(base);
    for (let i = 0; i <= LINE_SAMPLES; i++) {
        const t = i / LINE_SAMPLES;
        const r = new Vector3().subVectors(pointOnBezier(base, t), apex);
        if (r.length() < LANG_ROSCHEL_MIN_RULING) return false;
        const n = r.clone().cross(derivative(base, t));
        if (n.length() <= TOLERANCES.minRulingMagnitude * scale * r.length()) return false;
        if (!first) first = n;
        else if (n.dot(first) <= 0) return false;
    }
    return true;
}

/**
 * The fold between the two fans along the diagonal ruling `d`, in radians
 * (0 when they lie flat, π when one folds back onto the other): the
 * first fan lies on the side of `d` its base came from (`−ta`, its base
 * tangent at its end), the second on the side its base goes to (`tb`, at
 * its start).
 */
function foldAngle(d: Vector3, ta: Vector3, tb: Vector3): number {
    const u = d.clone().normalize();
    const side = (t: Vector3) => t.clone().addScaledVector(u, -t.dot(u)).normalize();
    const p1 = side(ta.clone().negate());
    const p2 = side(tb);
    return Math.PI - acos(Math.max(-1, Math.min(1, p1.dot(p2))));
}
