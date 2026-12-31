/**
 * ADR-108 K4 (D6) — the `patch-intersection` edge: the curve a grid-kind
 * surface (a rational bicubic patch, a NURBS surface, a tangent
 * developable) shares with another surface (a rail pair, a plane standing
 * as flat rails, or another grid surface), carried by value. ADR-106's
 * `surface-intersection` edge, generalized to any two surfaces with an
 * evaluator: where that edge follows its spans by a held ruling
 * parameter (both of its surfaces are ruled), this one follows them the
 * way the K3.2 march does — between two chart nodes the four parameters
 * are interpolated and Newton returns the point onto BOTH surfaces in the
 * plane square to the span's chord. Deterministic, and on both surfaces
 * to rounding.
 *
 * The curve's parameter `t ∈ [0, 1]` is uniform across the chart's spans,
 * as `surface-intersection`'s is. The chart's node points are stored on
 * the curve (`points`), so a document reads and draws without this
 * module (the eager samplers fall back to the polyline through them).
 *
 * Lazy: registered as `DEVELOPED_ARC_IMPL.patchIntersection`.
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import type { PatchIntersectionCurve, PatchIntersectionSurface } from './EdgeCurve';
import { gridSurfaceEval } from '../math/GridSurface';
import { projectToSurface, railPairSurface, type SurfaceEval } from '../math/CurveSurfaceSolve';
import { TOLERANCES } from '../math/KernelTolerances';
import { railPairIsClosed } from '../math/RailPairEval';
import type { PatchIntersectionImpl } from './PatchIntersectionCore';
import { FLOAT64_EPSILON } from '../math/tolerances/basis';
import { surfacePartialsInto, surfacePointInto } from '../math/SurfaceEvalInto';
import { vertexCheckBand } from './TouchBand';
import { heldChecked, holdChecked } from '../math/FaceModelHold';

/** A surface of the curve as an evaluator.
 * @internal */
export function patchIntersectionSurfaceEval(s: PatchIntersectionSurface): SurfaceEval {
    return 'grid' in s ? gridSurfaceEval(s.grid) : railPairSurface(s.rails, false);
}

interface Prepared {
    /** The curve's node parameters and node points as read when prepared (see {@link sameAsPrepared}). */
    sig: Float64Array;
    A: SurfaceEval;
    B: SurfaceEval;
    /** Each surface is a closed band: its `u` is read on by whole turns, never off its domain. */
    closedA: boolean;
    closedB: boolean;
    scale: number;
    /**
     * The span points already solved, by span and fraction: the solve is
     * deterministic in `(k, lam)`, and a curve's readers (the samplers,
     * the curve–curve solve, the trim region's bisection) ask the same
     * parameters again and again. At most {@link SPAN_MEMO_POINTS}.
     */
    memo: Map<number, Map<number, SpanNode | null>>;
    memoSize: number;
    /**
     * The last {@link RECENT_SPAN_POINTS} solves once the memo is full, by
     * `(k, lam)`: a solve onto a surface read through this curve (a ruled
     * wall's rail) asks the point and then the partials at one parameter,
     * and the march asks again where it steps back (NIST CTC 02 rc's carve,
     * 2026-11-16: half of 100 million solves repeated one of the last 64).
     */
    recentK: Int32Array;
    recentLam: Float64Array;
    recent: Array<SpanNode | null>;
    recentNext: number;
    /** {@link uniformSamples}' last answer: its count and points. */
    samples: { n: number; points: readonly Vector3[] } | null;
    /** {@link clearOf}'s dense polyline and reach, made on first ask. */
    reach: Reach | null;
}

type SpanNode = { point: Vector3; x: [number, number, number, number] };

/**
 * Solved span points a prepared curve keeps; past that, points are solved
 * afresh.
 * @internal
 */
const SPAN_MEMO_POINTS = 2048;

/** Solves a prepared curve keeps past its memo, the oldest dropped first (see `Prepared.recent`). */
const RECENT_SPAN_POINTS = 32;

const prepared = new WeakMap<PatchIntersectionCurve, Prepared>();

/** The curve's nodes and points, in order, as numbers. */
function signature(c: PatchIntersectionCurve): Float64Array {
    const out = new Float64Array(4 * c.nodes.length + 3 * c.points.length);
    let i = 0;
    for (const n of c.nodes) { out[i++] = n[0]; out[i++] = n[1]; out[i++] = n[2]; out[i++] = n[3]; }
    for (const p of c.points) { out[i++] = p.x; out[i++] = p.y; out[i++] = p.z; }
    return out;
}

