/**
 * ADR-108 K2 — a face's trimmed region in its own 2D domain, read exactly.
 *
 * A face is the part of its surface inside its outer loop and outside
 * every inner loop. This module holds those loops in the face's 2D
 * domain — the plane frame of a flat face, `(u, v)` of a curved one — as
 * pieces that keep their curve's own form:
 *
 * | piece | from | crossings with a line or a circle |
 * |---|---|---|
 * | `seg` | a straight edge; a `uv-line` trim; a straight edge on a curved face (the kernel reads it as the straight `(u, v)` segment between its ends, ADR-026 tier 3) | closed form |
 * | `arc` | an arc in the face's plane; a `uv-arc` trim | closed form (`α·cos θ + β·sin θ + κ = 0`) |
 * | `bez` | a (rational) Bézier edge in the face's plane, projected (an affine map, so exact) | roots of a Bernstein polynomial (degree `n` for a line, `2n` for a circle) |
 * | `fn` | anything else: an exact evaluator `s ↦ (x, y)` | sampled at two resolutions, each change bisected to rounding |
 * | `disc` loop | a whole developed-circle decal | the analytic in-disc test; crossings by bisection on it |
 *
 * Containment is the even-odd rule with a ray along `+x`: count the
 * places where the loop changes from below the ray's line to above it (or
 * back) to the ray's right. Each piece is walked from its start to its
 * end; the classification at a vertex is read from the vertex's own
 * coordinates, shared by the two pieces that meet there, so a crossing
 * at a vertex is counted exactly once. No tessellation is involved: a
 * piece's crossings are its curve's own roots.
 *
 * On a closed band (`period`), loops are read continuously across the
 * seam and a point is tested at `x` and one period either side (a loop
 * cannot overlap its own periodic copy).
 *
 * Pure math: no mesh.
 * @internal
 */
import { bernsteinProduct, bernsteinRoots } from './CurveSurfaceSolve';
import { TOLERANCES } from './KernelTolerances';
import { narrowSignChange } from './SignChangeRoot';
import { ANGULAR_RESOLUTION, FLOAT64_EPSILON } from './tolerances/basis';
import { hypot2 } from './hypot';
import * as libm from './fdlibm';

/**
 * A point of the face's 2D domain.
 * @internal
 */
export type P2 = readonly [number, number];

/**
 * One piece of a loop, walked from `a` to `b`.
 * @internal
 */
export type Piece2 =
    | { kind: 'seg'; a: P2; b: P2 }
    | {
        kind: 'arc';
        /** Center and radius of the circle. */
        c: P2;
        r: number;
        /** Angle at `a`, and the signed sweep to `b`. */
        a0: number;
        sweep: number;
        a: P2;
        b: P2;
    }
    | {
        kind: 'bez';
        /** Homogeneous controls `(w·x, w·y, w)`, in walk order. */
        h: ReadonlyArray<readonly [number, number, number]>;
        a: P2;
        b: P2;
    }
    | { kind: 'fn'; at: (s: number) => P2; a: P2; b: P2 };

/**
 * A closed loop of the domain.
 * @internal
 */
export type Loop2 =
    | { kind: 'path'; pieces: Piece2[] }
    | { kind: 'disc'; inside: (x: number, y: number) => boolean };

/**
 * The region: inside `outer` (or the whole domain when `outer` is
 * `null`) and outside every hole, within the domain.
 * @internal
 */
export interface Region {
    outer: Loop2 | null;
    holes: Loop2[];
    /** The surface's parameter domain; `null` = unbounded (a plane). */
    domain: { x0: number; x1: number; y0: number; y1: number } | null;
    /** The domain wraps in `x` with this period (a closed band). */
    period: number | null;
}

/**
 * A query curve in the domain: `g(p) = n·p + c` (a line) or `|p − c|² − r²` (a circle).
 * @internal
 */
export type Implicit2 =
    | { kind: 'line'; n: P2; c: number }
    | { kind: 'circle'; c: P2; r: number };

const TWO_PI = 2 * Math.PI;
/** Parameter slack at a domain's or a sweep's ends. */
const PARAM_EPS = TOLERANCES.railSurfaceParam;

function g2(q: Implicit2, x: number, y: number): number {
    if (q.kind === 'line') return q.n[0] * x + q.n[1] * y + q.c;
    const dx = x - q.c[0], dy = y - q.c[1];
    return dx * dx + dy * dy - q.r * q.r;
}

function arcPoint(p: { c: P2; r: number; a0: number; sweep: number }, s: number): P2 {
    const th = p.a0 + s * p.sweep;
    return [p.c[0] + p.r * libm.cos(th), p.c[1] + p.r * libm.sin(th)];
}

/**
 * The piece's point at `s`: de Casteljau on each homogeneous coordinate,
 * the arithmetic of `evalBernstein` (so the same bits), in one scratch
 * buffer instead of six arrays a call.
 */
function bezPoint(h: ReadonlyArray<readonly [number, number, number]>, s: number): P2 {
    const n = h.length;
    if (3 * n > BEZ.length) BEZ = new Float64Array(6 * n);
    const b = BEZ;
    for (let i = 0; i < n; i++) { const q = h[i]; b[i] = q[0]; b[n + i] = q[1]; b[2 * n + i] = q[2]; }
    const r = 1 - s;
    for (let k = n - 1; k > 0; k--) {
        for (let i = 0; i < k; i++) {
            b[i] = r * b[i] + s * b[i + 1];
            b[n + i] = r * b[n + i] + s * b[n + i + 1];
            b[2 * n + i] = r * b[2 * n + i] + s * b[2 * n + i + 1];
        }
    }
    return [b[0] / b[2 * n], b[n] / b[2 * n]];
}

/** Scratch of {@link bezPoint}, grown on demand. */
let BEZ = new Float64Array(24);

/**
 * A point of a piece at its own parameter `s ∈ [0, 1]` (ends are its vertices).
 * @internal
 */
