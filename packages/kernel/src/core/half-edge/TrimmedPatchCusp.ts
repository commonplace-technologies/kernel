/**
 * Rule 27(d)'s simplicity test of a `trimmed-patch` loop in `(u, v)`, and
 * the tangent cusps it reads off the trims.
 *
 * A loop can come back along the tangent it arrived on: two edges meet at
 * a vertex with no angle between them, and the face narrows to a point
 * there (ABC 00069966: a gear tooth's flank and its root curve, 2.5e-7 rad
 * apart at the tip). The two sides are then closer than a chord's sagitta
 * for a stretch past the vertex, and the chords of one side sag across
 * those of the other, though the trims do not cross: two curves tangent at
 * a point part as `Δκ s²/2` at distance `s`, a chord of length `L` bows
 * `κ L²/8` off its curve, and the edges are sampled for their own
 * deviation, not each other's. So at such a vertex the loop's simplicity
 * is read off the trims, which must keep to one side of each other; every
 * other pair of chords is still read as chords.
 * @internal
 */
import type { Vector3 } from '../math/linear';
import type { HalfEdge } from './HalfEdgeMesh';
import { type GridSurfaceValue, gridSurfaceEval } from '../math/GridSurface';
import type { UvPoint } from '../math/RuledStripTrim';
import type { ParametricTrimCurve } from './ParametricTrim';
import { trimAt, usableTrims } from './ParametricTrimEval';
import { TOLERANCES } from '../math/KernelTolerances';
import { FLOAT64_EPSILON } from '../math/tolerances/basis';
import { hypot2 } from '../math/hypot';
import * as libm from '../math/fdlibm';

/** Below this angle (rad) between the arriving and leaving tangents, a loop vertex is a tangent cusp. */
const CUSP_ANGLE = TOLERANCES.tangentParallelism;

/** Samples per trim piece the side test reads, and the search for each one's nearest point starts from. */
const SIDE_SAMPLES_PER_PIECE = 16;
const FOOT_SEARCH_PER_PIECE = 64;
const FOOT_REFINE_STEPS = 48;

/** Below this (unit domain) a sample is on the other trim: its side is not read. */
const ON_TRIM = 64 * FLOAT64_EPSILON;

function properCross(a: UvPoint, b: UvPoint, c: UvPoint, d: UvPoint): boolean {
    const o = (p: UvPoint, q: UvPoint, r: UvPoint) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
    const d1 = o(a, b, c), d2 = o(a, b, d), d3 = o(c, d, a), d4 = o(c, d, b);
    const e = 64 * FLOAT64_EPSILON;
    return ((d1 > e && d2 < -e) || (d1 < -e && d2 > e)) && ((d3 > e && d4 < -e) || (d3 < -e && d4 > e));
}

/**
 * The first pair of segments of the ring that cross (`[i, j]`, `i < j`),
 * other than a pair `allowed` says is read elsewhere (segment `i` runs from
 * `ring[i]` to `ring[i + 1]`); `null` when there is none.
 * @internal
 */
