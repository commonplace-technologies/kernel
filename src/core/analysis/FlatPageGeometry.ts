/**
 * FlatPageGeometry — the page-side geometry of a flat pattern: runs of an
 * edge on the page (length, points and directions along them, whether
 * two runs are one curve), rigid moves of a piece, and the 2D predicates
 * a net is checked with (containment, overlap). Pure plane geometry on
 * `FlatPattern`'s pieces; split out of `FlatPattern.ts` to keep it under
 * the file-size cap.
 */
import { Vector2 } from '../math/linear';
import { RESIDUAL_REL } from '../math/ScaleRelativeTolerance';
import { TOLERANCES } from '../math/KernelTolerances';
import type { FlatPiece } from './FlatPattern';
import { hypot2 } from '../math/hypot';

/** Points per run when comparing two runs. */
const RUN_PROBES = 64;

/**
 * Polyline length.
 * @internal
 */
export function runLength(run: readonly Vector2[]): number {
    let l = 0;
    for (let i = 1; i < run.length; i++) l += run[i - 1].distanceTo(run[i]);
    return l;
}

/**
 * The point at fraction `s` of a run's length.
 * @internal
 */
export function pointAt(run: readonly Vector2[], s: number): Vector2 {
    const target = runLength(run) * s;
    let acc = 0;
    for (let i = 1; i < run.length; i++) {
        const l = run[i - 1].distanceTo(run[i]);
        if (acc + l >= target && l > 0) return run[i - 1].clone().lerp(run[i], (target - acc) / l);
        acc += l;
    }
    return run[run.length - 1].clone();
}

/**
 * The unit direction of the run at fraction `s` (the segment there).
 * @internal
 */
export function tangentAt(run: readonly Vector2[], s: number): Vector2 {
    const target = runLength(run) * s;
    let acc = 0;
    let last = new Vector2(1, 0);
    for (let i = 1; i < run.length; i++) {
        const d = new Vector2().subVectors(run[i], run[i - 1]);
        const l = d.length();
        if (l > 0) last = d.divideScalar(l);
        if (acc + l >= target && l > 0) return last;
        acc += l;
    }
    return last;
}

/**
 * The run's direction at its middle: the secant between points a little
 * either side, by length. On a circle it is the tangent exactly; on a
 * chord polygon it does not take one chord's tilt.
 * @internal
 */
export function secantAt(run: readonly Vector2[]): Vector2 {
    const d = new Vector2().subVectors(pointAt(run, 0.5 + SECANT_HALF), pointAt(run, 0.5 - SECANT_HALF));
    const l = d.length();
    return l > 0 ? d.divideScalar(l) : tangentAt(run, 0.5);
}

/** Half the secant's span, as a fraction of the run's length. */
const SECANT_HALF = 0.05;

/**
 * Is a run one straight segment (its points on the chord)?
 * @internal
 */
export function isStraightRun(run: readonly Vector2[]): boolean {
    if (run.length === 2) return true;
    const a = run[0], b = run[run.length - 1];
    const len = a.distanceTo(b);
    if (!(len > 0)) return false;
    const tol = len * RESIDUAL_REL;
    return run.every((p) => Math.abs(side(a, b, p)) <= tol);
}

/**
 * Are two runs (same direction) the same plane curve up to a rigid
 * motion? Compared by their shape: equal length, and equal distances
 * from the start to points along each (which a rotation or reflection
 * keeps and a different curve does not).
 * @internal
 */
export function congruent(a: readonly Vector2[], b: readonly Vector2[], tolerance: (len: number) => number): boolean {
    const la = runLength(a), lb = runLength(b);
    const tol = tolerance(Math.max(la, lb));
    if (Math.abs(la - lb) > tol) return false;
    const a0 = a[0], b0 = b[0];
    const am = pointAt(a, 0.5), bm = pointAt(b, 0.5);
    for (let k = 1; k <= RUN_PROBES; k++) {
        const s = k / RUN_PROBES;
        const pa = pointAt(a, s), pb = pointAt(b, s);
        if (Math.abs(pa.distanceTo(a0) - pb.distanceTo(b0)) > tol) return false;
        if (Math.abs(pa.distanceTo(am) - pb.distanceTo(bm)) > tol) return false;
    }
    return true;
}