export function piecePoint(p: Piece2, s: number): P2 {
    if (s <= 0) return p.a;
    if (s >= 1) return p.b;
    switch (p.kind) {
        case 'seg': return [p.a[0] + s * (p.b[0] - p.a[0]), p.a[1] + s * (p.b[1] - p.a[1])];
        case 'arc': return arcPoint(p, s);
        case 'bez': return bezPoint(p.h, s);
        case 'fn': return p.at(s);
    }
}

/** Roots in `(0, 1)` of `g` along the piece (closed forms where they exist; `null` = sample). */
function pieceRoots(p: Piece2, q: Implicit2): number[] | null {
    if (p.kind === 'seg') {
        const dx = p.b[0] - p.a[0], dy = p.b[1] - p.a[1];
        if (q.kind === 'line') {
            const ga = g2(q, p.a[0], p.a[1]), gb = g2(q, p.b[0], p.b[1]);
            return ga !== gb && ga * gb < 0 ? [ga / (ga - gb)] : [];
        }
        const ex = p.a[0] - q.c[0], ey = p.a[1] - q.c[1];
        return quadraticRoots(dx * dx + dy * dy, 2 * (ex * dx + ey * dy), ex * ex + ey * ey - q.r * q.r);
    }
    if (p.kind === 'arc') {
        const n = arcRootsInto(p, q);
        const out: number[] = [];
        for (let i = 0; i < n; i++) out.push(ARC_ROOTS[i]);
        return out;
    }
    if (p.kind === 'bez') {
        let c: number[];
        if (q.kind === 'line') {
            c = p.h.map((h) => q.n[0] * h[0] + q.n[1] * h[1] + q.c * h[2]);
        } else {
            const X = p.h.map((h) => h[0] - q.c[0] * h[2]);
            const Y = p.h.map((h) => h[1] - q.c[1] * h[2]);
            const W = p.h.map((h) => h[2]);
            const xx = bernsteinProduct(X, X), yy = bernsteinProduct(Y, Y), ww = bernsteinProduct(W, W);
            c = xx.map((v, i) => v + yy[i] - q.r * q.r * ww[i]);
        }
        // Identically zero: the piece runs along the query curve and has
        // no root of its own (the root search would subdivide the whole
        // interval to its budget to find that); its classes are still
        // read from its points below.
        if (c.every((v) => v === 0)) return [];
        return bernsteinRoots(c, 0).roots.map((r) => r.s).filter((s) => s > 0 && s < 1);
    }
    return null;
}

/**
 * Roots in `(0, 1)` of `g` along an arc piece, ascending, into
 * {@link ARC_ROOTS}; returns how many. `g(θ) = α·cos θ + β·sin θ + κ`.
 */
function arcRootsInto(p: Extract<Piece2, { kind: 'arc' }>, q: Implicit2): number {
    let al: number, be: number, ka: number;
    if (q.kind === 'line') {
        al = p.r * q.n[0]; be = p.r * q.n[1]; ka = q.n[0] * p.c[0] + q.n[1] * p.c[1] + q.c;
    } else {
        const ex = p.c[0] - q.c[0], ey = p.c[1] - q.c[1];
        al = 2 * p.r * ex; be = 2 * p.r * ey; ka = ex * ex + ey * ey + p.r * p.r - q.r * q.r;
    }
    const rho = hypot2(al, be);
    if (!(rho > 0) || Math.abs(ka) > rho) return 0;
    const phi = libm.atan2(be, al), d = libm.acos(-ka / rho);
    let n = anglesToParamsInto(p.a0, p.sweep, phi + d, 0);
    n = anglesToParamsInto(p.a0, p.sweep, phi - d, n);
    // Insertion sort: a handful of roots.
    for (let i = 1; i < n; i++) {
        const x = ARC_ROOTS[i];
        let j = i - 1;
        while (j >= 0 && ARC_ROOTS[j] > x) { ARC_ROOTS[j + 1] = ARC_ROOTS[j]; j--; }
        ARC_ROOTS[j + 1] = x;
    }
    return n;
}

/** Scratch roots of {@link arcRootsInto}, grown on demand. */
let ARC_ROOTS = new Float64Array(16);

/**
 * Every parameter in `(0, 1)` of a sweep from `a0` reaching angle `th`
 * (of those in `(−ε, 1 + ε)`), appended to {@link ARC_ROOTS} from `n`;
 * returns the new count.
 */
function anglesToParamsInto(a0: number, sweep: number, th: number, n: number): number {
    if (sweep === 0) return n;
    const base = (th - a0) / sweep;
    const period = TWO_PI / Math.abs(sweep);
    const k0 = Math.floor(-base / period) - 1;
    for (let k = k0; k <= k0 + 3 + Math.ceil(1 / period); k++) {
        const s = base + k * period;
        if (s > -PARAM_EPS && s < 1 + PARAM_EPS && s > 0 && s < 1) {
            if (n === ARC_ROOTS.length) { const g = new Float64Array(2 * n); g.set(ARC_ROOTS); ARC_ROOTS = g; }
            ARC_ROOTS[n++] = s;
        }
    }
    return n;
}

function quadraticRoots(a: number, b: number, c: number): number[] {
    if (a === 0) return b !== 0 && -c / b > 0 && -c / b < 1 ? [-c / b] : [];
    const disc = b * b - 4 * a * c;
    if (disc < 0) return [];
    const sq = Math.sqrt(disc);
    const q = -0.5 * (b + (b >= 0 ? sq : -sq));
    const rs = q !== 0 ? [q / a, c / q] : [-b / (2 * a)];
    return rs.filter((s) => s > 0 && s < 1).sort((x, y) => x - y);
}

/**
 * Where the piece changes side of `g` (from `g < 0` to `g ≥ 0` or back),
 * walked from `a` to `b`: the class at each end is read from the vertex
 * itself, between roots from the curve. `fn` pieces are sampled at two
 * resolutions (16 then 32 intervals, more until they agree) and each
 * change bisected to rounding.
 * @internal
 */
