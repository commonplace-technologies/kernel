/**
 * StripSplit — ADR-098's rigid route: a rail-pair face that cannot be
 * flattened without stretching is split into strips between rulings, each
 * flat within a tolerance, folded to one another along the rulings.
 *
 * A ruled surface's strips between rulings are its natural pieces: each
 * strip is bounded by two straight rulings, and its twist (the only thing
 * keeping it from lying flat) shrinks with the square of its width. So
 * the face is cut into `n` strips, each laid flat as a triangle strip,
 * the strips chained along their shared rulings (fold lines), and `n`
 * the fewest equal count that puts every strip within the tolerance
 * (`FlatTolerance.plan` offers doubling and adaptive widths too).
 *
 * ## The measure (ADR-098 D1)
 *
 * A triangle strip keeps every triangle edge at its 3D length, so edge
 * strain would always read zero. What it cannot keep is the distance
 * between points of different triangles — the cell's other diagonal, a
 * strip's end-to-end chords. The error of a strip is therefore measured
 * over EVERY pair of its sample points: the largest relative
 * (`|d₂ − d₃| / d₃`) and absolute (`|d₂ − d₃|`) mismatch between the flat
 * distance and the 3D chord. That is the most the flat piece must stretch
 * or shrink, anywhere, to fit the surface.
 *
 * ## Which rulings
 *
 * A face's rails give one family of straight lines (`u = const`). A
 * bilinear quad (four straight edges) has a second (`v = const`); both are
 * tried and the one needing fewer strips wins.
 * @internal
 */
import { Vector2, Vector3 } from '../math/linear';
import type { Face, HalfEdge } from '../half-edge/HalfEdgeMesh';
import { hasRails } from '../half-edge/FaceSurface';
import { sampleHalfEdgeAtParameters } from '../half-edge/EdgeTessellation';
import { flattenArap } from './Arap';
import { pointOnRationalBezierBicubic, type RationalBezierBicubicPatch } from '../math/RationalBezierSurfaceMath';
import { decomposeNurbsSurfaceToRationalBezierPatches } from '../math/NurbsSurfaceMath';
import { planarityBand, RESIDUAL_REL } from '../math/ScaleRelativeTolerance';
import { getPlanarityRel } from '../half-edge/useExactTopology';
import { MAX_BOUNDARY_WALK_STEPS } from '../half-edge/FaceBounds';
import { PARAM_RESOLUTION } from '../math/tolerances/basis';
import * as libm from '../math/fdlibm';

/**
 * A flattening tolerance (ADR-098 Q2): the largest relative strain, or
 * the largest absolute length mismatch in world units.
 * @internal
 */
export type FlatTolerance = ({
    /** Measure by the largest relative strain. */
    readonly mode: 'strain';
    /** The largest strain, as a fraction. */
    readonly value: number;
} | {
    /** Measure by the largest length mismatch. */
    readonly mode: 'gap';
    /** The largest mismatch, in world units. */
    readonly value: number;
}) & {
    /** ADR-112 D10.3 — split along the face's own rulings (its stored grain) only. */
    readonly followGrain?: boolean;
    /**
     * The ruling family to cut along: `'u'`, the face's own rulings (as
     * `followGrain`); `'v'`, the second family of a bilinear quad (a face
     * without one falls back to `'u'`). Absent: the family needing fewer
     * strips. The caller decides; the kernel only follows.
     */
    readonly ruling?: 'u' | 'v';
    /**
     * How the strips are sized. `'equal'` (the default; decision
     * 2026-12-01, fewest equal strips): the fewest equal strips, at any
     * count. `'doubling'`: 1, 2, 4 … equal strips until each is within
     * the tolerance (the rule before that ruling). `'adaptive'`: each strip, from
     * the first ruling on, as wide as the tolerance allows, so a face
     * whose twist varies is cut into the fewest strips of unequal width.
     */
    readonly plan?: StripPlan;
};

/**
 * How strip widths are chosen (see {@link FlatTolerance.plan}).
 * @internal
 */
export type StripPlan = 'doubling' | 'equal' | 'adaptive';

/** @internal */
export const DEFAULT_FLAT_TOLERANCE: FlatTolerance = { mode: 'strain', value: 0.001 };

/**
 * Measured error of a flattening.
 * @internal
 */
export interface FlatStrain {
    /** Largest `|d₂ − d₃| / d₃` over the piece's sample pairs. */
    relative: number;
    /** Largest `|d₂ − d₃|`, world units. */
    absolute: number;
}

/**
 * The split face: its outline, its fold lines, where its corners landed,
 * and how well it fits.
 * @internal
 */