/**
 * Does the curve still read as when it was prepared: the same nodes and
 * points, number for number (NaN matching NaN). Read in place, with no
 * copy: a curve's evaluator asks this for every point it gives.
 */
function sameAsPrepared(c: PatchIntersectionCurve, sig: Float64Array): boolean {
    const nodes = c.nodes, points = c.points;
    if (sig.length !== 4 * nodes.length + 3 * points.length) return false;
    let i = 0;
    for (let j = 0; j < nodes.length; j++) {
        const n = nodes[j];
        for (let k = 0; k < 4; k++, i++) if (!sameNumber(n[k], sig[i])) return false;
    }
    for (let j = 0; j < points.length; j++) {
        const p = points[j];
        if (!sameNumber(p.x, sig[i]) || !sameNumber(p.y, sig[i + 1]) || !sameNumber(p.z, sig[i + 2])) return false;
        i += 3;
    }
    return true;
}

/** Equal, NaN matching NaN. */
function sameNumber(a: number, b: number): boolean {
    return a === b || (a !== a && b !== b);
}

function prepare(c: PatchIntersectionCurve): Prepared {
    const hit = prepared.get(c);
    // In a scope where faces stand still the curve is read through once (8 million reads in a push's Boolean).
    if (hit && (heldChecked(c) || sameAsPrepared(c, hit.sig))) {
        holdChecked(c);
        return hit;
    }
    const A = patchIntersectionSurfaceEval(c.surfaces[0]);
    const B = patchIntersectionSurfaceEval(c.surfaces[1]);
    const p: Prepared = {
        sig: signature(c), A, B, closedA: closedBand(c.surfaces[0], A), closedB: closedBand(c.surfaces[1], B),
        scale: Math.max(A.scale, B.scale), memo: new Map(), memoSize: 0,
        recentK: new Int32Array(RECENT_SPAN_POINTS).fill(-1), recentLam: new Float64Array(RECENT_SPAN_POINTS),
        recent: new Array<SpanNode | null>(RECENT_SPAN_POINTS).fill(null), recentNext: 0,
        samples: null, reach: null,
    };
    prepared.set(c, p);
    holdChecked(c);
    return p;
}

/** Is `s` a closed band (both rails whole loops), read as {@link railPairIsClosed} on the surface's scale? */
function closedBand(s: PatchIntersectionSurface, e: SurfaceEval): boolean {
    return 'rails' in s && railPairIsClosed(s.rails, TOLERANCES.railSurfaceIncidenceRel * e.scale);
}

/**
 * Gaussian elimination with partial pivoting on the 4 × 5 augmented system
 * in `A` (row-major, overwritten), the step into `out`; `false` when
 * singular or not finite. The operations, and their order, are those of a
 * dense solve on `number[][]`: only the arrays are reused.
 */
function solve4(A: Float64Array, out: Float64Array): boolean {
    const n = 4, w = 5;
    for (let c = 0; c < n; c++) {
        let piv = c;
        for (let i = c + 1; i < n; i++) if (Math.abs(A[i * w + c]) > Math.abs(A[piv * w + c])) piv = i;
        if (!(Math.abs(A[piv * w + c]) > 0)) return false;
        if (piv !== c) {
            for (let j = 0; j < w; j++) { const t = A[c * w + j]; A[c * w + j] = A[piv * w + j]; A[piv * w + j] = t; }
        }
        for (let i = c + 1; i < n; i++) {
            const k = A[i * w + c] / A[c * w + c];
            for (let j = c; j <= n; j++) A[i * w + j] -= k * A[c * w + j];
        }
    }
    for (let i = n - 1; i >= 0; i--) {
        let acc = A[i * w + n];
        for (let j = i + 1; j < n; j++) acc -= A[i * w + j] * out[j];
        out[i] = acc / A[i * w + i];
    }
    for (let i = 0; i < n; i++) if (!Number.isFinite(out[i])) return false;
    return true;
}

/**
 * The point of the curve between nodes `k` and `k + 1` at fraction `lam`:
 * the four parameters interpolated, then Newton on `S_A(u, v) = S_B(s, t)`
 * with the point held in the plane square to the chord through the
 * chord's point at `lam`. `null` when it does not converge.
 */
function spanPoint(c: PatchIntersectionCurve, P: Prepared, k: number, lam: number): Vector3 | null {
    return keptSpanNode(c, P, k, lam)?.point.clone() ?? null;
}

