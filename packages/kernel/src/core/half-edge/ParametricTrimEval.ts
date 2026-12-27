/**
 * ADR-006 addendum — evaluating a half-edge's trim curve
 * (`ParametricTrim.ts`) and placing the half-edge's points on its face's
 * surface by it. Lazy: imported by the `trimmed-patch` implementation
 * (`TrimmedPatch.ts`) and the exact pick, never by first paint.
 *
 * A point of the half-edge's 3D curve is placed at the trim's own
 * parameter nearest it, measured through the surface (`S(trim(s))`): the
 * ring a face's loops make in `(u, v)` then lies ON the source's trim
 * curves, so two loops the source keeps apart in `(u, v)` stay apart, on
 * any surface (a saddle, a fold), with no search of the surface. The ends
 * are the trim's ends, exactly.
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import type { ParametricTrimCurve, ParametricTrimPiece } from './ParametricTrim';
import type { GridSurfaceValue } from '../math/GridSurface';
import { gridSurfaceEval } from '../math/GridSurface';
import type { SurfaceEval } from '../math/CurveSurfaceSolve';
import { surfacePointInto } from '../math/SurfaceEvalInto';
import { TOLERANCES } from '../math/KernelTolerances';
import { FLOAT64_EPSILON, PARAM_RESOLUTION } from '../math/tolerances/basis';

/**
 * `(u, v)` in the surface's own parameters.
 * @internal
 */
export type TrimPoint = [number, number];

/** A piece at its own parameter `t ∈ [0, 1]` (rational Bernstein form).
 * @internal */
export function trimPieceAt(p: ParametricTrimPiece, t: number): TrimPoint {
    return trimPieceInto(p, t, [0, 0]);
}

/** {@link trimPieceAt} into `out`, term for term the same sums. */
function trimPieceInto(p: ParametricTrimPiece, t: number, out: TrimPoint): TrimPoint {
    const s = 1 - t;
    const c = p.controls, wt = p.weights;
    const k0 = s * s * s * wt[0], k1 = 3 * s * s * t * wt[1], k2 = 3 * s * t * t * wt[2], k3 = t * t * t * wt[3];
    let u = 0, v = 0, w = 0;
    u += k0 * c[0][0]; v += k0 * c[0][1]; w += k0;
    u += k1 * c[1][0]; v += k1 * c[1][1]; w += k1;
    u += k2 * c[2][0]; v += k2 * c[2][1]; w += k2;
    u += k3 * c[3][0]; v += k3 * c[3][1]; w += k3;
    out[0] = u / w;
    out[1] = v / w;
    return out;
}

/** The trim at `s ∈ [0, 1]`, each piece an equal share of it.
 * @internal */
export function trimAt(trim: ParametricTrimCurve, s: number): TrimPoint {
    return trimAtInto(trim, s, [0, 0]);
}

/** {@link trimAt} into `out`. */
function trimAtInto(trim: ParametricTrimCurve, s: number, out: TrimPoint): TrimPoint {
    const n = trim.pieces.length;
    const x = Math.min(1, Math.max(0, s)) * n;
    const k = Math.min(n - 1, Math.floor(x));
    return trimPieceInto(trim.pieces[k], x - k, out);
}

/** The golden section's cut, `(3 − √5) / 2`: where each inner point of a bracket stands from its nearer end, in brackets. */
const GOLDEN_CUT = (3 - Math.sqrt(5)) / 2;

/** Samples per piece the nearest-parameter search starts from. */
const SEARCH_PER_PIECE = 16;

/**
 * The half-edge's trim, when it has one that its face's surface `g` can
 * use: the face is a `trimmed-patch` on `g`, and the trim's ends map onto
 * the half-edge's vertices (an edit that moved a vertex, or a trim left
 * from another surface, is not read). `null` otherwise. `evalOf` reads
 * the surface's evaluator ({@link usableTrims} looks it up once a loop).
 * @internal
 */