export interface StripSplit {
    loops: Vector2[][];
    /** The rulings between strips: fold lines inside the piece. */
    folds: [Vector2, Vector2][];
    anchors: Map<string, Vector2>;
    strain: FlatStrain;
    strips: number;
    /** `false` when the strip cap was reached before the tolerance was met. */
    withinTolerance: boolean;
    /**
     * The ruling family: `'u'` — strips across `u`, cut along the face's
     * own rulings; `'v'` — across `v`, along the other family of a
     * bilinear quad.
     */
    ruling: 'u' | 'v';
    /**
     * Where the strips meet, across the face: `strips + 1` increasing
     * parameters from 0 to 1 (equal steps unless the plan is
     * `'adaptive'`).
     */
    edges: number[];
    /** Each strip's own strain, in order. */
    stripStrains: FlatStrain[];
    /**
     * Each strip's own outline in the chained layout, counter-clockwise:
     * its `b = 0` side, its far ruling, its `b = 1` side back, its near
     * ruling. A material that cannot crease is cut along the folds into
     * these.
     */
    stripOutlines: Vector2[][];
    /**
     * The ADR-011 grid that reproduces these strips in the model —
     * panelize grid's `u × v` counts — when the strips are straight-
     * edged (a bilinear quad) and equal, so a panel is exactly a strip;
     * `null` for curved rails, whose panels would chord the curve
     * (ADR-098 P3), and for unequal (`'adaptive'`) strips.
     */
    panelRule: { uCount: number; vCount: number } | null;
    /** Where on the face the pattern strains, for the model heatmap (P5). */
    field: StrainField;
}

/**
 * ADR-098 P5 — a pattern's strain, drawn back on the 3D face: triangles on
 * the surface, three vertices each (`positions`, xyz), with the strain of
 * the piece of pattern each one became — relative (`relative`) and as a
 * length mismatch in model units (`absolute`), one value per triangle.
 * @internal
 */
export interface StrainField {
    positions: Float32Array;
    relative: Float32Array;
    absolute: Float32Array;
}

/** The rigid route's heatmap grid: columns shared out among the strips, rows along the rulings. */
const FIELD_COLUMNS = 64;
const FIELD_ROWS = 16;

/** Every strip of a split (between `edges`), on the surface, each triangle carrying its strip's strain. */
function stripField(S: Param, strips: readonly FlatStrip[], edges: readonly number[] = equalEdges(strips.length)): StrainField {
    const n = strips.length;
    const cols = Math.max(1, Math.ceil(FIELD_COLUMNS / n));
    const tris = n * cols * FIELD_ROWS * 2;
    const positions = new Float32Array(tris * 9);
    const relative = new Float32Array(tris);
    const absolute = new Float32Array(tris);
    let t = 0;
    for (let k = 0; k < n; k++) {
        const { relative: rel, absolute: abs } = strips[k].strain;
        const grid: Vector3[][] = [];
        for (let i = 0; i <= cols; i++) {
            const a = edges[k] + ((edges[k + 1] - edges[k]) * i) / cols;
            const col: Vector3[] = [];
            for (let j = 0; j <= FIELD_ROWS; j++) col.push(S(a, j / FIELD_ROWS));
            grid.push(col);
        }
        for (let i = 0; i < cols; i++) {
            for (let j = 0; j < FIELD_ROWS; j++) {
                for (const tri of [[grid[i][j], grid[i + 1][j], grid[i + 1][j + 1]], [grid[i][j], grid[i + 1][j + 1], grid[i][j + 1]]]) {
                    let o = t * 9;
                    for (const p of tri) { positions[o++] = p.x; positions[o++] = p.y; positions[o++] = p.z; }
                    relative[t] = rel;
                    absolute[t] = abs;
                    t++;
                }
            }
        }
    }
    return { positions, relative, absolute };
}

/** The most strips a face is cut into. */
const MAX_STRIPS = 1024;
/** Samples across a curved-rail face, shared out among the strips. */
const CURVED_SAMPLES = 64;

/** `S(a, b)`: `a` across the strips, `b` along a ruling, both in [0, 1]. */
type Param = (a: number, b: number) => Vector3;

interface Family {
    ruling: 'u' | 'v';
    S: Param;
    /** The rails are straight in this family: one cell per strip. */
    straight: boolean;
    /** Vertex ids at S(0,0), S(1,0), S(0,1), S(1,1). */
    corners: [string | null, string | null, string | null, string | null];
}

/** Does `err` meet `tol`? */
function within(err: FlatStrain, tol: FlatTolerance): boolean {
    return tol.mode === 'strain' ? err.relative <= tol.value : err.absolute <= tol.value;
}

function isLine(he: HalfEdge): boolean {
    return !he.curve || he.curve.type === 'line';
}

/** The ruling families a rail-pair face offers. */
/**
 * ADR-098 P6 — a bicubic patch face as its surface map `S(u, v)`,
 * `(u, v) ∈ [0, 1]²`: a rational Bézier patch directly, a NURBS surface
 * through its Bézier pieces, each owning its knot span. `null` for any
 * other kind. The face is the whole untrimmed patch (the builders bound it
 * by the four iso-curves), so `S`'s domain is the face.
 * @internal
 */
export function patchSurfaceMap(face: Face): Param | null {
    const s = face.surface;
    if (s.kind === 'rational-bezier-bicubic-patch') {
        const patch: RationalBezierBicubicPatch = { type: 'rational-bezier-bicubic', controls: s.controls, weights: s.weights };
        return (u, v) => pointOnRationalBezierBicubic(patch, u, v);
    }
    if (s.kind === 'nurbs-surface-bicubic') {
        const pieces = s.cachedPatches ?? decomposeNurbsSurfaceToRationalBezierPatches(s.surface);
        const bu = breakpoints(s.surface.knotsU, s.surface.uCount);
        const bv = breakpoints(s.surface.knotsV, s.surface.vCount);
        if (bu.length !== pieces.length + 1 || bv.length !== (pieces[0]?.length ?? 0) + 1) return null;
        return (u, v) => {
            const [i, x] = locate(bu, u);
            const [j, y] = locate(bv, v);
            return pointOnRationalBezierBicubic(pieces[i][j], x, y);
        };
    }
    return null;
}

