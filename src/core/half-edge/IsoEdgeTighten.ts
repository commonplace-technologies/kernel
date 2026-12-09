/**
 * ADR-126 D5, the iso-line case: an imported edge whose trim on a patch
 * runs along one of the patch's parameter lines (`u` or `v` constant) is
 * that line, exactly, where the line also lies on the edge's other face.
 * Its curve becomes the line's own piece, a rational cubic Bézier cut
 * from the patch's Bézier decomposition: exact, and as cheap to read as
 * the file's Bézier it replaces (a `patch-intersection` chart of the same
 * edge is read by a Newton solve at every point).
 *
 * ABC 00069438: 491 of the 595 tolerant rim edges of the pushed face
 * run along a patch's `u = 1` boundary (a rational arc extruded along
 * the face's normal); the file's Béziers stand up to 5e-7 off it.
 * Off the first-paint path (the carve's chunk).
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { HalfEdge } from './HalfEdgeMesh';
import type { RationalBezierCubic } from './EdgeCurve';
import type { ParametricTrimCurve, TrimUV } from './ParametricTrim';
import { projectToGrid, type GridSurfaceValue } from '../math/GridSurface';
import { decomposeNurbsSurfaceToBezierPatches, type RationalBezierPatchGeneral } from '../math/NurbsSurfaceMath';
import { pointOnRationalBezier } from '../math/RationalBezierMath';
import { trimDeviation } from './ParametricTrimEval';
import { UNIT_ZERO } from '../math/tolerances/basis';
import { ISO_SPREAD_REL } from '../math/tolerances/halfEdge';

/** Homogeneous point `(w·x, w·y, w·z, w)`. */
type H4 = [number, number, number, number];

/** A patch as Bézier pieces with the parameter breaks between them. */
type Pieces = { pieces: RationalBezierPatchGeneral[][]; bu: number[]; bv: number[] };

const PIECES = new WeakMap<object, Pieces | null>();

/** Distinct knot values from index `degree` to `count`: the pieces' breaks. */
function breaks(knots: readonly number[], count: number, degree: number): number[] {
    const out: number[] = [];
    for (let i = degree; i <= count; i++) if (out.length === 0 || knots[i] > out[out.length - 1]) out.push(knots[i]);
    return out;
}

function piecesOf(g: GridSurfaceValue): Pieces | null {
    const known = PIECES.get(g);
    if (known !== undefined) return known;
    let out: Pieces | null = null;
    if (g.kind === 'rational-bezier-bicubic-patch') {
        out = { pieces: [[{ degreeU: 3, degreeV: 3, controls: [...g.controls], weights: [...g.weights] }]], bu: [0, 1], bv: [0, 1] };
    } else if (g.kind === 'nurbs-surface-bicubic' || g.kind === 'nurbs-surface') {
        const s = g.surface;
        try {
            out = {
                pieces: decomposeNurbsSurfaceToBezierPatches(s),
                bu: breaks(s.knotsU, s.countU, s.degreeU), bv: breaks(s.knotsV, s.countV, s.degreeV),
            };
        } catch { out = null; }
    }
    PIECES.set(g, out);
    return out;
}

/** Bernstein basis of degree `n` at `t`. */
function bernstein(n: number, t: number): number[] {
    const b = new Array<number>(n + 1).fill(0);
    b[0] = 1;
    for (let j = 1; j <= n; j++) {
        let saved = 0;
        for (let k = 0; k < j; k++) {
            const tmp = b[k];
            b[k] = saved + (1 - t) * tmp;
            saved = t * tmp;
        }
        b[j] = saved;
    }
    return b;
}

/** The piece index whose break interval holds `x` (the last one for its end). */
function spanOf(br: readonly number[], x: number): number {
    for (let i = 0; i < br.length - 1; i++) if (x <= br[i + 1]) return i;
    return br.length - 2;
}

/** De Casteljau split of a homogeneous Bézier at `t`: the part `[0, t]` and the part `[t, 1]`. */
function split(c: readonly H4[], t: number): [H4[], H4[]] {
    const n = c.length - 1;
    let row = c.map((p) => [...p] as H4);
    const left: H4[] = [row[0]], right: H4[] = [row[n]];
    for (let k = 1; k <= n; k++) {
        row = row.slice(1).map((p, i) => [0, 1, 2, 3].map((d) => (1 - t) * row[i][d] + t * p[d]) as H4);
        left.push(row[0]);
        right.unshift(row[row.length - 1]);
    }
    return [left, right];
}

/**
 * The line of `g` at `dir = c` (`dir` the constant parameter) from
 * `t0` to `t1` along the other parameter, as a rational cubic Bézier
 * from `(c, t0)` to `(c, t1)`; `null` where the run crosses a break
 * between pieces or the line is not cubic.
 * @internal
 */