/** {@link spanPoint} with the node's four parameters (a copy of the kept solve). */
function spanNode(c: PatchIntersectionCurve, P: Prepared, k: number, lam: number): SpanNode | null {
    const n = keptSpanNode(c, P, k, lam);
    return n && { point: n.point.clone(), x: [n.x[0], n.x[1], n.x[2], n.x[3]] };
}

/** The solve at `(k, lam)`, kept while the memo has room; the caller copies what it hands on. */
function keptSpanNode(c: PatchIntersectionCurve, P: Prepared, k: number, lam: number): SpanNode | null {
    let byLam = P.memo.get(k);
    const n = byLam?.get(lam);
    if (n !== undefined) return n;
    if (P.memoSize < SPAN_MEMO_POINTS) {
        const solved = solveSpanNode(c, P, k, lam);
        if (!byLam) { byLam = new Map(); P.memo.set(k, byLam); }
        byLam.set(lam, solved);
        P.memoSize++;
        return solved;
    }
    for (let i = 0; i < RECENT_SPAN_POINTS; i++) {
        if (P.recentK[i] === k && Object.is(P.recentLam[i], lam)) return P.recent[i];
    }
    const solved = solveSpanNode(c, P, k, lam);
    const at = P.recentNext;
    P.recentK[at] = k; P.recentLam[at] = lam; P.recent[at] = solved;
    P.recentNext = (at + 1) % RECENT_SPAN_POINTS;
    return solved;
}

/**
 * The Newton system, step and reads of {@link solveSpanNode}, reused. A
 * solve re-enters when a surface's rail is itself a `patch-intersection`
 * curve (a freeform shift's wall): each depth has its own.
 */
type SolveBuffers = {
    M: Float64Array; step: Float64Array; pa: Vector3; pb: Vector3;
    da: { su: Vector3; sv: Vector3 }; db: { su: Vector3; sv: Vector3 };
};
const SOLVE_BUFFERS: SolveBuffers[] = [];
let solveDepth = 0;

function solveBuffers(depth: number): SolveBuffers {
    let b = SOLVE_BUFFERS[depth];
    if (!b) {
        b = {
            M: new Float64Array(20), step: new Float64Array(4), pa: new Vector3(), pb: new Vector3(),
            da: { su: new Vector3(), sv: new Vector3() }, db: { su: new Vector3(), sv: new Vector3() },
        };
        SOLVE_BUFFERS[depth] = b;
    }
    return b;
}

function solveSpanNode(c: PatchIntersectionCurve, P: Prepared, k: number, lam: number): SpanNode | null {
    const buffers = solveBuffers(solveDepth++);
    try {
        return solveSpanNodeWith(c, P, k, lam, buffers);
    } finally {
        solveDepth--;
    }
}