export function usableTrim(he: HalfEdge, g: GridSurfaceValue, evalOf: (g: GridSurfaceValue) => SurfaceEval = gridSurfaceEval): ParametricTrimCurve | null {
    const trim = he.paramTrim;
    if (!trim || !he.twin) return null;
    const fs = he.face?.surface;
    if (!fs || fs.kind !== 'trimmed-patch' || fs.patch !== g) return null;
    const surf = evalOf(g);
    const tol = trimEndTolerance(trim, surf.scale);
    const a = trimAt(trim, 0), b = trimAt(trim, 1);
    if (!(surf.point(a[0], a[1]).distanceTo(he.twin.vertex.position) <= tol)) return null;
    if (!(surf.point(b[0], b[1]).distanceTo(he.vertex.position) <= tol)) return null;
    return trim;
}

/**
 * {@link usableTrim} of each half-edge of a loop, the surface's evaluator
 * looked up at most once for all of them: a lookup compares every number
 * of the surface (ABC 00062345: 6.5% of a run, once per loop edge).
 * @internal
 */
export function usableTrims(loop: readonly HalfEdge[], g: GridSurfaceValue): Array<ParametricTrimCurve | null> {
    let surf: SurfaceEval | undefined;
    const once = (x: GridSurfaceValue): SurfaceEval => (surf ??= gridSurfaceEval(x));
    return loop.map((he) => usableTrim(he, g, once));
}

/**
 * Drop the trims, of the edges ending at a vertex of `at` or of every edge,
 * that no longer end at the half-edge's vertices: a cut or a join moved a
 * vertex onto the other solid's by more than the trim's own tolerance. Such a trim is not read
 * ({@link usableTrim}); without it the edge is read by its curve, and rule
 * 27 judges that. Returns how many were dropped.
 * @internal
 */
export function dropStaleTrims(mesh: HalfEdgeMesh, at?: ReadonlySet<string>): number {
    let n = 0;
    for (const h of mesh.halfEdges.values()) {
        const s = h.paramTrim ? h.face?.surface : undefined;
        if (s?.kind !== 'trimmed-patch' || (at && !at.has(h.vertex.id) && !(h.twin && at.has(h.twin.vertex.id)))) continue;
        if (!usableTrim(h, s.patch)) { h.paramTrim = undefined; n++; }
    }
    return n;
}

/**
 * How far the surface's image of a trim's end may stand from the vertex
 * it ends at: twice the trim's tolerance (the vertex is within it of the
 * edge's curve, and the curve within it of the image), and never less
 * than a micro-fraction of the surface's size.
 * @internal
 */
export function trimEndTolerance(trim: ParametricTrimCurve, scale: number): number {
    return 2 * trim.tolerance + TOLERANCES.paramTrimEndRel * scale;
}

/** The trim sampled for the nearest-parameter search: parameters and their images. */
function trimSamples(surf: SurfaceEval, trim: ParametricTrimCurve): { ss: number[]; ps: Vector3[] } {
    const n = trim.pieces.length * SEARCH_PER_PIECE;
    const ss: number[] = [], ps: Vector3[] = [];
    for (let i = 0; i <= n; i++) {
        const s = i / n;
        const q = trimAt(trim, s);
        ss.push(s);
        ps.push(surf.point(q[0], q[1]));
    }
    return { ss, ps };
}

/**
 * The trim's parameter nearest `p` through the surface, from sample
 * `from` on, and the nearest sample (where the next search may start).
 */
function nearestTrimParam(
    surf: SurfaceEval, trim: ParametricTrimCurve,
    { ss, ps }: { ss: number[]; ps: Vector3[] }, p: Vector3, from: number,
): { s: number; bi: number } {
    const n = ss.length - 1;
    let bi = from, bd = Infinity;
    for (let i = from; i <= n; i++) {
        const d = ps[i].distanceToSquared(p);
        if (d < bd) { bd = d; bi = i; }
    }
    // Golden-section on the bracket either side of the nearest sample.
    let lo = ss[Math.max(from, bi - 1)], hi = ss[Math.min(n, bi + 1)];
    // Each step reads the trim and the surface into this search's own
    // scratch: the search is the trim-parameter hot loop (80 reads a point).
    const q: TrimPoint = [0, 0], sp = new Vector3();
    const at = (s: number) => { trimAtInto(trim, s, q); return surfacePointInto(surf, q[0], q[1], sp).distanceToSquared(p); };
    // Each step keeps the inner point it did not discard, with its read:
    // one surface read a step, not two (the search was most of an
    // import's time on ABC 00069286). Forty steps narrow the bracket as
    // before, by the golden ratio each.
    let m1 = lo + (hi - lo) * GOLDEN_CUT, m2 = hi - (hi - lo) * GOLDEN_CUT;
    let f1 = at(m1), f2 = at(m2);
    for (let it = 0; it < 40 && hi - lo > FLOAT64_EPSILON * Math.max(1, Math.abs(hi)); it++) {
        if (f1 < f2) {
            hi = m2; m2 = m1; f2 = f1;
            m1 = lo + (hi - lo) * GOLDEN_CUT; f1 = at(m1);
        } else {
            lo = m1; m1 = m2; f1 = f2;
            m2 = hi - (hi - lo) * GOLDEN_CUT; f2 = at(m2);
        }
    }
    return { s: (lo + hi) / 2, bi };
}

