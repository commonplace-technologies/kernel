/**
 * ADR-108 K4 — the grid kinds by value.
 *
 * A `tangent-developable`, `rational-bezier-bicubic-patch` or
 * `nurbs-surface-bicubic` face, or a trimmed patch on a general-degree
 * `nurbs-surface` (ADR-127), already carries its whole surface on its
 * descriptor (a directrix and an `s` range, a 4×4 net, a NURBS net and its
 * knots), with no reference to a half-edge. That descriptor IS the
 * by-value form the BSP Boolean needs to put a cut region back on its
 * surface (as `RailPairValue` is for a rail pair): the gateway copies it
 * onto the source tag, and the re-fit gives it to the `trimmed-patch` face
 * that replaces the facets.
 *
 * Everything here works in the surface's own domain:
 *
 * | Kind | `(u, v)` | domain |
 * |---|---|---|
 * | `tangent-developable` | `(t, s)`, `S = c(t) + s·c′(t)` | `[0, 1] × sRange` |
 * | `rational-bezier-bicubic-patch` | the patch | `[0, 1]²` |
 * | `nurbs-surface-bicubic` | the surface | its knot domain |
 * | `nurbs-surface` (ADR-127) | the surface | its knot domain |
 *
 * The evaluators are the K2 ones (`CurveSurfaceSolve.patchSurface` over
 * the exact Bézier decomposition; the tangent developable through the math
 * substrate's point evaluator, `S_s = c′(t)` exact). Lazy: imported only by
 * the BSP chunk and the developed-arc chunk.
 * @internal
 */
import { Matrix4, Vector3 } from './linear';
import type {
    FaceSurface,
    NurbsSurfaceBicubicFaceSurface,
    NurbsSurfaceFaceSurface,
    RationalBezierBicubicPatchFaceSurface,
    TangentDevelopableFaceSurface,
} from '../half-edge/FaceSurface';
import { faceSurfaceToMathSurface } from '../half-edge/FaceSurface';
import type { BezierCurve, RationalBezierCubic } from '../half-edge/EdgeCurve';
import type { NurbsCurveCubic } from './NurbsMath';
import { pointOnTangentDevelopable } from './TangentDevelopableMath';
import { decomposeNurbsSurfaceToBezierPatches, decomposeNurbsSurfaceToRationalBezierPatches } from './NurbsSurfaceMath';
import { patchSurface, projectToSurface, sampledSurface, type SurfaceEval } from './CurveSurfaceSolve';
import type { RailCurveValue, RailPairValue } from './RailPairEval';
import { TINY } from './tolerances/basis';
import { gridSurfaceTwin, ownGridParts } from '../half-edge/GridSurfaceTwins';
import { cachedNurbsPieces, forgetNurbsPieces } from './NurbsPieceCache';


/** A grid-kind surface, by value: the face descriptor itself (or, for
 * `nurbs-surface`, a trimmed patch's surface; ADR-127).
 * @internal */
export type GridSurfaceValue =
    | TangentDevelopableFaceSurface
    | RationalBezierBicubicPatchFaceSurface
    | NurbsSurfaceBicubicFaceSurface
    | NurbsSurfaceFaceSurface;

/** Is `s` one of the three grid face kinds? (`nurbs-surface` is no face kind.)
 * @internal */
export function isGridSurface(s: FaceSurface): s is Exclude<GridSurfaceValue, NurbsSurfaceFaceSurface> {
    return s.kind === 'tangent-developable' || s.kind === 'rational-bezier-bicubic-patch'
        || s.kind === 'nurbs-surface-bicubic';
}

// ─── Evaluator ───────────────────────────────────────────────────────

/**
 * Every number the surface depends on, in a fixed order, with a tag per
 * kind and the lengths of the arrays (so two different surfaces cannot
 * read the same), each handed to `emit`; stops early when `emit` returns
 * `false`.
 */