export function pieceTransitions(p: Piece2, q: Implicit2): P2[] {
    if (p.kind === 'fn') {
        const kept = KEPT_TRANSITIONS.get(p);
        if (kept) {
            const key = q.kind === 'line' ? `l${q.n[0]},${q.n[1]},${q.c}` : `c${q.c[0]},${q.c[1]},${q.r}`;
            const hit = kept.get(key);
            if (hit) return hit.slice();
            const out = fnTransitions(p, q);
            if (kept.size < PIECE_TRANSITION_QUERIES) kept.set(key, out.slice());
            return out;
        }
        return fnTransitions(p, q);
    }
    const cls = (x: number, y: number) => g2(q, x, y) >= 0;
    const roots = pieceRoots(p, q);
    if (roots) {
        const ev = [0, ...roots, 1];
        const classes: boolean[] = [cls(p.a[0], p.a[1])];
        for (let k = 0; k + 1 < ev.length; k++) {
            const m = piecePoint(p, (ev[k] + ev[k + 1]) / 2);
            classes.push(cls(m[0], m[1]));
        }
        classes.push(cls(p.b[0], p.b[1]));
        const out: P2[] = [];
        for (let k = 0; k + 1 < classes.length; k++) {
            if (classes[k] === classes[k + 1]) continue;
            // Between classes[k] and [k+1] lies event ev[k] (0 for the start, 1 for the end).
            out.push(piecePoint(p, ev[Math.min(k, ev.length - 1)]));
        }
        return out;
    }
    return fnTransitions(p, q);
}

/**
 * `x` of a piece's point at `s` ({@link piecePoint}), and `g` there, into
 * the scratch {@link AT}: the same arithmetic as `piecePoint` and `g2`,
 * without a tuple for a segment or an arc.
 */
function pieceAt(p: Exclude<Piece2, { kind: 'fn' }>, s: number, q: Implicit2): void {
    let x: number, y: number;
    if (s <= 0) { x = p.a[0]; y = p.a[1]; } else if (s >= 1) { x = p.b[0]; y = p.b[1]; } else if (p.kind === 'seg') {
        x = p.a[0] + s * (p.b[0] - p.a[0]); y = p.a[1] + s * (p.b[1] - p.a[1]);
    } else if (p.kind === 'arc') {
        const th = p.a0 + s * p.sweep;
        x = p.c[0] + p.r * libm.cos(th); y = p.c[1] + p.r * libm.sin(th);
    } else {
        const pt = bezPoint(p.h, s);
        x = pt[0]; y = pt[1];
    }
    AT.x = x; AT.g = g2(q, x, y);
}
const AT = { x: 0, g: 0 };

/**
 * How many of {@link pieceTransitions}`(p, q)` lie right of `x`, read
 * without building them: the same roots, the same class reads at the
 * ends and between roots, the same transition points; only the count is
 * kept. A segment against a line (the containment ray's common case)
 * solves its one root inline.
 */
function closedFormCrossingsRightOf(p: Exclude<Piece2, { kind: 'fn' }>, q: Implicit2, x: number): number {
    let roots: ArrayLike<number> | null = null;
    let r0 = 0, m: number;
    if (p.kind === 'seg' && q.kind === 'line') {
        const ga = g2(q, p.a[0], p.a[1]), gb = g2(q, p.b[0], p.b[1]);
        m = ga !== gb && ga * gb < 0 ? 1 : 0;
        if (m) r0 = ga / (ga - gb);
    } else if (p.kind === 'arc') {
        // ARC_ROOTS is not touched again before the walk below ends.
        m = arcRootsInto(p, q);
        roots = ARC_ROOTS;
    } else {
        roots = pieceRoots(p, q) as number[];
        m = roots.length;
    }
    const ev = (k: number): number => (k === 0 ? 0 : k === m + 1 ? 1 : roots ? roots[k - 1] : r0);
    // classes[0] at a; classes[1..m+1] between events; classes[m+2] at b.
    let prev = g2(q, p.a[0], p.a[1]) >= 0;
    let n = 0;
    for (let k = 0; k <= m + 1; k++) {
        let cls: boolean;
        if (k <= m) { pieceAt(p, (ev(k) + ev(k + 1)) / 2, q); cls = AT.g >= 0; } else cls = g2(q, p.b[0], p.b[1]) >= 0;
        if (cls !== prev) {
            // Between classes[k] and [k+1] lies event ev[k].
            pieceAt(p, ev(k), q);
            if (AT.x > x) n++;
        }
        prev = cls;
    }
    return n;
}

/** The sampled transitions of a piece read by evaluation. */
function fnTransitions(p: Piece2, q: Implicit2): P2[] {
    return sampledTransitions((s) => piecePoint(p, s), (pt) => g2(q, pt[0], pt[1]) >= 0);
}

/**
 * Queries whose transitions a kept piece remembers ({@link keepPieceTransitions}).
 * @internal
 */
const PIECE_TRANSITION_QUERIES = 512;

const KEPT_TRANSITIONS = new WeakMap<Piece2, Map<string, P2[]>>();

/**
 * Remember the transitions of the `fn` piece `p` by query (ADR-118 build
 * order, the imprint's speed): a piece whose `at` is deterministic in `s`
 * (a cached face model's, `FaceModelCache`) has the same transitions for
 * the same line or circle every time, and the containment and crossing
 * reads ask the same ones again and again (one `y` for a point and its
 * periodic copies, the trim-boundary ring, a face's every sample along
 * one row). Up to {@link PIECE_TRANSITION_QUERIES} queries per piece;
 * past that, transitions are read fresh. Any other piece is unaffected.
 * @internal
 */
export function keepPieceTransitions(p: Piece2): void {
    if (p.kind === 'fn' && !KEPT_TRANSITIONS.has(p)) KEPT_TRANSITIONS.set(p, new Map());
}

/**
 * Does the piece remember its transitions ({@link keepPieceTransitions})?
 * @internal
 */
export function isKeptPiece(p: Piece2): boolean {
    return KEPT_TRANSITIONS.has(p);
}