function ringCrossing(ring: readonly UvPoint[], allowed?: (i: number, j: number) => boolean): [number, number] | null {
    const n = ring.length;
    // Two segments that cross have boxes that meet: the pairs are swept in
    // `u` (segments by their least `u`), and only those whose `u` and `v`
    // extents overlap are tested, not every pair (NIST FTC 10: rings of
    // thousands of chords).
    const lo = new Float64Array(n), hi = new Float64Array(n), vLo = new Float64Array(n), vHi = new Float64Array(n);
    for (let i = 0; i < n; i++) {
        const a = ring[i], b = ring[(i + 1) % n];
        lo[i] = Math.min(a[0], b[0]); hi[i] = Math.max(a[0], b[0]);
        vLo[i] = Math.min(a[1], b[1]); vHi[i] = Math.max(a[1], b[1]);
    }
    const order = Array.from({ length: n }, (_, i) => i);
    // A non-finite coordinate would break the sweep's order: every pair is tested then.
    const finite = order.every((i) => Number.isFinite(lo[i] + hi[i] + vLo[i] + vHi[i]));
    if (finite) order.sort((a, b) => lo[a] - lo[b]);
    // The `v` extents in sweep order, in a tree of each span's least `vLo`
    // and greatest `vHi`, so the sweep steps over runs of segments whose
    // `v` extents all miss `p`'s: a ring running along `v` overlaps itself
    // in `u` almost everywhere (ABC 00069097: two minutes of its read).
    // The pairs met, and their order, are the plain sweep's.
    const next = finite ? overlapFinder(order.map((i) => vLo[i]), order.map((i) => vHi[i])) : null;
    for (let a = 0; a < n; a++) {
        const p = order[a];
        for (let b = a + 1; b < n && (!finite || lo[order[b]] <= hi[p]); b++) {
            if (next) {
                b = next(b, vLo[p], vHi[p]);
                if (b >= n || lo[order[b]] > hi[p]) break;
            }
            const q = order[b];
            if (finite && (vLo[q] > vHi[p] || vLo[p] > vHi[q])) continue;
            const i = Math.min(p, q), j = Math.max(p, q);
            if (j < i + 2 || (i === 0 && j === n - 1)) continue;
            if (!properCross(ring[i], ring[(i + 1) % n], ring[j], ring[(j + 1) % n])) continue;
            if (allowed?.(i, j)) continue;
            return [i, j];
        }
    }
    return null;
}

/**
 * The first index `≥ from` whose extent `[los[i], his[i]]` meets
 * `[vl, vh]` (`los[i] ≤ vh` and `his[i] ≥ vl`), or `los.length`: a
 * segment tree of each span's least `lo` and greatest `hi`, a span
 * skipped whole when it cannot hold one.
 */
function overlapFinder(los: readonly number[], his: readonly number[]): (from: number, vl: number, vh: number) => number {
    const n = los.length;
    let size = 1;
    while (size < n) size *= 2;
    const minLo = new Float64Array(2 * size).fill(Infinity), maxHi = new Float64Array(2 * size).fill(-Infinity);
    for (let i = 0; i < n; i++) { minLo[size + i] = los[i]; maxHi[size + i] = his[i]; }
    for (let k = size - 1; k >= 1; k--) {
        minLo[k] = Math.min(minLo[2 * k], minLo[2 * k + 1]);
        maxHi[k] = Math.max(maxHi[2 * k], maxHi[2 * k + 1]);
    }
    const holds = (k: number, vl: number, vh: number) => minLo[k] <= vh && maxHi[k] >= vl;
    return (from, vl, vh) => {
        if (from >= n) return n;
        let k = size + from;
        if (holds(k, vl, vh)) return from;
        // Up until a right sibling can hold one, then down its leftmost.
        for (;;) {
            while (k & 1) { k >>= 1; if (k === 0) return n; }
            k++;
            if (holds(k, vl, vh)) break;
        }
        while (k < size) k = holds(2 * k, vl, vh) ? 2 * k : 2 * k + 1;
        return k - size < n ? k - size : n;
    };
}

/**
 * No two segments of the ring cross, except a pair `allowed` says is
 * read elsewhere (segment `i` runs from `ring[i]` to `ring[i + 1]`).
 * @internal
 */
export function ringIsSimple(ring: readonly UvPoint[], allowed?: (i: number, j: number) => boolean): boolean {
    return ringCrossing(ring, allowed) === null;
}

/** Crossings {@link untangleRing} uncrosses at most, a ring's worth of them. */
const UNTANGLE_PASSES = 64;

