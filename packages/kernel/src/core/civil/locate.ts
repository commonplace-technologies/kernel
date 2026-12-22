/**
 * The inverse of an alignment: the distance along and offset of a point.
 * A foot of the perpendicular is a zero of g(d) = (P(d) − X)·T(d), the
 * derivative of half the squared distance, with g′(d) = 1 + κ·(P − X)·N
 * (N the left normal). Each segment is sampled finely enough that the
 * heading turns at most 0.05 rad between samples; every sign change of g
 * from − to + (a nearest point, not a farthest one) is refined by
 * Newton–Raphson iteration safeguarded by bisection.
 *
 * Segments are skipped by a bound: every point of a segment of length L
 * lies within L/2 of its middle point.
 */
import { headingRadians } from './segment';
import type { Segment } from './segment';
import type { Point2 } from '../analysis/Unfolding';
import { RESOLUTION_REL, UNIT_ZERO } from '../math/tolerances/basis';
import * as libm from '../math/fdlibm';

/**
 * Where a point lies relative to an alignment: the distance along, the station and the offset across.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface Located {
    /** The distance along the alignment of the nearest point on it, in meters. */
    readonly distanceAlong: number;
    /** Station at that distance (filled by the alignment). */
    readonly station: number;
    /** Signed distance across: + left of the direction of travel. */
    readonly offset: number;
    /** The foot on the alignment. */
    readonly foot: Point2;
    /** Set when the point lies past an end: the foot is that end, and `offset` is the distance across at it. */
    readonly beyond?: 'start' | 'end';
}

type Foot = Omit<Located, 'station'>;

const SAMPLE_TURN = 0.05;

function g(seg: Segment, s: number, x: Point2): { g: number; dg: number; across: number; foot: Point2 } {
    const q = seg.at(s);
    const c = libm.cos(headingRadians(q)), sn = libm.sin(headingRadians(q));
    const dx = q.point[0] - x[0], dy = q.point[1] - x[1];
    const along = dx * c + dy * sn;
    const across = -dx * sn + dy * c; // (P − X)·N
    return { g: along, dg: 1 + q.curvature * across, across: -across, foot: q.point };
}

interface Indexed { from: number; segment: Segment; mid: Point2; half: number; samples: number }

/**
 * @internal
 */
export class Locator {
    private readonly runs: Indexed[];
    private readonly total: number;
    /** Where one segment meets the next: the point, the heading arriving and the heading leaving. */
    private readonly joins: { d: number; p: Point2; inHeading: number; outHeading: number }[];
    constructor(runs: readonly { from: number; segment: Segment }[], total: number) {
        this.total = total;
        this.runs = runs.filter((r) => r.segment.length > 0).map(({ from, segment }) => {
            const L = segment.length;
            let turn = 0, prev = headingRadians(segment.at(0));
            for (let i = 1; i <= 16; i++) { const h = headingRadians(segment.at((L * i) / 16)); turn += Math.abs(h - prev); prev = h; }
            return { from, segment, mid: segment.at(L / 2).point, half: L / 2, samples: Math.max(8, Math.ceil(turn / SAMPLE_TURN)) };
        });
        this.joins = [];
        for (let k = 1; k < this.runs.length; k++) {
            const a = this.runs[k - 1].segment.at(this.runs[k - 1].segment.length), b = this.runs[k].segment.at(0);
            this.joins.push({ d: this.runs[k].from, p: a.point, inHeading: headingRadians(a), outHeading: headingRadians(b) });
        }
    }

    private bound(r: Indexed, x: Point2): number {
        const dx = r.mid[0] - x[0], dy = r.mid[1] - x[1];
        return Math.sqrt(dx * dx + dy * dy) - r.half;
    }

    /** The feet of perpendiculars from `x` on one segment. */
    private feet(r: Indexed, x: Point2, out: Foot[]): void {
        const { segment, from, samples: n } = r;
        const L = segment.length;
        let a = 0, ga = g(segment, 0, x).g;
        for (let i = 1; i <= n; i++) {
            const b = (L * i) / n, gb = g(segment, b, x).g;
            if (ga <= 0 && gb >= 0 && !(ga === 0 && i > 1)) {
                // Bracketed: Newton–Raphson, falling back to bisection when a step leaves [lo, hi].
                let lo = a, hi = b, s = ga === gb ? a : a + (b - a) * (-ga / (gb - ga));
                for (let k = 0; k < 80; k++) {
                    const q = g(segment, s, x);
                    if (q.g < 0) lo = s; else hi = s;
                    let next = s - q.g / q.dg;
                    if (!(next > lo && next < hi) || !Number.isFinite(next)) next = (lo + hi) / 2;
                    if (Math.abs(next - s) <= UNIT_ZERO * Math.max(1, L)) { s = next; break; }
                    s = next;
                }
                const q = g(segment, s, x);
                const d = from + s;
                if (!out.some((h) => Math.abs(h.distanceAlong - d) <= RESOLUTION_REL * Math.max(1, this.total))) out.push({ distanceAlong: d, offset: q.across, foot: q.foot });
            }
            a = b;
            ga = gb;
        }
    }