function solveSpanNodeWith(c: PatchIntersectionCurve, P: Prepared, k: number, lam: number, buffers: SolveBuffers): SpanNode | null {
    const a = c.nodes[k], b = c.nodes[k + 1];
    if (lam <= 0) return { point: c.points[k].clone(), x: [a[0], a[1], a[2], a[3]] };
    if (lam >= 1) return { point: c.points[k + 1].clone(), x: [b[0], b[1], b[2], b[3]] };
    let x0 = a[0] + lam * (b[0] - a[0]), x1 = a[1] + lam * (b[1] - a[1]);
    let x2 = a[2] + lam * (b[2] - a[2]), x3 = a[3] + lam * (b[3] - a[3]);
    const T = new Vector3().subVectors(c.points[k + 1], c.points[k]);
    const len = T.length();
    if (!(len > 0)) return { point: c.points[k].clone(), x: [a[0], a[1], a[2], a[3]] };
    T.divideScalar(len);
    const P0 = c.points[k].clone().lerp(c.points[k + 1], lam);
    const tol = 16 * FLOAT64_EPSILON * (P.scale + P0.length());
    // Read into this solve's own vectors (closed form on a cylinder or cone's
    // rails, `RailPairEvalInto`; the patch evaluator's own): no allocation
    // in the loop, the same numbers.
    const { M, step, pa, pb, da, db } = buffers;
    // Farther to the side of the chord than this, on another branch where the chord's own point does as well (`besideNode`).
    const reach = Math.min(lam, 1 - lam) * len + tol;
    for (let it = 0; it < 40; it++) {
        surfacePointInto(P.A, x0, x1, pa); surfacePointInto(P.B, x2, x3, pb);
        const f0 = pa.x - pb.x, f1 = pa.y - pb.y, f2 = pa.z - pb.z;
        const f3 = T.x * (pa.x - P0.x) + T.y * (pa.y - P0.y) + T.z * (pa.z - P0.z);
        if (Math.max(Math.abs(f0), Math.abs(f1), Math.abs(f2), Math.abs(f3)) <= tol) {
            return (pa.distanceTo(P0) > reach ? besideNode(c, P, k, lam) : null) ?? { point: pa.clone(), x: [x0, x1, x2, x3] };
        }
        // The partials only for a step: a converged read (a third of them) needs none.
        surfacePartialsInto(P.A, x0, x1, da.su, da.sv); surfacePartialsInto(P.B, x2, x3, db.su, db.sv);
        M[0] = da.su.x; M[1] = da.sv.x; M[2] = -db.su.x; M[3] = -db.sv.x; M[4] = f0;
        M[5] = da.su.y; M[6] = da.sv.y; M[7] = -db.su.y; M[8] = -db.sv.y; M[9] = f1;
        M[10] = da.su.z; M[11] = da.sv.z; M[12] = -db.su.z; M[13] = -db.sv.z; M[14] = f2;
        M[15] = T.dot(da.su); M[16] = T.dot(da.sv); M[17] = 0; M[18] = 0; M[19] = f3;
        if (!solve4(M, step)) return null;
        x0 -= step[0]; x1 -= step[1]; x2 -= step[2]; x3 -= step[3];
        if (!(Number.isFinite(x0) && Number.isFinite(x1) && Number.isFinite(x2) && Number.isFinite(x3))) return null;
        // Run off its domains: a rational rail read far out divides by zero (t ≈ 6e24, ABC 0007-00077043's push carve).
        // A closed band's `u` runs on by whole turns (a helix round a cylinder twice).
        if (offDomain(P.A, P.closedA ? P.A.u0 : x0, x1) || offDomain(P.B, P.closedB ? P.B.u0 : x2, x3)) return null;
    }
    const qa = P.A.point(x0, x1), qb = P.B.point(x2, x3);
    if (!(qa.distanceTo(qb) <= TOLERANCES.railSurfaceIncidenceRel * P.scale)) return null;
    return (qa.distanceTo(P0) > reach ? besideNode(c, P, k, lam) : null) ?? { point: qa, x: [x0, x1, x2, x3] };
}

/**
 * The span's point at `lam` read off its two nodes alone, where the
 * surfaces are so close to tangent that it lies on both; else `null`.
 *
 * A curve can start where the surfaces meet along a second curve (a wall
 * on a patch's rim, crossed by the patch beyond it: ABC 00063470). Both
 * surfaces are tangent there, and beside that node the plane across the
 * chord meets the other curve too, a little farther off: the solve lands on
 * either, and the curve ran off along the rim and back within its first
 * microns. Points of the chord there are on both surfaces already.
 */
function besideNode(c: PatchIntersectionCurve, P: Prepared, k: number, lam: number): SpanNode | null {
    if (P.closedA || P.closedB) return null; // `u` runs on by whole turns there
    const a = c.nodes[k], b = c.nodes[k + 1];
    const u = a[0] + lam * (b[0] - a[0]), v = a[1] + lam * (b[1] - a[1]), point = P.A.point(u, v);
    const on = projectToSurface(P.B, point, { u: a[2] + lam * (b[2] - a[2]), v: a[3] + lam * (b[3] - a[3]) });
    return on.dist <= TOLERANCES.railSurfaceIncidenceRel * P.scale ? { point, x: [u, v, on.u, on.v] } : null;
}

/**
 * Whether `(u, v)` lies more than one domain width outside `e`'s domain:
 * where a Newton solve has run off, not a step past an edge it will come
 * back from (`FaceFaceIntersection`'s march gives up there too).
 * @internal
 */
export function offDomain(e: Pick<SurfaceEval, 'u0' | 'u1' | 'v0' | 'v1'>, u: number, v: number): boolean {
    const du = e.u1 - e.u0, dv = e.v1 - e.v0;
    return u < e.u0 - du || u > e.u1 + du || v < e.v0 - dv || v > e.v1 + dv;
}

