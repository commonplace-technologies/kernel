/**
 * The stretches two curves share (`findOverlaps`), and the projection of a
 * point onto a curve that finds them (`projectOnto`): the curve
 * intersection solver's overlap search, read before its crossings.
 * @internal
 */
import type { Vector3 } from './linear';
import type { CurveCrossing, CurveOverlap } from './CurveIntersection';
import { PARAM_RESOLUTION } from './tolerances/basis';
import { ROUNDING_ZERO } from './tolerances/math';

/** A curve as the search reads it: its point at parameter `t` in `[0, 1]`. */
interface CurvePoints {
    at(t: number): Vector3;
}

/** Samples scanned when projecting a point onto a curve. */
const PROJECT_SCAN = 64;
/** Interior samples that must lie on the other curve for a stretch between two contacts to be an overlap. */
const OVERLAP_PROBES = 7;
/** Bisection steps: enough to take any bracket down to the double's resolution. */
const PARTING_BISECTIONS = 128;

/**
 * The parameter of `E` nearest `p`: a scan, then golden-section search of
 * the best brackets.
 *
 * A curve may stand still over a parameter span: a curve two surfaces
 * share stays at a point through the span its trace gives a crossing of
 * either surface's seam. Two scan samples on such a stretch read the same
 * distance, and so do two golden-section probes on it, so the search
 * would walk onto the stretch whichever side the nearest point is on (two
 * crossing cylinders, the cut along the edge an earlier subtract left:
 * the stretch the cut shares with the edge read as parting short of its
 * end, every frame but a few). Where a sample's neighbor reads the same,
 * the bracket is the half away from it, and a tie inside a bracket moves
 * away from the stretch.
 * @internal
 */
export function projectOnto(E: CurvePoints, p: Vector3): { t: number; dist: number } {
    const d = new Array<number>(PROJECT_SCAN + 1);
    for (let i = 0; i <= PROJECT_SCAN; i++) d[i] = E.at(i / PROJECT_SCAN).distanceToSquared(p);
    const minima: number[] = [];
    // A sample inside a stretch the curve stands still on reads the same as both neighbors: only the stretch's last
    // sample before the curve moves on brackets anything, and a tie must not crowd it out of the three searched
    // (fuzz hunt fb9ff3ce53, run 101: a cut along an edge, both standing still on their seams' spans).
    const flat = (i: number): boolean => (i === 0 || d[i - 1] === d[i]) && (i === PROJECT_SCAN || d[i + 1] === d[i]);
    for (let i = 0; i <= PROJECT_SCAN; i++) {
        if ((i === 0 || d[i] <= d[i - 1]) && (i === PROJECT_SCAN || d[i] <= d[i + 1]) && !flat(i)) minima.push(i);
    }
    if (minima.length === 0) minima.push(0);
    minima.sort((x, y) => d[x] - d[y]);
    let best = { t: 0, dist: Infinity };
    const g = (Math.sqrt(5) - 1) / 2;
    for (const i of minima.slice(0, 3)) {
        // A neighbor at the same distance: the curve stands still toward it.
        const stillBelow = i > 0 && d[i - 1] === d[i];
        const stillAbove = i < PROJECT_SCAN && d[i + 1] === d[i];
        let lo = Math.max(0, (stillBelow ? i : i - 1) / PROJECT_SCAN);
        let hi = Math.min(1, (stillAbove ? i : i + 1) / PROJECT_SCAN);
        // On a tie, away from the stretch the curve stands still on (toward `lo` where it is at `hi`).
        const tieTowardLo = stillAbove && !stillBelow;
        let c = hi - g * (hi - lo);
        let e = lo + g * (hi - lo);
        let fc = E.at(c).distanceToSquared(p);
        let fe = E.at(e).distanceToSquared(p);
        for (let k = 0; k < 80 && hi - lo > ROUNDING_ZERO; k++) {
            if (fc < fe || (fc === fe && tieTowardLo)) {
                hi = e; e = c; fe = fc; c = hi - g * (hi - lo); fc = E.at(c).distanceToSquared(p);
            } else {
                lo = c; c = e; fc = fe; e = lo + g * (hi - lo); fe = E.at(e).distanceToSquared(p);
            }
        }
        for (const t of [lo, hi, (lo + hi) / 2, i / PROJECT_SCAN]) {
            const dist = Math.sqrt(E.at(t).distanceToSquared(p));
            if (dist < best.dist) best = { t, dist };
        }
    }
    return best;
}

/** How far from a contact (in `A`'s parameter) {@link togetherBeside} looks. */
const BESIDE_STEP = 1 / 64;

