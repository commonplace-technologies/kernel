/**
 * What happened to two triangles between two states
 * of a fold step: whether one went from one side of the other's plane to
 * the other side over it, which a check of each state alone does not see
 * (a thin panel turned through another within one step, ADR-123 D8).
 *
 * Triangles are 9 numbers each (three corners), as `PanelContact` hands
 * them. Pure arithmetic.
 *
 * @module
 */

import { RESOLUTION_REL } from '../math/tolerances/basis';
import { hypot2, hypot3 } from '../math/hypot';

/**
 * The unit normal of triangle `t` (9 numbers), or null when it has none.
 * @internal
 */
export function triangleNormal(t: Float64Array): [number, number, number] | null {
    const ux = t[3] - t[0], uy = t[4] - t[1], uz = t[5] - t[2];
    const vx = t[6] - t[0], vy = t[7] - t[1], vz = t[8] - t[2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = hypot3(nx, ny, nz);
    return l > 0 ? [nx / l, ny / l, nz / l] : null;
}

/**
 * Which side of the plane of `n` through `o` triangle `t` is on: 1 or −1
 * when wholly on one side (corners within `gap` of the plane count as on
 * it), 0 when it lies in the plane, NaN when it is across. A triangle
 * whose corners are all within `rest` (default `gap`) of the plane lies
 * in it.
 * @internal
 */
export function sideOf(t: Float64Array, n: readonly number[], o: Float64Array, gap: number, rest = gap): number {
    let above = false, below = false, off = false;
    for (let k = 0; k < 3; k++) {
        const x = n[0] * (t[k * 3] - o[0]) + n[1] * (t[k * 3 + 1] - o[1]) + n[2] * (t[k * 3 + 2] - o[2]);
        if (x > gap) above = true;
        else if (x < -gap) below = true;
        if (Math.abs(x) > rest) off = true;
    }
    if (!off) return 0;
    return above && below ? NaN : above ? 1 : below ? -1 : 0;
}

/** Points `pts` (x, y, z triples) in the plane frame `(u, v)`, appended to `out` as x, y pairs. */
function project(pts: Float64Array, u: readonly number[], v: readonly number[], out: number[]): void {
    for (let k = 0; k < pts.length; k += 3) {
        out.push(u[0] * pts[k] + u[1] * pts[k + 1] + u[2] * pts[k + 2], v[0] * pts[k] + v[1] * pts[k + 1] + v[2] * pts[k + 2]);
    }
}

/** The convex hull of points (x, y pairs), counter-clockwise (Andrew's monotone chain). */
function hull(xy: readonly number[]): number[] {
    // A stable insertion sort by x, then y: the same order as a stable
    // sort, without its comparator calls on a handful of points.
    const n = xy.length / 2;
    const idx: number[] = new Array(n);
    for (let i = 0; i < n; i++) {
        const x = xy[i * 2], y = xy[i * 2 + 1];
        let k = i;
        while (k > 0) {
            const j = idx[k - 1];
            if ((xy[j * 2] - x || xy[j * 2 + 1] - y) <= 0) break;
            idx[k] = j;
            k--;
        }
        idx[k] = i;
    }
    const cross = (o: number, a: number, b: number) =>
        (xy[a * 2] - xy[o * 2]) * (xy[b * 2 + 1] - xy[o * 2 + 1]) - (xy[a * 2 + 1] - xy[o * 2 + 1]) * (xy[b * 2] - xy[o * 2]);
    const lower: number[] = [], upper: number[] = [];
    for (const i of idx) {
        while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], i) <= 0) lower.pop();
        lower.push(i);
    }
    for (let k = idx.length - 1; k >= 0; k--) {
        const i = idx[k];
        while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], i) <= 0) upper.pop();
        upper.push(i);
    }
    lower.pop();
    upper.pop();
    const out: number[] = [];
    for (const i of lower.concat(upper)) out.push(xy[i * 2], xy[i * 2 + 1]);
    return out;
}

