/**
 * The seed leaves of the face × face march (`FaceFaceIntersection.ts`,
 * ADR-108 K3.2): pairs of subdivision nodes of the two surfaces, under a
 * leaf size, whose boxes meet; and the size of the box where the two
 * surfaces meet, which a second, finer seeding is sized to.
 * @internal
 */
import { Vector3 } from './linear';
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

/** {@link finerSeedSize} over a narrow surface's width: the march's first leaf is an eighth of the size, a quarter of the width. */
const NARROW_LEAVES = 2;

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
 * ({@link FINE_MEETING_FRACTION}); else, where one surface is narrow for
 * that scale and the first seeding `found` a curve, a size whose first leaf
 * is a quarter as wide as it: no leaf within half its own size of a curve found
 * is solved from, so a second curve along a narrow surface was passed over
 * (ABC 00067184: a push cutter's round wall beside a bore, 2.5 mm between
 * the two rulings they meet in, on a part 55 mm long).
 * @internal
 */
export function finerSeedSize(SA: SurfaceEval, SB: SurfaceEval, tol: number, scale: number, found: boolean): number | null {
    const meet = meetingDiagonal(SA, SB, tol);
    if (!(meet > 0)) return null;
    if (meet < FINE_MEETING_FRACTION * scale) return meet;
    if (!found) return null;
    const across = NARROW_LEAVES * Math.min(acrossLength(SA), acrossLength(SB));
    return across > tol && across < scale / 2 ? across : null;
}

/** The middle of a box.
 * @internal
 */
export function boxCenter(b: Box3): Vector3 {
    return new Vector3((b.lo[0] + b.hi[0]) / 2, (b.lo[1] + b.hi[1]) / 2, (b.lo[2] + b.hi[2]) / 2);
}