/**
 * Whether `A` lies on `B` a step to either side of `A`'s parameter `s`
 * (a contact the curves may share a stretch from), on a side outside
 * every stretch in `shared` (in `A`'s parameter) already found.
 * @internal
 */
export function togetherBeside(A: CurvePoints, B: CurvePoints, s: number, tol: number, shared: readonly CurveOverlap[] = []): boolean {
    for (const t of [s - BESIDE_STEP, s + BESIDE_STEP]) {
        if (t < 0 || t > 1) continue;
        if (shared.some((o) => t >= Math.min(o.a[0], o.a[1]) && t <= Math.max(o.a[0], o.a[1]))) continue;
        if (projectOnto(B, A.at(t)).dist <= tol) return true;
    }
    return false;
}

/** Points between an overlap's end and a root that {@link besideOverlapEnd} reads. */
const BESIDE_END_SAMPLES = 8;

/**
 * Whether a root at `A`'s parameter `s` lies within `reach` of an end of
 * the stretch `o`, with `A` on `B` all the way between: the curves leaving
 * that end tangentially, a touch the overlap search read as a stretch a
 * hair long. The roots beside it are that touch read again, not crossings
 * (fuzz hunt fb9ff3ce53, run 101: a section of a ruled wall leaving the
 * wall's rim circle at a corner the two share, within the tolerance for
 * 6e-4, read as 3 to 28 roots that never settled).
 * @internal
 */
export function besideOverlapEnd(A: CurvePoints, B: CurvePoints, o: CurveOverlap, s: number, tol: number, reach: number): boolean {
    return o.a.some((end) => {
        if (A.at(end).distanceTo(A.at(s)) > reach) return false;
        for (let i = 1; i < BESIDE_END_SAMPLES; i++) if (projectOnto(B, A.at(end + (i / BESIDE_END_SAMPLES) * (s - end))).dist > tol) return false;
        return true;
    });
}

/**
 * Where `A`, lying on `B` from parameter `from` toward `to`, leaves it:
 * the curves agree at every probe from `from` up to a point, and not at
 * `to`; `null` where they agree at `to`, or nowhere near `from`. Steps
 * from `from` halve until one lands on `B`, then the parting is bisected
 * between that step and the one before. ABC 0007 00075319: a marched
 * curve laid along a patch's Bézier edge to 1e-11 over 99% of it, its
 * start 2.4e-8 off the edge's end (a band of 1.66e-8); ABC 00063470: one
 * along the last 9% of another; each read as thousands of tangent crossings.
 */
function partingFrom(A: CurvePoints, B: CurvePoints, from: number, to: number, tol: number): number | null {
    const on = (s: number): boolean => projectOnto(B, A.at(s)).dist <= tol;
    if (on(to)) return null;
    let off = to, at = to;
    for (let k = 1; k <= PARTING_HALVINGS; k++) {
        at = from + (to - from) / 2 ** k;
        if (on(at)) break;
        off = at;
    }
    if (!on(at) || Math.abs(at - from) <= PARAM_RESOLUTION) return null;
    let lo = at, hi = off;
    for (let k = 0; k < PARTING_BISECTIONS && Math.abs(hi - lo) > PARAM_RESOLUTION; k++) {
        const m = 0.5 * (lo + hi);
        if (on(m)) lo = m; else hi = m;
    }
    // The stretch from `from` to the parting lies on `B` all along.
    for (let k = 1; k <= OVERLAP_PROBES; k++) if (!on(from + (lo - from) * k / (OVERLAP_PROBES + 1))) return null;
    return lo;
}

/** Halvings of the step from a contact before {@link partingFrom} gives up. */
const PARTING_HALVINGS = 30;

/**
 * The stretches where `A` and `B` lie on each other. Two analytic curves
 * that coincide along a stretch coincide along their whole common
 * continuation, so a shared stretch of two edges always ends at an end
 * of one of them: the candidates are the four end points that lie on
 * the other curve, and the stretch between two consecutive ones is an
 * overlap when every probe of `A` along it lies on `B`.
 * @internal
 */
