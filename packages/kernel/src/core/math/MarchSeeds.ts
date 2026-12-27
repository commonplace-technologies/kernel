/**
 * The seed leaves of the face × face march (`FaceFaceIntersection.ts`,
 * ADR-108 K3.2): pairs of subdivision nodes of the two surfaces, under a
 * leaf size, whose boxes meet; and the size of the box where the two
 * surfaces meet, which a second, finer seeding is sized to.
 * @internal
 */
import { Vector3 } from './linear';
import { segDistance } from './CurveExtent';
import { projectToSurface } from './SurfaceProjection';
import { PARAM_RESOLUTION } from './tolerances/basis';
import { boxDiag, type Box3, type SurfaceEval, type SurfNode } from './CurveSurfaceSolve';

/** Box-pair tests and leaves per seeding level. */
const PAIR_BUDGET = 400000;
const LEAF_BUDGET = 20000;

/**
 * Where the two surfaces' boxes meet over less than this fraction of the
 * pair's scale, the march's first leaf is already larger than the whole
 * meeting, and the march is seeded once more at the meeting's size.
 * @internal
 */
export const FINE_MEETING_FRACTION = 1 / 8;

/**
 * A branch traced in fewer nodes than this is walked again in steps of this
 * fraction of the distance between its ends (`traceBranch`).
 * @internal
 */
export const SHORT_BRANCH_NODES = 8;

/** {@link finerSeedSize} over a narrow surface's width: the march's first leaf is an eighth of the size, a quarter of the width. */
const NARROW_LEAVES = 2;

/**
 * The narrowest surface, over the pair's scale, that is seeded finely along
 * its whole length: the leaves grow as the length over the width, and a
 * sliver takes seconds (1.3e-6 of the scale wide: 15 s a pair, fuzz hunt
 * hang-verbs-revolve-push).
 */
const NARROWEST_FRACTION = 1 / 256;

/**
 * The least sine of the angle between the surfaces' normals at every node
 * of a crossing the finer seeding adds. Two faces that nearly lie on each
 * other (a few hundredths of a radian apart, ABC 00067529) give the finer
 * seeds hairpins out of a boundary and back; the crossings it is for meet
 * at a third of a radian or more (ABC 00079111).
 * @internal
 */
export const FINE_CROSSING_SIN = 0.1;

function boxesMeet(a: Box3, b: Box3, pad: number): boolean {
    for (let k = 0; k < 3; k++) if (a.lo[k] - pad > b.hi[k] || b.lo[k] - pad > a.hi[k]) return false;
    return true;
}

/**
 * The node pairs of `SA` and `SB` under `L` whose boxes meet (padded by
 * `tol`), the larger node split first, and whether the budgets stopped the
 * subdivision before it was done.
 * @internal
 */
export function seedLeaves(SA: SurfaceEval, SB: SurfaceEval, tol: number, L: number): { leaves: Array<[SurfNode, SurfNode]>; exhausted: boolean } {
    const stack: Array<[SurfNode, SurfNode]> = [];
    for (const a of SA.nodes()) for (const b of SB.nodes()) stack.push([a, b]);
    const leaves: Array<[SurfNode, SurfNode]> = [];
    let tests = 0;
    while (stack.length > 0 && tests < PAIR_BUDGET && leaves.length < LEAF_BUDGET) {
        const [a, b] = stack.pop()!;
        tests++;
        if (!boxesMeet(a.box, b.box, tol)) continue;
        const da = boxDiag(a.box), db = boxDiag(b.box);
        if (da <= L && db <= L) { leaves.push([a, b]); continue; }
        if (da >= db) for (const c of a.split()) stack.push([c, b]);
        else for (const c of b.split()) stack.push([a, c]);
    }
    return { leaves, exhausted: stack.length > 0 };
}

/**
 * The diagonal of the box where the boxes of `SA`'s and `SB`'s root nodes
 * meet, each padded by `tol`; 0 where they do not meet.
 * @internal
 */
function meetingDiagonal(SA: SurfaceEval, SB: SurfaceEval, tol: number): number {
    const lo = [-Infinity, -Infinity, -Infinity], hi = [Infinity, Infinity, Infinity];
    for (const S of [SA, SB]) {
        for (let i = 0; i < 3; i++) {
            let l = Infinity, h = -Infinity;
            for (const n of S.nodes()) { l = Math.min(l, n.box.lo[i]); h = Math.max(h, n.box.hi[i]); }
            lo[i] = Math.max(lo[i], l - tol);
            hi[i] = Math.min(hi[i], h + tol);
        }
    }
    let d2 = 0;
    for (let i = 0; i < 3; i++) {
        if (!(hi[i] >= lo[i])) return 0;
        d2 += (hi[i] - lo[i]) ** 2;
    }
    return Math.sqrt(d2);
}

/** Segments of the polyline {@link acrossLength} measures a surface's middle curves by. */
const ACROSS_SEGMENTS = 8;

/**
 * How far it is across a surface the narrow way: the length of its middle
 * curve in `u` or in `v`, the shorter. A curve the other surface cuts it
 * along may run the long way, two of them no farther apart than this
 * (a bore and a round wall beside its axis meet in two rulings).
 */
function acrossLength(S: SurfaceEval): number {
    const um = (S.u0 + S.u1) / 2, vm = (S.v0 + S.v1) / 2;
    const along = (at: (k: number) => Vector3): number => {
        let d = 0, p = at(0);
        for (let i = 1; i <= ACROSS_SEGMENTS; i++) { const q = at(i / ACROSS_SEGMENTS); d += q.distanceTo(p); p = q; }
        return d;
    };
    return Math.min(along((k) => S.point(S.u0 + k * (S.u1 - S.u0), vm)), along((k) => S.point(um, S.v0 + k * (S.v1 - S.v0))));
}