/**
 * The `(u, v)` of points along a half-edge, in order from its origin: the
 * trim's parameter nearest each through the surface, never going back
 * along the trim; the first and last points are the trim's ends.
 * @internal
 */
export function trimUVsOf(g: GridSurfaceValue, trim: ParametricTrimCurve, pts: readonly Vector3[]): TrimPoint[] {
    const surf = gridSurfaceEval(g);
    const key = pointsKey(pts);
    const list = TRIM_UVS.get(trim) ?? [];
    const hit = list.find((e) => e.surf === surf && sameNumbers(e.key, key));
    if (hit) return hit.uv.map((q) => [q[0], q[1]]);
    const uv = keptTrimUVs(surf, trim, key) ?? keepTrimUVs(surf, trim, key, searchTrimUVs(surf, trim, pts));
    if (list.length >= TRIM_UVS_KEPT) list.shift();
    list.push({ surf, key, uv: uv.map((q) => [q[0], q[1]]) });
    TRIM_UVS.set(trim, list);
    return uv;
}

/**
 * {@link trimUVsOf}'s answers, kept per trim (a trim is a value: an edit
 * that changes one makes a new one) while its surface reads the same
 * (`gridSurfaceEval` keeps one evaluator per surface while every number
 * of it is the same) and the points are the same numbers. Each point is
 * a search along the trim of some eighty surface evaluations, and an
 * edge is placed again by every tessellation and every check of its
 * face: an edit's check measures the whole solid, and a closed band's
 * reach (`ClosedBandReach.ts`) is twenty checks.
 */
const TRIM_UVS = new WeakMap<ParametricTrimCurve, Array<{ surf: SurfaceEval; key: Float64Array; uv: TrimPoint[] }>>();

/** Answers {@link TRIM_UVS} keeps per trim: an edge read at a few chord budgets. */
const TRIM_UVS_KEPT = 4;

/**
 * The same answers kept by value: the surface's evaluator (one per
 * surface's numbers, in any mesh), the trim's numbers and the points'.
 * A copy of a document (`fromJSON`, a Boolean's operands, an edit's
 * snapshot) makes new trim objects with the same numbers, which
 * {@link TRIM_UVS} cannot see: on NIST FTC 10 and CTC 04 seven in ten of
 * its misses had been answered before for a copy. The search reads the
 * surface, the trim's pieces and the points only, so the answer is the
 * same. Most recently used last; the oldest goes past
 * {@link TRIM_UVS_BY_VALUE_NUMBERS}. An entry holds the evaluator's serial,
 * not the evaluator, so it keeps no surface alive.
 */
const TRIM_UVS_BY_VALUE = new Map<number, Array<{ surf: number; trim: Float64Array; key: Float64Array; uv: Float64Array }>>();
let trimUVsByValueNumbers = 0;

/**
 * Numbers {@link TRIM_UVS_BY_VALUE} keeps (points and answers, 32 MB):
 * thousands of edges, a large part's at a few chord budgets.
 */
const TRIM_UVS_BY_VALUE_NUMBERS = 1 << 22;

const SURF_SERIALS = new WeakMap<SurfaceEval, number>();
let nextSurfSerial = 1;

function surfSerial(surf: SurfaceEval): number {
    let n = SURF_SERIALS.get(surf);
    if (n === undefined) SURF_SERIALS.set(surf, n = nextSurfSerial++);
    return n;
}

const HASH_F64 = new Float64Array(1);
const HASH_U32 = new Uint32Array(HASH_F64.buffer);