    /**
     * The joins `x` lies past the end of one segment and before the start
     * of the next (outside a kink, however slight): there the nearest point
     * is the join itself, a foot neither segment's sampling finds.
     */
    private kinks(x: Point2, out: Foot[]): void {
        for (const j of this.joins) {
            const dx = j.p[0] - x[0], dy = j.p[1] - x[1];
            const gIn = dx * libm.cos(j.inHeading) + dy * libm.sin(j.inHeading);
            const gOut = dx * libm.cos(j.outHeading) + dy * libm.sin(j.outHeading);
            if (!(gIn < 0 && gOut > 0)) continue;
            if (out.some((h) => Math.abs(h.distanceAlong - j.d) <= RESOLUTION_REL * Math.max(1, this.total))) continue;
            // Signed across: + left of the heading arriving.
            const across = -(-dx * libm.sin(j.inHeading) + dy * libm.cos(j.inHeading));
            out.push({ distanceAlong: j.d, offset: Math.sign(across) * Math.sqrt(dx * dx + dy * dy), foot: j.p });
        }
    }

    private ends(x: Point2): Foot {
        const first = this.runs[0], last = this.runs[this.runs.length - 1];
        const s = g(first.segment, 0, x), e = g(last.segment, last.segment.length, x);
        const ds = s.g * s.g + s.across * s.across, de = e.g * e.g + e.across * e.across;
        return ds <= de ? { distanceAlong: 0, offset: s.across, foot: s.foot, beyond: 'start' } : { distanceAlong: this.total, offset: e.across, foot: e.foot, beyond: 'end' };
    }

    /** Every foot within `within` of `x`, nearest first; the nearer end (marked `beyond`) when there is none at all. */
    all(x: Point2, within = Infinity): Foot[] {
        const out: Foot[] = [];
        for (const r of this.runs) if (this.bound(r, x) <= within) this.feet(r, x, out);
        this.kinks(x, out);
        const kept = out.filter((h) => Math.abs(h.offset) <= within);
        if (!out.length) { const e = this.ends(x); if (Math.abs(e.offset) <= within || within === Infinity) kept.push(e); }
        return kept.sort((p, q) => Math.abs(p.offset) - Math.abs(q.offset));
    }

    /** The nearest foot (best-first over the segments by their bound); the nearer end, marked `beyond`, when the point is past both. */
    nearest(x: Point2): Foot {
        const order = this.runs.map((r) => ({ r, b: this.bound(r, x) })).sort((p, q) => p.b - q.b);
        let best: Foot | undefined;
        const out: Foot[] = [];
        for (const { r, b } of order) {
            if (best && b > Math.abs(best.offset)) break;
            out.length = 0;
            this.feet(r, x, out);
            for (const h of out) if (!best || Math.abs(h.offset) < Math.abs(best.offset)) best = h;
        }
        out.length = 0;
        this.kinks(x, out);
        for (const h of out) if (!best || Math.abs(h.offset) < Math.abs(best.offset)) best = h;
        // An end wins when the point lies past it and it is nearer than every foot.
        const first = this.runs[0], last = this.runs[this.runs.length - 1];
        const s = g(first.segment, 0, x), e = g(last.segment, last.segment.length, x);
        const ends: Foot[] = [];
        if (s.g > 0) ends.push({ distanceAlong: 0, offset: s.across, foot: s.foot, beyond: 'start' });
        if (e.g < 0) ends.push({ distanceAlong: this.total, offset: e.across, foot: e.foot, beyond: 'end' });
        const far = (h: Foot) => { const dx = h.foot[0] - x[0], dy = h.foot[1] - x[1]; return dx * dx + dy * dy; };
        for (const h of ends) if (!best || far(h) < far(best)) best = h;
        return best ?? this.ends(x);
    }
}