/** A clamped cubic knot vector's distinct values over its domain `[U[3], U[count]]`. */
function breakpoints(knots: readonly number[], count: number): number[] {
    const lo = knots[3], hi = knots[count];
    const out = [lo];
    for (const k of knots) if (k > out[out.length - 1] && k <= hi) out.push(k);
    return out;
}

/** The piece holding `t ∈ [0, 1]` of the domain, and `t`'s parameter inside it. */
function locate(bp: readonly number[], t: number): [number, number] {
    const x = bp[0] + t * (bp[bp.length - 1] - bp[0]);
    let i = 0;
    while (i < bp.length - 2 && x > bp[i + 1]) i++;
    return [i, Math.min(1, Math.max(0, (x - bp[i]) / (bp[i + 1] - bp[i])))];
}

/**
 * Is the patch flat — its interior, not just its boundary? A dome patch
 * with a planar rim must not take the planar route.
 * @internal
 */
export function patchIsFlat(S: Param): boolean {
    const N = 8;
    const pts: Vector3[] = [];
    for (let i = 0; i <= N; i++) for (let j = 0; j <= N; j++) pts.push(S(i / N, j / N));
    const centroid = pts.reduce((c, p) => c.add(p), new Vector3()).divideScalar(pts.length);
    // Newell normal of the boundary ring, walked round the grid's rim.
    const ring: Vector3[] = [];
    for (let i = 0; i < N; i++) ring.push(pts[i * (N + 1)]);
    for (let j = 0; j < N; j++) ring.push(pts[N * (N + 1) + j]);
    for (let i = N; i > 0; i--) ring.push(pts[i * (N + 1) + N]);
    for (let j = N; j > 0; j--) ring.push(pts[j]);
    const n = new Vector3();
    for (let k = 0; k < ring.length; k++) {
        const a = ring[k], b = ring[(k + 1) % ring.length];
        n.x += (a.y - b.y) * (a.z + b.z);
        n.y += (a.z - b.z) * (a.x + b.x);
        n.z += (a.x - b.x) * (a.y + b.y);
    }
    if (!(n.length() > 0)) return false;
    n.normalize();
    let extent = 0;
    for (const p of pts) extent = Math.max(extent, p.distanceTo(centroid));
    const band = Math.max(planarityBand(2 * extent, getPlanarityRel()), RESIDUAL_REL * extent);
    return pts.every((p) => Math.abs(n.dot(p) - n.dot(centroid)) <= band);
}

/** The boundary vertex at `p`, if one sits there. */
function vertexAt(face: Face, p: Vector3, tol: number): string | null {
    let he: HalfEdge | null = face.outerLoop;
    for (let k = 0; he && k < MAX_BOUNDARY_WALK_STEPS; k++) {
        if (he.vertex.position.distanceTo(p) <= tol) return he.vertex.id;
        he = he.next;
        if (he === face.outerLoop) break;
    }
    return null;
}

function families(face: Face): Family[] {
    const patch = patchSurfaceMap(face);
    if (patch) {
        const c = [patch(0, 0), patch(1, 0), patch(0, 1), patch(1, 1)];
        const tol = RESIDUAL_REL * Math.max(c[0].distanceTo(c[3]), c[1].distanceTo(c[2]));
        const [c00, c10, c01, c11] = c.map((p) => vertexAt(face, p, tol));
        // No rulings: strips run across either parameter, between iso-curves.
        return [
            { ruling: 'u', S: patch, straight: false, corners: [c00, c10, c01, c11] },
            { ruling: 'v', S: (a, b) => patch(b, a), straight: false, corners: [c00, c01, c10, c11] },
        ];
    }
    if (!hasRails(face.surface)) return [];
    const { railA, railB } = face.surface;
    const S: Param = (u, v) => {
        const [a] = sampleHalfEdgeAtParameters(railA, [u]);
        const [b] = sampleHalfEdgeAtParameters(railB, [1 - u]);
        return a.multiplyScalar(1 - v).addScaledVector(b, v);
    };
    const oA = railA.twin?.vertex.id ?? null, dA = railA.vertex.id;
    const oB = railB.twin?.vertex.id ?? null, dB = railB.vertex.id;
    // S(0,0) = A(0) = A's origin; S(1,0) = A's destination;
    // S(0,1) = B(1) = B's destination; S(1,1) = B(0) = B's origin.
    const out: Family[] = [{ ruling: 'u', S, straight: isLine(railA) && isLine(railB), corners: [oA, dA, dB, oB] }];
    if (isLine(railA) && isLine(railB) && railA.next && railB.next && isLine(railA.next) && isLine(railB.next)) {
        // A bilinear quad: the v = const lines are straight too.
        out.push({ ruling: 'v', S: (a, b) => S(b, a), straight: true, corners: [oA, dB, dA, oB] });
    }
    return out;
}