function walkSignature(g: GridSurfaceValue, emit: (x: number) => boolean): boolean {
    const pts = (ps: readonly Vector3[]) => {
        if (!emit(ps.length)) return false;
        for (const p of ps) if (!emit(p.x) || !emit(p.y) || !emit(p.z)) return false;
        return true;
    };
    const nums = (xs: readonly number[]) => {
        if (!emit(xs.length)) return false;
        for (const x of xs) if (!emit(x)) return false;
        return true;
    };
    if (g.kind === 'rational-bezier-bicubic-patch') return emit(0) && pts(g.controls) && nums(g.weights);
    if (g.kind === 'nurbs-surface-bicubic' || g.kind === 'nurbs-surface') {
        const s = g.surface;
        return emit(1) && emit(s.degreeU) && emit(s.degreeV) && emit(s.uCount) && emit(s.vCount)
            && pts(s.controls) && nums(s.weights) && nums(s.knotsU) && nums(s.knotsV);
    }
    const d = g.directrix;
    if (!emit(2)) return false;
    const directrix = 'type' in d
        ? emit(d.type === 'rational-bezier-cubic' ? 1 : d.type === 'bezier-cubic' ? 0 : 2) && pts(d.controls)
            && nums(d.type === 'rational-bezier-cubic' ? d.weights : [])
        : emit(3) && pts(d.controls) && nums(d.weights) && nums(d.knots);
    return directrix && emit(g.rulingRange[0]) && emit(g.rulingRange[1]);
}

/** {@link walkSignature}'s numbers as a list. */
function signature(g: GridSurfaceValue): number[] {
    const out: number[] = [];
    walkSignature(g, (x) => { out.push(x); return true; });
    return out;
}

/**
 * Does `g` still hold the numbers `sig` was read from (`NaN` matching `NaN`, `-0` matching `0`, as their text did)?
 * Compared as they are walked, with no list built: the evaluator is looked
 * up far more often than a surface changes (ABC: building the list on every
 * lookup was 12% of a corpus run, 2026-11-17).
 */
function holdsSignature(g: GridSurfaceValue, sig: readonly number[]): boolean {
    // {@link walkSignature}'s order, read here with no callback per number: a callback the walk
    // shares with `signature` is not inlined, and on a large surface (ABC 0007 00074810: three
    // threads of 990 controls) the lookups were 15% of a corpus case (2026-11-29).
    let i = 0;
    const same = (x: number): boolean => { const y = sig[i++]; return x === y || (x !== x && y !== y); };
    const pts = (ps: readonly Vector3[]): boolean => {
        if (!same(ps.length)) return false;
        for (let k = 0; k < ps.length; k++) { const p = ps[k]; if (!same(p.x) || !same(p.y) || !same(p.z)) return false; }
        return true;
    };
    const nums = (xs: readonly number[]): boolean => {
        if (!same(xs.length)) return false;
        for (let k = 0; k < xs.length; k++) if (!same(xs[k])) return false;
        return true;
    };
    let whole: boolean;
    if (g.kind === 'rational-bezier-bicubic-patch') whole = same(0) && pts(g.controls) && nums(g.weights);
    else if (g.kind === 'nurbs-surface-bicubic' || g.kind === 'nurbs-surface') {
        const s = g.surface;
        whole = same(1) && same(s.degreeU) && same(s.degreeV) && same(s.uCount) && same(s.vCount)
            && pts(s.controls) && nums(s.weights) && nums(s.knotsU) && nums(s.knotsV);
    } else {
        const d = g.directrix;
        whole = same(2) && ('type' in d
            ? same(d.type === 'rational-bezier-cubic' ? 1 : d.type === 'bezier-cubic' ? 0 : 2) && pts(d.controls)
                && nums(d.type === 'rational-bezier-cubic' ? d.weights : [])
            : same(3) && pts(d.controls) && nums(d.weights) && nums(d.knots))
            && same(g.rulingRange[0]) && same(g.rulingRange[1]);
    }
    return whole && i === sig.length;
}

interface EvalEntry { sig: number[]; surf: SurfaceEval }

const evalCache = new WeakMap<GridSurfaceValue, EvalEntry>();

