/**
 * Float measures on 2D segments and lines for `Arrangement2D`: distances,
 * spans along a collinear support, and a line-line crossing. The exact
 * predicates are `predicates.ts`.
 */
import type { Pt } from './predicates';

/**
 * Squared distance from point `v` to segment (a, b) — float, welding-only.
 * @internal
 */
export function pointSegDistSq(v: Pt, a: Pt, b: Pt): number {
    const abx = b.x - a.x;
    const aby = b.y - a.y;
    const len2 = abx * abx + aby * aby;
    if (len2 === 0) return (v.x - a.x) ** 2 + (v.y - a.y) ** 2;
    let t = ((v.x - a.x) * abx + (v.y - a.y) * aby) / len2;
    t = Math.max(0, Math.min(1, t));
    const px = a.x + t * abx;
    const py = a.y + t * aby;
    return (v.x - px) ** 2 + (v.y - py) ** 2;
}

/**
 * Squared distance from point `v` to the line through `a` and `b` — float, welding-only.
 * @internal
 */
export function pointLineDistSq(v: Pt, a: Pt, b: Pt): number {
    const abx = b.x - a.x;
    const aby = b.y - a.y;
    const len2 = abx * abx + aby * aby;
    if (len2 === 0) return (v.x - a.x) ** 2 + (v.y - a.y) ** 2;
    const cross = (v.x - a.x) * aby - (v.y - a.y) * abx;
    return (cross * cross) / len2;
}

/**
 * `v` strictly between `p` and `q` along the dominant axis (exact comparisons; assumes collinear).
 * @internal
 */
export function strictlyBetween(p: Pt, q: Pt, v: Pt): boolean {
    if (Math.abs(q.x - p.x) >= Math.abs(q.y - p.y)) {
        const lo = Math.min(p.x, q.x);
        const hi = Math.max(p.x, q.x);
        return v.x > lo && v.x < hi;
    }
    const lo = Math.min(p.y, q.y);
    const hi = Math.max(p.y, q.y);
    return v.y > lo && v.y < hi;
}

/**
 * `v` within the closed span [p, q] along the dominant axis (assumes collinear).
 * @internal
 */
export function withinClosed(p: Pt, q: Pt, v: Pt): boolean {
    if (Math.abs(q.x - p.x) >= Math.abs(q.y - p.y)) {
        const lo = Math.min(p.x, q.x);
        const hi = Math.max(p.x, q.x);
        return v.x >= lo && v.x <= hi;
    }
    const lo = Math.min(p.y, q.y);
    const hi = Math.max(p.y, q.y);
    return v.y >= lo && v.y <= hi;
}

/**
 * Float intersection of lines (a1,a2) × (b1,b2); null if numerically parallel.
 * @internal
 */
export function intersectLines(a1: Pt, a2: Pt, b1: Pt, b2: Pt): Pt | null {
    const d1x = a2.x - a1.x;
    const d1y = a2.y - a1.y;
    const d2x = b2.x - b1.x;
    const d2y = b2.y - b1.y;
    const denom = d1x * d2y - d1y * d2x;
    if (denom === 0) return null;
    const t = ((b1.x - a1.x) * d2y - (b1.y - a1.y) * d2x) / denom;
    return { x: a1.x + t * d1x, y: a1.y + t * d1y };
}