/** The point at curve parameter `t`, uniform across spans. */
function pointAt(c: PatchIntersectionCurve, P: Prepared, t: number): Vector3 {
    const spans = c.nodes.length - 1;
    if (spans < 1) return c.points[0].clone();
    const x = Math.min(1, Math.max(0, t)) * spans;
    const k = Math.min(spans - 1, Math.floor(x));
    const lam = x - k;
    return spanPoint(c, P, k, lam) ?? c.points[k].clone().lerp(c.points[k + 1], lam);
}

/**
 * `d/dt` of {@link pointAt} at `t`: the span's solved point moved along
 * the curve by the solve's own Jacobian (`J·dx/dλ = (0, 0, 0, |chord|)`,
 * the chord-plane constraint's rate), times the spans. The chord's
 * direction where the span's solve or the Jacobian fails, as `pointAt`
 * then reads the chord. At a node, the span after it (as `pointAt` picks).
 */
function tangentAt(c: PatchIntersectionCurve, t: number): Vector3 {
    const P = prepare(c);
    const spans = c.nodes.length - 1;
    if (spans < 1) return new Vector3();
    const x = Math.min(1, Math.max(0, t)) * spans;
    const k = Math.min(spans - 1, Math.floor(x));
    const chord = new Vector3().subVectors(c.points[k + 1], c.points[k]);
    const n = keptSpanNode(c, P, k, x - k);
    const len = chord.length();
    if (!n || !(len > 0)) return chord.multiplyScalar(spans);
    const T = chord.clone().divideScalar(len);
    const da = P.A.partials(n.x[0], n.x[1]), db = P.B.partials(n.x[2], n.x[3]);
    const { M, step } = solveBuffers(solveDepth);
    M[0] = da.su.x; M[1] = da.sv.x; M[2] = -db.su.x; M[3] = -db.sv.x; M[4] = 0;
    M[5] = da.su.y; M[6] = da.sv.y; M[7] = -db.su.y; M[8] = -db.sv.y; M[9] = 0;
    M[10] = da.su.z; M[11] = da.sv.z; M[12] = -db.su.z; M[13] = -db.sv.z; M[14] = 0;
    M[15] = T.dot(da.su); M[16] = T.dot(da.sv); M[17] = 0; M[18] = 0; M[19] = len;
    if (!solve4(M, step)) return chord.multiplyScalar(spans);
    return da.su.multiplyScalar(step[0]).addScaledVector(da.sv, step[1]).multiplyScalar(spans);
}

function pointsAt(c: PatchIntersectionCurve, ts: readonly number[]): Vector3[] {
    const P = prepare(c);
    return ts.map((t) => pointAt(c, P, t));
}

/** `pointsAt` one `t` at a time, prepared once (the caller does not change the curve while it reads). */
function evaluator(c: PatchIntersectionCurve): (t: number) => Vector3 {
    const P = prepare(c);
    return (t) => pointAt(c, P, t);
}

/** The points at `i / n`, kept on the prepared curve: a nearest-point search brackets with them every time. */
function uniformSamples(c: PatchIntersectionCurve, n: number): readonly Vector3[] {
    const P = prepare(c);
    if (P.samples?.n === n) return P.samples.points;
    const points: Vector3[] = [];
    for (let i = 0; i <= n; i++) points.push(pointAt(c, P, i / n));
    P.samples = { n, points };
    return points;
}

/** {@link pointAt} solved afresh, not kept in the memo (the dense polyline of {@link reachOf}: asked once). */
function freshPointAt(c: PatchIntersectionCurve, P: Prepared, t: number): Vector3 {
    const spans = c.nodes.length - 1;
    if (spans < 1) return c.points[0].clone();
    const x = Math.min(1, Math.max(0, t)) * spans;
    const k = Math.min(spans - 1, Math.floor(x));
    const lam = x - k;
    return solveSpanNode(c, P, k, lam)?.point ?? c.points[k].clone().lerp(c.points[k + 1], lam);
}

/** Segments of {@link Reach}'s polyline a box is kept for. */
const REACH_GROUP = 32;

/**
 * The curve as a dense polyline (`xyz`, `segs` segments) with a box per
 * {@link REACH_GROUP} segments, and `reach`: how far the curve stands off
 * that polyline at most — four times the farthest the curve's points
 * halfway along each segment stand off it (a smooth curve's sag between
 * points a 2048th of it apart is the same at the halfway point to within
 * its square), plus rounding.
 */
interface Reach { xyz: Float64Array; segs: number; boxes: Float64Array; reach: number }