/**
 * The surface map a strip split's strips were cut from, for the ruling
 * family it chose (`StripSplit.ruling`): `S(a, b)`, `a` across the strips
 * (the split's `edges` are values of `a`), `b` along a ruling. `null`
 * when the face has no such family.
 * @internal
 */
export function stripSurfaceMap(face: Face, ruling: 'u' | 'v'): Param | null {
    return families(face).find((f) => f.ruling === ruling)?.S ?? null;
}

/**
 * The surface map of `face` for bands across `ruling`: a ruled face's
 * family ({@link stripSurfaceMap}), or a patch's parameters (`'u'`: bands
 * across `u`, as {@link goreSplit} cuts them). `null` for any other face.
 * @internal
 */
export function bandSurfaceMap(face: Face, ruling: 'u' | 'v'): Param | null {
    const patch = patchSurfaceMap(face);
    if (patch) return ruling === 'u' ? patch : (a, b) => patch(b, a);
    return stripSurfaceMap(face, ruling);
}

/**
 * The band `a ∈ [a0, a1]` of `S` laid flat as a chain of `cells` quads,
 * each rung `S(a, 0)`–`S(a, 1)` straight at its true length (the strip
 * unroll, unmeasured): `p[j]`, `q[j]` are the flat places of the rung at
 * `a0 + (a1 − a0) j / cells`. `null` when a rung has no length.
 * @internal
 */
export function layBand(S: Param, a0: number, a1: number, cells: number): { p: Vector2[]; q: Vector2[] } | null {
    const s = flattenStrip(S, a0, a1, Math.max(1, Math.round(cells)), false);
    return s ? { p: s.p, q: s.q } : null;
}

/** The second intersection of two circles, the one making `orient(o, x, w) > 0`. */
function placeThird(c1: Vector2, r1: number, c2: Vector2, r2: number, keep: (x: Vector2) => boolean): Vector2 {
    const d = c1.distanceTo(c2);
    const a = (r1 * r1 - r2 * r2 + d * d) / (2 * d);
    const h = Math.sqrt(Math.max(0, r1 * r1 - a * a));
    const ex = (c2.x - c1.x) / d, ey = (c2.y - c1.y) / d;
    const mx = c1.x + a * ex, my = c1.y + a * ey;
    const p = new Vector2(mx - h * ey, my + h * ex);
    const q = new Vector2(mx + h * ey, my - h * ex);
    return keep(p) ? p : q;
}

function orient(a: Vector2, b: Vector2, c: Vector2): number {
    return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

interface FlatStrip {
    /** Flat rail-side (b = 0) and far-side (b = 1) points, j = 0..m. */
    p: Vector2[];
    q: Vector2[];
    strain: FlatStrain;
}

/**
 * Lay the strip `a ∈ [a0, a1]` flat as a triangle strip over `m` cells,
 * and measure it over every pair of its sample points (`allPairs`), or
 * leave the measure to the caller.
 */
function flattenStrip(S: Param, a0: number, a1: number, m: number, allPairs = true): FlatStrip | null {
    const P: Vector3[] = [], Q: Vector3[] = [];
    for (let j = 0; j <= m; j++) {
        const a = a0 + ((a1 - a0) * j) / m;
        P.push(S(a, 0));
        Q.push(S(a, 1));
    }
    const len0 = P[0].distanceTo(Q[0]);
    if (!(len0 > 0)) return null;
    const p = [new Vector2(0, 0)], q = [new Vector2(0, len0)];
    for (let j = 0; j < m; j++) {
        // (p_j, p_{j+1}, q_j) and (p_{j+1}, q_{j+1}, q_j) are
        // counter-clockwise in the (a, b) chart; keep them so.
        const pj = p[j], qj = q[j];
        const pn = placeThird(pj, P[j].distanceTo(P[j + 1]), qj, Q[j].distanceTo(P[j + 1]), (x) => orient(pj, x, qj) > 0);
        const qn = placeThird(pn, P[j + 1].distanceTo(Q[j + 1]), qj, Q[j].distanceTo(Q[j + 1]), (x) => orient(pn, x, qj) > 0);
        if (!Number.isFinite(pn.x) || !Number.isFinite(qn.x)) return null;
        p.push(pn);
        q.push(qn);
    }
    if (!allPairs) return { p, q, strain: { relative: 0, absolute: 0 } };
    const flat = [...p, ...q];
    const space = [...P, ...Q];
    let relative = 0, absolute = 0;
    for (let i = 0; i < flat.length; i++) {
        for (let k = i + 1; k < flat.length; k++) {
            const d3 = space[i].distanceTo(space[k]);
            if (!(d3 > 0)) continue;
            const diff = Math.abs(flat[i].distanceTo(flat[k]) - d3);
            absolute = Math.max(absolute, diff);
            relative = Math.max(relative, diff / d3);
        }
    }
    return { p, q, strain: { relative, absolute } };
}

/** The rigid map (no reflection) taking p0→q0, p1→q1. */
function rigid(p0: Vector2, p1: Vector2, q0: Vector2, q1: Vector2): (x: Vector2) => Vector2 {
    const t = libm.atan2(q1.y - q0.y, q1.x - q0.x) - libm.atan2(p1.y - p0.y, p1.x - p0.x);
    const c = libm.cos(t), s = libm.sin(t);
    return (x) => {
        const dx = x.x - p0.x, dy = x.y - p0.y;
        return new Vector2(q0.x + c * dx - s * dy, q0.y + s * dx + c * dy);
    };
}

/** Cells along a strip `width` of the face wide: one for straight rails, else the face's samples shared out. */
function cellsFor(fam: Family, width: number): number {
    return fam.straight ? 1 : Math.max(1, Math.ceil(CURVED_SAMPLES * width - PARAM_RESOLUTION));
}

/** One family split at `edges` (increasing, 0 to 1) into strips, chained along the shared rulings. */
function splitFamily(fam: Family, edges: readonly number[]): { strips: FlatStrip[]; strain: FlatStrain } | null {
    const strips: FlatStrip[] = [];
    let relative = 0, absolute = 0;
    for (let k = 0; k + 1 < edges.length; k++) {
        const s = flattenStrip(fam.S, edges[k], edges[k + 1], cellsFor(fam, edges[k + 1] - edges[k]));
        if (!s) return null;
        if (k > 0) {
            // Fold onto the previous strip's last ruling (the same 3D segment).
            const prev = strips[k - 1];
            const map = rigid(s.p[0], s.q[0], prev.p[prev.p.length - 1], prev.q[prev.q.length - 1]);
            s.p = s.p.map(map);
            s.q = s.q.map(map);
        }
        strips.push(s);
        relative = Math.max(relative, s.strain.relative);
        absolute = Math.max(absolute, s.strain.absolute);
    }
    return { strips, strain: { relative, absolute } };
}

function equalEdges(n: number): number[] {
    const out: number[] = [];
    for (let k = 0; k <= n; k++) out.push(k / n);
    return out;
}

type Planned = { strips: FlatStrip[]; strain: FlatStrain; edges: number[]; ok: boolean };

/** `n` equal strips, measured. */
function tryEqual(fam: Family, n: number, tol: FlatTolerance): Planned | null {
    const edges = equalEdges(n);
    const r = splitFamily(fam, edges);
    return r ? { ...r, edges, ok: within(r.strain, tol) } : null;
}

/**
 * Equal strips: doubled from 1 until within `tol` (or the cap), then,
 * for the `'equal'` plan, the fewest count between the last that failed
 * and the first that passed.
 */
function planEqual(fam: Family, tol: FlatTolerance, anyCount: boolean): Planned | null {
    let pass: Planned | null = null;
    let n = 1;
    for (; n <= MAX_STRIPS; n *= 2) {
        const r = tryEqual(fam, n, tol);
        if (!r) return null;
        if (r.ok || n === MAX_STRIPS) { pass = r; break; }
    }
    if (!pass || !pass.ok || !anyCount || n === 1) return pass;
    // Strain falls as the strips narrow: search the counts between.
    let lo = n / 2, hi = n;
    while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        const r = tryEqual(fam, mid, tol);
        if (r?.ok) { hi = mid; pass = r; } else lo = mid;
    }
    return pass;
}