/** A change of class between two parameters (`lo` has class `prev`). */
interface Bracket { lo: number; hi: number; prev: boolean }

/**
 * Where `cls ∘ at` changes class on `[0, 1]`, as brackets: sampled at 16
 * and 32 intervals, and finer until two resolutions see the same number
 * of changes; the brackets are the finer one's.
 */
function sampledBrackets(at: (s: number) => P2, cls: (p: P2) => boolean): Bracket[] {
    const run = (n: number): Bracket[] => {
        const out: Bracket[] = [];
        let prev = cls(at(0));
        for (let i = 1; i <= n; i++) {
            const c = cls(at(i / n));
            if (c !== prev) out.push({ lo: (i - 1) / n, hi: i / n, prev });
            prev = c;
        }
        return out;
    };
    let n = 16;
    let a = run(n);
    for (let k = 0; k < 4; k++) {
        n *= 2;
        const b = run(n);
        if (b.length === a.length) { a = b; break; }
        a = b;
    }
    return a;
}

/** A bracket being narrowed: its ends' points too. */
interface Narrowed extends Bracket { pLo: P2; pHi: P2 }

/**
 * Bisect a bracket: to rounding by default, or (`width`) only until it is
 * at most that wide. Returns the bracket reached; at rounding its `hi` is
 * the parameter just past the change.
 */
function narrowBracket(at: (s: number) => P2, cls: (p: P2) => boolean, b: Narrowed, width = 0): Narrowed {
    let { lo, hi, pLo, pHi } = b;
    for (let k = 0; k < 60 && hi - lo > width; k++) {
        const m = (lo + hi) / 2;
        // At rounding: `m` is an end already read (its class is known,
        // `at` is deterministic), so no later step moves either end.
        if (m === lo || m === hi) break;
        const pm = at(m);
        if (cls(pm) === b.prev) { lo = m; pLo = pm; } else { hi = m; pHi = pm; }
    }
    return { lo, hi, prev: b.prev, pLo, pHi };
}

const withEnds = (at: (s: number) => P2, b: Bracket): Narrowed => ({ ...b, pLo: at(b.lo), pHi: at(b.hi) });

/** Class changes of `cls ∘ at` on `[0, 1]`, sampled at two agreeing resolutions and bisected. */
function sampledTransitions(at: (s: number) => P2, cls: (p: P2) => boolean): P2[] {
    return sampledBrackets(at, cls).map((b) => narrowBracket(at, cls, withEnds(at, b)).pHi);
}

/**
 * How narrow (in the piece's parameter) a kept `fn` piece's crossings of
 * a row are bisected first ({@link crossingsRightOf}).
 */
const SIDE_BRACKET = 1 / 4096;

/**
 * How far clear of a query's `x` (a fraction of `max(1, |x|)`) both ends
 * of a crossing's bracket must lie for the crossing to be counted on that
 * side without narrowing it to rounding ({@link crossingsRightOf}). Nearer
 * than this, a trim piece read by projection (a point of an intersection
 * curve) can turn back by its own rounding between the bracket's ends, so
 * the crossing is read to rounding as before: at `1e-12` the containment
 * of one tight sweep's pieces read differently from main, at `1e-10` and
 * `1e-8` not (`SweepTightCurve` cases, 2026-12-19).
 */
const SIDE_CLEAR = PARAM_EPS;

/** Do both points lie more than `clear` to one side of `x`? */
function clearOf(lo: P2, hi: P2, x: number, clear: number): boolean {
    return (lo[0] > x + clear && hi[0] > x + clear) || (lo[0] < x - clear && hi[0] < x - clear);
}

/** A kept piece's crossings of a row, each bisected to {@link SIDE_BRACKET} or to rounding. */
const KEPT_ROWS = new WeakMap<Piece2, Map<string, Narrowed[]>>();

/**
 * How many times the piece crosses the row through `(x, y)` to the right
 * of `x` (the even-odd ray along `+x`): the transitions of
 * {@link pieceTransitions} right of `x`. A kept `fn` piece
 * ({@link keepPieceTransitions}) whose row is not remembered whole bisects
 * each crossing only to {@link SIDE_BRACKET} first and keeps the brackets
 * by row; a crossing whose bracket ends lie on one side of `x` is counted
 * on that side, and only one whose bracket straddles `x` is bisected on,
 * to rounding (and kept so). A containment query asks only which side
 * each crossing is on, and each bisection step of such a piece is a point
 * of an intersection curve projected onto a patch (ADR-028 R4: the
 * imprint's seam test on revolved patches read some 60 per crossing).
 */
function crossingsRightOf(p: Piece2, y: number, x: number): number {
    const q: Implicit2 = { kind: 'line', n: [0, 1], c: -y };
    const kept = p.kind === 'fn' ? KEPT_TRANSITIONS.get(p) : undefined;
    if (!kept) {
        if (p.kind !== 'fn') return closedFormCrossingsRightOf(p, q, x);
        let n = 0;
        for (const t of pieceTransitions(p, q)) if (t[0] > x) n++;
        return n;
    }
    if (offSampledRows(p, y)) return 0;
    const key = `l0,1,${-y}`;
    const hit = kept.get(key);
    if (hit) return hit.filter((t) => t[0] > x).length;
    const at = (s: number) => piecePoint(p, s);
    const cls = (pt: P2) => g2(q, pt[0], pt[1]) >= 0;
    let rows = KEPT_ROWS.get(p);
    if (!rows) { rows = new Map(); KEPT_ROWS.set(p, rows); }
    let row = rows.get(key);
    if (!row) {
        row = sampledBrackets(at, cls).map((b) => narrowBracket(at, cls, withEnds(at, b), SIDE_BRACKET));
        if (rows.size < PIECE_TRANSITION_QUERIES) rows.set(key, row);
    }
    let n = 0;
    for (let k = 0; k < row.length; k++) {
        let b = row[k];
        const right = b.pLo[0] > x;
        if (right !== b.pHi[0] > x) {
            // By false position, until the bracket's ends both lie clear
            // of `x` on one side ({@link SIDE_CLEAR}): a query point all
            // but on the piece (a stretch split's bisection steps) reads
            // the crossing in a handful of the piece's points, not some
            // forty, and one a little way off in fewer still. Only a
            // bracket narrowed to rounding is kept for the row.
            const clear = SIDE_CLEAR * Math.max(1, Math.abs(x));
            const r = narrowSignChange(at, (pt) => g2(q, pt[0], pt[1]), b, (lo, hi) => clearOf(lo, hi, x, clear));
            if (clearOf(r.pLo, r.pHi, x, clear)) {
                if (r.pLo[0] > x) n++;
                continue;
            }
            // Not clear: narrowed to rounding.
            b = { ...r, prev: b.prev };
            row[k] = b;
            if (b.pHi[0] > x) n++;
        } else if (right) {
            n++;
        }
    }
    return n;
}