/** Whether two convex polygons (x, y pairs) overlap by more than `gap` on every separating axis. */
function convexOverlap(a: readonly number[], b: readonly number[], gap: number): boolean {
    for (const poly of [a, b]) {
        const m = poly.length / 2;
        if (m < 2) return false;
        for (let i = 0; i < m; i++) {
            const j = (i + 1) % m;
            const ex = poly[j * 2] - poly[i * 2], ey = poly[j * 2 + 1] - poly[i * 2 + 1];
            const l = hypot2(ex, ey);
            if (l === 0) continue;
            const nx = -ey / l, ny = ex / l;
            let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
            for (let k = 0; k < a.length; k += 2) { const d = nx * a[k] + ny * a[k + 1]; if (d < a0) a0 = d; if (d > a1) a1 = d; }
            for (let k = 0; k < b.length; k += 2) { const d = nx * b[k] + ny * b[k + 1]; if (d < b0) b0 = d; if (d > b1) b1 = d; }
            if (Math.min(a1, b1) - Math.max(a0, b0) <= gap) return false;
        }
    }
    return true;
}

/**
 * What a step did to triangle A against triangle B.
 * @internal
 */
export interface SweepVerdict {
    /** A went from wholly one side of B to wholly the other, over B. */
    through: boolean;
    /**
     * A ends lying on B (in its plane, over it): the side it came from, 1
     * or −1, to pass as `before` to the next step; 0 when A does not end on
     * B, or came to it from no known side.
     */
    resting: number;
}

/**
 * What triangle A, moving from `a0` to `a1`, did against triangle B,
 * moving from `b0` to `b1`. A is **through** B when it goes from wholly
 * one side of B's plane to wholly the other and the region it swept, seen
 * along B's normal as it ends, overlaps B by more than `gap`. A side is
 * measured with corners within `gap` of the plane on it, so a layer lying
 * on another is on neither side: `before` carries the side a layer came
 * from while it lies there (the {@link SweepVerdict.resting} of the step
 * before), so a layer that comes down on another and leaves it on the
 * far side has gone through it, and one that lifts off the way it came
 * has not.
 *
 * A triangle across B's plane at either end of the step (beside B, say,
 * then wholly past it) is through B when the part of it that went from
 * one side to the other, swept the same way, overlaps B: a long panel's
 * tip that crossed B's plane within one step, over B, while the rest of
 * the panel stood across the plane beside it.
 *
 * A triangle whose corners are all within `rest` (default `gap`) of B's
 * plane lies in it. Layers folded flat lie on one another only as
 * closely as the solver closes the sheet, which leaves a corner a little
 * to either side; read to `gap` alone, that would be a side, and a layer
 * leaving another the way it came would read as through it. A triangle
 * standing off the plane is read to `gap`, so a corner or edge coming
 * down on B is stopped as closely as before.
 *
 * Conservative: a triangle that went round B's edge within the step reads
 * as through it, which the solver's halving of a blocked step resolves.
 * @internal
 */
export function sweepSide(
    a0: Float64Array, a1: Float64Array, b0: Float64Array, b1: Float64Array, gap: number, before: number, rest = gap,
): SweepVerdict {
    const n0 = triangleNormal(b0), n1 = triangleNormal(b1);
    if (!n0 || !n1) return NONE;
    const s0 = sideOf(a0, n0, b0, gap, rest), s1 = sideOf(a1, n1, b1, gap, rest);
    const prior = s0 === 0 ? before : s0;
    const crossing = s1 * prior < 0;
    const landing = s1 === 0 && (prior === 1 || prior === -1);
    const partial = !crossing && !landing && (Number.isNaN(s0) || Number.isNaN(s1));
    if (!crossing && !landing && !partial) return NONE;
    const ax = Math.abs(n1[0]), ay = Math.abs(n1[1]), az = Math.abs(n1[2]);
    const w = ax <= ay && ax <= az ? [1, 0, 0] : ay <= az ? [0, 1, 0] : [0, 0, 1];
    const ux = n1[1] * w[2] - n1[2] * w[1], uy = n1[2] * w[0] - n1[0] * w[2], uz = n1[0] * w[1] - n1[1] * w[0];
    const ul = hypot3(ux, uy, uz);
    const u = [ux / ul, uy / ul, uz / ul];
    const v = [n1[1] * u[2] - n1[2] * u[1], n1[2] * u[0] - n1[0] * u[2], n1[0] * u[1] - n1[1] * u[0]];
    // B as seen along its normal, made when first needed: most partial
    // pairs have no part that changed side.
    let tbMade: number[] | null = null;
    const target = (): number[] => {
        if (tbMade) return tbMade;
        const xy: number[] = [];
        project(b1, u, v, xy);
        return (tbMade = hull(xy));
    };
    if (partial) {
        const d0 = distances(a0, n0, b0), d1 = distances(a1, n1, b1);
        for (const side of [1, -1]) {
            if (!mayChangeSide(d0, d1, side, gap)) continue;
            const part = changedSide(d0, d1, side, gap);
            if (!part) continue;
            const swept: number[] = [];
            project(atWeights(a0, part), u, v, swept);
            project(atWeights(a1, part), u, v, swept);
            if (convexOverlap(hull(swept), target(), gap)) return THROUGH;
        }
        return NONE;
    }
    if (crossing) {
        const swept: number[] = [];
        project(a0, u, v, swept);
        project(a1, u, v, swept);
        return convexOverlap(hull(swept), target(), gap) ? THROUGH : NONE;
    }
    const at: number[] = [];
    project(a1, u, v, at);
    return convexOverlap(hull(at), target(), gap) ? { through: false, resting: prior } : NONE;
}