function reachOf(c: PatchIntersectionCurve, P: Prepared): Reach {
    if (P.reach) return P.reach;
    const segs = Math.max(1024, 16 * Math.max(1, c.nodes.length - 1));
    const xyz = new Float64Array(3 * (segs + 1));
    let big = 0;
    for (let i = 0; i <= segs; i++) {
        const q = freshPointAt(c, P, i / segs);
        xyz[3 * i] = q.x; xyz[3 * i + 1] = q.y; xyz[3 * i + 2] = q.z;
        big = Math.max(big, Math.abs(q.x), Math.abs(q.y), Math.abs(q.z));
    }
    let sag = 0;
    for (let i = 0; i < segs; i++) {
        const m = freshPointAt(c, P, (i + 0.5) / segs);
        sag = Math.max(sag, Math.sqrt(segmentDistanceSq(xyz, i, m.x, m.y, m.z)));
    }
    const groups = Math.ceil(segs / REACH_GROUP);
    const boxes = new Float64Array(6 * groups);
    for (let g = 0; g < groups; g++) {
        const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
        for (let i = g * REACH_GROUP; i <= Math.min(segs, (g + 1) * REACH_GROUP); i++) {
            for (let a = 0; a < 3; a++) { lo[a] = Math.min(lo[a], xyz[3 * i + a]); hi[a] = Math.max(hi[a], xyz[3 * i + a]); }
        }
        boxes.set([...lo, ...hi], 6 * g);
    }
    P.reach = { xyz, segs, boxes, reach: 4 * sag + 64 * FLOAT64_EPSILON * (P.scale + big) };
    return P.reach;
}

/** Squared distance from `(x, y, z)` to segment `i` of the polyline `xyz`. */
function segmentDistanceSq(xyz: Float64Array, i: number, x: number, y: number, z: number): number {
    const ax = xyz[3 * i], ay = xyz[3 * i + 1], az = xyz[3 * i + 2];
    const dx = xyz[3 * i + 3] - ax, dy = xyz[3 * i + 4] - ay, dz = xyz[3 * i + 5] - az;
    const px = x - ax, py = y - ay, pz = z - az;
    const dd = dx * dx + dy * dy + dz * dz;
    const s = dd > 0 ? Math.min(1, Math.max(0, (px * dx + py * dy + pz * dz) / dd)) : 0;
    const ex = px - s * dx, ey = py - s * dy, ez = pz - s * dz;
    return ex * ex + ey * ey + ez * ez;
}

/**
 * Does `p` stand farther than `tol` from every point of the curve? Told
 * off the dense polyline of {@link reachOf} widened by its reach, with no
 * solve once that is made: `true` only where the curve cannot come within
 * `tol`, so a reader that would search the curve for its nearest point
 * and then compare with `tol` gets the same answer without the search.
 */
function clearOf(c: PatchIntersectionCurve, p: Vector3, tol: number): boolean {
    const R = reachOf(c, prepare(c));
    const lim = tol + R.reach;
    const limSq = lim * lim;
    const { xyz, boxes, segs } = R;
    for (let g = 0; g < boxes.length / 6; g++) {
        const o = 6 * g;
        const ex = Math.max(boxes[o] - p.x, 0, p.x - boxes[o + 3]);
        const ey = Math.max(boxes[o + 1] - p.y, 0, p.y - boxes[o + 4]);
        const ez = Math.max(boxes[o + 2] - p.z, 0, p.z - boxes[o + 5]);
        if (ex * ex + ey * ey + ez * ez > limSq) continue;
        for (let i = g * REACH_GROUP; i < Math.min(segs, (g + 1) * REACH_GROUP); i++) {
            if (segmentDistanceSq(xyz, i, p.x, p.y, p.z) <= limSq) return false;
        }
    }
    return true;
}

/** See `PatchIntersectionImpl.boxOver`. */
function boxOver(c: PatchIntersectionCurve, t0: number, t1: number): Float64Array {
    const R = reachOf(c, prepare(c));
    const { xyz, segs } = R;
    const i0 = Math.max(0, Math.min(segs - 1, Math.floor(t0 * segs)));
    const i1 = Math.max(i0 + 1, Math.min(segs, Math.ceil(t1 * segs)));
    const box = new Float64Array([Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]);
    for (let i = i0; i <= i1; i++) {
        for (let a = 0; a < 3; a++) {
            box[a] = Math.min(box[a], xyz[3 * i + a]);
            box[a + 3] = Math.max(box[a + 3], xyz[3 * i + a]);
        }
    }
    for (let a = 0; a < 3; a++) { box[a] -= R.reach; box[a + 3] += R.reach; }
    return box;
}