/**
 * The `y` range of a kept `fn` piece's points at `i / 32`, `i = 0..32`:
 * the samples {@link sampledBrackets} reads first (its 16 intervals'
 * points are among them). `null` when a sample is not finite (its class
 * is then not its `y`'s side).
 */
const SAMPLED_ROWS = new WeakMap<Piece2, { lo: number; hi: number } | null>();

/**
 * Does the row `y` miss every sample of the kept `fn` piece's first two
 * resolutions? Then every sample has one class, both resolutions see no
 * change and agree, and {@link sampledBrackets} (so the row's crossings,
 * whether read fresh or kept) is empty: the piece crosses the row nowhere
 * that the containment reading would count. The same answer as reading
 * it, without the 33 kept-point lookups and the row's key for each piece
 * of each loop at each query (NIST CTC 02 rc's carve: a host face with
 * many holes bounded by `patch-intersection` edges, 2026-11-17).
 */
function offSampledRows(p: Piece2, y: number): boolean {
    const r = sampledRows(p);
    // Every sample at or above the row (class `true`), or every one below it.
    return r !== null && Number.isFinite(y) && (y <= r.lo || y > r.hi);
}

/** The `y` range {@link offSampledRows} reads, once per piece. */
function sampledRows(p: Piece2): { lo: number; hi: number } | null {
    let r = SAMPLED_ROWS.get(p);
    if (r === undefined) {
        let lo = Infinity, hi = -Infinity;
        for (let i = 0; i <= 32; i++) {
            const pt = piecePoint(p, i / 32);
            if (!Number.isFinite(pt[0]) || !Number.isFinite(pt[1])) { lo = NaN; break; }
            lo = Math.min(lo, pt[1]); hi = Math.max(hi, pt[1]);
        }
        r = Number.isNaN(lo) ? null : { lo, hi };
        SAMPLED_ROWS.set(p, r);
    }
    return r;
}

/**
 * Even-odd containment of `(x, y)` in one loop, by a ray along `+x`.
 * @internal
 */
export function loopContains(loop: Loop2, x: number, y: number): boolean {
    if (loop.kind === 'disc') return loop.inside(x, y);
    let count = 0;
    for (const p of loop.pieces) count += crossingsRightOf(p, y, x);
    return count % 2 === 1;
}

/**
 * Is `(x, y)` inside the domain? (Wraps on a closed band.)
 * @internal
 */
export function regionInDomain(r: Region, x: number, y: number, slack = 0): boolean {
    const d = r.domain;
    if (!d) return true;
    if (y < d.y0 - slack || y > d.y1 + slack) return false;
    if (r.period !== null) return true;
    return x >= d.x0 - slack && x <= d.x1 + slack;
}

/**
 * Is `(x, y)` in the trimmed region?
 * @internal
 */
export function regionContains(r: Region, x: number, y: number): boolean {
    let contains = PREPARED.get(r);
    if (!contains) { contains = preparedRegionContains(r); PREPARED.set(r, contains); }
    return contains(x, y);
}

/**
 * Each region's prepared containment, read once: a face model's region is
 * asked again and again (every sample and bisection step of a stretch
 * split, `splitStretch`), and a region is not changed once read.
 */
const PREPARED = new WeakMap<Region, (x: number, y: number) => boolean>();

// ─── Prepared containment (ADR-118 slice 5) ─────────────────────────

/**
 * Rounding slack on a piece's bounds, relative to its coordinates: the
 * points a piece's crossings and side tests read (its ends, the closed
 * forms between them) lie within its bounds up to a few units in the last
 * place; this is generous.
 */
const BOUNDS_ROUNDING = 256 * FLOAT64_EPSILON;

/** A piece's coordinate bounds, padded for rounding. */
/** @internal */
export interface PieceBounds { x0: number; x1: number; y0: number; y1: number }

/**
 * Bounds every point the piece's containment reading can produce lies
 * in: its ends, and its curve (a segment's ends; a circle's box; a
 * rational Bézier with positive weights inside its control hull).
 * `null` when the piece has no such bounds (an `fn` piece, or a Bézier
 * with a weight that is not positive): it is always read.
 */
function pieceBounds(p: Piece2): PieceBounds | null {
    const xs: number[] = [p.a[0], p.b[0]];
    const ys: number[] = [p.a[1], p.b[1]];
    if (p.kind === 'fn') return null;
    if (p.kind === 'arc') {
        // The circle's extreme in each axis direction the sweep reaches
        // (with the ends, the arc's own box; a whole-circle box made every
        // short arc of a many-holed face a root solve).
        // The circle's own points at the sweep's ends too: a vertex may
        // stand off the circle, and the arc between is read on it.
        for (const th of [p.a0, p.a0 + p.sweep]) {
            xs.push(p.c[0] + p.r * libm.cos(th));
            ys.push(p.c[1] + p.r * libm.sin(th));
        }
        for (let k = 0; k < 4; k++) {
            if (!sweepReaches(p.a0, p.sweep, (k * Math.PI) / 2)) continue;
            if (k % 2 === 0) xs.push(p.c[0] + (k === 0 ? p.r : -p.r));
            else ys.push(p.c[1] + (k === 1 ? p.r : -p.r));
        }
    } else if (p.kind === 'bez') {
        for (const h of p.h) {
            if (!(h[2] > 0)) return null;
            xs.push(h[0] / h[2]);
            ys.push(h[1] / h[2]);
        }
    }
    let x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    if (![x0, x1, y0, y1].every(Number.isFinite)) return null;
    const px = BOUNDS_ROUNDING * (Math.max(Math.abs(x0), Math.abs(x1)) + (x1 - x0));
    const py = BOUNDS_ROUNDING * (Math.max(Math.abs(y0), Math.abs(y1)) + (y1 - y0));
    x0 -= px; x1 += px; y0 -= py; y1 += py;
    return { x0, x1, y0, y1 };
}