/** Bisection steps for an adaptive strip's far ruling (2⁻²⁴ of the face). */
const ADAPTIVE_STEPS = 24;
/** Bisection steps that share an adaptive plan's slack out among its strips. */
const BALANCE_STEPS = 16;

/**
 * Greedy strips at `tol`: from each ruling, the widest strip within it,
 * found by bisection on its far ruling. A strip that cannot meet `tol`
 * even at `1 / MAX_STRIPS` of the face takes that width. `null` when a
 * strip cannot be laid flat or the cap is passed.
 */
function greedyEdges(fam: Family, tol: FlatTolerance): number[] | null {
    const fits = (a0: number, a1: number): boolean | null => {
        const s = flattenStrip(fam.S, a0, a1, cellsFor(fam, a1 - a0));
        return s ? within(s.strain, tol) : null;
    };
    const edges = [0];
    let a = 0;
    while (a < 1) {
        if (edges.length > MAX_STRIPS) return null;
        const whole = fits(a, 1);
        if (whole === null) return null;
        if (whole) { edges.push(1); break; }
        let lo = a, hi = 1;
        for (let i = 0; i < ADAPTIVE_STEPS; i++) {
            const mid = 0.5 * (lo + hi);
            if (fits(a, mid)) lo = mid; else hi = mid;
        }
        const next = lo > a ? lo : Math.min(1, a + 1 / MAX_STRIPS);
        edges.push(next);
        a = next;
    }
    return edges;
}

/**
 * Adaptive strips: the greedy plan sets the fewest count (greedy is
 * optimal when every part of a strip that fits fits too); the slack it
 * leaves, a sliver at the far end, is then shared out by tightening the
 * tolerance as far as it keeps that count, so the strips meet a common,
 * lower strain and none is a sliver.
 */
function planAdaptive(fam: Family, tol: FlatTolerance): Planned | null {
    let edges = greedyEdges(fam, tol);
    if (!edges) return null;
    const n = edges.length - 1;
    if (n > 1) {
        let lo = 0, hi = tol.value;
        for (let i = 0; i < BALANCE_STEPS; i++) {
            const mid = 0.5 * (lo + hi);
            const e = greedyEdges(fam, { ...tol, value: mid });
            if (e && e.length - 1 <= n) { hi = mid; edges = e; } else lo = mid;
        }
    }
    const r = splitFamily(fam, edges);
    return r ? { ...r, edges, ok: within(r.strain, tol) } : null;
}