/**
 * The curve from its `t = 0` end to its `t = 1` end, each span halved
 * until its chords stand within `maxDeviation` of the curve (at most 64
 * pieces a span).
 */
function polyline(c: PatchIntersectionCurve, maxDeviation: number): Vector3[] {
    const P = prepare(c);
    const out: Vector3[] = [c.points[0].clone()];
    for (let k = 0; k + 1 < c.nodes.length; k++) {
        const rec = (l0: number, p0: Vector3, l1: number, p1: Vector3, depth: number): void => {
            const lm = 0.5 * (l0 + l1);
            const pm = spanPoint(c, P, k, lm) ?? p0.clone().lerp(p1, 0.5);
            const sag = pm.distanceTo(p0.clone().lerp(p1, 0.5));
            if (depth < 6 && sag > maxDeviation) {
                rec(l0, p0, lm, pm, depth + 1);
                rec(lm, pm, l1, p1, depth + 1);
            } else {
                out.push(p1.clone());
            }
        };
        rec(0, c.points[k], 1, c.points[k + 1], 0);
    }
    return out;
}

/**
 * Validator rule 28: every `patch-intersection` edge's chart is well
 * formed (at least two nodes, as many points, every number finite), each
 * node point lies on BOTH surfaces at its parameters, and the curve runs
 * between the edge's two vertices: each end within the band of its vertex,
 * widened by twice the vertex's tube (ADR-041(b), amended 2026-11-13). Two
 * curves solved on the two faces of an imported tolerant edge meet only
 * within its tube (NIST CTC 02: up to 1e-6 apart in a tube of 1.3e-6), and
 * the vertex where they meet covers both.
 */
function validate(mesh: HalfEdgeMesh, lentVertexTubes?: ReadonlyMap<Vertex, number>): string[] {
    const errors: string[] = [];
    const seen = new Set<PatchIntersectionCurve>();
    for (const [id, h] of mesh.halfEdges) {
        const c = h.curve;
        if (c.type !== 'patch-intersection' || seen.has(c)) continue;
        seen.add(c);
        if (c.nodes.length < 2 || c.points.length !== c.nodes.length
            || !c.nodes.every((n) => n.length === 4 && n.every(Number.isFinite))) {
            errors.push(`HalfEdge ${id}: patch-intersection chart is malformed`);
            continue;
        }
        let P: Prepared;
        try { P = prepare(c); } catch {
            errors.push(`HalfEdge ${id}: patch-intersection surfaces cannot be read`);
            continue;
        }
        const tol = TOLERANCES.railSurfaceIncidenceRel * (P.scale + c.points[0].length());
        const ov = h.twin?.vertex, dv = h.vertex;
        // An end node put on its vertex stands off the surfaces within the vertex's band (`TouchBand`), as the end check allows.
        const band = (v: Vertex | undefined) => (v ? vertexCheckBand(v, lentVertexTubes) : 0);
        const endBand = Math.max(band(ov), band(dv));
        for (let k = 0; k < c.nodes.length; k++) {
            const [u, v, s, t] = c.nodes[k];
            const da = P.A.point(u, v).distanceTo(c.points[k]), db = P.B.point(s, t).distanceTo(c.points[k]);
            const tk = tol + (k === 0 || k === c.nodes.length - 1 ? endBand : 0);
            if (!(da <= tk && db <= tk)) {
                errors.push(`HalfEdge ${id}: patch-intersection node ${k} is off its surfaces (${da.toExponential(2)}, ${db.toExponential(2)})`);
                break;
            }
        }
        if (ov) {
            const o = ov.position, d = dv.position;
            // Each end widens by its vertex's band (`TouchBand`: trim tube, tolerance, glue gap).
            const to = tol + band(ov), td = tol + band(dv);
            const first = c.points[0], last = c.points[c.points.length - 1];
            const ok = (first.distanceTo(o) <= to && last.distanceTo(d) <= td) || (first.distanceTo(d) <= td && last.distanceTo(o) <= to);
            if (!ok) errors.push(`HalfEdge ${id}: patch-intersection does not run between its edge's vertices`);
        }
    }
    return errors;
}

/**
 * The stretch `[t0, t1]` as a curve of its own on the same two surfaces:
 * the chart's nodes inside it, and its two ends solved onto both surfaces
 * (at `ends` when given: a split's vertex). `null` when an end does not
 * solve or the stretch is empty.
 */
