/**
 * Whether a loop crosses or touches itself, and whether two profiles'
 * areas overlap (SWE001, BRP001, TAS001), on a loop's corners with its
 * arcs and spans followed by chords.
 * @internal
 */
import { hypot2 } from '@commonplace-technologies/kernel/step-support';
import { bezSamples } from './ifcSpline';
import type { Loop2, P2, Profile2 } from './ifcProfile';
import { libm } from '@commonplace-technologies/kernel/step-support';
import { pushAll } from '@commonplace-technologies/kernel/step-support';

/** More straight pieces than this in one loop and the self-crossing check is skipped (it is quadratic). */
const MAX_CROSSING_PIECES = 4096;

/**
 * Whether a loop crosses itself (SWE001): two of its pieces, not next to
 * each other, pass through each other, each one's ends clear of the other's
 * line by more than `eps`. Arcs are followed by chords within `eps` of them.
 * Touching without crossing is not counted.
 * @internal
 */
export function crossesItself(loop: Loop2, eps: number): boolean {
    const pts = chordPoints(loop, eps);
    const n = pts.length;
    if (n < 4 || n > MAX_CROSSING_PIECES) return false;
    return anyPiecesCross(pts, null, eps);
}

/**
 * Whether a piece of loop `a` passes through a piece of loop `b` (each
 * loop's pieces between its points in turn, closed), or, with `b` null,
 * through another piece of `a` that does not follow or precede it. The
 * pairs whose boxes, grown by `eps`, overlap are found by sweep and prune
 * (the boxes sorted along x, each tried against those still open): the
 * same answer as trying every pair, at a cost near the number of pieces
 * for a profile's loops.
 */
function anyPiecesCross(a: P2[], b: P2[] | null, eps: number, meet = piecesCross): boolean {
    type Piece = { lo: number; hi: number; ylo: number; yhi: number; i: number; of: 0 | 1 };
    const pieces: Piece[] = [];
    const add = (pts: P2[], of: 0 | 1) => {
        for (let i = 0; i < pts.length; i++) {
            const p = pts[i], q = pts[(i + 1) % pts.length];
            pieces.push({ lo: Math.min(p[0], q[0]) - eps, hi: Math.max(p[0], q[0]) + eps, ylo: Math.min(p[1], q[1]) - eps, yhi: Math.max(p[1], q[1]) + eps, i, of });
        }
    };
    add(a, 0);
    if (b) add(b, 1);
    pieces.sort((x, y) => x.lo - y.lo);
    const n = a.length;
    const ends = (x: Piece): [P2, P2] => { const l = x.of === 0 ? a : b!; return [l[x.i], l[(x.i + 1) % l.length]]; };
    let active: Piece[] = [];
    for (const x of pieces) {
        active = active.filter((y) => y.hi >= x.lo);
        for (const y of active) {
            if (y.ylo > x.yhi || x.ylo > y.yhi) continue;
            if (b ? x.of === y.of : Math.abs(x.i - y.i) <= 1 || Math.abs(x.i - y.i) === n - 1) continue;
            const [p, q] = ends(x), [r, t] = ends(y);
            if (meet(p, q, r, t, eps)) return true;
        }
        active.push(x);
    }
    return false;
}

/**
 * Whether a loop touches itself without crossing (BRP001, TAS001): a corner
 * within `eps` of a piece that neither starts nor ends there, as where two
 * pieces run along each other or a corner rests on another piece.
 * @internal
 */
export function touchesItself(loop: Loop2, eps: number): boolean {
    const pts = chordPoints(loop, eps);
    const n = pts.length;
    if (n < 4 || n > MAX_CROSSING_PIECES) return false;
    return anyPiecesCross(pts, null, eps, piecesTouch);
}

/** Whether an end of `a`→`b` or of `c`→`d` lies within `eps` of the other piece. */
function piecesTouch(a: P2, b: P2, c: P2, d: P2, eps: number): boolean {
    const near = (p: P2, q: P2, x: P2) => {
        const l2 = (q[0] - p[0]) ** 2 + (q[1] - p[1]) ** 2;
        const t = l2 > 0 ? Math.max(0, Math.min(1, ((x[0] - p[0]) * (q[0] - p[0]) + (x[1] - p[1]) * (q[1] - p[1])) / l2)) : 0;
        return hypot2(x[0] - p[0] - t * (q[0] - p[0]), x[1] - p[1] - t * (q[1] - p[1])) <= eps;
    };
    return near(a, b, c) || near(a, b, d) || near(c, d, a) || near(c, d, b);
}

