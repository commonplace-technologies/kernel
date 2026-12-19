/**
 * A curve that runs along a face's boundary, read as on the face.
 *
 * A face is closed: its boundary is on it. A curve that lies along a
 * boundary piece within the solve's tolerance (a plane section through an
 * existing trim edge, say) is on the face there, but the containment test
 * along it reads which side of the piece the curve's last bits fall on,
 * and that changes from sample to sample. A clip that trusts it cuts the
 * curve into slivers. `regionLineAlong` reads a straight line along a
 * straight piece; this reads any curve along any piece, in world space:
 * a stretch the clip calls outside, whose points all lie within `tol` of
 * the face's boundary, is on the face ({@link absorbAlong}).
 *
 * Pure math: no mesh.
 * @internal
 */
import { Vector3 } from './linear';
import { piecePoint, type P2, type Region } from './FaceTrimRegion';

/** World samples per boundary curve: the nearest one seeds the refinement. */
const CURVE_SAMPLES = 32;
/** Golden-section steps on the bracket around the nearest sample (shrinks it by 0.618⁴⁸ ≈ 1e-10). */
const REFINE_STEPS = 48;
/** Interior points of a stretch checked against the boundary, besides its ends. */
const STRETCH_SAMPLES = 8;

const GOLDEN = (Math.sqrt(5) - 1) / 2;

interface Prepared {
    at: (s: number) => Vector3;
    pts: Vector3[];
    /** The samples' box, unpadded, and the longest chord between neighboring samples. */
    lo: Vector3;
    hi: Vector3;
    chord: number;
}

/**
 * The region's boundary curves in world, sampled: what
 * {@link regionBoundaryNear} reads, at any tolerance. `at` maps the
 * region's domain to world (the plane frame, or the surface at `(u, v)`).
 * The boundary is every path loop's pieces, and the domain's edges when
 * there is no outer loop; a disc loop has no curve to follow and is not
 * read. Kept by a caller that asks of one face at several tolerances.
 * @internal
 */
export type BoundaryCurves = readonly Prepared[];

/** @internal */
function boundaryCurves(r: Region, at: (q: P2) => Vector3): BoundaryCurves {
    const qs: Array<(s: number) => P2> = [];
    for (const loop of [...(r.outer ? [r.outer] : []), ...r.holes]) {
        if (loop.kind !== 'path') continue;
        for (const p of loop.pieces) qs.push((s) => piecePoint(p, s));
    }
    const d = r.domain;
    if (d && !r.outer) {
        qs.push((s) => [d.x0 + s * (d.x1 - d.x0), d.y0], (s) => [d.x0 + s * (d.x1 - d.x0), d.y1]);
        if (r.period === null) qs.push((s) => [d.x0, d.y0 + s * (d.y1 - d.y0)], (s) => [d.x1, d.y0 + s * (d.y1 - d.y0)]);
    }
    return qs.map((q) => {
        const w = (s: number) => at(q(s));
        const pts = Array.from({ length: CURVE_SAMPLES + 1 }, (_, i) => w(i / CURVE_SAMPLES));
        let chord = 0;
        for (let i = 1; i < pts.length; i++) chord = Math.max(chord, pts[i].distanceTo(pts[i - 1]));
        const lo = pts[0].clone(), hi = pts[0].clone();
        for (const p of pts) { lo.min(p); hi.max(p); }
        return { at: w, pts, lo, hi, chord };
    });
}

/**
 * Is a world point within `tol` of the region's boundary? `at` maps the
 * region's domain to world; `curves`, when given, are
 * {@link boundaryCurves}`(r, at)` read earlier (else they are read on the
 * first query).
 * @internal
 */
function regionBoundaryNear(r: Region, at: (q: P2) => Vector3, tol: number, curves: BoundaryCurves | null = null): (P: Vector3) => boolean {
    return (P) => {
        curves ??= boundaryCurves(r, at);
        for (const c of curves) {
            // The samples' box padded by the longest chord (a curve point
            // lies within it of a sample) and the tolerance.
            const pad = c.chord + tol;
            if (P.x < c.lo.x - pad || P.y < c.lo.y - pad || P.z < c.lo.z - pad || P.x > c.hi.x + pad || P.y > c.hi.y + pad || P.z > c.hi.z + pad) continue;
            let k = 0, best = Infinity;
            for (let i = 0; i < c.pts.length; i++) {
                const dd = c.pts[i].distanceToSquared(P);
                if (dd < best) { best = dd; k = i; }
            }
            if (best <= tol * tol) return true;
            if (nearIn(c.at, P, Math.max(0, k - 1), Math.min(CURVE_SAMPLES, k + 1), tol)) return true;
            // A closed curve's first sample is its last: the point may lie
            // on the far side of it, at the other end of the parameter (a
            // disc's rim read by a plane section just past the rim's start,
            // DeepCAD 0058, came back in fragments).
            const ends = c.pts[0].distanceTo(c.pts[CURVE_SAMPLES]) <= tol;
            if (ends && k === 0 && nearIn(c.at, P, CURVE_SAMPLES - 1, CURVE_SAMPLES, tol)) return true;
            if (ends && k === CURVE_SAMPLES && nearIn(c.at, P, 0, 1, tol)) return true;
        }
        return false;
    };
}

const keptNears = new WeakMap<object, { curves: BoundaryCurves | null; byTol: Map<number, (P: Vector3) => boolean> }>();