export function isoLinePiece(g: GridSurfaceValue, dir: 'u' | 'v', c: number, t0: number, t1: number): RationalBezierCubic | null {
    const P = piecesOf(g);
    if (!P) return null;
    const [cBr, tBr] = dir === 'u' ? [P.bu, P.bv] : [P.bv, P.bu];
    const [lo, hi] = t0 <= t1 ? [t0, t1] : [t1, t0];
    const ci = spanOf(cBr, c), ti = spanOf(tBr, lo);
    if (spanOf(tBr, hi) !== ti && !(hi === tBr[ti + 1])) return null;
    const piece = dir === 'u' ? P.pieces[ci]?.[ti] : P.pieces[ti]?.[ci];
    if (!piece) return null;
    const p = piece.degreeU, q = piece.degreeV;
    const along = dir === 'u' ? q : p;
    if (along !== 3) return null;
    const local = (x: number, br: readonly number[], i: number) => (x - br[i]) / (br[i + 1] - br[i]);
    const B = bernstein(dir === 'u' ? p : q, local(c, cBr, ci));
    const ctrl: H4[] = [];
    for (let j = 0; j <= 3; j++) {
        const h: H4 = [0, 0, 0, 0];
        B.forEach((b, i) => {
            const k = dir === 'u' ? i * (q + 1) + j : j * (q + 1) + i;
            const w = piece.weights[k], X = piece.controls[k];
            h[0] += b * w * X.x; h[1] += b * w * X.y; h[2] += b * w * X.z; h[3] += b * w;
        });
        ctrl.push(h);
    }
    const a = local(lo, tBr, ti), b = local(hi, tBr, ti);
    if (!(a >= -UNIT_ZERO && b <= 1 + UNIT_ZERO && b > a)) return null;
    // [0, b], then its part from a / b.
    const [left] = split(ctrl, Math.min(1, b));
    let part = a > 0 ? split(left, a / b)[1] : left;
    if (t0 > t1) part = [...part].reverse();
    if (!part.every((h) => h[3] > 0)) return null;
    const w0 = part[0][3];
    return {
        type: 'rational-bezier-cubic',
        controls: part.map((h) => new Vector3(h[0] / h[3], h[1] / h[3], h[2] / h[3])) as unknown as RationalBezierCubic['controls'],
        weights: part.map((h) => h[3] / w0) as unknown as RationalBezierCubic['weights'],
    };
}

/** All the trim's `(u, v)` controls. */
const trimUVs = (t: ParametricTrimCurve): TrimUV[] => t.pieces.flatMap((p) => [...p.controls]);


/**
 * The edge of `h` along an iso-line of a patch at it (D5 iso case), or
 * `null`: the curve, and per half the trim to give it. `onOther(p)` is
 * the distance of `p` from the edge's other face; the line must lie on
 * it within `band` at every sample, and end within `band` of both
 * vertices.
 * @internal
 */
export function isoEdge(
    h: HalfEdge, band: number,
    distanceFrom: (half: HalfEdge, p: Vector3) => number,
): { curve: RationalBezierCubic; trims: Map<HalfEdge, ParametricTrimCurve | undefined> } | null {
    const twin = h.twin;
    if (!twin || twin.vertex === h.vertex) return null;
    for (const half of [h, twin]) {
        const s = half.face?.surface;
        if (!s || s.kind !== 'trimmed-patch' || !half.paramTrim) continue;
        const g = s.patch;
        const P = piecesOf(g);
        if (!P) continue;
        const uv = trimUVs(half.paramTrim);
        const span = (k: 0 | 1) => Math.max(...uv.map((q) => q[k])) - Math.min(...uv.map((q) => q[k]));
        const extent = [P.bu[P.bu.length - 1] - P.bu[0], P.bv[P.bv.length - 1] - P.bv[0]];
        const dir: 'u' | 'v' | null = span(0) <= ISO_SPREAD_REL * extent[0] ? 'u' : span(1) <= ISO_SPREAD_REL * extent[1] ? 'v' : null;
        if (!dir) continue;
        const k = dir === 'u' ? 0 : 1;
        const c = uv.reduce((acc, q) => acc + q[k], 0) / uv.length;
        // The half runs from its origin to its vertex; each end's parameter
        // along the line, from the vertex's nearest point on the patch.
        const from = twin === half ? h.vertex : twin.vertex, to = half.vertex;
        const at = (p: Vector3) => { const q = projectToGrid(g, p); return { t: dir === 'u' ? q.v : q.u, off: Math.abs((dir === 'u' ? q.u : q.v) - c) }; };
        const a = at(from.position), b = at(to.position);
        if (a.off > ISO_SPREAD_REL * extent[k] || b.off > ISO_SPREAD_REL * extent[k]) continue;
        const curve = isoLinePiece(g, dir, c, a.t, b.t);
        if (!curve) continue;
        if (curve.controls[0].distanceTo(from.position) > band || curve.controls[3].distanceTo(to.position) > band) continue;
        const exact: RationalBezierCubic = {
            type: 'rational-bezier-cubic',
            controls: [from.position.clone(), curve.controls[1], curve.controls[2], to.position.clone()],
            weights: curve.weights,
        };
        // On the other face along its run.
        const pts = Array.from({ length: 17 }, (_, i) => pointOnRationalBezier(exact, i / 16));
        const other = half === h ? twin : h;
        if (!pts.every((p) => distanceFrom(other, p) <= band)) continue;
        const lerp = (x: number): TrimUV => (dir === 'u' ? [c, a.t + x * (b.t - a.t)] : [a.t + x * (b.t - a.t), c]);
        const trim: ParametricTrimCurve = {
            type: 'parametric-rational-bezier-cubic',
            pieces: [{ controls: [lerp(0), lerp(1 / 3), lerp(2 / 3), lerp(1)], weights: [1, 1, 1, 1] }],
            tolerance: band,
        };
        const trims = new Map<HalfEdge, ParametricTrimCurve | undefined>([[half, trim]]);
        // The other half on a patch keeps its trim, measured against the new curve.
        const os = other.face?.surface;
        if (os?.kind === 'trimmed-patch' && other.paramTrim) {
            const along = [...pts].reverse();
            const dev = trimDeviation(os.patch, other.paramTrim, along);
            trims.set(other, Number.isFinite(dev) ? { ...other.paramTrim, tolerance: Math.max(2 * dev, band) } : other.paramTrim);
        }
        return { curve: exact, trims };
    }
    return null;
}
