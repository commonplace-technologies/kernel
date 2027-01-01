/**
 * The walk of the face × face march (`FaceFaceIntersection.ts`, ADR-108
 * K3.2; that module's head gives the method): from a point near both
 * surfaces onto both (Levenberg–Marquardt), and from there along the curve
 * they share, both ways (predictor along the cross product of the normals,
 * Newton-Raphson corrector), to the bounds of their domains.
 * @internal
 */
import type { Vector3 } from './linear';
import { TOLERANCES } from './KernelTolerances';
import { CURVE_SURFACE_TANGENT_SIN, type SurfaceEval } from './CurveSurfaceSolve';
import { evInto, lmDirectionInto, lmNormals, lmScratchGive, lmScratchTake, newtonStep, type LmEv, type LmScratch } from './FaceFaceRoots';
import { surfacePartialsInto, surfacePointInto } from './SurfaceEvalInto';
import { SHORT_BRANCH_NODES, readsAlong } from './MarchSeeds';
import { FLOAT64_EPSILON } from './tolerances/basis';
import * as libm from './fdlibm';

/**
 * The most a coordinate may stand outside its domain and be read as on its bound.
 * @internal
 */
export const PARAM_EPS = TOLERANCES.railSurfaceParam;
/**
 * The sine of the angle between two surfaces' normals under which they are tangent.
 * @internal
 */
export const TANGENT_SIN = CURVE_SURFACE_TANGENT_SIN;
const DAMPING = TOLERANCES.curveSurfaceDamping;
/**
 * The largest trace step, as a fraction of the scale.
 * @internal
 */
export const STEP_FRACTION = 1 / 24;
/** A trace step may turn the tangent by at most this (radians). */
const MAX_TURN = 0.2, MAX_TURN_COS = libm.cos(MAX_TURN);
/** Steps per traced half-branch. */
const STEP_BUDGET = 20000;
const EPS4 = 4 * FLOAT64_EPSILON;

/**
 * A point's parameters: `u, v` on the first surface, `s, t` on the second.
 * @internal
 */
export interface X4 { u: number; v: number; s: number; t: number }
/**
 * A point of both surfaces with its parameters.
 * @internal
 */
export interface Node4 extends X4 { P: Vector3 }

type Ev = LmEv;

/**
 * The two surfaces a march runs on, each one's `u` brought into its domain by `wrapU`.
 * @internal
 */
export interface MarchPair {
    A: { wrapU(u: number): number };
    B: { wrapU(u: number): number };
    SA: SurfaceEval;
    SB: SurfaceEval;
    tol: number;
    scale: number;
    /** Whether a point of each surface lies on its face's own outline: an imported face can end short of its surface's bounds. */
    onOutline?: readonly [(P: Vector3) => boolean, (P: Vector3) => boolean];
    /** The same within {@link tangentReach}. */
    nearOutline?: readonly [(P: Vector3) => boolean, (P: Vector3) => boolean];
}

/**
 * Coordinate `i` of `x`, in the order `u, v, s, t`.
 * @internal
 */
export const coord = (x: X4, i: number): number => (i === 0 ? x.u : i === 1 ? x.v : i === 2 ? x.s : x.t);
/**
 * `x` with coordinate `i` set to `val`.
 * @internal
 */
export function withCoord(x: X4, i: number, val: number): X4 {
    const y = { u: x.u, v: x.v, s: x.s, t: x.t };
    if (i === 0) y.u = val; else if (i === 1) y.v = val; else if (i === 2) y.s = val; else y.t = val;
    return y;
}

/**
 * Both surfaces read at `x`, into `out` when given (the same values, no new vectors).
 * @internal
 */
export function evAt(cx: MarchPair, x: X4, out: Ev = evInto()): Ev {
    const ua = cx.A.wrapU(x.u), sb = cx.B.wrapU(x.s);
    surfacePartialsInto(cx.SA, ua, x.v, out.su, out.sv); surfacePartialsInto(cx.SB, sb, x.t, out.ss, out.st);
    surfacePointInto(cx.SA, ua, x.v, out.PA); surfacePointInto(cx.SB, sb, x.t, out.PB);
    return out;
}