function slice(
    c: PatchIntersectionCurve, t0: number, t1: number, ends?: readonly [Vector3 | null, Vector3 | null],
    endBands?: readonly [number, number],
): PatchIntersectionCurve | null {
    if (!(t1 > t0)) return null;
    const P = prepare(c);
    const spans = c.nodes.length - 1;
    const node = (t: number, at: Vector3 | null, band = 0): { point: Vector3; x: [number, number, number, number] } | null => {
        const x = Math.min(1, Math.max(0, t)) * spans;
        const k = Math.min(spans - 1, Math.floor(x));
        const n = spanNode(c, P, k, x - k);
        if (!n) return null;
        const tol = TOLERANCES.railSurfaceIncidenceRel * (P.scale + (at?.length() ?? 0));
        if (at && at.distanceTo(n.point) <= tol) n.point = at.clone();
        // A vertex with a band (a tolerant edge's tube, `TouchBand.vertexBand`) may
        // stand off the solved end by its band beyond the snap reach.
        else if (at && at.distanceTo(n.point) <= TOLERANCES.imprintEndSnapRel * P.scale + band) return endOnBoth(P, n, at, tol + band) ?? n;
        return n;
    };
    const a = node(t0, ends?.[0] ?? null, endBands?.[0]), b = node(t1, ends?.[1] ?? null, endBands?.[1]);
    if (!a || !b) return null;
    const nodes: Array<[number, number, number, number]> = [a.x];
    const points: Vector3[] = [a.point];
    for (let k = 1; k < spans; k++) {
        const tk = k / spans;
        if (tk > t0 + TOLERANCES.railSurfaceParam && tk < t1 - TOLERANCES.railSurfaceParam) {
            nodes.push([...c.nodes[k]] as [number, number, number, number]);
            points.push(c.points[k].clone());
        }
    }
    nodes.push(b.x);
    points.push(b.point);
    return { type: 'patch-intersection', surfaces: c.surfaces, nodes, points };
}

/**
 * The node at `at` instead of `n`, when `at` lies on both surfaces (each
 * solved from `n`'s parameters): an end the imprint put on a vertex the
 * solved end missed. Where the curve meets an edge tangentially (OCCT
 * `bcommon_simple` A2: a sphere's great circle on a box's face, tangent to
 * the face's far edge at its corner) the crossing is found only to the
 * square root of rounding, ~2e-8, and the vertex there is where both
 * surfaces meet to rounding. Asked only within `imprintEndSnapRel` of the
 * solved end, as `surface-intersection`'s slice does. `null` when it does
 * not lie on both. `tol` includes the band of the vertex at `at` (`TouchBand.vertexBand`):
 * a vertex on an imported tolerant edge stands off the edge's faces within it.
 */
function endOnBoth(P: Prepared, n: SpanNode, at: Vector3, tol: number): SpanNode | null {
    const a = projectToSurface(P.A, at, { u: n.x[0], v: n.x[1] });
    const b = projectToSurface(P.B, at, { u: n.x[2], v: n.x[3] });
    if (!(a.dist <= tol && b.dist <= tol)) return null;
    return { point: at.clone(), x: [a.u, a.v, b.u, b.v] };
}

/** The curve parameter of the point of the curve nearest `p` (a dense scan, then golden section). */
function nearestParam(c: PatchIntersectionCurve, p: Vector3): { t: number; distance: number } {
    const P = prepare(c);
    const n = 16 * Math.max(1, c.nodes.length - 1);
    let best = { t: 0, d: Infinity };
    for (let i = 0; i <= n; i++) {
        const d = pointAt(c, P, i / n).distanceTo(p);
        if (d < best.d) best = { t: i / n, d };
    }
    let lo = Math.max(0, best.t - 1 / n), hi = Math.min(1, best.t + 1 / n);
    const g = (Math.sqrt(5) - 1) / 2;
    for (let it = 0; it < 60; it++) {
        const m1 = hi - g * (hi - lo), m2 = lo + g * (hi - lo);
        if (pointAt(c, P, m1).distanceTo(p) <= pointAt(c, P, m2).distanceTo(p)) hi = m2; else lo = m1;
    }
    const t = 0.5 * (lo + hi);
    return { t, distance: pointAt(c, P, t).distanceTo(p) };
}

/** @internal */
export const PATCH_INTERSECTION_IMPL: PatchIntersectionImpl = {
    polyline, pointsAt, evaluator, uniformSamples, clearOf, boxOver, tangentAt, validate, slice, nearestParam,
};