/**
 * The size a second, finer seeding of the march is sized to, or null where
 * the first's levels are fine enough already: the box where the surfaces
 * meet, where it is much smaller than the pair's `scale`
 * ({@link FINE_MEETING_FRACTION}; ABC 00079111: a push cutter's rounded
 * floor dips below a 15 cm rod in loops 2 mm long, one found; ABC 00062180:
 * a wall band 1.5e-5 wide on a cutter wall); else, where one surface is narrow for
 * that scale and the first seeding `found` a curve, a size whose first leaf
 * is a quarter as wide as it: no leaf within half its own size of a curve found
 * is solved from, so a second curve along a narrow surface was passed over
 * (ABC 00067184: a push cutter's round wall beside a bore, 2.5 mm between
 * the two rulings they meet in, on a part 55 mm long), but for a sliver
 * ({@link NARROWEST_FRACTION}).
 * @internal
 */
export function finerSeedSize(SA: SurfaceEval, SB: SurfaceEval, tol: number, scale: number, found: boolean): number | null {
    const meet = meetingDiagonal(SA, SB, tol);
    if (!(meet > 0)) return null;
    if (meet < FINE_MEETING_FRACTION * scale) return meet;
    if (!found) return null;
    const width = Math.min(acrossLength(SA), acrossLength(SB)), across = NARROW_LEAVES * width;
    return width > Math.max(tol, NARROWEST_FRACTION * scale) && across < scale / 2 ? across : null;
}

/** The middle of a box.
 * @internal
 */
export function boxCenter(b: Box3): Vector3 {
    return new Vector3((b.lo[0] + b.hi[0]) / 2, (b.lo[1] + b.hi[1]) / 2, (b.lo[2] + b.hi[2]) / 2);
}

/** The two surfaces of a march, each one's `u` brought into its domain by `wrapU`. */
interface MarchPair { SA: SurfaceEval; SB: SurfaceEval; A: { wrapU(u: number): number }; B: { wrapU(u: number): number }; tol: number }

/**
 * Does a neighborhood of `x` lie on both surfaces? Points a 64th of A's domain away, projected onto B; one
 * falling off B's domain says nothing (a wall narrower than that step on a patch it lies on: ABC 00069438).
 * With fewer than two said, the same from B onto A.
 * @internal
 */
export function coincidentAt(cx: MarchPair, x: { u: number; v: number; s: number; t: number }): boolean {
    const probe = (S: SurfaceEval, T: SurfaceEval, wrapS: (u: number) => number, at: [number, number], seed: [number, number]): number => {
        const du = (S.u1 - S.u0) / 64, dv = (S.v1 - S.v0) / 64;
        const eu = PARAM_RESOLUTION * (T.u1 - T.u0), ev = PARAM_RESOLUTION * (T.v1 - T.v0);
        const inT = (u: number, v: number) => (T.closedU || (u > T.u0 + eu && u < T.u1 - eu)) && v > T.v0 + ev && v < T.v1 - ev;
        let checked = 0;
        for (const [a, b] of [[du, 0], [-du, 0], [0, dv], [0, -dv]]) {
            const u = at[0] + a, v = at[1] + b;
            if ((!S.closedU && (u < S.u0 || u > S.u1)) || v < S.v0 || v > S.v1) continue;
            const q = projectToSurface(T, S.point(wrapS(u), v), { u: seed[0], v: seed[1] });
            if (!inT(q.u, q.v)) continue;
            if (q.dist > cx.tol) return -1;
            checked++;
        }
        return checked;
    };
    const fromA = probe(cx.SA, cx.SB, cx.A.wrapU, [x.u, x.v], [x.s, x.t]);
    if (fromA === -1) return false;
    if (fromA >= 2) return true;
    return probe(cx.SB, cx.SA, cx.B.wrapU, [x.s, x.t], [x.u, x.v]) >= 2;
}

/** The distance from `p` to the nearest of `branches`, each read as the polyline of its nodes.
 * @internal
 */
export function distanceToBranches(p: Vector3, branches: readonly { readonly nodes: readonly { readonly P: Vector3 }[] }[]): number {
    let d = Infinity;
    for (const { nodes: n } of branches) {
        if (n.length === 1) d = Math.min(d, p.distanceTo(n[0].P));
        for (let i = 0; i + 1 < n.length; i++) d = Math.min(d, segDistance(p, n[i].P, n[i + 1].P));
    }
    return d;
}

/**
 * Is the middle of each span of the branch `coarse`, solved from its chord,
 * a point of the branch `fine` walked in short steps, to `near`? `between`
 * gives the curve's point some of the way from one node to the next, in the
 * plane across that chord (through a point, when given).
 * @internal
 */
export function readsAlong<N extends { readonly P: Vector3 }>(
    between: (a: N, c: N, lam: number, through?: Vector3) => Vector3 | null, coarse: readonly N[], fine: readonly N[], near: number,
): boolean {
    if (fine.length < 2) return false;
    for (let i = 0; i + 1 < coarse.length; i++) {
        const m = between(coarse[i], coarse[i + 1], 0.5);
        if (!m) return false;
        let k = 0;
        for (let j = 1; j + 1 < fine.length; j++) if (segDistance(m, fine[j].P, fine[j + 1].P) < segDistance(m, fine[k].P, fine[k + 1].P)) k = j;
        const a = fine[k], d = fine[k + 1].P.clone().sub(a.P);
        const on = between(a, fine[k + 1], Math.min(1, Math.max(0, m.clone().sub(a.P).dot(d) / d.lengthSq())), m);
        if (!on || !(on.distanceTo(m) <= near)) return false;
    }
    return true;
}