/**
 * Bounds of coordinate `i`, or `null` when it wraps.
 * @internal
 */
export function bounds(cx: MarchPair, i: number): [number, number] | null {
    const S = i < 2 ? cx.SA : cx.SB;
    if (i % 2 === 0) return S.closedU ? null : [S.u0, S.u1];
    return [S.v0, S.v1];
}

function width(cx: MarchPair, i: number): number {
    const S = i < 2 ? cx.SA : cx.SB;
    return i % 2 === 0 ? S.u1 - S.u0 : S.v1 - S.v0;
}

/**
 * Is `x` in both domains, to `slack` of their widths?
 * @internal
 */
export function inDomains(cx: MarchPair, x: X4, slack: number): boolean {
    // `bounds` read in place: no pair per coordinate per Newton step.
    for (let i = 0; i < 4; i++) {
        const S = i < 2 ? cx.SA : cx.SB;
        const even = i % 2 === 0;
        if (even && S.closedU) continue;
        const lo = even ? S.u0 : S.v0, hi = even ? S.u1 : S.v1;
        const w = slack * width(cx, i), c = coord(x, i);
        if (c < lo - w || c > hi + w) return false;
    }
    return true;
}

function clampDomains(cx: MarchPair, x: X4): X4 {
    let y = x;
    for (let i = 0; i < 4; i++) {
        const b = bounds(cx, i);
        if (b) y = withCoord(y, i, Math.min(b[1], Math.max(b[0], coord(y, i))));
    }
    return y;
}

/**
 * The sine of the angle between the two surfaces' normals.
 * @internal
 */
export function sinAt(e: Ev): number {
    const na = e.su.clone().cross(e.sv), nb = e.ss.clone().cross(e.st);
    const l = na.length() * nb.length();
    return l > 0 ? na.cross(nb).length() / l : 0;
}

/** Newton on both surfaces: `F = 0` plus `T·(S_A − P0) = 0`, or with coordinate `fix` held. */
function newton(
    cx: MarchPair, x0: X4, constraint: { T: Vector3; P0: Vector3 } | { fix: number },
): { x: X4; P: Vector3; res: number } | null {
    let x = x0;
    for (let it = 0; it < 40; it++) {
        const e = evAt(cx, x);
        const { step, idx } = newtonStep(e, constraint);
        if (!step) return null;
        let done = true;
        for (let k = 0; k < idx.length; k++) {
            const i = idx[k];
            x = withCoord(x, i, coord(x, i) - step[k]);
            if (Math.abs(step[k]) > EPS4 * (width(cx, i) + Math.abs(coord(x, i)))) done = false;
        }
        if (!(Number.isFinite(x.u) && Number.isFinite(x.v) && Number.isFinite(x.s) && Number.isFinite(x.t))) return null;
        if (!inDomains(cx, x, 1)) return null; // Run off its domains: a rational rail read far out divides by zero (t ≈ −1e25, ABC push fuse).
        if (done) break;
    }
    // Only the points: the partials of a wall read through its rails are the most of a read (finite differences of the rails' solves).
    const PA = cx.SA.point(cx.A.wrapU(x.u), x.v), PB = cx.SB.point(cx.B.wrapU(x.s), x.t);
    return { x, P: PA, res: PA.distanceTo(PB) };
}

/** Levenberg–Marquardt on `min |F|²`, minimum-norm steps, clamped to the domains. Stalled on the clamp (the curve
 *  crosses the face only near its domain's edge; ABC 00074564: a cutter's wall clipping a fillet's corner): again with
 *  each coordinate held at the bound it is pushed against, onto that edge; kept only as a crossing on ONE domain edge
 *  (two is a corner both faces share, as on a sphere's seam; none, a pole's fold).
 * @internal
 */