/**
 * Split `face` into strips each flat within `tol`, sized by `tol.plan`
 * (default: the fewest equal strips), along the ruling family `tol.ruling` sets — or,
 * with `tol.followGrain`, the family its stored grain (ADR-003 rails)
 * sets — and otherwise along whichever family needs fewer strips.
 * `null` when the face has no rail pair or a strip cannot be laid flat.
 * @internal
 */
export function splitToTolerance(face: Face, tol: FlatTolerance): StripSplit | null {
    // A patch has no rulings to hinge strips along: it is cut into gores.
    if (patchSurfaceMap(face)) return null;
    let best: (Planned & { fam: Family; n: number }) | null = null;
    const all = families(face);
    const wanted = tol.ruling ?? (tol.followGrain ? 'u' : null);
    const chosen = wanted ? all.filter((f) => f.ruling === wanted) : all;
    const plan = tol.plan ?? 'equal';
    for (const fam of chosen.length > 0 ? chosen : all.slice(0, 1)) {
        const r = plan === 'adaptive' ? planAdaptive(fam, tol) : planEqual(fam, tol, plan === 'equal');
        if (!r) continue;
        const n = r.edges.length - 1;
        if (!best || (r.ok && !best.ok) || (r.ok === best.ok && n < best.n)) best = { ...r, fam, n };
    }
    if (!best) return null;
    const { strips, fam } = best;
    const first = strips[0], last = strips[strips.length - 1];
    // Outline: the b = 0 side across every strip, up the last ruling, the
    // b = 1 side back, down the first ruling.
    const pSide: Vector2[] = [], qSide: Vector2[] = [];
    strips.forEach((s, k) => {
        const from = k === 0 ? 0 : 1;
        for (let j = from; j < s.p.length; j++) { pSide.push(s.p[j]); qSide.push(s.q[j]); }
    });
    const outline = [...pSide, ...qSide.slice().reverse()];
    const folds: [Vector2, Vector2][] = [];
    for (let k = 0; k < strips.length - 1; k++) {
        const s = strips[k];
        folds.push([s.p[s.p.length - 1].clone(), s.q[s.q.length - 1].clone()]);
    }
    const anchors = new Map<string, Vector2>();
    const [c00, c10, c01, c11] = fam.corners;
    const pin = (id: string | null, at: Vector2) => { if (id && !anchors.has(id)) anchors.set(id, at.clone()); };
    pin(c00, first.p[0]);
    pin(c10, last.p[last.p.length - 1]);
    pin(c01, first.q[0]);
    pin(c11, last.q[last.q.length - 1]);
    const panelRule = fam.straight && plan !== 'adaptive'
        ? (fam.ruling === 'u' ? { uCount: best.n, vCount: 1 } : { uCount: 1, vCount: best.n })
        : null;
    return {
        loops: [outline], folds, anchors, strain: best.strain, strips: best.n, withinTolerance: best.ok,
        ruling: fam.ruling, edges: best.edges, stripStrains: strips.map((s) => s.strain),
        stripOutlines: strips.map((s) => [...s.p.map((x) => x.clone()), ...s.q.slice().reverse().map((x) => x.clone())]),
        panelRule,
        field: stripField(fam.S, strips, best.edges),
    };
}

// ─────────────────────────────────────────────────────────────────────
// ADR-098 P6 — gores: the rigid route on a bicubic patch
// ─────────────────────────────────────────────────────────────────────

/**
 * A doubly curved patch cut into gores (ADR-098 P6, rigid route): strips
 * along one parameter direction, each laid flat on its own. A patch has no
 * straight rulings, so neighboring gores cannot hinge flat — their seam
 * is a curve that flattens differently on each side — and they are cut
 * apart and seamed, as sheet-metal and fabric gores are.
 *
 * **What is measured.** A gore's pattern is the exact development of the
 * chain of quads between its straight rungs — a developable strip, which
 * a rigid sheet takes by bending along the gore's length, free of strain.
 * It departs from the surface in two ways only, and those are the strain:
 * a quad that is not flat (the chain cannot hold its twist: the mismatch
 * on the quad's other diagonal) and a rung that sags (the surface's width
 * is the arc across the gore, the pattern's the chord). Both vanish as the
 * gores narrow. The all-pairs measure the ruled strips use would count the
 * bending along the length as strain and never converge.
 * @internal
 */
export interface GoreSplit {
    /**
     * Each gore's outline, laid flat in its own frame, and its two long
     * sides: `a0`, its seam with the gore before (or the face's first
     * edge), and `a1`, with the gore after (or the face's last edge), both
     * running the gore's length from its `0` end to its `1` end. `loop` is
     * `a0` then `a1` reversed.
     */
    gores: { loop: Vector2[]; strain: FlatStrain; sides: { a0: Vector2[]; a1: Vector2[] } }[];
    strain: FlatStrain;
    withinTolerance: boolean;
    /** The parameter the gores run across: `'u'` — the gores are `u`-bands. */
    ruling: 'u' | 'v';
    field: StrainField;
}

/** Samples along a gore's length. */
const GORE_SAMPLES = 64;
/** Samples across a gore's width, to see what lies between its edges. */
const GORE_ACROSS = 8;