/** The side of `c` from the line `a`→`b`, as a signed distance. */
const sideOf = (a: P2, b: P2, c: P2): number => ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / (hypot2(b[0] - a[0], b[1] - a[1]) || 1);

/** Whether the pieces `a`→`b` and `c`→`d` pass through each other, each one's ends clear of the other's line by more than `eps`. */
function piecesCross(a: P2, b: P2, c: P2, d: P2, eps: number): boolean {
    const apart = (x: number, y: number) => (x > eps && y < -eps) || (x < -eps && y > eps);
    return apart(sideOf(a, b, c), sideOf(a, b, d)) && apart(sideOf(c, d, a), sideOf(c, d, b));
}

/** A loop's corners, its arcs followed by chords within `eps` of them. */
function chordPoints(loop: Loop2, eps: number): P2[] {
    const pts: P2[] = [];
    for (let i = 0; i < loop.length; i++) {
        const s = loop[i];
        pts.push(s.p);
        if (s.bez) { pushAll(pts, bezSamples(s.bez, 32).slice(1)); continue; }
        if (!s.arc) continue;
        const { c, r, a0, sweep } = s.arc;
        const step = r > eps ? 2 * libm.acos(1 - eps / r) : Math.PI / 2;
        const n = Math.min(256, Math.max(2, Math.ceil(Math.abs(sweep) / step)));
        for (let k = 1; k < n; k++) { const t = a0 + sweep * k / n; pts.push([c[0] + r * libm.cos(t), c[1] + r * libm.sin(t)]); }
    }
    return pts;
}

/** How far `p` is from the loop of corners `pts`, and whether the loop winds around it. */
function placeIn(pts: P2[], p: P2): { distance: number; inside: boolean } {
    let wind = 0, distance = Infinity;
    for (let i = 0; i < pts.length; i++) {
        const a = pts[i], b = pts[(i + 1) % pts.length];
        const ab = [b[0] - a[0], b[1] - a[1]], l2 = ab[0] * ab[0] + ab[1] * ab[1];
        const t = l2 > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * ab[0] + (p[1] - a[1]) * ab[1]) / l2)) : 0;
        distance = Math.min(distance, hypot2(p[0] - a[0] - t * ab[0], p[1] - a[1] - t * ab[1]));
        if (a[1] <= p[1]) { if (b[1] > p[1] && sideOf(a, b, p) > 0) wind++; } else if (b[1] <= p[1] && sideOf(a, b, p) < 0) wind--;
    }
    return { distance, inside: wind !== 0 };
}

/**
 * Whether two profiles' areas overlap: a boundary of one passes through a
 * boundary of the other, or a point inside one (a corner, or a point just
 * inside its outer loop) is inside the other's area, clear of its edges.
 * Touching along an edge or at a corner is not overlapping.
 * @internal
 */
export function profilesOverlap(a: Profile2, b: Profile2, eps: number): boolean {
    const loops = (p: Profile2) => [p.outer, ...p.holes].map((l) => chordPoints(l, eps));
    const la = loops(a), lb = loops(b);
    for (const x of la) for (const y of lb) if (anyPiecesCross(x, y, eps)) return true;
    // Inside the outer loop and outside every hole, clear of them all by more than `eps`.
    const inArea = (p: P2, l: P2[][]) => l.every((loop, k) => { const at = placeIn(loop, p); return at.distance > eps && at.inside === (k === 0); });
    // Points of each inside the other: its corners, and a point just inside its outer loop's first piece (two equal profiles share every corner).
    const probes = (l: P2[][]): P2[] => {
        const o = l[0], p = o[0], q = o[1 % o.length];
        const d = hypot2(q[0] - p[0], q[1] - p[1]) || 1, k = Math.min(4 * eps, d / 4) / d;
        // The outer loop runs counter-clockwise: its inside is on the left.
        const mid: P2 = [(p[0] + q[0]) / 2 - (q[1] - p[1]) * k, (p[1] + q[1]) / 2 + (q[0] - p[0]) * k];
        return [...o, mid];
    };
    return probes(la).some((p) => inArea(p, lb)) || probes(lb).some((p) => inArea(p, la));
}