/**
 * Evaluators by content: every descriptor that holds the same numbers
 * (bit for bit) reads one evaluator, in any mesh. A copy of a document
 * (`meshToJSON`/`fromJSON`, a Boolean's operands, an edit's snapshot)
 * makes a new descriptor of every surface; without this each built its
 * own evaluator, and every cache kept per evaluator (the loops' and
 * trims' `(u, v)`, the emitted cells, the solvers' coarse grids) began
 * empty for it, so an edit's check placed every untouched face's loops
 * on its surface again. An evaluator is a function of the surface's
 * numbers alone, so sharing it changes no answer.
 *
 * Held weakly: an entry lives while a descriptor's {@link evalCache}
 * entry holds it, and the registry drops its slot when it goes.
 */
const byContent = new Map<number, Array<WeakRef<EvalEntry>>>();
const contentGone = new FinalizationRegistry<number>((h) => {
    const list = byContent.get(h);
    if (!list) return;
    const live = list.filter((r) => r.deref() !== undefined);
    if (live.length > 0) byContent.set(h, live); else byContent.delete(h);
});

const HASH_F64 = new Float64Array(1);
const HASH_U32 = new Uint32Array(HASH_F64.buffer);

/** A hash of the numbers' bits (`-0` and `0` differ, as {@link sameBits} has them). */
function signatureHash(sig: readonly number[]): number {
    let h = 0x811c9dc5;
    for (const x of sig) {
        HASH_F64[0] = x;
        h = Math.imul(h ^ HASH_U32[0], 0x01000193);
        h = Math.imul(h ^ HASH_U32[1], 0x01000193);
    }
    return h >>> 0;
}

/** The same numbers bit for bit (`Object.is`): stricter than {@link holdsSignature}, so a shared evaluator was built from exactly these numbers. */
function sameBits(a: readonly number[], b: readonly number[]): boolean {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false;
    return true;
}

function sharedEntry(h: number, sig: readonly number[]): EvalEntry | undefined {
    for (const r of byContent.get(h) ?? []) {
        const e = r.deref();
        if (e && sameBits(e.sig, sig)) return e;
    }
    return undefined;
}

function shareEntry(h: number, e: EvalEntry): void {
    const list = byContent.get(h);
    if (list) list.push(new WeakRef(e)); else byContent.set(h, [new WeakRef(e)]);
    contentGone.register(e, h);
}

/** NURBS knot breaks (distinct values from index `degree` to `count`). */
function knotBreaks(knots: readonly number[], count: number, degree = 3): number[] {
    const out: number[] = [];
    for (let i = degree; i <= count; i++) if (out.length === 0 || knots[i] > out[out.length - 1]) out.push(knots[i]);
    return out;
}

/**
 * The surface's evaluator over its own domain (point, partials,
 * subdivision nodes). Memoized per descriptor while its numbers stay the
 * same (a transform moves a by-value surface in place), and shared by
 * every descriptor that holds the same numbers ({@link byContent}).
 * @internal
 */