export function seedSolve(cx: MarchPair, x0: X4): { x: X4; res: number } {
    const free = lmSolve(cx, clampDomains(cx, x0), false);
    if (free.res <= cx.tol) return free;
    const held = lmSolve(cx, free.x, true), onEdges = [0, 1, 2, 3].filter((i) => bounds(cx, i)?.includes(coord(held.x, i))).length;
    return held.res <= cx.tol && onEdges === 1 && sinAt(evAt(cx, held.x)) > TANGENT_SIN ? held : free;
}

function lmSolve(cx: MarchPair, x0: X4, holdAtBounds: boolean): { x: X4; res: number } {
    // Levenberg–Marquardt in scratch taken for this solve (a solve nested in a read takes its own): no allocation a step.
    const sc = lmScratchTake();
    try { return lmSolveIn(cx, x0, holdAtBounds, sc); } finally { lmScratchGive(sc); }
}
function lmSolveIn(cx: MarchPair, x0: X4, holdAtBounds: boolean, { evs, J, JJ, y, dx }: LmScratch): { x: X4; res: number } {
    let x = x0, e = evAt(cx, x, evs[0]), f = e.PA.distanceTo(e.PB), mu = -1;
    const stop = EPS4 * cx.scale, held = [false, false, false, false];
    for (let it = 0; it < 80 && f > stop; it++) {
        const f0 = e.PA.x - e.PB.x, f1 = e.PA.y - e.PB.y, f2 = e.PA.z - e.PB.z;
        lmNormals(e.su, e.sv, e.ss, e.st, held, J, JJ);
        if (mu < 0) mu = DAMPING * (JJ[0] + JJ[4] + JJ[8]);
        let moved = false;
        for (let k = 0; k < 12; k++) {
            if (!lmDirectionInto(J, JJ, mu, f0, f1, f2, y, dx)) { mu *= 4; continue; }
            const raw = { u: x.u - dx[0], v: x.v - dx[1], s: x.s - dx[2], t: x.t - dx[3] };
            let push = false;
            if (holdAtBounds) for (let i = 0; i < 4; i++) if (!held[i] && atBoundPushedOut(cx, x, raw, i)) held[i] = push = true;
            if (push) { moved = true; break; }
            const xn = clampDomains(cx, raw), en = evAt(cx, xn, e === evs[0] ? evs[1] : evs[0]), fn = en.PA.distanceTo(en.PB);
            if (fn < f) { x = xn; e = en; f = fn; mu /= 4; moved = true; break; }
            mu *= 4;
        }
        if (!moved || held.every(Boolean)) break;
    }
    return { x, res: f };
}

/** Is coordinate `i` of `x` on a bound of its domain, with `next` past it? */
function atBoundPushedOut(cx: MarchPair, x: X4, next: X4, i: number): boolean {
    const b = bounds(cx, i), c = coord(x, i), n = coord(next, i);
    return !!b && ((c <= b[0] && n < b[0]) || (c >= b[1] && n > b[1]));
}

/** The unit tangent of the shared curve, or `null` where the surfaces are tangent. */
function tangentOf(e: Ev): Vector3 | null {
    const na = e.su.clone().cross(e.sv), nb = e.ss.clone().cross(e.st);
    const T = na.clone().cross(nb);
    const l = na.length() * nb.length();
    if (!(l > 0) || !(T.length() > TANGENT_SIN * l)) return null;
    return T.normalize();
}

/** Parameter steps that move both surfaces by `D` (least squares on each). */
function paramStep(e: Ev, D: Vector3): number[] {
    const two = (a: Vector3, b: Vector3): [number, number] => {
        const a11 = a.dot(a), a12 = a.dot(b), a22 = b.dot(b), b1 = a.dot(D), b2 = b.dot(D);
        const det = a11 * a22 - a12 * a12;
        if (!(Math.abs(det) > 0)) return [0, 0];
        return [(b1 * a22 - b2 * a12) / det, (a11 * b2 - a12 * b1) / det];
    };
    return [...two(e.su, e.sv), ...two(e.ss, e.st)];
}

type EndKind = 'boundary' | 'tangent' | 'closed' | 'stalled';
interface Walk { nodes: Node4[]; end: EndKind }

/**
 * The node at `x`, its point `P`.
 * @internal
 */