/** The signed distances of triangle `t`'s three corners from the plane of `n` through `o`. */
function distances(t: Float64Array, n: readonly number[], o: Float64Array): [number, number, number] {
    const d: [number, number, number] = [0, 0, 0];
    for (let k = 0; k < 3; k++) d[k] = n[0] * (t[k * 3] - o[0]) + n[1] * (t[k * 3 + 1] - o[1]) + n[2] * (t[k * 3 + 2] - o[2]);
    return d;
}

/**
 * The part of a triangle (as corner weights, three per point, a convex
 * polygon) more than `gap` on side `side` of the plane at the step's
 * start and more than `gap` on the other side at its end, from its
 * corners' distances `d0`, `d1` (each affine over the triangle); null
 * when there is none.
 */
function changedSide(d0: readonly number[], d1: readonly number[], side: number, gap: number): number[] | null {
    let poly = [1, 0, 0, 0, 1, 0, 0, 0, 1];
    poly = clip(poly, (w) => side * dot(w, d0) - gap);
    if (poly.length) poly = clip(poly, (w) => -side * dot(w, d1) - gap);
    return poly.length >= 9 ? poly : null;
}

/**
 * Whether {@link changedSide} may find a part: false only when no point of
 * the triangle comes within a margin of being more than `gap` on `side`
 * at the start and on the other side at the end, so the clipping has
 * nothing to keep. Both conditions are affine over the triangle, so the
 * best point is a corner or a point on a side where the two are equal.
 * The margin, the linear resolution of the largest distance compared
 * (`RESOLUTION_REL`), is far above the clipping's rounding, so a pair this lets
 * through is clipped as before, and one it stops would clip to nothing.
 */
function mayChangeSide(d0: readonly number[], d1: readonly number[], side: number, gap: number): boolean {
    const a0 = side * d0[0] - gap, a1 = side * d0[1] - gap, a2 = side * d0[2] - gap;
    const b0 = -side * d1[0] - gap, b1 = -side * d1[1] - gap, b2 = -side * d1[2] - gap;
    const margin = RESOLUTION_REL * Math.max(Math.abs(a0), Math.abs(a1), Math.abs(a2), Math.abs(b0), Math.abs(b1), Math.abs(b2), gap);
    let best = Math.max(Math.min(a0, b0), Math.min(a1, b1), Math.min(a2, b2));
    // On each side, where the two conditions cross.
    const across = (ap: number, bp: number, aq: number, bq: number) => {
        const dp = ap - bp, dq = aq - bq;
        if (dp * dq >= 0) return;
        const t = dp / (dp - dq);
        best = Math.max(best, ap + t * (aq - ap));
    };
    across(a0, b0, a1, b1);
    across(a1, b1, a2, b2);
    across(a2, b2, a0, b0);
    return best > -margin;
}

function dot(w: readonly number[], d: readonly number[]): number {
    return w[0] * d[0] + w[1] * d[1] + w[2] * d[2];
}