/**
 * Do two runs, already placed, coincide point for point?
 * @internal
 */
export function congruentPlaced(a: readonly Vector2[], b: readonly Vector2[], tolerance: (len: number) => number): boolean {
    const tol = tolerance(runLength(a));
    for (let k = 0; k <= RUN_PROBES; k++) {
        const s = k / RUN_PROBES;
        if (pointAt(a, s).distanceTo(pointAt(b, s)) > tol) return false;
    }
    return true;
}

/**
 * The rigid map (optionally with a reflection) taking p0→q0, p1→q1.
 * @internal
 */
export function rigidMap(p0: Vector2, p1: Vector2, q0: Vector2, q1: Vector2, reflect: boolean): (p: Vector2) => Vector2 {
    const src = Math.atan2(p1.y - p0.y, p1.x - p0.x);
    const dst = Math.atan2(q1.y - q0.y, q1.x - q0.x);
    return (p: Vector2) => {
        // Into the hinge's frame (p0 at the origin, p0→p1 along +x) …
        const dx = p.x - p0.x, dy = p.y - p0.y;
        const c = Math.cos(-src), s = Math.sin(-src);
        const x = dx * c - dy * s;
        let y = dx * s + dy * c;
        if (reflect) y = -y;
        // … and out onto q0→q1.
        const c2 = Math.cos(dst), s2 = Math.sin(dst);
        return new Vector2(q0.x + x * c2 - y * s2, q0.y + x * s2 + y * c2);
    };
}

/**
 * A copy of `piece` moved by `map`, everything on it with it.
 * @internal
 */
export function transformPiece(piece: FlatPiece, map: (p: Vector2) => Vector2): FlatPiece {
    const anchors = new Map<string, Vector2>();
    for (const [id, p] of piece.anchors) anchors.set(id, map(p));
    return {
        ...piece,
        loops: piece.loops.map((ring) => ring.map(map)),
        rulings: piece.rulings.map(([a, b]) => [map(a), map(b)]),
        folds: piece.folds?.map(([a, b]) => [map(a), map(b)]),
        edgePaths: piece.edgePaths && new Map([...piece.edgePaths].map(([id, run]) => [id, run.map(map)])),
        strainMap: piece.strainMap && {
            ...piece.strainMap,
            triangles: piece.strainMap.triangles.map(([a, b, c]) => [map(a), map(b), map(c)]),
        },
        anchors,
    };
}

// ─────────────────────────────────────────────────────────────────────
// 2D predicates
// ─────────────────────────────────────────────────────────────────────

/**
 * An axis-aligned box on the page.
 * @internal
 */
export interface Box { minX: number; minY: number; maxX: number; maxY: number }

/**
 * The box around a ring.
 * @internal
 */
export function bounds(ring: readonly Vector2[]): Box {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of ring) {
        if (p.x < minX) minX = p.x; if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y; if (p.y > maxY) maxY = p.y;
    }
    return { minX, minY, maxX, maxY };
}

/**
 * Signed area of a ring (positive counter-clockwise).
 * @internal
 */
export function signedArea(ring: readonly Vector2[]): number {
    let a = 0;
    for (let i = 0; i < ring.length; i++) {
        const p = ring[i], q = ring[(i + 1) % ring.length];
        a += p.x * q.y - q.x * p.y;
    }
    return a / 2;
}

/**
 * A piece's area: its outer loop less its holes.
 * @internal
 */
export function pieceArea(piece: FlatPiece): number {
    return piece.loops.reduce((s, ring, i) => s + (i === 0 ? 1 : -1) * Math.abs(signedArea(ring)), 0);
}

/**
 * Even-odd containment over every loop (so a hole is outside).
 * @internal
 */
export function pieceContains(piece: FlatPiece, p: Vector2): boolean {
    let inside = false;
    for (const ring of piece.loops) {
        for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
            const a = ring[i], b = ring[j];
            if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) {
                inside = !inside;
            }
        }
    }
    return inside;
}