/**
 * {@link regionBoundaryNear} kept under `key` (an object that fixes the
 * region and its map to world, such as the face's model): a face met by
 * many others (a plate's face against each of its hundreds of hole walls)
 * samples its boundary once, not per pair, and the tolerance (which
 * follows the pair's scale) only pads the samples' boxes. Sampled on the
 * first query, as `regionBoundaryNear` itself is.
 * @internal
 */
export function keptBoundaryNear(key: object, r: Region, at: (q: P2) => Vector3, tol: number): (P: Vector3) => boolean {
    let kept = keptNears.get(key);
    if (!kept) { kept = { curves: null, byTol: new Map() }; keptNears.set(key, kept); }
    let f = kept.byTol.get(tol);
    if (!f) {
        const k = kept;
        let inner: ((P: Vector3) => boolean) | null = null;
        f = (P) => {
            if (!inner) { k.curves ??= boundaryCurves(r, at); inner = regionBoundaryNear(r, at, tol, k.curves); }
            return inner(P);
        };
        kept.byTol.set(tol, f);
    }
    return f;
}

/** Golden-section search for a point of `at` within `tol` of `P` between samples `i` and `j`. */
function nearIn(at: (s: number) => Vector3, P: Vector3, i: number, j: number, tol: number): boolean {
    let a = i / CURVE_SAMPLES, b = j / CURVE_SAMPLES;
    let x1 = b - GOLDEN * (b - a), x2 = a + GOLDEN * (b - a);
    let f1 = at(x1).distanceToSquared(P), f2 = at(x2).distanceToSquared(P);
    for (let n = 0; n < REFINE_STEPS; n++) {
        if (f1 <= tol * tol || f2 <= tol * tol) return true;
        if (f1 < f2) { b = x2; x2 = x1; f2 = f1; x1 = b - GOLDEN * (b - a); f1 = at(x1).distanceToSquared(P); }
        else { a = x1; x1 = x2; f1 = f2; x2 = a + GOLDEN * (b - a); f2 = at(x2).distanceToSquared(P); }
    }
    return Math.min(f1, f2) <= tol * tol;
}

/**
 * The clip's pieces with every outside stretch that lies along the
 * boundary (`along` holds at its ends and at {@link STRETCH_SAMPLES}
 * points between) read as inside, and neighbors of one kind merged. A
 * curve along a face's edge comes back as one piece, not as slivers cut
 * at the containment test's rounding.
 * @internal
 */
export function absorbAlong(
    pieces: ReadonlyArray<{ s0: number; s1: number; inside: boolean }>,
    along: (s: number) => boolean,
): Array<{ s0: number; s1: number; inside: boolean }> {
    const out: Array<{ s0: number; s1: number; inside: boolean }> = [];
    for (const p of pieces) {
        let inside = p.inside;
        if (!inside) {
            inside = true;
            for (let i = 0; i <= STRETCH_SAMPLES + 1 && inside; i++) inside = along(p.s0 + ((p.s1 - p.s0) * i) / (STRETCH_SAMPLES + 1));
        }
        const last = out[out.length - 1];
        if (last && last.inside === inside) last.s1 = p.s1;
        else out.push({ s0: p.s0, s1: p.s1, inside });
    }
    return out;
}

/** Grid samples {@link wholeAlong} reads: the finest grid of the clip's stretch split. */
const WHOLE_SAMPLES = 256;

/**
 * Does a clip's curve lie along the face's boundary over all of
 * `[0, 1]`: `near` (or `along`) at every point of the stretch split's
 * finest grid and at the points {@link absorbAlong} reads of a stretch
 * `[0, 1]`? Such a curve comes out of the clip as one inside piece
 * whatever the containment test reads along it, since every outside
 * stretch is absorbed. On ABC 00060821 each of 3,564 cutter walls stands
 * on an edge of the pushed face (an outline of 3,520 Bézier pieces): the
 * face's plane cuts each along that edge, and the split read the whole
 * outline's containment some hundreds of times per wall, at rounding,
 * to come to the same one piece.
 * @internal
 */
export function wholeAlong(near: (s: number) => boolean, along?: (s: number) => boolean): boolean {
    const on = (s: number) => near(s) || !!along?.(s);
    for (let i = 0; i <= STRETCH_SAMPLES + 1; i++) if (!on(i / (STRETCH_SAMPLES + 1))) return false;
    for (let i = 0; i <= WHOLE_SAMPLES; i++) if (!on(i / WHOLE_SAMPLES)) return false;
    return true;
}

/**
 * For a clip's stretch split (`StretchSplit.splitStretch`'s `settled`): a
 * change of the inside test between samples `i − 1` and `i` of `n` that
 * lies inside a run of four samples along the boundary (`near` at
 * `i − 2 … i + 1`). There the curve runs along one of the face's own
 * edges (a plane through an edge the face already has: each piece of a
 * tight sweep's union is cut by its neighbor's end cap), the test changes
 * at nearly every sample by its rounding, and {@link absorbAlong} makes
 * the stretches between such changes one piece whatever their ends; each
 * change bisected to rounding read the whole boundary some sixty times.
 * `near(s)` is read once per parameter.
 * @internal
 */
export function settledAlong(near: (s: number) => boolean): (i: number, n: number) => boolean {
    const read = new Map<number, boolean>();
    const on = (s: number): boolean => {
        let v = read.get(s);
        if (v === undefined) { v = near(s); read.set(s, v); }
        return v;
    };
    return (i, n) => i >= 2 && i + 1 <= n && on((i - 2) / n) && on((i - 1) / n) && on(i / n) && on((i + 1) / n);
}