/**
 * Does the sweep from `a0` reach the angle `th` (mod 2π)? Generous by
 * {@link SWEEP_REACH_SLACK} radians at either end: a box may be loose,
 * never short.
 */
function sweepReaches(a0: number, sweep: number, th: number): boolean {
    if (!(Math.abs(sweep) < TWO_PI - SWEEP_REACH_SLACK)) return true;
    const lo = sweep >= 0 ? a0 : a0 + sweep;
    const d = (((th - lo) % TWO_PI) + TWO_PI) % TWO_PI;
    return d <= Math.abs(sweep) + SWEEP_REACH_SLACK || d >= TWO_PI - SWEEP_REACH_SLACK;
}
const SWEEP_REACH_SLACK = ANGULAR_RESOLUTION;

/**
 * A piece of a prepared loop: its bounds, or for a kept `fn` piece the
 * `y` range of its sampled rows ({@link offSampledRows}; a row off it
 * crosses the piece nowhere the reading counts).
 */
interface PreparedPiece { p: Piece2; box: PieceBounds | null; rowsY: { lo: number; hi: number } | null }

type PreparedLoop =
    | { kind: 'disc'; inside: (x: number, y: number) => boolean }
    | { kind: 'path'; pieces: PreparedPiece[]; box: PieceBounds | null; rows: RowIndex | null };

/**
 * A loop's pieces by horizontal strip: each piece in every strip its `y`
 * bounds (or sampled rows) meet, a piece with neither in every strip.
 */
interface RowIndex { y0: number; h: number; strips: PreparedPiece[][] }

/** Pieces a loop has before its pieces are indexed by strip. */
const ROW_INDEX_MIN_PIECES = 64;

/** Strip entries per piece, on average, a finer row index may hold ({@link rowIndex}). */
const ROW_INDEX_COPIES = 16;

function rowIndex(pieces: PreparedPiece[]): RowIndex | null {
    let y0 = Infinity, y1 = -Infinity;
    const yRange = (e: PreparedPiece) => (e.box ? { lo: e.box.y0, hi: e.box.y1 } : e.rowsY);
    for (const e of pieces) {
        const r = yRange(e);
        if (r) { y0 = Math.min(y0, r.lo); y1 = Math.max(y1, r.hi); }
    }
    if (!(y1 > y0) || !Number.isFinite(y1 - y0)) return null;
    // The strip count with the fewest pieces per strip on average (the
    // pieces a query reads), among a few, as long as the copies stay
    // within ROW_INDEX_COPIES per piece: a plate's outline of 2,916 pieces
    // (ABC 00060833) read ~200 pieces a query at √N strips.
    const entries = (n: number) => {
        const hh = (y1 - y0) / n;
        let sum = 0;
        for (const e of pieces) {
            const r = yRange(e);
            sum += r ? Math.min(n - 1, Math.max(0, Math.floor((r.hi - y0) / hh))) - Math.min(n - 1, Math.max(0, Math.floor((r.lo - y0) / hh))) + 3 : n;
        }
        return sum;
    };
    let n = Math.ceil(Math.sqrt(pieces.length));
    let reads = entries(n) / n;
    for (const div of [8, 4, 2]) {
        const m = Math.ceil(pieces.length / div);
        if (m <= n) continue;
        const sum = entries(m);
        if (sum <= ROW_INDEX_COPIES * pieces.length && sum / m < reads) { n = m; reads = sum / m; }
    }
    const h = (y1 - y0) / n;
    const strips: RowIndex['strips'] = Array.from({ length: n }, () => []);
    const stripOf = (y: number) => Math.min(n - 1, Math.max(0, Math.floor((y - y0) / h)));
    for (const e of pieces) {
        // Strips are closed: a piece ending on a strip line is in both.
        const r = yRange(e);
        const lo = r ? stripOf(r.lo) : 0, hi = r ? stripOf(r.hi) : n - 1;
        for (let k = Math.max(0, lo - 1); k <= Math.min(n - 1, hi + 1); k++) strips[k].push(e);
    }
    return { y0, h, strips };
}

/**
 * {@link pieceBounds}, kept per piece: a piece is not changed once read.
 * @internal
 */
export function pieceBox(p: Piece2): PieceBounds | null {
    let b = PIECE_BOXES.get(p);
    if (b === undefined) { b = pieceBounds(p); PIECE_BOXES.set(p, b); }
    return b;
}
const PIECE_BOXES = new WeakMap<Piece2, PieceBounds | null>();

function prepareLoop(loop: Loop2): PreparedLoop {
    if (loop.kind === 'disc') return loop;
    const pieces: PreparedPiece[] = loop.pieces.map((p) => {
        const box = pieceBounds(p);
        // Kept now, kept for good (`keepPieceTransitions` only adds).
        const rowsY = !box && p.kind === 'fn' && KEPT_TRANSITIONS.has(p) ? sampledRows(p) : null;
        return { p, box, rowsY };
    });
    // The loop's bounds, when every piece has bounds.
    let box: PieceBounds | null = pieces.length > 0 ? { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity } : null;
    for (const { box: b } of pieces) {
        if (!b || !box) { box = null; break; }
        box.x0 = Math.min(box.x0, b.x0); box.x1 = Math.max(box.x1, b.x1);
        box.y0 = Math.min(box.y0, b.y0); box.y1 = Math.max(box.y1, b.y1);
    }
    const rows = pieces.length >= ROW_INDEX_MIN_PIECES ? rowIndex(pieces) : null;
    return { kind: 'path', pieces, box, rows };
}