export function findOverlaps(A: CurvePoints, B: CurvePoints, tol: number, parting = false): {
    overlaps: CurveOverlap[];
    contacts: Array<{ s: number; t: number }>;
} {
    const contacts: Array<{ s: number; t: number }> = [];
    for (const s of [0, 1]) {
        const pr = projectOnto(B, A.at(s));
        if (pr.dist <= tol) contacts.push({ s, t: pr.t });
    }
    for (const t of [0, 1]) {
        const pr = projectOnto(A, B.at(t));
        if (pr.dist <= tol) contacts.push({ s: pr.t, t });
    }
    contacts.sort((p, q) => p.s - q.s);
    const unique = contacts.filter((c, i) => i === 0 || Math.abs(c.s - contacts[i - 1].s) > PARAM_RESOLUTION);
    // Asked for (`solveGeneric`, once the crossings would not settle): with
    // the curves together beside a contact, the stretch they share ends
    // where they part, which is a contact too. Toward a curve end, the
    // search runs to that end; toward the next contact, to halfway there,
    // since the curves lie together at that contact too. Both ends of a
    // marched curve on a circle, leaving it at an angle of 1e-5 (a plane
    // pushed 2.5e-6 up a loft from its rim): within the tolerance for 7% of
    // the curve from each end, and apart between.
    if (parting) {
        const at = unique.map((c) => c.s);
        for (let i = 0; i < at.length; i++) {
            const toward = [i > 0 ? (at[i - 1] + at[i]) / 2 : 0, i + 1 < at.length ? (at[i] + at[i + 1]) / 2 : 1];
            for (const end of toward) {
                if (Math.abs(at[i] - end) <= PARAM_RESOLUTION) continue;
                const s = partingFrom(A, B, at[i], end, tol);
                if (s !== null) unique.push({ s, t: projectOnto(B, A.at(s)).t });
            }
        }
        unique.sort((p, q) => p.s - q.s);
    }
    const overlaps: CurveOverlap[] = [];
    for (let i = 0; i + 1 < unique.length; i++) {
        const c0 = unique[i];
        const c1 = unique[i + 1];
        let onB = true;
        for (let k = 1; k <= OVERLAP_PROBES && onB; k++) {
            const s = c0.s + ((c1.s - c0.s) * k) / (OVERLAP_PROBES + 1);
            onB = projectOnto(B, A.at(s)).dist <= tol;
        }
        if (!onB) continue;
        const last = overlaps[overlaps.length - 1];
        if (last && Math.abs(last.a[1] - c0.s) <= PARAM_RESOLUTION) {
            last.a[1] = c1.s;
            last.b[1] = c1.t;
            last.points[1] = A.at(c1.s);
        } else {
            overlaps.push({ a: [c0.s, c1.s], b: [c0.t, c1.t], points: [A.at(c0.s), A.at(c1.s)] });
        }
    }
    return { overlaps, contacts: unique };
}

/**
 * Crossings inside a shared stretch, at least this many and more than
 * twice as many as at the resolution before, are a stretch read as
 * crossings ({@link pilesUpInside}). A first solve beside a contact that
 * settles finds at most 3 there at any resolution; one that never does,
 * 9 to 30 at the second and four times as many at each after.
 */
const PILED_UP_ROOTS = 8;

/**
 * Whether the crossings of a resolution (`roots`, after `previous`) pile up
 * inside one of the `stretches` the curves share: finer with every
 * resolution and never settling. A first solve beside a contact gives up
 * there rather than run its budget out, which took 20 s a pair beside a
 * loft's rim (fuzz hunt hang-verbs-frame); the parting is tried next either way.
 * @internal
 */
export function pilesUpInside(stretches: readonly CurveOverlap[], roots: readonly CurveCrossing[], previous: readonly CurveCrossing[]): boolean {
    const inside = (r: CurveCrossing) => stretches.some((o) => r.tA > o.a[0] + PARAM_RESOLUTION && r.tA < o.a[1] - PARAM_RESOLUTION);
    const now = roots.filter(inside).length;
    return now >= PILED_UP_ROOTS && now > 2 * previous.filter(inside).length;
}

/**
 * A run of roots read as one touch at once spans at most this many
 * tolerances; a longer run, or a pair, is one touch only where the curves are seen to
 * part on both sides of it ({@link partsAround}).
 */
const CONTACT_RUN_TOLS = 8;

/**
 * How far two curves that touch stay within `tol` of each other, at most:
 * the square root of twice the tolerance times a curvature radius, the
 * pair's `extent` the largest.
 * @internal
 */
export function touchReach(tol: number, extent: number): number {
    return Math.sqrt(2 * tol * extent);
}

/** Steps between two touches at which the curves must lie within the tolerance for the touches to be one. */
const ONE_TOUCH_PROBES = 8;

/**
 * Two touches are one contact: at most `reach` apart, and the curves
 * within `tol` all the way between them. The roots a touch gives move
 * along the stretch the curves stay within `tol` over from one resolution
 * of the solve to the next.
 * @internal
 */