/** Convex polygon `poly` (corner weights, three per point) cut to where `f` > 0 (Sutherland–Hodgman). */
function clip(poly: readonly number[], f: (w: readonly number[]) => number): number[] {
    const out: number[] = [];
    const m = poly.length / 3;
    for (let i = 0; i < m; i++) {
        const p = poly.slice(i * 3, i * 3 + 3), q = poly.slice(((i + 1) % m) * 3, ((i + 1) % m) * 3 + 3);
        const fp = f(p), fq = f(q);
        if (fp > 0) out.push(...p);
        if (fp > 0 !== fq > 0) {
            const t = fp / (fp - fq);
            out.push(p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1]), p[2] + t * (q[2] - p[2]));
        }
    }
    return out;
}

/** The points of triangle `t` at corner weights `w` (three per point), as x, y, z triples. */
function atWeights(t: Float64Array, w: readonly number[]): Float64Array {
    const out = new Float64Array(w.length);
    for (let i = 0; i < w.length; i += 3) {
        for (let c = 0; c < 3; c++) out[i + c] = w[i] * t[c] + w[i + 1] * t[3 + c] + w[i + 2] * t[6 + c];
    }
    return out;
}

const NONE: SweepVerdict = Object.freeze({ through: false, resting: 0 });
const THROUGH: SweepVerdict = Object.freeze({ through: true, resting: 0 });

/**
 * Whether triangle A, moving from `a0` to `a1`, and triangle B, moving
 * from `b0` to `b1` (each corner on a straight line, at one pace), meet
 * at some moment of the step: a corner of one passes through the other,
 * or a side of one through a side of the other. Continuous collision
 * detection (Provot, "Collision and self-collision handling in cloth
 * model dedicated to design garments", 1997; Bridson, Fedkiw and
 * Anderson, "Robust treatment of collisions, contact and friction for
 * cloth animation", SIGGRAPH 2002): the four points of each such pair
 * are coplanar at the moments the cubic `det[p₁ − p₀, p₂ − p₀, p₃ − p₀]`
 * vanishes, and at each the pair is tested for touching within `gap`.
 * Exact where {@link sweepSide} is conservative: a triangle that went
 * round the other's edge within the step does not meet it.
 * @internal
 */
export function meetDuring(a0: Float64Array, a1: Float64Array, b0: Float64Array, b1: Float64Array, gap: number): boolean {
    const P0 = new Float64Array(12), P1 = new Float64Array(12);
    const pick = (i: number, t0: Float64Array, t1: Float64Array, s: number) => {
        P0[s * 3] = t0[i * 3]; P0[s * 3 + 1] = t0[i * 3 + 1]; P0[s * 3 + 2] = t0[i * 3 + 2];
        P1[s * 3] = t1[i * 3]; P1[s * 3 + 1] = t1[i * 3 + 1]; P1[s * 3 + 2] = t1[i * 3 + 2];
    };
    // Corner of one against the other.
    for (const [x0, x1, y0, y1] of [[a0, a1, b0, b1], [b0, b1, a0, a1]] as const) {
        for (let c = 0; c < 3; c++) {
            pick(c, x0, x1, 0); pick(0, y0, y1, 1); pick(1, y0, y1, 2); pick(2, y0, y1, 3);
            if (coplanarMeet(P0, P1, gap, cornerOnFace)) return true;
        }
    }
    // Side against side.
    for (let i = 0; i < 3; i++) {
        for (let j = 0; j < 3; j++) {
            pick(i, a0, a1, 0); pick((i + 1) % 3, a0, a1, 1); pick(j, b0, b1, 2); pick((j + 1) % 3, b0, b1, 3);
            if (coplanarMeet(P0, P1, gap, sideOnSide)) return true;
        }
    }
    return false;
}

/** Samples of the step {@link meetDuring} brackets coplanar moments with, and bisections of each. */
const MEET_SAMPLES = 24;
const MEET_BISECTIONS = 50;

