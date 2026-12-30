/**
 * Where a marched branch meets a rim of one surface that lies on the other
 * (`FaceFaceIntersection.ts`, `solveThrough`).
 * @internal
 */
import { projectToSurface } from './CurveSurfaceSolve';
import { betweenNodes, bounds, coord, evAt, node, onSharedRim, sinAt, STEP_FRACTION, TANGENT_SIN, withCoord, type Branch, type MarchPair, type Node4 } from './FaceMarch';

/** Samples along a rim searched for the point where the two surfaces are tangent, and halvings that refine it. */
const RIM_SAMPLES = 64, RIM_HALVINGS = 60;
/** How much nearer or farther than on its chord, as a part of it, a point of the branch may be from the rim before the turn. */
const TURN_REL = 1 / 128;
/** The least length, in bands, a step is read along a bound at: a branch traced from a point on the bound begins with a shorter one. */
const SHORT_STEP = 256;

/**
 * Where a branch ends whose last node is `y` and the one before it `x`,
 * `y` on a domain bound lying on the other surface to `band` (a push's wall
 * raised on an edge of the face it cuts). The branch runs up to that rim,
 * turns a hair short of it and follows it, so the walk's own end is
 * anywhere along the rim. It meets the rim where the surfaces are tangent,
 * the cross product of their normals changing sense along it, or falling to
 * nothing and rising again: `to`. `from` is the last point of the branch
 * before its turn; the straight link between the two lies on both surfaces
 * to `band`.
 * `'free'` where the bound is no such rim; `null` where no tangent point
 * is found on it near `x`, or the link leaves a surface.
 * @internal
 */
export function endOnRim(cx: MarchPair, x: Node4, y: Node4, band: number): { from: Node4; to: Node4 } | 'free' | null {
    const i = [0, 1, 2, 3].find((k) => bounds(cx, k)?.includes(coord(y, k)));
    if (i === undefined) return 'free';
    const free = i ^ 1, onA = i < 2, cy = coord(y, free), lim = bounds(cx, free);
    const read = (c: number): { n: Node4; res: number; turn: number } => {
        const at = withCoord(y, free, c);
        const P = onA ? cx.SA.point(cx.A.wrapU(at.u), at.v) : cx.SB.point(cx.B.wrapU(at.s), at.t);
        const q = projectToSurface(onA ? cx.SB : cx.SA, P, onA ? { u: x.s, v: x.t } : { u: x.u, v: x.v });
        const n = node(onA ? { ...at, s: q.u, t: q.v } : { ...at, u: q.u, v: q.v }, P), e = evAt(cx, n);
        const along = onA ? (free === 0 ? e.su : e.sv) : (free === 2 ? e.ss : e.st);
        return { n, res: q.dist, turn: e.su.clone().cross(e.sv).cross(e.ss.clone().cross(e.st)).dot(along) };
    };
    // A step so short that every point of it is within the band is read as a longer one.
    const step = x.P.distanceTo(y.P), reach = step > 0 ? (coord(x, free) - cy) * Math.max(1, SHORT_STEP * band / step) : 0, half = cy + reach / 2;
    const stands = reach === 0 ? Infinity : read(lim ? Math.min(lim[1], Math.max(lim[0], half)) : half).res;
    if (stands > band) return 'free';
    // From one reach short of `y` to one past `x`: the change of sense nearest `x`.
    const c = (k: number) => { const w = cy + reach * (3 * k / RIM_SAMPLES - 1); return lim ? Math.min(lim[1], Math.max(lim[0], w)) : w; };
    const turns = Array.from({ length: RIM_SAMPLES + 1 }, (_, k) => read(c(k)).turn), off = (k: number) => Math.abs(c(k) - coord(x, free));
    let best: number | null = null;
    for (let k = 0; k < RIM_SAMPLES; k++) if (turns[k] * turns[k + 1] < 0 && (best === null || off(k) < off(best))) best = k;
    let lo: number, hi: number;
    if (best !== null) {
        [lo, hi] = [c(best), c(best + 1)];
        for (let h = 0; h < RIM_HALVINGS; h++) { const m = (lo + hi) / 2; if (read(m).turn * turns[best] > 0) lo = m; else hi = m; }
    } else {
        // It may only touch 0 there: where it is least, by ternary search. The link below says whether the surfaces meet there.
        const least = turns.reduce((m, t, k) => (Math.abs(t) < Math.abs(turns[m]) ? k : m), 0);
        // Neither, the surfaces crossing at `y` and the rim leaving the other one: a plain crossing, within the band only because the step is short (a cut 0.01 deep).
        if (least === 0 || least === RIM_SAMPLES) return stands > cx.tol && sinAt(evAt(cx, y)) > TANGENT_SIN ? 'free' : null;
        [lo, hi] = [c(least - 1), c(least + 1)];
        for (let h = 0; h < RIM_HALVINGS; h++) {
            const [m, n] = [lo + (hi - lo) / 3, hi - (hi - lo) / 3];
            if (Math.abs(read(m).turn) < Math.abs(read(n).turn)) hi = n; else lo = m;
        }
    }
    const to = read((lo + hi) / 2), chord = x.P.distanceTo(to.n.P);
    let from: Node4 = x;
    for (let part = 1 / 2; part * chord > band; part /= 2) {
        const n = betweenNodes(cx, x, to.n, 1 - part);
        if (!n || Math.abs(n.P.distanceTo(to.n.P) - part * chord) > TURN_REL * part * chord) break;
        from = n;
    }
    const mid = from.P.clone().lerp(to.n.P, 0.5);
    return [to.res, projectToSurface(cx.SA, mid, from).dist, projectToSurface(cx.SB, mid, { u: from.s, v: from.t }).dist].every((d) => d <= band) ? { from, to: to.n } : null;
}