export function oneTouch(A: CurvePoints, B: CurvePoints, c: CurveCrossing, d: CurveCrossing, tol: number, reach: number): boolean {
    if (c.point.distanceTo(d.point) > reach) return false;
    for (let k = 1; k < ONE_TOUCH_PROBES; k++) {
        const f = k / ONE_TOUCH_PROBES;
        if (A.at(c.tA + (d.tA - c.tA) * f).distanceTo(B.at(c.tB + (d.tB - c.tB) * f)) > tol) return false;
    }
    return true;
}

/**
 * Two resolutions of the curve solve agree: the same number of crossings,
 * pairwise within `tol` (two touches: or `together`, {@link oneTouch}),
 * with the same flags.
 * @internal
 */
export function sameCrossings(
    p: readonly CurveCrossing[], q: readonly CurveCrossing[], tol: number, together: (c: CurveCrossing, d: CurveCrossing) => boolean,
): boolean {
    if (p.length !== q.length) return false;
    return p.every((c) => q.some((d) => d.tangent === c.tangent && (d.point.distanceTo(c.point) <= tol || (c.tangent && together(c, d)))));
}

/** Doublings of the step out from a run's middle before {@link partsAround} gives up. */
const PART_DOUBLINGS = 24;

/**
 * Whether `A` leaves `B` on both sides of `A`'s parameter `s`, within
 * twice `reach` (a length, the half width of the widest touch) of
 * `A.at(s)`: the step out doubles from `step` (in `A`'s parameter, about
 * `span` long) until `A` lies more than `tol` off `B`.
 */
function partsAround(A: CurvePoints, B: CurvePoints, s: number, step: number, span: number, reach: number, tol: number): boolean {
    for (const dir of [-1, 1]) {
        let parted = false;
        for (let k = 0, h = step, len = span; k < PART_DOUBLINGS && len <= 2 * reach; k++, h *= 2, len *= 2) {
            const t = s + dir * h;
            if (t < 0 || t > 1) break;
            if (projectOnto(B, A.at(t)).dist > tol) { parted = true; break; }
        }
        if (!parted) return false;
    }
    return true;
}

/** Bisections placing where the curves part on each side of a dip ({@link oneDip}). */
const DIP_BISECTIONS = 32;

/**
 * Whether the curves' gap about `A`'s parameter `s` is one dip, as a touch
 * makes it: on each side they part (more than `tol`) within
 * {@link PART_DOUBLINGS} doublings of `step`, and halfway out to where they
 * part the gap has risen to a sixteenth of `tol` (a quarter, where it rises
 * as the square of the distance from the touch). A stretch the curves share
 * stays together most of the way out and is no dip. A touch between curves
 * bending nearly alike, one lying in the other's surface, stays within
 * `tol` far past {@link touchReach} (a plane section of a cylinder face
 * touching the face's rim circle, together over 0.016 at a tolerance of
 * 4e-6: fuzz hunt fb9ff3ce53, seed-92 rerun).
 */
function oneDip(A: CurvePoints, B: CurvePoints, s: number, step: number, tol: number): boolean {
    const gap = (t: number): number => projectOnto(B, A.at(t)).dist;
    for (const dir of [-1, 1]) {
        let out = -1;
        for (let k = 0, h = step; k < PART_DOUBLINGS; k++, h *= 2) {
            const t = s + dir * h;
            if (t < 0 || t > 1) return false;
            if (gap(t) > tol) { out = h; break; }
        }
        if (out < 0) return false;
        let lo = out / 2, hi = out;
        for (let k = 0; k < DIP_BISECTIONS; k++) { const m = (lo + hi) / 2; if (gap(s + dir * m) > tol) hi = m; else lo = m; }
        if (!(gap(s + dir * hi / 2) >= tol / 16)) return false;
    }
    return true;
}

/**
 * A root of a run tangent, and each next one apart from the last along
 * both curves: neither curve stands still between them. A curve two
 * surfaces share stands still through the span its trace gives a seam
 * crossing, and a root at each end of that span is one point read twice
 * with a vertex between, not a touch. Not every root need be tangent: a
 * curve grazing another crosses it at an angle just past the tangent
 * flag's, and the roots beside that crossing are flagged tangent while it
 * is not (the verb fuzzer, fuzz hunt fb9ff3ce53, run 88: a loft wall's cut
 * on a flat face within the tolerance of the face's edge over 1e-4, read as
 * 3 to 9 roots that never settled).
 */