/**
 * {@link loopContains} on a prepared loop: a piece whose bounds lie wholly
 * below or wholly on and above the ray's line has no change of side along
 * it, and one wholly to the left of the point has none to its right, so
 * neither is read. One wholly to the right counts by its ends' sides
 * alone (the parity of its changes, all to the right), so its roots are
 * not solved. Every other piece is read exactly as `loopContains` reads
 * it, so the answer is the same.
 */
function preparedLoopContains(loop: PreparedLoop, x: number, y: number): boolean {
    if (loop.kind === 'disc') return loop.inside(x, y);
    // Off the loop's bounds every piece is skipped below or counted by its
    // ends alone (wholly right of the point), and a closed loop's ends
    // change side an even number of times: outside, without the walk (a
    // face with a few hundred holes, ABC 00066881).
    const lb = loop.box;
    if (lb && (lb.y1 < y || lb.y0 > y || lb.x1 < x || lb.x0 > x)) return false;
    // Only the pieces whose `y` bounds can hold the ray's line (the others
    // are skipped below anyway).
    const rows = loop.rows;
    const pieces = rows && Number.isFinite(y) ? rows.strips[Math.min(rows.strips.length - 1, Math.max(0, Math.floor((y - rows.y0) / rows.h)))] : loop.pieces;
    let count = 0;
    for (const { p, box, rowsY } of pieces) {
        if (box && (box.y1 < y || box.y0 > y || box.x1 < x)) continue;
        if (rowsY && Number.isFinite(y) && (y <= rowsY.lo || y > rowsY.hi)) continue;
        // Wholly right of the point: every change of side counts, and
        // their number is odd exactly when the ends are on two sides.
        if (box && box.x0 > x) count += +(p.a[1] >= y !== p.b[1] >= y);
        else count += crossingsRightOf(p, y, x);
    }
    return count % 2 === 1;
}

/**
 * {@link regionContains} for many queries on one region: the pieces'
 * bounds are read once, and a piece the query's ray cannot cross is not
 * read. Same answers as `regionContains` (the pruning only skips pieces
 * with nothing to count). ADR-118's interior-sample search asks hundreds
 * of thousands of containment queries of one region.
 * @internal
 */
export function preparedRegionContains(r: Region): (x: number, y: number) => boolean {
    const outer = r.outer ? prepareLoop(r.outer) : null;
    const holes = r.holes.map(prepareLoop);
    const holeRows = holes.length >= HOLE_INDEX_MIN ? holeIndex(holes) : null;
    const inLoop = (loop: PreparedLoop, x: number, y: number): boolean => r.period === null
        ? preparedLoopContains(loop, x, y)
        : preparedLoopContains(loop, x, y) || preparedLoopContains(loop, x - r.period, y) || preparedLoopContains(loop, x + r.period, y);
    return (x0, y) => {
        if (!regionInDomain(r, x0, y, PARAM_EPS)) return false;
        // A loop walked round a closed band may run a period to either side of the domain, so a foot
        // found past the seam is brought into the domain first: one period either way then reaches every loop.
        const x = r.period !== null && r.domain && (x0 < r.domain.x0 || x0 > r.domain.x1) ? x0 - r.period * Math.floor((x0 - r.domain.x0) / r.period) : x0;
        if (outer && !inLoop(outer, x, y)) return false;
        const near = holeRows && Number.isFinite(y)
            ? holeRows.strips[Math.min(holeRows.strips.length - 1, Math.max(0, Math.floor((y - holeRows.y0) / holeRows.h)))]
            : holes;
        for (const h of near) if (inLoop(h, x, y)) return false;
        return true;
    };
}

/** Holes a region has before its holes are indexed by strip. */
const HOLE_INDEX_MIN = 32;

/**
 * A region's holes by horizontal strip, as {@link rowIndex} has a loop's
 * pieces: each hole with bounds in every strip its `y` bounds meet (a
 * point off a hole's bounds is outside it, `preparedLoopContains`), a hole
 * without bounds (a disc, a piece with none) in every strip. A period only
 * shifts `x`, so the strips hold for the shifted queries too. A face
 * with a few hundred holes (ABC 00066881) read every hole per query.
 */
function holeIndex(holes: PreparedLoop[]): { y0: number; h: number; strips: PreparedLoop[][] } | null {
    let y0 = Infinity, y1 = -Infinity;
    for (const l of holes) if (l.kind === 'path' && l.box) { y0 = Math.min(y0, l.box.y0); y1 = Math.max(y1, l.box.y1); }
    const n = Math.ceil(Math.sqrt(holes.length));
    const h = (y1 - y0) / n;
    if (!(h > 0) || !Number.isFinite(h)) return null;
    const strips: PreparedLoop[][] = Array.from({ length: n }, () => []);
    const stripOf = (y: number) => Math.min(n - 1, Math.max(0, Math.floor((y - y0) / h)));
    for (const l of holes) {
        if (l.kind !== 'path' || !l.box) { for (const s of strips) s.push(l); continue; }
        // Strips are closed, with one strip of margin, as `rowIndex` keeps them.
        for (let i = Math.max(0, stripOf(l.box.y0) - 1); i <= Math.min(n - 1, stripOf(l.box.y1) + 1); i++) strips[i].push(l);
    }
    return { y0, h, strips };
}

/**
 * Where the region's boundary crosses the line `p0 + λ·d`, `λ ∈ [λ0, λ1]`:
 * every piece's crossings, every disc's (by bisection on its test), the
 * domain's edges. Returned as sorted `λ` values strictly inside the range.
 * @internal
 */