export function gridSurfaceEval(g: GridSurfaceValue): SurfaceEval {
    const hit = evalCache.get(g);
    if (hit && holdsSignature(g, hit.sig)) return hit.surf;
    // A copy of a surface another descriptor of the same mesh carries (a
    // `patch-intersection` edge's copy of its face's): that one's evaluator,
    // and its entry, while the two hold the same numbers
    // (`GridSurfaceTwins.ts`). An entry of its own would hold one more list
    // of the numbers per copy: ABC 0007 00074810's 4,856 copies of
    // thousand-control thread surfaces held 184 MB of them (2026-11-29).
    const twin = gridSurfaceTwin(g) as GridSurfaceValue | undefined;
    if (twin && twin !== g) {
        const surf = gridSurfaceEval(twin);
        const entry = evalCache.get(twin)!;
        if (holdsSignature(g, entry.sig)) {
            evalCache.set(g, entry);
            return surf;
        }
    }
    const sig = signature(g);
    const h = signatureHash(sig);
    const shared = sharedEntry(h, sig);
    if (shared) {
        evalCache.set(g, shared);
        return shared.surf;
    }
    let surf: SurfaceEval;
    if (g.kind === 'tangent-developable') {
        const m = faceSurfaceToMathSurface(g);
        const [s0, s1] = g.rulingRange;
        surf = sampledSurface(
            (t, sv) => pointOnTangentDevelopable(m, Math.min(1, Math.max(0, t)), sv),
            { u0: 0, u1: 1, v0: s0, v1: s1 },
            {
                sv: (t) => {
                    const tt = Math.min(1, Math.max(0, t));
                    return pointOnTangentDevelopable(m, tt, 1).sub(pointOnTangentDevelopable(m, tt, 0));
                },
                linearInV: true,
            },
        );
    } else if (g.kind === 'rational-bezier-bicubic-patch') {
        surf = patchSurface([{ controls: g.controls, weights: g.weights, u0: 0, u1: 1, v0: 0, v1: 1 }]);
    } else if (g.kind === 'nurbs-surface') {
        const nurbs = g.surface;
        const pieces = cachedNurbsPieces<typeof g.cachedPatches>(g) ?? decomposeNurbsSurfaceToBezierPatches(nurbs);
        const bu = knotBreaks(nurbs.knotsU, nurbs.uCount, nurbs.degreeU), bv = knotBreaks(nurbs.knotsV, nurbs.vCount, nurbs.degreeV);
        surf = patchSurface(pieces.flatMap((row, i) => row.map((p, j) => ({
            controls: p.controls, weights: p.weights, degreeU: p.degreeU, degreeV: p.degreeV,
            u0: bu[i], u1: bu[i + 1], v0: bv[j], v1: bv[j + 1],
        }))));
    } else {
        const nurbs = g.surface;
        const pieces = cachedNurbsPieces<typeof g.cachedPatches>(g) ?? decomposeNurbsSurfaceToRationalBezierPatches(nurbs);
        const bu = knotBreaks(nurbs.knotsU, nurbs.uCount), bv = knotBreaks(nurbs.knotsV, nurbs.vCount);
        surf = patchSurface(pieces.flatMap((row, i) => row.map((p, j) => ({
            controls: p.controls, weights: p.weights, u0: bu[i], u1: bu[i + 1], v0: bv[j], v1: bv[j + 1],
        }))));
    }
    const entry: EvalEntry = { sig, surf };
    evalCache.set(g, entry);
    shareEntry(h, entry);
    return surf;
}

/**
 * The surface's interior knot lines in the unit domain: where one of its
 * polynomial pieces meets the next. Across one the surface may be only
 * C⁰ (a STEP circle's triple knot), so `|S_u × S_v|` jumps there; a
 * quadrature cell that straddles one converges at first order.
 * @internal
 */
export function gridPieceLines(g: GridSurfaceValue): { u: number[]; v: number[] } {
    if (g.kind !== 'nurbs-surface-bicubic' && g.kind !== 'nurbs-surface') return { u: [], v: [] };
    const n = g.surface;
    const unit = (b: number[]): number[] => {
        const lo = b[0], hi = b[b.length - 1];
        return b.slice(1, -1).map((x) => (x - lo) / (hi - lo));
    };
    return {
        u: unit(knotBreaks(n.knotsU, n.uCount, n.degreeU)),
        v: unit(knotBreaks(n.knotsV, n.vCount, n.degreeV)),
    };
}

/** `S(u, v)` in the surface's own domain.
 * @internal */
export function gridPoint(g: GridSurfaceValue, u: number, v: number): Vector3 {
    return gridSurfaceEval(g).point(u, v);
}

/** The front normal `S_u × S_v`, unit (zero where it vanishes).
 * @internal */
export function gridNormal(g: GridSurfaceValue, u: number, v: number): Vector3 {
    const { su, sv } = gridSurfaceEval(g).partials(u, v);
    const n = su.cross(sv);
    const len = n.length();
    return len > 0 ? n.divideScalar(len) : n;
}