/**
 * Distance from `p` to the nearest boundary segment of `piece`.
 * @internal
 */
export function boundaryDistance(piece: FlatPiece, p: Vector2): number {
    let best = Infinity;
    const ab = new Vector2(), ap = new Vector2();
    for (const ring of piece.loops) {
        for (let i = 0; i < ring.length; i++) {
            const a = ring[i], b = ring[(i + 1) % ring.length];
            ab.subVectors(b, a);
            ap.subVectors(p, a);
            const l2 = ab.lengthSq();
            const t = l2 > 0 ? Math.max(0, Math.min(1, ap.dot(ab) / l2)) : 0;
            best = Math.min(best, hypot2(ap.x - t * ab.x, ap.y - t * ab.y));
        }
    }
    return best;
}

/**
 * Signed distance of `p` from the line a→b (left positive).
 * @internal
 */
export function side(a: Vector2, b: Vector2, p: Vector2): number {
    const len = a.distanceTo(b);
    if (len === 0) return 0;
    return ((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)) / len;
}

/**
 * Do two pieces overlap in area? Touching along an edge or at a point is
 * not overlap: only a proper crossing of two boundaries, or a point of
 * one strictly inside the other (farther than `eps` from its boundary).
 * @internal
 */
export function piecesOverlap(a: FlatPiece, b: FlatPiece, eps: number): boolean {
    const ba = bounds(a.loops[0]);
    const bb = bounds(b.loops[0]);
    if (ba.maxX <= bb.minX + eps || bb.maxX <= ba.minX + eps || ba.maxY <= bb.minY + eps || bb.maxY <= ba.minY + eps) {
        return false;
    }
    for (const ra of a.loops) {
        for (let i = 0; i < ra.length; i++) {
            const p1 = ra[i], p2 = ra[(i + 1) % ra.length];
            for (const rb of b.loops) {
                for (let j = 0; j < rb.length; j++) {
                    const q1 = rb[j], q2 = rb[(j + 1) % rb.length];
                    const d1 = side(q1, q2, p1), d2 = side(q1, q2, p2);
                    if (!((d1 > eps && d2 < -eps) || (d1 < -eps && d2 > eps))) continue;
                    const d3 = side(p1, p2, q1), d4 = side(p1, p2, q2);
                    if ((d3 > eps && d4 < -eps) || (d3 < -eps && d4 > eps)) return true;
                }
            }
        }
    }
    // No crossing: overlap now means one lies inside the other (or they
    // coincide). Test every boundary point and an interior point of each.
    const strictlyIn = (piece: FlatPiece, p: Vector2) => pieceContains(piece, p) && boundaryDistance(piece, p) > eps;
    for (const [x, y] of [[a, b], [b, a]] as const) {
        for (const ring of x.loops) for (const p of ring) if (strictlyIn(y, p)) return true;
        const inner = interiorPoint(x);
        if (inner && strictlyIn(y, inner)) return true;
    }
    return false;
}

/**
 * A point just inside a piece, off the midpoint of its longest outer edge.
 * @internal
 */
export function interiorPoint(piece: FlatPiece): Vector2 | null {
    const ring = piece.loops[0];
    let best = -1, bestLen = 0;
    for (let i = 0; i < ring.length; i++) {
        const l = ring[i].distanceTo(ring[(i + 1) % ring.length]);
        if (l > bestLen) { bestLen = l; best = i; }
    }
    if (best < 0) return null;
    const a = ring[best], b = ring[(best + 1) % ring.length];
    const mid = new Vector2().addVectors(a, b).multiplyScalar(0.5);
    const n = new Vector2(-(b.y - a.y), b.x - a.x).normalize().multiplyScalar(bestLen * TOLERANCES.flatPatternProbeRel);
    const left = mid.clone().add(n);
    if (pieceContains(piece, left)) return left;
    const right = mid.clone().sub(n);
    return pieceContains(piece, right) ? right : null;
}
