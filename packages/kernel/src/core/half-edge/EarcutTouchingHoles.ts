/**
 * Ear clipping (`earcut`) of a flat region whose hole touches its outline.
 *
 * `earcut` joins each hole to the outline by a bridge from the hole's
 * leftmost point. Where that point lies ON the outline (a hole tangent to
 * the outline: a cylinder's section in a wall it touches along the wall's
 * edge), the bridge has no length and `earcut` can lose the hole entirely,
 * filling it in (fuzz hunt bucket d288001ffe, 13 December case: a wedge
 * joined to a prism's wall, its round side tangent to the prism's top and
 * side, so the wall's hole touched its outline twice; the soup closed the
 * hole and enclosed 0.1 more than the kernel's volume).
 *
 * So the triangles' area is checked against the region's (the outline's
 * less the holes'), and when it is off, each hole that touches the
 * outline is spliced into it there (a keyhole of no width) and the result
 * clipped again; whichever triangulation is nearer the region's area is
 * kept.
 */
import { earcut } from '../math/earcut';
import { APPROXIMATION_REL } from '../math/tolerances/basis';

/** Twice the signed area of ring `idx` of the flat 2D coordinates. */
function ringArea2(flat: readonly number[], idx: readonly number[]): number {
    let a = 0;
    for (let k = 0; k < idx.length; k++) {
        const i = idx[k] * 2;
        const j = idx[(k + 1) % idx.length] * 2;
        a += flat[i] * flat[j + 1] - flat[j] * flat[i + 1];
    }
    return a;
}

/** Twice the summed area of triangles `tris` (unsigned per triangle). */
function trianglesArea2(flat: readonly number[], tris: readonly number[]): number {
    let a = 0;
    for (let k = 0; k < tris.length; k += 3) {
        const i = tris[k] * 2, j = tris[k + 1] * 2, m = tris[k + 2] * 2;
        a += Math.abs((flat[j] - flat[i]) * (flat[m + 1] - flat[i + 1]) - (flat[m] - flat[i]) * (flat[j + 1] - flat[i + 1]));
    }
    return a;
}

/** Squared distance from point `p` to segment `a b`, all flat indices. */
function segmentDistance2(flat: readonly number[], p: number, a: number, b: number): number {
    const px = flat[2 * p], py = flat[2 * p + 1];
    const ax = flat[2 * a], ay = flat[2 * a + 1];
    const dx = flat[2 * b] - ax, dy = flat[2 * b + 1] - ay;
    const len2 = dx * dx + dy * dy;
    const t = len2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
    const ex = ax + t * dx - px, ey = ay + t * dy - py;
    return ex * ex + ey * ey;
}

/** The region's area may differ from its triangles' by this fraction before the splice is tried. */
const AREA_MISMATCH_REL = APPROXIMATION_REL;
/** A hole point within this fraction of the region's size of the outline touches it. */
const TOUCH_REL = APPROXIMATION_REL;

/**
 * Triangles (indices of flat points, as `earcut` returns them) of the
 * region `flat` (2D coordinates) bounds: the outline first, holes starting
 * at `holeStarts`, as `earcut` takes them. A hole that touches the outline
 * is joined to it where it touches when the plain clip loses area.
 * @internal
 */
export function earcutTouchingHoles(flat: readonly number[], holeStarts: readonly number[]): number[] {
    const n = flat.length / 2;
    const tris = earcut(flat as number[], holeStarts.length > 0 ? holeStarts as number[] : undefined, 2);
    if (holeStarts.length === 0) return tris;
    const bounds = [0, ...holeStarts, n];
    const rings: number[][] = [];
    for (let r = 0; r + 1 < bounds.length; r++) {
        const ring: number[] = [];
        for (let i = bounds[r]; i < bounds[r + 1]; i++) ring.push(i);
        rings.push(ring);
    }
    const outerArea = ringArea2(flat, rings[0]);
    const region = Math.abs(outerArea) - rings.slice(1).reduce((s, h) => s + Math.abs(ringArea2(flat, h)), 0);
    const missed = (t: readonly number[]) => Math.abs(trianglesArea2(flat, t) - region);
    if (!(region > 0) || missed(tris) <= AREA_MISMATCH_REL * Math.abs(outerArea)) return tris;

    let lo = Infinity, hi = -Infinity;
    for (const v of flat) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
    const touch2 = (TOUCH_REL * (hi - lo)) ** 2;
    // Every hole point on the outline becomes an outline point too, so a
    // second touch is a pinch the clip sees (two copies of one point), not
    // a point inside an outline edge.
    let outer = [...rings[0]];
    for (const hole of rings.slice(1)) {
        for (const h of hole) {
            for (let e = 0; e < outer.length; e++) {
                const a = outer[e], b = outer[(e + 1) % outer.length];
                if (a === h || b === h || segmentDistance2(flat, h, a, b) > touch2) continue;
                const far2 = (i: number) => (flat[2 * i] - flat[2 * h]) ** 2 + (flat[2 * i + 1] - flat[2 * h + 1]) ** 2;
                if (far2(a) <= touch2 || far2(b) <= touch2) break;
                outer.splice(e + 1, 0, h);
                break;
            }
        }
    }
    const holes: number[][] = [];
    for (const hole of rings.slice(1)) {
        // The hole's point nearest the outline, and the outline edge it is on.
        let best: { h: number; edge: number; d2: number } | null = null;
        for (let k = 0; k < hole.length; k++) {
            for (let e = 0; e < outer.length; e++) {
                const d2 = segmentDistance2(flat, hole[k], outer[e], outer[(e + 1) % outer.length]);
                if (!best || d2 < best.d2) best = { h: k, edge: e, d2 };
            }
        }
        if (!best || best.d2 > touch2) { holes.push(hole); continue; }
        // Walk the hole the other way round from the outline, from the touch back to it.
        const sameWay = Math.sign(ringArea2(flat, hole)) === Math.sign(outerArea);
        const walk: number[] = [];
        for (let k = 0; k <= hole.length; k++) {
            const m = sameWay ? (best.h - k + hole.length * 2) % hole.length : (best.h + k) % hole.length;
            walk.push(hole[m]);
        }
        outer = [...outer.slice(0, best.edge + 1), ...walk, ...outer.slice(best.edge + 1)];
    }
    if (holes.length === rings.length - 1) return tris;
    // Clip the spliced outline (its touch points appear twice) with the holes left.
    const order = [...outer, ...holes.flat()];
    const spliced: number[] = [];
    for (const i of order) spliced.push(flat[2 * i], flat[2 * i + 1]);
    const starts: number[] = [];
    let at = outer.length;
    for (const h of holes) { starts.push(at); at += h.length; }
    const again = earcut(spliced, starts.length > 0 ? starts : undefined, 2).map((k) => order[k]);
    return missed(again) < missed(tris) ? again : tris;
}