/**
 * How far from a point where two surfaces are tangent they stay within the
 * tolerance of each other.
 * @internal
 */
export const tangentReach = (cx: Pick<MarchPair, 'tol' | 'scale'>): number => Math.sqrt(cx.tol * cx.scale);

/**
 * Whether `b`, traced from a seed on or beside a rim both faces hold, sets
 * out along that rim and then stalls or leaves it: the outline the two
 * share, taken for a crossing. Close by where their other curve meets it
 * the surfaces are so nearly one that the walk can step off the rim by less
 * than {@link tangentReach} and go on beside it, or onto the other curve,
 * which is traced from a seed of its own (ABC-0007 00077087). A branch
 * along the rim from bound to bound is the outline whole, and kept.
 * @internal
 */
export function straysFromRim(cx: MarchPair, seed: Node4, b: Branch): boolean {
    const on = (n: Node4) => !!cx.nearOutline?.every((near) => near(n.P)), at = b.nodes.indexOf(seed);
    if (at < 0 || !on(seed)) return false;
    let lo = at, hi = at;
    while (lo > 0 && on(b.nodes[lo - 1])) lo--;
    while (hi < b.nodes.length - 1 && on(b.nodes[hi + 1])) hi++;
    const along = Math.max(b.nodes[lo].P.distanceTo(seed.P), b.nodes[hi].P.distanceTo(seed.P));
    return along > STEP_FRACTION * cx.scale / 8 && (lo > 0 || hi < b.nodes.length - 1 || !!b.ends?.includes('stalled'));
}

/**
 * `b` with each end that lies on a rim both faces hold, the surfaces tangent
 * there, moved to the point of the rim where they are (`endOnRim`). Beside
 * it the two surfaces are so nearly one that a step's own solve may stop
 * anywhere within the square root of the tolerance: nodes that near the end
 * are left out.
 * @internal
 */
export function settleRimEnds(cx: MarchPair, b: Branch): Branch {
    if (!b.ends) return b;
    let nodes = b.nodes;
    for (const last of [false, true]) {
        const n = last ? [...nodes].reverse() : nodes, y = n[0];
        if (!onSharedRim(cx, y, y.P) || sinAt(evAt(cx, y)) > TANGENT_SIN) continue;
        const near = tangentReach(cx), k = n.findIndex((q) => q.P.distanceTo(y.P) > near);
        const end = k > 0 ? endOnRim(cx, n[k], y, cx.tol) : null;
        if (!end || end === 'free' || end.to.P.distanceTo(y.P) > near) continue;
        nodes = last ? [...n.slice(k).reverse(), end.to] : [end.to, ...n.slice(k)];
    }
    return nodes === b.nodes ? b : { ...b, nodes };
}