function apartAlong(atA: (t: number) => Vector3, atB: (t: number) => Vector3, all: readonly CurveCrossing[], tol: number): boolean {
    if (!all.some((r) => r.tangent)) return false;
    // A root within `tol` of the last one kept is that root read again, not a curve standing still (fuzz hunt
    // fb9ff3ce53: a plane section touching a face's edge, 15 roots over 22 tolerances, two of them 5e-7 apart).
    const run: CurveCrossing[] = [];
    for (const r of all) if (run.length === 0 || r.point.distanceTo(run[run.length - 1].point) > tol) run.push(r);
    if (run.length < 2) return false;
    for (let k = 0; k + 1 < run.length; k++) {
        const [p, q] = [run[k], run[k + 1]];
        for (const [at, t0, t1] of [[atA, p.tA, q.tA], [atB, p.tB, q.tB]] as const) {
            const m = at((t0 + t1) / 2);
            // Standing still: the middle on an end (within an eighth of the chord), the two roots one point read
            // twice. Farther apart than two tolerances the curve moves between them, whatever it does on the way.
            const chord = at(t0).distanceTo(at(t1));
            if (chord <= 2 * tol && Math.min(m.distanceTo(at(t0)), m.distanceTo(at(t1))) <= chord / 8) return false;
        }
    }
    return true;
}

/**
 * Roots in a row, each joined to the next by a stretch where the curves
 * stay within `tol`, as one tangent contact at the root the curves meet
 * closest at: three or more spanning at most {@link CONTACT_RUN_TOLS}
 * tolerances; or, given the curves and a `reach`, two or more, one root
 * tangent and neither curve standing still between two ({@link apartAlong}),
 * where the curves part on both sides within `reach`.
 *
 * Where two curves touch, seeds along the stretch where they stay within
 * `tol` refine to roots of their own, more than `tol` apart, and how many
 * there are depends on the resolution and on rounding: the count never
 * settled where the touch is exact (a plane cutting a cylinder along a
 * curve tangent to one of the plane face's edges; a curve on a loft
 * touching the loft's rim circle, the two within the tolerance over a
 * stretch about the square root of twice the tolerance times the
 * curvature radius, there 11 tolerances) and did where a rigid move had
 * rounded it apart. Two roots are joined when the curves meet within
 * `tol` halfway between them, in both parameters, or (given the curves)
 * `A` halfway between them lies within `tol` of `B`: a curve that stands
 * still at the touch is there while `B`'s halfway point is not. Two tangent roots that
 * close, the curves within the tolerance all the way between and parting
 * on both sides, are one touch at the tolerance's resolution, and read so
 * in every frame; without the curves a pair stays two. A run the curves do
 * not part from on both sides is a shared stretch, and stays as it is.
 * @internal
 */
export function mergeContactRuns(
    atA: (t: number) => Vector3, atB: (t: number) => Vector3, roots: CurveCrossing[], tol: number,
    curves?: { A: CurvePoints; B: CurvePoints; reach: number },
): CurveCrossing[] {
    const joined = (p: CurveCrossing, q: CurveCrossing): boolean =>
        atA((p.tA + q.tA) / 2).distanceTo(atB((p.tB + q.tB) / 2)) <= tol
        || (curves !== undefined && projectOnto(curves.B, atA((p.tA + q.tA) / 2)).dist <= tol);
    const out: CurveCrossing[] = [];
    for (let i = 0; i < roots.length;) {
        let j = i;
        while (j + 1 < roots.length && joined(roots[j], roots[j + 1])) j++;
        const span = roots[j].point.distanceTo(roots[i].point);
        // The run's point: the root the curves meet closest at, the middle one on a tie.
        let mid = roots[(i + j) >> 1];
        for (let k = i; k <= j; k++) if (roots[k].gap < mid.gap) mid = roots[k];
        const touch = (j - i >= 2 && span <= CONTACT_RUN_TOLS * tol)
            || (j - i >= 1 && curves !== undefined && apartAlong(atA, atB, roots.slice(i, j + 1), tol)
                && ((span <= curves.reach && partsAround(curves.A, curves.B, mid.tA, Math.max(roots[j].tA - roots[i].tA, PARAM_RESOLUTION), Math.max(span, tol), curves.reach, tol))
                    || oneDip(curves.A, curves.B, mid.tA, Math.max(roots[j].tA - roots[i].tA, PARAM_RESOLUTION) / 2, tol)));
        if (touch) out.push({ ...mid, tangent: true });
        else for (let k = i; k <= j; k++) out.push(roots[k]);
        i = j + 1;
    }
    return out;
}