function hashNumbers(h: number, xs: Float64Array): number {
    for (let i = 0; i < xs.length; i++) {
        HASH_F64[0] = xs[i];
        h = Math.imul(h ^ HASH_U32[0], 0x01000193);
        h = Math.imul(h ^ HASH_U32[1], 0x01000193);
    }
    return h >>> 0;
}

function trimUVsHash(surf: number, trim: Float64Array, key: Float64Array): number {
    return hashNumbers(hashNumbers(Math.imul(0x811c9dc5 ^ surf, 0x01000193), trim), key);
}

function keptTrimUVs(surf: SurfaceEval, trim: ParametricTrimCurve, key: Float64Array): TrimPoint[] | null {
    const s = surfSerial(surf), t = trimNumbers(trim);
    const h = trimUVsHash(s, t, key);
    const list = TRIM_UVS_BY_VALUE.get(h);
    const hit = list?.find((e) => e.surf === s && sameBits(e.trim, t) && sameBits(e.key, key));
    if (!hit) return null;
    // Most recently used: to the back.
    TRIM_UVS_BY_VALUE.delete(h);
    TRIM_UVS_BY_VALUE.set(h, list!);
    const out: TrimPoint[] = [];
    for (let i = 0; i < hit.uv.length; i += 2) out.push([hit.uv[i], hit.uv[i + 1]]);
    return out;
}

function keepTrimUVs(surf: SurfaceEval, trim: ParametricTrimCurve, key: Float64Array, uv: TrimPoint[]): TrimPoint[] {
    const s = surfSerial(surf), t = trimNumbers(trim);
    const h = trimUVsHash(s, t, key);
    const flat = new Float64Array(2 * uv.length);
    uv.forEach((q, i) => { flat[2 * i] = q[0]; flat[2 * i + 1] = q[1]; });
    const entry = { surf: s, trim: t, key, uv: flat };
    const list = TRIM_UVS_BY_VALUE.get(h);
    if (list) list.push(entry); else TRIM_UVS_BY_VALUE.set(h, [entry]);
    trimUVsByValueNumbers += key.length + flat.length;
    while (trimUVsByValueNumbers > TRIM_UVS_BY_VALUE_NUMBERS && TRIM_UVS_BY_VALUE.size > 1) {
        const [oldest, l] = TRIM_UVS_BY_VALUE.entries().next().value!;
        TRIM_UVS_BY_VALUE.delete(oldest);
        for (const e of l) trimUVsByValueNumbers -= e.key.length + e.uv.length;
    }
    return uv;
}

/**
 * A trim's numbers, in order: what the search along it reads (its
 * pieces), not its tolerance. Kept per trim (a trim is a value).
 * @internal
 */
function trimNumbers(trim: ParametricTrimCurve): Float64Array {
    let out = TRIM_NUMBERS.get(trim);
    if (out) return out;
    out = new Float64Array(1 + 12 * trim.pieces.length);
    let k = 0;
    out[k++] = trim.pieces.length;
    for (const p of trim.pieces) {
        for (let i = 0; i < 4; i++) { out[k++] = p.controls[i][0]; out[k++] = p.controls[i][1]; out[k++] = p.weights[i]; }
    }
    TRIM_NUMBERS.set(trim, out);
    return out;
}

const TRIM_NUMBERS = new WeakMap<ParametricTrimCurve, Float64Array>();

/**
 * The same trim by value: the same object, or pieces with the same
 * numbers bit for bit (a copy's). Both `null` is the same.
 * @internal
 */
export function sameTrimValue(a: ParametricTrimCurve | null, b: ParametricTrimCurve | null): boolean {
    if (a === b) return true;
    if (!a || !b) return false;
    return sameBits(trimNumbers(a), trimNumbers(b));
}

function pointsKey(pts: readonly Vector3[]): Float64Array {
    const out = new Float64Array(3 * pts.length);
    pts.forEach((p, i) => { out[3 * i] = p.x; out[3 * i + 1] = p.y; out[3 * i + 2] = p.z; });
    return out;
}

/** Equal numbers, `NaN` matching `NaN`. */
function sameNumbers(a: Float64Array, b: Float64Array): boolean {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i] && !(a[i] !== a[i] && b[i] !== b[i])) return false;
    return true;
}

