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
 * The parameter of `E` nearest `p`: a scan, then golden-section refinement of the best brackets.
 * @internal
 */
export function projectOnto(E: CurvePoints, p: Vector3): { t: number; dist: number } {
    const d = new Array<number>(PROJECT_SCAN + 1);
    for (let i = 0; i <= PROJECT_SCAN; i++) d[i] = E.at(i / PROJECT_SCAN).distanceToSquared(p);
    const minima: number[] = [];
    for (let i = 0; i <= PROJECT_SCAN; i++) {
        if ((i === 0 || d[i] <= d[i - 1]) && (i === PROJECT_SCAN || d[i] <= d[i + 1])) minima.push(i);
    }
    minima.sort((x, y) => d[x] - d[y]);
    let best = { t: 0, dist: Infinity };
    for (const i of minima.slice(0, 3)) {
        let lo = Math.max(0, (i - 1) / PROJECT_SCAN);
        let hi = Math.min(1, (i + 1) / PROJECT_SCAN);
        const g = (Math.sqrt(5) - 1) / 2;
        let c = hi - g * (hi - lo);
        let e = lo + g * (hi - lo);
        let fc = E.at(c).distanceToSquared(p);
        let fe = E.at(e).distanceToSquared(p);
        for (let k = 0; k < 80 && hi - lo > ROUNDING_ZERO; k++) {
            if (fc < fe) {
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
 * (a contact the curves may share a stretch from).
 * @internal
 */
export function togetherBeside(A: CurvePoints, B: CurvePoints, s: number, tol: number): boolean {
    for (const t of [s - BESIDE_STEP, s + BESIDE_STEP]) {
        if (t < 0 || t > 1) continue;
        if (projectOnto(B, A.at(t)).dist <= tol) return true;
    }
    return false;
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
    // one contact and the curves together beside it, the stretch they
    // share ends where they part, which is a contact too.
    if (parting && unique.length === 1) {
        const c = unique[0];
        for (const end of [0, 1]) {
            if (Math.abs(c.s - end) <= PARAM_RESOLUTION) continue;
            const at = partingFrom(A, B, c.s, end, tol);
            if (at !== null) unique.push({ s: at, t: projectOnto(B, A.at(at)).t });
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
 * A run of roots read as one touch spans at most this many tolerances:
 * where two curves touch, they stay within the tolerance over a stretch
 * of a few tolerances (the square root of twice the tolerance times the
 * curvature radius, at this kernel's tolerances and sizes); a longer run
 * is a shared stretch or crossings of their own.
 */
const CONTACT_RUN_TOLS = 8;

/**
 * Three or more roots in a row, each joined to the next by a stretch
 * where the curves stay within `tol`, and spanning at most
 * {@link CONTACT_RUN_TOLS} tolerances, as one tangent contact at the
 * middle one. Where two curves touch, seeds along the few tolerances
 * where they stay within `tol` refine to roots of their own, more than
 * `tol` apart, and how many there are depends on the resolution and on
 * rounding: the count never settled where the touch is exact (a plane
 * cutting a cylinder along a curve tangent to one of the plane face's
 * edges) and did where a rigid move had rounded it apart. Two roots are
 * joined when the curves meet within `tol` halfway between them, in both
 * parameters. Two roots alone stay two: a pair of near-tangent crossings
 * reads the same way.
 * @internal
 */
export function mergeContactRuns(atA: (t: number) => Vector3, atB: (t: number) => Vector3, roots: CurveCrossing[], tol: number): CurveCrossing[] {
    const joined = (p: CurveCrossing, q: CurveCrossing): boolean =>
        atA((p.tA + q.tA) / 2).distanceTo(atB((p.tB + q.tB) / 2)) <= tol;
    const out: CurveCrossing[] = [];
    for (let i = 0; i < roots.length;) {
        let j = i;
        while (j + 1 < roots.length && joined(roots[j], roots[j + 1])) j++;
        if (j - i >= 2 && roots[j].point.distanceTo(roots[i].point) <= CONTACT_RUN_TOLS * tol) out.push({ ...roots[(i + j) >> 1], tangent: true });
        else for (let k = i; k <= j; k++) out.push(roots[k]);
        i = j + 1;
    }
    return out;
}