/** The moments in [0, 1] the four moving points are coplanar (a sign change of the volume, or its least magnitude), each tested by `meets`. */
function coplanarMeet(P0: Float64Array, P1: Float64Array, gap: number, meets: (p: Float64Array, gap: number) => boolean): boolean {
    const at = new Float64Array(12);
    const place = (t: number) => { for (let k = 0; k < 12; k++) at[k] = P0[k] + t * (P1[k] - P0[k]); };
    const vol = (t: number) => {
        place(t);
        const ux = at[3] - at[0], uy = at[4] - at[1], uz = at[5] - at[2];
        const vx = at[6] - at[0], vy = at[7] - at[1], vz = at[8] - at[2];
        const wx = at[9] - at[0], wy = at[10] - at[1], wz = at[11] - at[2];
        return ux * (vy * wz - vz * wy) - uy * (vx * wz - vz * wx) + uz * (vx * wy - vy * wx);
    };
    // The volume is a cubic in t: at most three roots. The samples bracket
    // each but a double root, which the least-magnitude sample covers.
    const N = MEET_SAMPLES;
    let prev = vol(0);
    let tPrev = 0;
    let least = Math.abs(prev), tLeast = 0;
    const test = (t: number) => { place(t); return meets(at, gap); };
    if (test(0)) return true;
    for (let s = 1; s <= N; s++) {
        const t = s / N, f = vol(t);
        if (Math.abs(f) < least) { least = Math.abs(f); tLeast = t; }
        if ((prev <= 0 && f >= 0) || (prev >= 0 && f <= 0)) {
            // Bisection (regula falsi would stall on a flat side).
            let lo = tPrev, hi = t, flo = prev;
            for (let k = 0; k < MEET_BISECTIONS; k++) {
                const mid = (lo + hi) / 2, fm = vol(mid);
                if ((flo <= 0 && fm <= 0) || (flo >= 0 && fm >= 0)) { lo = mid; flo = fm; } else hi = mid;
            }
            if (test((lo + hi) / 2)) return true;
        }
        prev = f; tPrev = t;
    }
    return test(tLeast);
}

/** Point `p[0..2]` lies on triangle `p[3..11]` within `gap`. */
function cornerOnFace(p: Float64Array, gap: number): boolean {
    const ux = p[6] - p[3], uy = p[7] - p[4], uz = p[8] - p[5];
    const wx = p[9] - p[3], wy = p[10] - p[4], wz = p[11] - p[5];
    const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
    const n = hypot3(nx, ny, nz);
    if (!(n > 0)) return false;
    const qx = p[0] - p[3], qy = p[1] - p[4], qz = p[2] - p[5];
    const h = (nx * qx + ny * qy + nz * qz) / n;
    if (Math.abs(h) > gap) return false;
    const uu = ux * ux + uy * uy + uz * uz, uw = ux * wx + uy * wy + uz * wz, ww = wx * wx + wy * wy + wz * wz;
    const qu = qx * ux + qy * uy + qz * uz, qw = qx * wx + qy * wy + qz * wz;
    const det = uu * ww - uw * uw;
    const b = (qu * ww - qw * uw) / det, c = (qw * uu - qu * uw) / det;
    // Within the triangle, widened by the gap (as a part of its size).
    const e = gap / Math.sqrt(Math.max(uu, ww));
    return b >= -e && c >= -e && b + c <= 1 + e;
}

/** Segment `p[0..5]` meets segment `p[6..11]` within `gap`. */
function sideOnSide(p: Float64Array, gap: number): boolean {
    const ux = p[3] - p[0], uy = p[4] - p[1], uz = p[5] - p[2];
    const vx = p[9] - p[6], vy = p[10] - p[7], vz = p[11] - p[8];
    const wx = p[0] - p[6], wy = p[1] - p[7], wz = p[2] - p[8];
    const a = ux * ux + uy * uy + uz * uz, b = ux * vx + uy * vy + uz * vz, c = vx * vx + vy * vy + vz * vz;
    const d = ux * wx + uy * wy + uz * wz, e = vx * wx + vy * wy + vz * wz;
    const den = a * c - b * b;
    let s = den > 0 ? (b * e - c * d) / den : 0;
    s = Math.min(1, Math.max(0, s));
    let t = c > 0 ? (b * s + e) / c : 0;
    if (t < 0 || t > 1) { t = Math.min(1, Math.max(0, t)); s = a > 0 ? Math.min(1, Math.max(0, (b * t - d) / a)) : 0; }
    const dx = wx + s * ux - t * vx, dy = wy + s * uy - t * vy, dz = wz + s * uz - t * vz;
    return hypot3(dx, dy, dz) <= gap;
}