/** A length on the surface's scale (its sampled bounding-box diagonal).
 * @internal */
export function gridScale(g: GridSurfaceValue): number {
    return gridSurfaceEval(g).scale;
}

/**
 * The nearest point of the surface to `p` (from `seed` when given), as its
 * `(u, v)` and the distance.
 * @internal
 */
export function projectToGrid(
    g: GridSurfaceValue,
    p: Vector3,
    seed?: { u: number; v: number },
): { u: number; v: number; dist: number } {
    return projectToSurface(gridSurfaceEval(g), p, seed);
}

// ─── Unit domain ─────────────────────────────────────────────────────

/** The surface's domain.
 * @internal */
export function gridDomain(g: GridSurfaceValue): { u0: number; u1: number; v0: number; v1: number } {
    const s = gridSurfaceEval(g);
    return { u0: s.u0, u1: s.u1, v0: s.v0, v1: s.v1 };
}

/** Domain `(u, v)` → `[0, 1]²`.
 * @internal */
export function toUnit(g: GridSurfaceValue, u: number, v: number): [number, number] {
    const d = gridDomain(g);
    return [(u - d.u0) / (d.u1 - d.u0), (v - d.v0) / (d.v1 - d.v0)];
}

/** `[0, 1]²` → domain `(u, v)`.
 * @internal */
export function fromUnit(g: GridSurfaceValue, x: number, y: number): [number, number] {
    const d = gridDomain(g);
    return [d.u0 + x * (d.u1 - d.u0), d.v0 + y * (d.v1 - d.v0)];
}

// ─── Grid density ────────────────────────────────────────────────────

/**
 * Cells needed in each direction of the unit domain so a flat cell stays
 * within `deviation` of the surface: a cell of side `h` sags by about
 * `h²·|S''|/8`, the second derivatives read off a sample of the domain
 * ({@link gridBends}). Clamped to `[lo, hi]` cells.
 *
 * With `cells`, `hi` bounds the cells of the whole grid (`nu · nv`)
 * instead of each direction, so a long thin surface can take the cells its
 * bend asks for along it (ABC 00074548: a screw thread's flank round
 * eleven turns of a helix needs about 330 cells along it and 34 across);
 * a grid over the budget is scaled down evenly, each way at least `lo`.
 *
 * `aspect` also bounds a cell's sag one way by that fraction of its width
 * the other way (the surface's median speed over the count the bend alone
 * gives that way). A triangle with its corners on the surface leans off it
 * by about its sag over its width, and its area grows by the square of
 * that: on a narrow twisted strip whose width is the deviation's order
 * (ABC 00077468, a helical flute's flank 0.14 mm wide cut for a 40 mm
 * face), the slivers between the rim's samples and the cell corners lean
 * by tens of degrees and fill the face 8% over its area.
 * @internal
 */
export function gridCellCounts(
    g: GridSurfaceValue,
    deviation: number,
    lo: number,
    hi: number,
    { cells = false, aspect = 0 }: { cells?: boolean; aspect?: number } = {},
): [number, number] {
    const { suu, svv, suv, speedU, speedV } = gridBends(g);
    const top = cells ? Math.max(hi, Math.floor((hi * hi) / lo)) : hi;
    const count = (k: number, dev: number) => {
        const c = Math.ceil(Math.sqrt((k + suv) / (8 * Math.max(dev, TINY))));
        return Math.min(top, Math.max(lo, Number.isFinite(c) ? c : top));
    };
    let nu = count(suu, deviation), nv = count(svv, deviation);
    if (aspect > 0) [nu, nv] = [count(suu, Math.min(deviation, (aspect * speedV) / nv)), count(svv, Math.min(deviation, (aspect * speedU) / nu))];
    if (!cells || nu * nv <= hi * hi) return [nu, nv];
    const k = Math.sqrt((hi * hi) / (nu * nv));
    return [Math.max(lo, Math.floor(nu * k)), Math.max(lo, Math.floor(nv * k))];
}

