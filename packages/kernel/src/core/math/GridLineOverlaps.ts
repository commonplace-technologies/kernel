/**
 * Ring pieces lying along one grid line of a trimmed strip's `(u, v)`
 * domain, split at each other's ends, for the column tracer in
 * `./RuledStripColumnTrim.ts`.
 * @internal
 */
import type { UvPoint } from './RuledStripTrim';

/** A directed ring piece, `p → q`, in `(u, v)`. */
interface DirectedSeg {
    readonly p: UvPoint;
    readonly q: UvPoint;
}

/**
 * `segs` with every ruling-aligned piece lying ON a grid line split at
 * the ends of the other pieces on that line that fall inside it. Two
 * pieces running opposite ways over one stretch of a line then share
 * their split pieces exactly, and the cancel step removes them: a ring
 * that runs down a line and back up part of it (a zero-area spike, e.g.
 * a rim whose first samples project onto the seam ruling the loop came
 * down) leaves no piece pointing out of the domain, which no column could
 * hold. Pieces off the lines, and lines with one piece, come back as they
 * were.
 * @internal
 */
export function splitOverlapsOnLines(
    segs: readonly DirectedSeg[],
    gridIndex: ReadonlyMap<number, unknown>,
): DirectedSeg[] {
    const onLine = new Map<number, UvPoint[]>();
    let shared = 0;
    for (const s of segs) {
        if (s.p[0] !== s.q[0] || !gridIndex.has(s.p[0])) continue;
        let ends = onLine.get(s.p[0]);
        if (!ends) { ends = []; onLine.set(s.p[0], ends); } else shared++;
        ends.push(s.p, s.q);
    }
    if (shared === 0) return segs.slice();
    for (const ends of onLine.values()) ends.sort((a, b) => a[1] - b[1]);
    const out: DirectedSeg[] = [];
    for (const s of segs) {
        const ends = s.p[0] === s.q[0] ? onLine.get(s.p[0]) : undefined;
        if (!ends || ends.length <= 2) { out.push(s); continue; }
        const lo = Math.min(s.p[1], s.q[1]), hi = Math.max(s.p[1], s.q[1]);
        const inside = ends.filter((w) => w[1] > lo && w[1] < hi);
        if (inside.length === 0) { out.push(s); continue; }
        if (s.q[1] < s.p[1]) inside.reverse();
        let from = s.p;
        for (const w of inside) {
            if (w[1] === from[1]) continue;
            out.push({ p: from, q: w });
            from = w;
        }
        out.push({ p: from, q: s.q });
    }
    return out;
}