/**
 * One gore, `a ∈ [a0, a1]`, laid flat along its length. The pattern's
 * width at each rung is the straight chord between the gore's edges; the
 * surface's is the arc across it, so their shortfall is strain too — the
 * part of the fit the edges alone cannot see (a gore over a bulge whose
 * edges both lie on a flat rim).
 */
function flattenGore(S: Param, a0: number, a1: number): FlatStrip | null {
    // Transpose so flattenStrip walks the gore's length with rungs across it.
    const T: Param = (s, t) => S(a0 + t * (a1 - a0), s);
    const strip = flattenStrip(T, 0, 1, GORE_SAMPLES, false);
    if (!strip) return null;
    const P: Vector3[] = [], Q: Vector3[] = [];
    let relative = 0, absolute = 0;
    const note = (flat: number, space: number) => {
        if (!(space > 0)) return;
        absolute = Math.max(absolute, Math.abs(flat - space));
        relative = Math.max(relative, Math.abs(flat - space) / space);
    };
    for (let j = 0; j <= GORE_SAMPLES; j++) {
        const s = j / GORE_SAMPLES;
        P.push(T(s, 0));
        // Width: the pattern's chord against the surface's arc. A polyline
        // falls short of its arc by O(1/k²), so the 8- and 4-segment
        // lengths extrapolate to the arc (Richardson) — without it the
        // reported strain would under-read the truth by ≈ 1/64 of itself.
        const across: Vector3[] = [P[j]];
        for (let k = 1; k <= GORE_ACROSS; k++) across.push(T(s, k / GORE_ACROSS));
        let fine = 0, coarse = 0;
        for (let k = 0; k < GORE_ACROSS; k++) fine += across[k].distanceTo(across[k + 1]);
        for (let k = 0; k < GORE_ACROSS; k += 2) coarse += across[k].distanceTo(across[k + 2]);
        Q.push(across[GORE_ACROSS]);
        note(P[j].distanceTo(Q[j]), fine + (fine - coarse) / 3);
    }
    // Twist: each quad's other diagonal (the strip kept P_{j+1}Q_j exact).
    for (let j = 0; j < GORE_SAMPLES; j++) {
        note(strip.p[j].distanceTo(strip.q[j + 1]), P[j].distanceTo(Q[j + 1]));
    }
    strip.strain = { relative, absolute };
    return strip;
}

/**
 * Cut a bicubic patch into the fewest gores, across either parameter,
 * each within `tol` by the local measure. `null` for any other face, or
 * when a gore cannot be laid flat.
 * @internal
 */
export function goreSplit(face: Face, tol: FlatTolerance): GoreSplit | null {
    const S = patchSurfaceMap(face);
    if (!S) return null;
    const fams: Array<{ ruling: 'u' | 'v'; S: Param }> = [{ ruling: 'u', S }, { ruling: 'v', S: (a, b) => S(b, a) }];
    let best: { ruling: 'u' | 'v'; S: Param; strips: FlatStrip[]; strain: FlatStrain; n: number; ok: boolean } | null = null;
    for (const fam of fams) {
        for (let n = 1; n <= MAX_STRIPS; n *= 2) {
            const strips: FlatStrip[] = [];
            let relative = 0, absolute = 0;
            for (let k = 0; k < n; k++) {
                const g = flattenGore(fam.S, k / n, (k + 1) / n);
                if (!g) break;
                strips.push(g);
                relative = Math.max(relative, g.strain.relative);
                absolute = Math.max(absolute, g.strain.absolute);
            }
            if (strips.length < n) break;
            const strain = { relative, absolute };
            const ok = within(strain, tol);
            if (ok || n === MAX_STRIPS) {
                if (!best || (ok && !best.ok) || (ok === best.ok && n < best.n)) best = { ...fam, strips, strain, n, ok };
                break;
            }
        }
    }
    if (!best) return null;
    return {
        gores: best.strips.map((g) => ({
            loop: [...g.p, ...g.q.slice().reverse()], strain: g.strain,
            sides: { a0: g.p.map((x) => x.clone()), a1: g.q.map((x) => x.clone()) },
        })),
        strain: best.strain,
        withinTolerance: best.ok,
        ruling: best.ruling,
        field: stripField(best.S, best.strips),
    };
}

// ─────────────────────────────────────────────────────────────────────
// ADR-098 P4 — the stretch route
// ─────────────────────────────────────────────────────────────────────

/**
 * The face flattened as ONE piece, as rigidly as possible, with its
 * per-triangle strain (ADR-098 D2, stretch route).
 * @internal
 */
export interface StretchFlat {
    loops: Vector2[][];
    anchors: Map<string, Vector2>;
    /** The flat triangles and their principal stretches, for the strain map. */
    triangles: Array<[Vector2, Vector2, Vector2]>;
    triangleStrain: Array<{ stretch: number; compression: number }>;
    strain: FlatStrain;
    /** Largest stretch (σ₁ − 1) and compression (1 − σ₂) anywhere. */
    maxStretch: number;
    maxCompression: number;
    orientationPreserved: boolean;
    /** The same triangles on the surface, for the model heatmap (P5). */
    field: StrainField;
}

/**
 * The stretch route's grid holds about this many cells, shaped to the
 * face so they are near square: thin cells would make the strain map
 * stripe, their two triangles disagreeing across every diagonal.
 */