/** Second differences sampled per direction of a surface's knot pieces ({@link gridBends}). */
const SAMPLES_PER_PIECE = 2;
/** The fewest steps {@link gridBends} samples each direction at. */
const MIN_BEND_STEPS = 8;
interface Bends { suu: number; svv: number; suv: number; speedU: number; speedV: number }
const BENDS = new WeakMap<SurfaceEval, Bends>();

/**
 * The largest second derivatives of a surface over its unit domain
 * (`|S_xx|`, `|S_yy|`, `|S_xy|`), from second differences at
 * {@link MIN_BEND_STEPS} steps each way, or {@link SAMPLES_PER_PIECE} per
 * knot piece where the surface has more pieces than that. A fixed 1/8 step
 * aliases on a surface that turns many times across its domain: a helical
 * thread flank of eleven turns read one and three-eighths turns per step,
 * the bend came out a fraction of the true one, the cells were cut about
 * six to a turn, and the flat cells, fanned to the rim's fine samples,
 * filled the face 12% over its area. Also the median speed each way
 * (`|S_x|`, `|S_y|`). Kept per evaluator.
 */
function gridBends(g: GridSurfaceValue): Bends {
    const s = gridSurfaceEval(g);
    const kept = BENDS.get(s);
    if (kept) return kept;
    const pieces = gridPieceLines(g);
    const nu = Math.max(MIN_BEND_STEPS, SAMPLES_PER_PIECE * (pieces.u.length + 1));
    const nv = Math.max(MIN_BEND_STEPS, SAMPLES_PER_PIECE * (pieces.v.length + 1));
    const P = (x: number, y: number) => s.point(s.u0 + x * (s.u1 - s.u0), s.v0 + y * (s.v1 - s.v0));
    let suu = 0, svv = 0, suv = 0;
    const hu = 1 / nu, hv = 1 / nv;
    const su: number[] = [], sv: number[] = [];
    for (let i = 1; i < nu; i++) {
        for (let j = 1; j < nv; j++) {
            const x = i * hu, y = j * hv;
            const c = P(x, y);
            suu = Math.max(suu, P(x + hu, y).add(P(x - hu, y)).addScaledVector(c, -2).length() / (hu * hu));
            svv = Math.max(svv, P(x, y + hv).add(P(x, y - hv)).addScaledVector(c, -2).length() / (hv * hv));
            suv = Math.max(suv, P(x + hu, y + hv).sub(P(x + hu, y - hv)).sub(P(x - hu, y + hv)).add(P(x - hu, y - hv)).length() / (4 * hu * hv));
            su.push(P(x + hu, y).sub(P(x - hu, y)).length() / (2 * hu));
            sv.push(P(x, y + hv).sub(P(x, y - hv)).length() / (2 * hv));
        }
    }
    const median = (xs: number[]) => xs.sort((a, b) => a - b)[xs.length >> 1] ?? 0;
    const out = { suu, svv, suv, speedU: median(su), speedV: median(sv) };
    BENDS.set(s, out);
    return out;
}

// ─── Clone and transform ─────────────────────────────────────────────

function cloneDirectrix(d: BezierCurve | RationalBezierCubic | NurbsCurveCubic): BezierCurve | RationalBezierCubic | NurbsCurveCubic {
    if ('type' in d && d.type === 'bezier-cubic') {
        return { type: 'bezier-cubic', controls: d.controls.map((p) => p.clone()) as unknown as BezierCurve['controls'] };
    }
    if ('type' in d && d.type === 'rational-bezier-cubic') {
        return {
            type: 'rational-bezier-cubic',
            controls: d.controls.map((p) => p.clone()) as unknown as RationalBezierCubic['controls'],
            weights: [...d.weights] as unknown as RationalBezierCubic['weights'],
        };
    }
    const n = d as NurbsCurveCubic;
    return { degree: 3, controls: n.controls.map((p) => p.clone()), weights: [...n.weights], knots: [...n.knots] };
}