export function node(x: X4, P: Vector3): Node4 { return { u: x.u, v: x.v, s: x.s, t: x.t, P }; }

/**
 * Whether the point `P` at `x` is on a rim both faces hold: on a bound of each one's domain, or on its outline.
 * @internal
 */
export function onSharedRim(cx: MarchPair, x: X4, P: Vector3): boolean {
    return [[0, 1], [2, 3]].every((is, f) => is.some((i) => bounds(cx, i)?.includes(coord(x, i))) || !!cx.onOutline?.[f](P));
}

/**
 * `x1` with each coordinate that stood on its bound at `x`, and is past it
 * by no more than {@link PARAM_EPS} now, back on that bound; `null` where
 * there is none. A curve along a bound strays off it by the solve's own
 * rounding, and read as leaving the domain there, the walk took any point of
 * the bound for its end, one behind it included: the crossing was traced
 * back over itself (a thread's side raised along the edge two of its
 * patches share; ABC 0007 00071608).
 */
function heldOnBound(cx: MarchPair, x: X4, x1: X4): X4 | null {
    let y: X4 | null = null;
    for (let i = 0; i < 4; i++) {
        const near = PARAM_EPS * width(cx, i), c = coord(x1, i);
        for (const b of bounds(cx, i) ?? []) {
            if (Math.abs(coord(x, i) - b) > near || Math.abs(c - b) > near) continue;
            if (b === bounds(cx, i)![0] ? c < b : c > b) y = withCoord(y ?? x1, i, b);
        }
    }
    return y;
}

/** Where the step from `x` to `x1` leaves a domain: that coordinate held at its bound. */
function boundaryEnd(cx: MarchPair, x: X4, x1: X4, nearer = false): Node4 | 'nearer' | null {
    let best: { i: number; lam: number; bound: number } | null = null;
    for (let i = 0; i < 4; i++) {
        const b = bounds(cx, i);
        if (!b) continue;
        const c0 = coord(x, i), c1 = coord(x1, i);
        for (const bound of b) {
            if ((bound === b[0] && c1 < bound) || (bound === b[1] && c1 > bound)) {
                const lam = c1 !== c0 ? (bound - c0) / (c1 - c0) : 0;
                if (!best || lam < best.lam) best = { i, lam, bound };
            }
        }
    }
    if (!best) return null;
    // Solved from the step's crossing and from points before it: where the curve dips past the bound and back, the crossing can fall to the dip's far root; the first ahead along the step, if another point, is the curve's; and where the crossing's own solve fails (a curve along the bound), an earlier start's root ends the walk (fuzz hunt fb9ff3ce53).
    const p0 = evAt(cx, x).PA, d1 = evAt(cx, x1).PA.sub(p0), ahead = (q: { P: Vector3 }) => q.P.clone().sub(p0).dot(d1), at = (l: number) => ({ u: x.u + l * (x1.u - x.u), v: x.v + l * (x1.v - x.v), s: x.s + l * (x1.s - x.s), t: x.t + l * (x1.t - x.t) });
    const roots = [1, 0.75, 0.5, 0.25].map((f) => newton(cx, withCoord(at(best.lam * f), best.i, best.bound), { fix: best.i })).map((q) => (q && q.res <= cx.tol && inDomains(cx, q.x, PARAM_EPS) ? q : null));
    const first = roots.find((q) => !!q), r = first && roots.filter((q): q is NonNullable<typeof q> => !!q && ahead(q) >= 0 && q.P.distanceTo(first.P) > Math.sqrt(cx.tol * cx.scale)).reduce((m, q) => (ahead(q) < ahead(m) ? q : m), first);
    if (!r) return null;
    // On the bound already, the curve runs along it: every point of the bound near it is a root with that coordinate
    // held, so a root farther than the step reaches is not where this step crosses (a push wall whose rail lies on a
    // torus it nearly touches: the walk jumped back along the rail and traced it twice; fuzz hunt bucket d288001ffe, run 107).
    if (Math.abs(coord(x, best.i) - best.bound) <= PARAM_EPS * width(cx, best.i) && r.P.distanceTo(p0) > 2 * d1.length()) return null;
    // A long last span must run along the curve, or Newton-Raphson reached another root on the bound (across a cylinder's seam, 64 degrees off the curve: fuzz hunt fb9ff3ce53), while the walk can still step nearer (a root far past the step, as between nearly tangent lofts, is left as it was). A short span is kept (a curve may turn sharply as it meets a bound), unless the root is the far one of a dip past the bound (`leavesBack`) and another point than the walk's last (ABC-0007 00077087: read where the walk already stands on the bound, the tangent's sense is noise, and the walk stepped nearer until it stalled).
    const d = r.P.clone().sub(p0), turned = (y: X4) => { const T = tangentOf(evAt(cx, y)); return !!T && Math.abs(T.dot(d)) < MAX_TURN_COS * d.length(); };
    // Far past the step on a rim both faces hold, every point of which is a root: not where this curve meets it. Stepped nearer, to where the surfaces turn tangent (`walk`).
    if (nearer && d.length() > 2 * p0.distanceTo(evAt(cx, x1).PA) && onSharedRim(cx, r.x, r.P)) return 'nearer';
    if (nearer && d.length() > STEP_FRACTION * cx.scale / 8 && d.length() <= 2 * p0.distanceTo(evAt(cx, x1).PA) && (turned(x) || turned(r.x))) return 'nearer';
    if (nearer && d.length() <= STEP_FRACTION * cx.scale / 8 && d.length() > Math.sqrt(cx.tol * cx.scale) && leavesBack(cx, r.x, p0, best.i, best.bound)) return 'nearer';
    const y = clampDomains(cx, r.x);
    return node(y, evAt(cx, y).PA);
}