/**
 * The ring with its crossings undone: where segments `i` and `j` cross, the
 * run between them is turned round (`… ring[i], ring[j], …, ring[i + 1],
 * ring[j + 1] …`), so the two sides touch instead; the ring keeps its
 * winding. The
 * validator lets a loop cross itself only where its two sides are one curve
 * at the band it reads them at (a tangent cusp's chords, a narrow face's
 * sides a hair the wrong way round: rule 27(d)); a region traced from a
 * ring that crosses would count the folded part out, or twice. Unchanged
 * when it does not cross, or when it still does after
 * {@link UNTANGLE_PASSES} turns.
 * @internal
 */
export function untangleRing<T>(ring: readonly T[], uv: (p: T) => UvPoint): T[] {
    let out = [...ring];
    for (let pass = 0; ; pass++) {
        const x = ringCrossing(out.map(uv));
        if (!x) break;
        if (pass === UNTANGLE_PASSES) return [...ring];
        const [i, j] = x;
        out = [...out.slice(0, i + 1), ...out.slice(i + 1, j + 1).reverse(), ...out.slice(j + 1)];
    }
    if (out.every((p, k) => p === ring[k])) return out;
    // The same ring turned round the other run, where turning this one took the folded part's winding.
    const area = (r: readonly T[]) => { let a = 0; for (let i = 0; i < r.length; i++) { const p = uv(r[i]), q = uv(r[(i + 1) % r.length]); a += p[0] * q[1] - q[0] * p[1]; } return a; };
    return Math.sign(area(out)) === Math.sign(area(ring)) ? out : out.reverse();
}

type Unit = (p: readonly [number, number]) => UvPoint;

/** The trim's tangent at its start (`end` false) or end, in the unit domain, pointing along the trim. */
function endTangent(trim: ParametricTrimCurve, end: boolean, unit: Unit): UvPoint | null {
    const p = trim.pieces[end ? trim.pieces.length - 1 : 0];
    const c = p.controls.map((q) => unit(q));
    // The first control that is not at the end (a repeated control is a zero first derivative).
    const order = end ? [2, 1, 0] : [1, 2, 3];
    const at = end ? c[3] : c[0];
    for (const k of order) {
        const dx = end ? at[0] - c[k][0] : c[k][0] - at[0];
        const dy = end ? at[1] - c[k][1] : c[k][1] - at[1];
        const len = hypot2(dx, dy);
        if (len > ON_TRIM) return [dx / len, dy / len];
    }
    return null;
}