export function regionLineCrossings(r: Region, p0: P2, d: P2, lam0: number, lam1: number): number[] {
    const dd = d[0] * d[0] + d[1] * d[1];
    const out: number[] = [];
    const shifts = r.period === null ? [0] : [0, -r.period, r.period];
    const lamOf = (x: number, y: number, shift: number) => ((x - shift - p0[0]) * d[0] + (y - p0[1]) * d[1]) / dd;
    for (const loop of [...(r.outer ? [r.outer] : []), ...r.holes]) {
        for (const shift of shifts) {
            const base: P2 = [p0[0] + shift, p0[1]];
            if (loop.kind === 'disc') {
                const inside = (lam: number) => loop.inside(base[0] + lam * d[0], base[1] + lam * d[1]);
                const ss = sampledTransitions((s) => [lam0 + s * (lam1 - lam0), 0], (pt) => inside(pt[0]));
                for (const s of ss) out.push(s[0]);
                continue;
            }
            const q: Implicit2 = { kind: 'line', n: [-d[1], d[0]], c: d[1] * base[0] - d[0] * base[1] };
            for (const p of loop.pieces) for (const t of pieceTransitions(p, q)) out.push(lamOf(t[0], t[1], shift));
        }
    }
    const dm = r.domain;
    if (dm) {
        if (d[0] !== 0 && r.period === null) for (const x of [dm.x0, dm.x1]) out.push((x - p0[0]) / d[0]);
        if (d[1] !== 0) for (const y of [dm.y0, dm.y1]) out.push((y - p0[1]) / d[1]);
    }
    return [...new Set(out.filter((l) => l > lam0 && l < lam1))].sort((a, b) => a - b);
}

/**
 * Where the line `p0 + λ·d` runs along the region's boundary: the `λ`
 * intervals of the straight pieces whose two ends both lie within `tol`
 * of the line (overlapping or touching intervals merged). On such a
 * piece the line's side of the boundary is rounding noise: the
 * crossings found there, and the containment test, are whatever the last
 * bit of the line's frame says. The face is closed, so a stretch along
 * its boundary is on it; {@link regionLineClip} reads it so.
 * @internal
 */
function regionLineAlong(r: Region, p0: P2, d: P2, tol: number): Array<[number, number]> {
    const dd = d[0] * d[0] + d[1] * d[1];
    if (!(dd > 0)) return [];
    const len = Math.sqrt(dd);
    const shifts = r.period === null ? [0] : [0, -r.period, r.period];
    const raw: Array<[number, number]> = [];
    for (const loop of [...(r.outer ? [r.outer] : []), ...r.holes]) {
        if (loop.kind !== 'path') continue;
        for (const p of loop.pieces) {
            if (p.kind !== 'seg') continue;
            for (const shift of shifts) {
                const off = (q: P2) => Math.abs((q[0] - shift - p0[0]) * d[1] - (q[1] - p0[1]) * d[0]) / len;
                if (!(off(p.a) <= tol && off(p.b) <= tol)) continue;
                const lam = (q: P2) => ((q[0] - shift - p0[0]) * d[0] + (q[1] - p0[1]) * d[1]) / dd;
                const la = lam(p.a), lb = lam(p.b);
                raw.push(la <= lb ? [la, lb] : [lb, la]);
            }
        }
    }
    raw.sort((x, y) => x[0] - y[0]);
    const tl = tol / len;
    const out: Array<[number, number]> = [];
    for (const iv of raw) {
        const last = out.at(-1);
        if (last && iv[0] <= last[1] + tl) last[1] = Math.max(last[1], iv[1]);
        else out.push([iv[0], iv[1]]);
    }
    return out;
}

/**
 * The line `p0 + λ·d`, `λ ∈ [λ0, λ1]`, against the region, reading a
 * stretch that runs along the boundary (within `tol`,
 * {@link regionLineAlong}) as on the face: its crossings are
 * {@link regionLineCrossings} with those found along such a stretch
 * replaced by the stretch's two ends, and `inside` holds on it as well as
 * inside the region. Without a stretch along the boundary, the crossings
 * and the containment test are {@link regionLineCrossings} and
 * {@link regionContains} unchanged.
 * @internal
 */
export function regionLineClip(
    r: Region, p0: P2, d: P2, lam0: number, lam1: number, tol: number,
): { cuts: number[]; inside: (lam: number) => boolean; along: Array<[number, number]> } {
    const along = regionLineAlong(r, p0, d, tol);
    const contains = (lam: number) => regionContains(r, p0[0] + lam * d[0], p0[1] + lam * d[1]);
    const raw = regionLineCrossings(r, p0, d, lam0, lam1);
    if (along.length === 0) return { cuts: raw, inside: contains, along };
    const tl = tol / hypot2(d[0], d[1]);
    const near = (lam: number) => along.some(([a, b]) => lam >= a - tl && lam <= b + tl);
    const cuts = raw.filter((l) => !near(l));
    for (const [a, b] of along) for (const l of [a, b]) if (l > lam0 && l < lam1) cuts.push(l);
    return {
        cuts: [...new Set(cuts)].sort((x, y) => x - y),
        inside: (lam) => near(lam) || contains(lam),
        along,
    };
}

/**
 * Where the region's boundary crosses the circle `|p − c| = r` (a flat
 * face's plane frame; no domain, no period). Points, not parameters: the
 * caller reads its own curve's parameter off each.
 * @internal
 */
export function regionCircleCrossings(r: Region, c: P2, radius: number): P2[] {
    const q: Implicit2 = { kind: 'circle', c, r: radius };
    const out: P2[] = [];
    for (const loop of [...(r.outer ? [r.outer] : []), ...r.holes]) {
        if (loop.kind === 'disc') {
            const ss = sampledTransitions(
                (s) => [c[0] + radius * libm.cos(TWO_PI * s), c[1] + radius * libm.sin(TWO_PI * s)],
                (pt) => loop.inside(pt[0], pt[1]),
            );
            out.push(...ss);
            continue;
        }
        for (const p of loop.pieces) out.push(...pieceTransitions(p, q));
    }
    return out;
}