/** The same numbers bit for bit (`Object.is`): `-0` is not `0`. */
function sameBits(a: Float64Array, b: Float64Array): boolean {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false;
    return true;
}

function searchTrimUVs(surf: SurfaceEval, trim: ParametricTrimCurve, pts: readonly Vector3[]): TrimPoint[] {
    const samples = trimSamples(surf, trim);
    const out: TrimPoint[] = [];
    let from = 0;
    pts.forEach((p, k) => {
        if (k === 0) { out.push(trimAt(trim, 0)); return; }
        if (k === pts.length - 1) { out.push(trimAt(trim, 1)); return; }
        const { s, bi } = nearestTrimParam(surf, trim, samples, p, from);
        from = Math.max(from, bi - 1);
        out.push(trimAt(trim, s));
    });
    return out;
}

/** A piece cut at its own `t` (de Casteljau on the homogeneous controls). */
function splitTrimPiece(p: ParametricTrimPiece, t: number): [ParametricTrimPiece, ParametricTrimPiece] {
    let row = p.controls.map((q, i) => [q[0] * p.weights[i], q[1] * p.weights[i], p.weights[i]]);
    const left = [row[0]], right = [row[3]];
    while (row.length > 1) {
        row = row.slice(1).map((q, i) => q.map((x, k) => row[i][k] + (x - row[i][k]) * t));
        left.push(row[0]);
        right.unshift(row[row.length - 1]);
    }
    const piece = (h: number[][]): ParametricTrimPiece => ({
        controls: h.map((q) => [q[0] / q[2], q[1] / q[2]] as const) as unknown as ParametricTrimPiece['controls'],
        weights: h.map((q) => q[2]) as unknown as ParametricTrimPiece['weights'],
    });
    return [piece(left), piece(right)];
}

/**
 * A trim cut in two where its image through the surface is nearest `p`
 * (the vertex `splitEdge` adds): the run up to `p` and the run from it,
 * each keeping the trim's tolerance, so neither grows (ADR-041 amendment
 * 2026-10-20). `null` when `p` is not within the trim's end tolerance of
 * that image, or is at one of its ends: the caller drops the trim.
 * @internal
 */
export function splitTrimAt(g: GridSurfaceValue, trim: ParametricTrimCurve, p: Vector3): [ParametricTrimCurve, ParametricTrimCurve] | null {
    const surf = gridSurfaceEval(g);
    const { s } = nearestTrimParam(surf, trim, trimSamples(surf, trim), p, 0);
    const q = trimAt(trim, s);
    if (!(surf.point(q[0], q[1]).distanceTo(p) <= trimEndTolerance(trim, surf.scale))) return null;
    if (s <= PARAM_RESOLUTION || s >= 1 - PARAM_RESOLUTION) return null;
    const n = trim.pieces.length;
    const x = s * n, k = Math.min(n - 1, Math.floor(x)), t = x - k;
    const whole = (a: readonly ParametricTrimPiece[], b: readonly ParametricTrimPiece[]): [ParametricTrimCurve, ParametricTrimCurve] => [
        { type: trim.type, pieces: a, tolerance: trim.tolerance },
        { type: trim.type, pieces: b, tolerance: trim.tolerance },
    ];
    // At a joint between two pieces: no piece is cut.
    if (t <= PARAM_RESOLUTION) return whole(trim.pieces.slice(0, k), trim.pieces.slice(k));
    if (t >= 1 - PARAM_RESOLUTION) return whole(trim.pieces.slice(0, k + 1), trim.pieces.slice(k + 1));
    const [l, r] = splitTrimPiece(trim.pieces[k], t);
    return whole([...trim.pieces.slice(0, k), l], [r, ...trim.pieces.slice(k + 1)]);
}

/**
 * The largest distance between points of the half-edge's 3D curve and
 * the surface's image of its trim (each point against the nearest image),
 * for the validator.
 * @internal
 */
export function trimDeviation(g: GridSurfaceValue, trim: ParametricTrimCurve, pts: readonly Vector3[]): number {
    const surf = gridSurfaceEval(g);
    const uv = trimUVsOf(g, trim, pts);
    let worst = 0;
    pts.forEach((p, i) => { worst = Math.max(worst, surf.point(uv[i][0], uv[i][1]).distanceTo(p)); });
    return worst;
}