/**
 * Whether the curve at the root `y` on a bound, followed back toward the
 * walk's last point `p0`, first leaves the domain past that bound: the root
 * is the far end of a dip past it, and the curve between them runs off the
 * face. A rod's cut turning 79 degrees at a ring patch's edge, its last
 * span 0.014 long: a point solved a hair along that span fell past the
 * edge, 1.4e-4 off the patch (fuzz hunt fb9ff3ce53).
 */
function leavesBack(cx: MarchPair, y: X4, p0: Vector3, i: number, bound: number): boolean {
    const e = evAt(cx, y), T = tangentOf(e), b = bounds(cx, i);
    if (!T || !b) return false;
    if (T.dot(p0.clone().sub(e.PA)) < 0) T.negate();
    const step = paramStep(e, T)[i];
    return bound === b[0] ? step < 0 : step > 0;
}

/**
 * Whether the curve, followed on from `x` across the plane through the
 * walk's start, runs beside the start and not through it: the next turn of
 * a helix, whose pitch is less than a step (a push's cap crossing the crest
 * of a thread of 57 turns was read as rings of one turn each; ABC 0007
 * 00076995). `back` is from `x` to the start.
 */
function passesBeside(cx: MarchPair, x: X4, e: Ev, T: Vector3, back: Vector3, start: Vector3): boolean {
    const dp = paramStep(e, T.clone().multiplyScalar(back.dot(T)));
    const r = newton(cx, { u: x.u + dp[0], v: x.v + dp[1], s: x.s + dp[2], t: x.t + dp[3] }, { T, P0: start });
    return !!r && r.res <= cx.tol && inDomains(cx, r.x, PARAM_EPS) && r.P.distanceTo(start) > Math.sqrt(cx.tol * cx.scale);
}