const STRETCH_CELLS = 768;
const STRETCH_MIN_SIDE = 4;
/** The most columns the stretch grid takes (an aspect of about 20 000). */
const STRETCH_MAX_SIDE = 4096;

/** Columns across the rulings, rows along them, for near-square cells. */
function stretchGrid(S: (a: number, b: number) => Vector3): { nu: number; nv: number } {
    const along = 0.5 * (S(0, 0).distanceTo(S(1, 0)) + S(0, 1).distanceTo(S(1, 1)));
    const across = 0.5 * (S(0, 0).distanceTo(S(0, 1)) + S(1, 0).distanceTo(S(1, 1)));
    const aspect = along > 0 && across > 0 ? along / across : 1;
    // A sliver's aspect would ask for a grid quadratic in it: bounded.
    const nu = Math.min(STRETCH_MAX_SIDE, Math.max(STRETCH_MIN_SIDE, Math.round(Math.sqrt(STRETCH_CELLS * aspect))));
    const nv = Math.max(STRETCH_MIN_SIDE, Math.round(STRETCH_CELLS / nu));
    return { nu, nv };
}

/**
 * Flatten `face` as one piece with the least distortion: a
 * grid of near-square cells on its surface, seeded by the
 * strip unroll (every ruling straight, the error piled into the cells'
 * diagonals), then relaxed by ARAP so the error is shared out evenly.
 * `null` when the face has no rail pair or cannot be laid out.
 * @internal
 */
export function stretchFlatten(face: Face): StretchFlat | null {
    const fam = families(face)[0];
    if (!fam) return null;
    const { nu, nv } = stretchGrid(fam.S);
    const seedStrip = flattenStrip(fam.S, 0, 1, nu);
    if (!seedStrip) return null;
    const idx = (i: number, j: number) => j * (nu + 1) + i;
    const positions: Vector3[] = [];
    const seed: Vector2[] = [];
    for (let j = 0; j <= nv; j++) {
        const b = j / nv;
        for (let i = 0; i <= nu; i++) {
            positions.push(fam.S(i / nu, b));
            seed.push(seedStrip.p[i].clone().lerp(seedStrip.q[i], b));
        }
    }
    const triangles: Array<[number, number, number]> = [];
    for (let j = 0; j < nv; j++) {
        for (let i = 0; i < nu; i++) {
            // Counter-clockwise in the (a, b) chart, as the seed is.
            triangles.push([idx(i, j), idx(i + 1, j), idx(i + 1, j + 1)]);
            triangles.push([idx(i, j), idx(i + 1, j + 1), idx(i, j + 1)]);
        }
    }
    const r = flattenArap({ positions, triangles, seed });
    const outline: Vector2[] = [];
    for (let i = 0; i <= nu; i++) outline.push(r.flat[idx(i, 0)]);
    for (let j = 1; j <= nv; j++) outline.push(r.flat[idx(nu, j)]);
    for (let i = nu - 1; i >= 0; i--) outline.push(r.flat[idx(i, nv)]);
    for (let j = nv - 1; j >= 1; j--) outline.push(r.flat[idx(0, j)]);
    const anchors = new Map<string, Vector2>();
    const [c00, c10, c01, c11] = fam.corners;
    const pin = (id: string | null, at: Vector2) => { if (id && !anchors.has(id)) anchors.set(id, at.clone()); };
    pin(c00, r.flat[idx(0, 0)]);
    pin(c10, r.flat[idx(nu, 0)]);
    pin(c01, r.flat[idx(0, nv)]);
    pin(c11, r.flat[idx(nu, nv)]);
    // Clamped at 0: a triangle compressed both ways does not stretch.
    let maxStretch = 0, maxCompression = 0;
    for (const t of r.strain) {
        maxStretch = Math.max(maxStretch, t.stretch - 1);
        maxCompression = Math.max(maxCompression, 1 - t.compression);
    }
    // The ARAP grid is on the surface already: its 3D triangles are the
    // pattern's, one for one.
    const field: StrainField = {
        positions: new Float32Array(triangles.length * 9),
        relative: new Float32Array(triangles.length),
        absolute: new Float32Array(triangles.length),
    };
    triangles.forEach((tri, t) => {
        tri.forEach((v, k) => {
            const p = positions[v];
            field.positions.set([p.x, p.y, p.z], t * 9 + k * 3);
        });
        const st = r.strain[t];
        field.relative[t] = Math.max(st.stretch - 1, 1 - st.compression, 0);
        let mismatch = 0;
        for (let k = 0; k < 3; k++) {
            const a = tri[k], b = tri[(k + 1) % 3];
            mismatch = Math.max(mismatch, Math.abs(r.flat[a].distanceTo(r.flat[b]) - positions[a].distanceTo(positions[b])));
        }
        field.absolute[t] = mismatch;
    });
    return {
        field,
        loops: [outline],
        anchors,
        triangles: triangles.map(([a, b, c]) => [r.flat[a], r.flat[b], r.flat[c]]),
        triangleStrain: r.strain,
        strain: { relative: r.maxStrain, absolute: r.maxEdgeMismatch },
        maxStretch,
        maxCompression,
        orientationPreserved: r.orientationPreserved,
    };
}