/** The parameter of the trim's point nearest `q` (unit domain). */
function nearestOn(trim: ParametricTrimCurve, q: UvPoint, unit: Unit): number {
    const n = FOOT_SEARCH_PER_PIECE * trim.pieces.length;
    const d2 = (s: number) => { const p = unit(trimAt(trim, s)); return (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2; };
    let best = 0, bestD = Infinity;
    for (let i = 0; i <= n; i++) {
        const d = d2(i / n);
        if (d < bestD) { bestD = d; best = i; }
    }
    let lo = Math.max(0, (best - 1) / n), hi = Math.min(1, (best + 1) / n);
    const g = (Math.sqrt(5) - 1) / 2;
    for (let k = 0; k < FOOT_REFINE_STEPS; k++) {
        const a = hi - g * (hi - lo), b = lo + g * (hi - lo);
        if (d2(a) <= d2(b)) hi = b; else lo = a;
    }
    return (lo + hi) / 2;
}

/**
 * The leaving trim keeps to one side of the arriving one: every sample of
 * it whose nearest point on the arriving trim is inside that trim (not at
 * an end) stands off it the same way.
 */
function keepsToOneSide(arriving: ParametricTrimCurve, leaving: ParametricTrimCurve, unit: Unit): boolean {
    const n = SIDE_SAMPLES_PER_PIECE * leaving.pieces.length;
    const h = 1 / (FOOT_SEARCH_PER_PIECE * arriving.pieces.length);
    let sign = 0;
    for (let j = 1; j < n; j++) {
        const q = unit(trimAt(leaving, j / n));
        const s = nearestOn(arriving, q, unit);
        if (s <= h || s >= 1 - h) continue;
        const f = unit(trimAt(arriving, s));
        const a = unit(trimAt(arriving, s - h)), b = unit(trimAt(arriving, s + h));
        const tx = b[0] - a[0], ty = b[1] - a[1];
        const side = (tx * (q[1] - f[1]) - ty * (q[0] - f[0])) / hypot2(tx, ty);
        if (Math.abs(side) <= ON_TRIM) continue;
        const sg = Math.sign(side);
        if (sign !== 0 && sg !== sign) return false;
        sign = sg;
    }
    return true;
}

/**
 * The loop's tangent cusps whose two trims do not cross: index `i` for
 * each vertex `loop[i].vertex` where `loop[i]` arrives and `loop[i + 1]`
 * leaves along the same tangent, back the way it came.
 * @internal
 */
export function tangentCusps(g: GridSurfaceValue, loop: readonly HalfEdge[]): Set<number> {
    const out = new Set<number>();
    if (loop.length < 2) return out;
    const surf = gridSurfaceEval(g);
    const du = surf.u1 - surf.u0, dv = surf.v1 - surf.v0;
    const unit: Unit = (p) => [(p[0] - surf.u0) / du, (p[1] - surf.v0) / dv];
    const trims = usableTrims(loop, g);
    for (let i = 0; i < loop.length; i++) {
        const a = trims[i], b = trims[(i + 1) % loop.length];
        if (!a || !b) continue;
        const ta = endTangent(a, true, unit), tb = endTangent(b, false, unit);
        if (!ta || !tb) continue;
        // Back the way it came: the leaving tangent is the arriving one reversed.
        const angle = libm.atan2(Math.abs(ta[0] * tb[1] - ta[1] * tb[0]), -(ta[0] * tb[0] + ta[1] * tb[1]));
        if (!(angle < CUSP_ANGLE)) continue;
        if (keepsToOneSide(a, b, unit) && keepsToOneSide(b, a, unit)) out.add(i);
    }
    return out;
}

/**
 * The ring segment pairs that cross within `band` of each other in 3D:
 * each segment's ends stand off the other's line by no more than `band`
 * (`at(k)` is ring point `k`'s point in space). A face's two sides that
 * run that close are one curve at the band the boundary is read at (rule
 * 27(c), `TRIMMED_PATCH_EDGE_SAG_REL`): where they cross there, the source
 * has them a hair apart on the wrong sides, a narrow face's two sides
 * swapping by a tenth of a micrometer near its tip (ABC 00072932, an edge
 * leaving a near cusp across the one that arrived, ABC 00074482). OpenCASCADE
 * reads them as one within its edge tolerances; the crossing is not a
 * fold of the face that its rendering or measure could show.
 * @internal
 */
export function bandPairs(ring: readonly UvPoint[], at: (k: number) => Vector3, band: number): (i: number, j: number) => boolean {
    const n = ring.length;
    const off = (p: Vector3, a: Vector3, b: Vector3) => {
        const ab = b.clone().sub(a), l = ab.length();
        return l > 0 ? ab.cross(p.clone().sub(a)).length() / l : p.distanceTo(a);
    };
    return (i, j) => {
        const a = at(i), b = at((i + 1) % n), c = at(j), d = at((j + 1) % n);
        return Math.max(off(c, a, b), off(d, a, b), off(a, c, d), off(b, c, d)) <= band;
    };
}

/**
 * The ring segment pairs a loop's tangent cusps answer for: one segment on
 * each of the cusp's two half-edges. `edgeOf(i)` is the loop index of the
 * half-edge ring segment `i` lies on.
 * @internal
 */
export function cuspPairs(cusps: ReadonlySet<number>, loopLength: number, edgeOf: (segment: number) => number): ((i: number, j: number) => boolean) | undefined {
    if (cusps.size === 0) return undefined;
    return (i, j) => {
        const a = edgeOf(i), b = edgeOf(j);
        return (cusps.has(a) && b === (a + 1) % loopLength) || (cusps.has(b) && a === (b + 1) % loopLength);
    };
}