/**
 * A deep copy (no cached decomposition): a by-value surface must not share
 * points with the face it came from, since a transform moves it in place.
 * @internal
 */
export function cloneGridSurface(g: GridSurfaceValue): GridSurfaceValue {
    if (g.kind === 'tangent-developable') {
        return { kind: 'tangent-developable', directrix: cloneDirectrix(g.directrix), rulingRange: [g.rulingRange[0], g.rulingRange[1]] };
    }
    if (g.kind === 'rational-bezier-bicubic-patch') {
        return { kind: 'rational-bezier-bicubic-patch', controls: g.controls.map((p) => p.clone()), weights: [...g.weights] };
    }
    const s = g.surface;
    if (g.kind === 'nurbs-surface') {
        return {
            kind: 'nurbs-surface',
            surface: {
                degreeU: s.degreeU, degreeV: s.degreeV, uCount: s.uCount, vCount: s.vCount,
                controls: s.controls.map((p) => p.clone()), weights: [...s.weights],
                knotsU: [...s.knotsU], knotsV: [...s.knotsV],
            },
        };
    }
    return {
        kind: 'nurbs-surface-bicubic',
        surface: {
            degreeU: 3, degreeV: 3, uCount: s.uCount, vCount: s.vCount,
            controls: s.controls.map((p) => p.clone()), weights: [...s.weights],
            knotsU: [...s.knotsU], knotsV: [...s.knotsV],
        },
    };
}

/**
 * Apply an affine map to a grid surface, in place. Every kind here is
 * affine-covariant (a rational patch maps by its control points with its
 * weights unchanged; `c(t) + s·c′(t)` by its directrix's controls), so the
 * image is the same kind with the same domain.
 * @internal
 */
export function transformGridSurfaceInPlace(g: GridSurfaceValue, m: Matrix4): void {
    ownGridParts(g); // a `patch-intersection` edge's copy may hold arrays other edges' copies hold
    if (g.kind === 'tangent-developable') {
        for (const p of g.directrix.controls as readonly Vector3[]) p.applyMatrix4(m);
        return;
    }
    if (g.kind === 'rational-bezier-bicubic-patch') {
        for (const p of g.controls) p.applyMatrix4(m);
        return;
    }
    for (const p of g.surface.controls) p.applyMatrix4(m);
    forgetNurbsPieces(g);
}

// ─── A tangent developable as a rail pair ────────────────────────────

/**
 * A tangent developable over a cubic Bézier directrix IS a rail pair:
 * `c(t) + s·c′(t)` is linear in `s`, so with `A(t) = c(t) + s₀·c′(t)` and
 * `B(t) = c(t) + s₁·c′(t)` (both cubic Béziers in `t`: `c′` is a quadratic
 * Bézier, degree-elevated) `S(t, s₀ + v·(s₁ − s₀)) = (1 − v)·A(t) + v·B(t)`
 * exactly. The face's own boundary edges at `s₀` and `s₁` are these
 * curves. `null` for a rational or NURBS directrix (its `s`-curves are
 * not cubic Béziers).
 * @internal
 */
export function tangentDevelopableRails(g: TangentDevelopableFaceSurface): RailPairValue | null {
    const d = g.directrix;
    if (!('type' in d) || d.type !== 'bezier-cubic') return null;
    const P = d.controls;
    const D = [0, 1, 2].map((i) => new Vector3().subVectors(P[i + 1], P[i]).multiplyScalar(3));
    const E = [D[0], D[0].clone().add(D[1].clone().multiplyScalar(2)).divideScalar(3),
        D[1].clone().multiplyScalar(2).add(D[2]).divideScalar(3), D[2]];
    const rail = (s: number): RailCurveValue => ({
        type: 'bezier-cubic',
        controls: [0, 1, 2, 3].map((i) => P[i].clone().addScaledVector(E[i], s)) as unknown as BezierCurve['controls'],
    });
    return { railA: rail(g.rulingRange[0]), railB: rail(g.rulingRange[1]) };
}
