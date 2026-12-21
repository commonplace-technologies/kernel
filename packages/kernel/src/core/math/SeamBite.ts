/**
 * `closed-band-wall` — a closed band's seam run through one of
 * its openings (`ClosedBandSeam.resolveSeamThroughRing`).
 *
 * In the band's rotated `(u', v)` domain the opening straddles the seam
 * `u' = 0 ≡ 1`. Read about the seam (`u'` in `[−½, ½)`) it is one simple
 * ring that the seam ruling crosses twice; cut there, its part with
 * `u' ≥ 0` is a bite out of the domain's left edge and its part with
 * `u' < 0`, moved on by one turn, a bite out of the right edge. So the
 * band is the unit square with those two bites taken out ({@link
 * seamBittenDomain}), and a face filling the opening is the two bites
 * themselves ({@link seamBites}). The cut points are `u' = 0` exactly
 * (`crossingAtU`), so both sides land on the seam's rail samples.
 *
 * Pure `(u, v)` arithmetic.
 * @internal
 */
import { crossingAtU, signedArea, type UvPoint } from './RuledStripTrim';

/** A ring in the band's rotated domain, read about the seam. */
function centered(ring: readonly UvPoint[]): UvPoint[] {
    return ring.map(([u, v]) => [u >= 0.5 ? u - 1 : u, v] as UvPoint);
}

/**
 * The ring cut at `u' = 0`: the two crossings (lower `v` first) and the
 * two arcs between them, each from the lower crossing to the upper one,
 * the arc on the `u' < 0` side first. `null` unless the ring crosses the
 * seam exactly twice, clear of the rails.
 */
function cutAtSeam(raw: readonly UvPoint[]): { neg: UvPoint[]; pos: UvPoint[] } | null {
    const ring = centered(raw);
    const n = ring.length;
    if (n < 3) return null;
    // Every point with the crossings put in, and where they are.
    const pts: UvPoint[] = [];
    const at: number[] = [];
    for (let i = 0; i < n; i++) {
        const p = ring[i], q = ring[(i + 1) % n];
        if (p[0] === 0) return null; // a ring vertex on the seam itself: not this cut's
        pts.push(p);
        // A sign change across the far side (`u' = ±½`) is not the seam.
        if ((p[0] < 0) !== (q[0] < 0) && q[0] !== 0 && Math.abs(q[0] - p[0]) < 0.5) {
            at.push(pts.length);
            pts.push(crossingAtU(p, q, 0));
        }
    }
    if (at.length !== 2) return null;
    let [lo, hi] = at;
    if (pts[lo][1] > pts[hi][1]) [lo, hi] = [hi, lo];
    if (!(pts[lo][1] > 0 && pts[hi][1] < 1 && pts[lo][1] < pts[hi][1])) return null;
    const walk = (from: number, to: number): UvPoint[] => {
        const out: UvPoint[] = [];
        for (let i = from; ; i = (i + 1) % pts.length) {
            out.push(pts[i]);
            if (i === to) return out;
        }
    };
    const a = walk(lo, hi); // lower → upper, one way round
    const b = walk(hi, lo).reverse(); // lower → upper, the other way
    const side = (arc: UvPoint[]) => arc.slice(1, -1).reduce((s, p) => s + p[0], 0);
    return side(a) < side(b) ? { neg: a, pos: b } : { neg: b, pos: a };
}

/**
 * The band's domain with the openings `rings` (in the rotated domain, `u'`
 * in `[0, 1)`) taken out where the seam runs through them:
 * counter-clockwise, for the strip triangulator's `outerRing`. `null` when
 * a ring does not cross the seam as a window does (twice, clear of the
 * rails), or two of them overlap along it.
 * @internal
 */
export function seamBittenDomain(rings: readonly (readonly UvPoint[])[]): UvPoint[] | null {
    const cuts = rings.map(cutAtSeam);
    if (cuts.some((c) => !c)) return null;
    const sorted = (cuts as Array<{ neg: UvPoint[]; pos: UvPoint[] }>).slice().sort((a, b) => a.neg[0][1] - b.neg[0][1]);
    for (let i = 1; i < sorted.length; i++) {
        if (!(sorted[i].neg[0][1] > sorted[i - 1].neg[sorted[i - 1].neg.length - 1][1])) return null;
    }
    const out: UvPoint[] = [[0, 0], [1, 0]];
    for (const c of sorted) {
        const right = c.neg.map(([u, v]) => [u + 1, v] as UvPoint);
        right[0] = [1, right[0][1]];
        right[right.length - 1] = [1, right[right.length - 1][1]];
        out.push(...right);
    }
    out.push([1, 1], [0, 1]);
    for (const c of sorted.slice().reverse()) out.push(...c.pos.slice().reverse()); // upper → lower
    return signedArea(out) > 0 ? out : null;
}

/**
 * A face filling the opening `ring` where the seam runs through it: the
 * two pieces either side of the seam, counter-clockwise, the left one at
 * `u' = 0` and the right one at `u' = 1`. `null` as for {@link seamBittenDomain}.
 * @internal
 */
export function seamBites(ring: readonly UvPoint[]): UvPoint[][] | null {
    const cut = cutAtSeam(ring);
    if (!cut) return null;
    const right = cut.neg.map(([u, v]) => [u + 1, v] as UvPoint);
    right[0] = [1, right[0][1]];
    right[right.length - 1] = [1, right[right.length - 1][1]];
    const orient = (r: UvPoint[]) => (signedArea(r) > 0 ? r : r.slice().reverse());
    return [orient(cut.pos), orient(right)];
}