function walk(cx: MarchPair, seed: Node4, dir: 1 | -1, hMax = STEP_FRACTION * cx.scale): Walk {
    const nodes: Node4[] = [seed];
    let x: X4 = seed;
    let e = evAt(cx, x);
    const T0 = tangentOf(e);
    if (!T0) return { nodes, end: 'tangent' };
    let T = T0.multiplyScalar(dir);
    const Tstart = T.clone();
    const hMin = 64 * cx.tol;
    let h = hMax, hCap = hMax;
    for (let step = 0; step < STEP_BUDGET; step++) {
        const P = nodes[nodes.length - 1].P;
        if (nodes.length >= 4) {
            const back = seed.P.clone().sub(P);
            if (back.length() <= 1.5 * h && back.dot(T) > 0 && T.dot(Tstart) > 0 && !passesBeside(cx, x, e, T, back, seed.P)) {
                // The start again, its wrapping parameters carried on from the last node.
                const last = nodes[nodes.length - 1];
                const carry = (i: number, a: number, b: number) => {
                    if (bounds(cx, i)) return a;
                    const w = width(cx, i);
                    return a + w * Math.round((b - a) / w);
                };
                nodes.push({
                    u: carry(0, seed.u, last.u), v: seed.v, s: carry(2, seed.s, last.s), t: seed.t, P: seed.P.clone(),
                });
                return { nodes, end: 'closed' };
            }
        }
        const dp = paramStep(e, T.clone().multiplyScalar(h));
        const x1: X4 = { u: x.u + dp[0], v: x.v + dp[1], s: x.s + dp[2], t: x.t + dp[3] };
        const r = newton(cx, x1, { T, P0: P.clone().addScaledVector(T, h) });
        let ok = !!r && r.res <= cx.tol;
        let e1: Ev | null = null, T1: Vector3 | null = null;
        if (ok && r) {
            e1 = evAt(cx, r.x);
            T1 = tangentOf(e1);
            if (T1 && T1.dot(T) < 0) T1.negate();
            const dist = r.P.distanceTo(P);
            ok = dist <= 2 * h && dist >= h / 4 && (!T1 || (T1.dot(T) >= MAX_TURN_COS && r.P.clone().sub(P).angleTo(T) <= Math.max(T1.angleTo(T), MAX_TURN / 4))); // the chord leans off the tangent by half its turn on a smooth step, far more onto a branch beside (fuzz hunt fb9ff3ce53)
        }
        if (!ok || !r || !e1) {
            h /= 2;
            const b = h < hMin && !inDomains(cx, x1, 0) ? boundaryEnd(cx, x, x1) : null; // stalled past a bound (an evaluator held at its edge has no root there): end on it
            if (b && b !== 'nearer') { nodes.push(b); return { nodes, end: 'boundary' }; }
            if (h < hMin) return { nodes, end: 'stalled' };
            continue;
        }
        const held = heldOnBound(cx, x, r.x);
        if (held) { r.x = held; e1 = evAt(cx, held); r.P = e1.PA.clone(); }
        if (!inDomains(cx, r.x, 0)) {
            const b0 = boundaryEnd(cx, x, r.x, h / 2 >= hMin), b = b0 && b0 !== 'nearer' && h / 2 >= hMin && b0.P.distanceTo(P) < hMin ? 'nearer' : b0; // an end where the walk stands: the step passed a stretch inside and out again (fuzz hunt fb9ff3ce53)
            if (b && b !== 'nearer') { nodes.push(b); return { nodes, end: 'boundary' }; }
            h /= 2; if (b === 'nearer') hCap = h; // held: the walk steps nearer the bound
            if (h < hMin) return { nodes, end: 'stalled' };
            continue;
        }
        nodes.push(node(r.x, r.P));
        if (!T1) { // Tangent short of a rim both faces hold (lofts on one base circle are tangent where their other curve meets it; fuzz hunt fb9ff3ce53): stepped on to that bound, within a longest step, a point both surfaces hold there ends it.
            let k = Infinity;
            for (let i = 0; i < 4; i++) { const b = bounds(cx, i), c0 = coord(x, i), c1 = coord(r.x, i); if (b && c1 !== c0) for (const q of b.map((bd) => (bd - c1) / (c1 - c0))) if (q > 0) k = Math.min(k, q); }
            const y = k * r.P.distanceTo(P) <= hMax ? clampDomains(cx, { u: r.x.u + k * (r.x.u - x.u), v: r.x.v + k * (r.x.v - x.v), s: r.x.s + k * (r.x.s - x.s), t: r.x.t + k * (r.x.t - x.t) }) : null, ey = y && evAt(cx, y);
            const ends = !!y && !!ey && ey.PA.distanceTo(ey.PB) <= cx.tol && onSharedRim(cx, y, ey.PA);
            if (ends) nodes.push(node(y, ey.PA.clone()));
            return { nodes, end: ends ? 'boundary' : 'tangent' };
        }
        x = r.x; e = e1; T = T1;
        h = Math.min(hCap, h * 1.6);
    }
    return { nodes, end: 'stalled' };
}

/**
 * Whether a stretch lies on one bound of a domain from end to end and is no
 * longer than a curve leaving that bound quadratically stays within the
 * tolerance of it. Where the walk stalls on such a stretch, the curve
 * touches the face's edge there and goes on in the face beside it, which
 * has the whole of it: no crossing of this face (a cylinder's wall met at a
 * corner of its rim by a curve that climbs beside its seam; fuzz hunt
 * fb9ff3ce53).
 */
function grazesBound(cx: MarchPair, nodes: readonly Node4[]): boolean {
    if (nodes[0].P.distanceTo(nodes[nodes.length - 1].P) > Math.sqrt(cx.tol * cx.scale)) return false;
    return [0, 1, 2, 3].some((i) => bounds(cx, i)?.some((b) => nodes.every((n) => Math.abs(coord(n, i) - b) <= PARAM_EPS * width(cx, i))));
}

/**
 * A stretch of the shared curve, and how the walk ended each way.
 * @internal
 */
export interface Branch { nodes: Node4[]; closed: boolean; ends: [EndKind, EndKind] | null }

/**
 * The branch through `seed`, walked both ways. One traced in fewer nodes
 * than {@link SHORT_BRANCH_NODES} is short for the pair's scale, and its
 * points between nodes, solved from the chord, can lie on another curve
 * beside it (ABC-0007 00072680: a cutter wall 0.13 wide on a bore's rim, the
 * rim crossed in one step, read back in the middle as the curve that leaves
 * it): walked again in steps of that fraction of its reach, and that walk
 * taken where the two read apart ({@link readsAlong}).
 * @internal
 */
export function traceBranch(cx: MarchPair, seed: Node4, hMax?: number): Branch {
    const fwd = walk(cx, seed, 1, hMax);
    if (fwd.end === 'closed') return { nodes: fwd.nodes, closed: true, ends: null };
    const bwd = walk(cx, seed, -1, hMax);
    const nodes = [...bwd.nodes.slice(1).reverse(), ...fwd.nodes];
    if ((fwd.end === 'stalled' || bwd.end === 'stalled') && grazesBound(cx, nodes)) return { nodes: [fwd.end === 'stalled' ? nodes[0] : nodes[nodes.length - 1]], closed: false, ends: [bwd.end, fwd.end] };
    if (hMax === undefined && nodes.length > 1 && nodes.length < SHORT_BRANCH_NODES) {
        const step = nodes[0].P.distanceTo(nodes[nodes.length - 1].P) / SHORT_BRANCH_NODES;
        const finer = step > 64 * cx.tol ? traceBranch(cx, seed, step) : null;
        if (finer && !readsAlong((a, c, lam, P0) => betweenNodes(cx, a, c, lam, P0)?.P ?? null, nodes, finer.nodes, 64 * cx.tol)) return finer;
    }
    return { nodes, closed: false, ends: [bwd.end, fwd.end] };
}

/**
 * The point of the two surfaces near `lam` of the way from node `a` to `c`, in the plane across that chord through `P0` (its own point there); `null` where none is found.
 * @internal
 */
export function betweenNodes(cx: MarchPair, a: Node4, c: Node4, lam: number, P0?: Vector3): Node4 | null {
    const xi = { u: a.u + lam * (c.u - a.u), v: a.v + lam * (c.v - a.v), s: a.s + lam * (c.s - a.s), t: a.t + lam * (c.t - a.t) };
    const r = newton(cx, xi, { T: c.P.clone().sub(a.P).normalize(), P0: P0 ?? a.P.clone().lerp(c.P, lam) });
    return r && r.res <= cx.tol ? node(r.x, r.P) : null;
}
