/**
 * A `patch-intersection` edge carried by a translation: the top edge of a
 * flat face pulled out of its solid (`extrudeFace`), where the face met a
 * curved neighbor along their exact intersection. A `surface-intersection`
 * edge (two rail pairs, ADR-106) and a `trim-rim` edge (a curve on a host
 * at an offset) are carried the same way ({@link carriedCopy}).
 *
 * The edge holds its two surfaces by value, with its chart's points. A
 * translation moves every position in them (the chart's points, a grid's
 * control points, a rail's center, controls or ends) and no direction or
 * parameter, so the translated copy is the intersection of the two
 * translated surfaces, node for node: exact (R1). The wall between the
 * edge and its copy is ruled on the two (parallel rulings, the curve's
 * extrusion), read through the edges as any ruled wall's rails are.
 *
 * {@link carriedPositions} lists the positions so the same translation can
 * be applied in step 7 and by the live drag.
 * @internal
 */
import { Vector3 } from '../math/linear';
import { edgeCurveToJSON, type EdgeCurve, type PatchIntersectionCurve, type PatchIntersectionSurface, type SurfaceIntersectionCurve } from './EdgeCurve';
import type { HalfEdge, Vertex } from './HalfEdgeMesh';
import { vertexTolerance } from './ToleranceOps';
import { gridControlPoints } from './TrimmedPatchCore';
import { TOLERANCES } from '../math/KernelTolerances';
import { FLOAT64_EPSILON } from '../math/tolerances/basis';
import { cloneGridSurface } from '../math/GridSurface';
import { cloneRailPair, cloneRailValue, type RailCurveValue, type RailTrimRim } from '../math/RailPairEval';

/** A by-value copy, sharing no object with `c`.
 * @internal */
export function clonePatchIntersection(c: PatchIntersectionCurve): PatchIntersectionCurve {
    const surface = (s: PatchIntersectionSurface): PatchIntersectionSurface =>
        ('grid' in s ? { grid: cloneGridSurface(s.grid) } : { rails: cloneRailPair(s.rails) });
    return {
        type: 'patch-intersection',
        surfaces: [surface(c.surfaces[0]), surface(c.surfaces[1])],
        nodes: c.nodes.map((n) => [n[0], n[1], n[2], n[3]]),
        points: c.points.map((p) => p.clone()),
    };
}

/**
 * An edge curve that holds its surfaces by value, so that a translation
 * of its positions translates it exactly: an intersection chart with a
 * grid surface (`patch-intersection`) or of two rail pairs
 * (`surface-intersection`, ADR-106), or a curve on a host surface at an
 * offset (`trim-rim`, its host by value). Each is carried to the top of
 * a pull by {@link carriedCopy} (decision 2026-11-16).
 * @internal
 */
export type CarriedCurve = PatchIntersectionCurve | SurfaceIntersectionCurve | RailTrimRim;

/**
 * Is `c` a {@link CarriedCurve}?
 * @internal
 */
export function isCarriedCurve(c: EdgeCurve): c is CarriedCurve {
    return c.type === 'patch-intersection' || c.type === 'surface-intersection' || c.type === 'trim-rim';
}

/**
 * Give `copy`, the copy of corner `v`, the tolerance of `v` where a curve
 * among `edges` ends at `v`, a carried one or an arc a Boolean cut short of
 * its corner: the copy of the curve ends as far off the copy as the curve
 * does off `v` (ADR-126 D8).
 * @internal
 */
export function keepCornerBand(v: Vertex, copy: Vertex, edges: readonly HalfEdge[]): void {
    const band = vertexTolerance(v);
    if (band > 0 && edges.some((h) => h.curve.type !== 'line' && (h.vertex === v || h.twin?.vertex === v))) copy.tol = Math.max(copy.tol ?? 0, band);
}

/**
 * The positions `c` holds (what {@link carriedCopy} lists of its copy),
 * each once: moving each by a translation moves the curve.
 * @internal
 */
export function carriedCurvePositions(c: CarriedCurve): Vector3[] {
    const out: Vector3[] = [];
    if (c.type === 'trim-rim') railPositions(c, out);
    else if (c.type === 'surface-intersection') for (const s of c.surfaces) { railPositions(s.railA, out); railPositions(s.railB, out); }
    else out.push(...carriedPositions(c));
    return [...new Set(out)];
}

/**
 * A copy of `c`, sharing no object with it, its positions added to
 * `into`. `ends` are the copy's vertices, still where the edge's are: an
 * imported edge's chart can end off its vertex within that vertex's band
 * (a tolerant vertex, or an edge's tube around it, ADR-126), and the copy
 * ends the same way off its own, so each takes that gap as its tolerance.
 * A `surface-intersection` or `trim-rim` copy holds no points of its own:
 * its ends are read off its surfaces where the original's are.
 * @internal
 */
export function carriedCopy<C extends CarriedCurve>(c: C, into: Vector3[], ends: readonly Vertex[]): C;
export function carriedCopy(c: CarriedCurve, into: Vector3[], ends: readonly Vertex[]): CarriedCurve {
    if (c.type === 'trim-rim') {
        const copy = cloneRailValue(c);
        const out: Vector3[] = [];
        railPositions(copy, out);
        into.push(...new Set(out));
        return copy;
    }
    if (c.type === 'surface-intersection') {
        const copy: SurfaceIntersectionCurve = {
            type: 'surface-intersection',
            surfaces: [cloneRailPair(c.surfaces[0]), cloneRailPair(c.surfaces[1])],
            nodes: c.nodes.map((n) => [n[0], n[1], n[2], n[3]]),
            hold: [...c.hold],
        };
        const out: Vector3[] = [];
        for (const s of copy.surfaces) { railPositions(s.railA, out); railPositions(s.railB, out); }
        into.push(...new Set(out));
        return copy;
    }
    const copy = clonePatchIntersection(c);
    into.push(...carriedPositions(copy));
    const first = copy.points[0], last = copy.points[copy.points.length - 1];
    const exact = TOLERANCES.railSurfaceIncidenceRel * (first.length() + first.distanceTo(last));
    for (const v of ends) {
        const gap = Math.min(v.position.distanceTo(first), v.position.distanceTo(last));
        if (gap > exact) v.tol = Math.max(v.tol ?? 0, gap);
    }
    return copy;
}

/** The positions of a rail (its directions, radii and angles are not). */
function railPositions(r: RailCurveValue, out: Vector3[]): void {
    switch (r.type) {
        case 'arc':
        case 'ellipse':
            out.push(r.center);
            return;
        case 'segment':
            out.push(r.a);
            if (r.b !== r.a) out.push(r.b);
            return;
        case 'trim-rim':
            railPositions(r.host.railA, out);
            railPositions(r.host.railB, out);
            return;
        case 'patch-intersection':
            out.push(...carriedPositions(r));
            return;
        default:
            out.push(...r.controls);
    }
}

/**
 * Every position the curve holds, each once: translating all of them by
 * one vector translates the curve. Marks a grid surface as moving (its
 * cached pieces are dropped).
 * @internal
 */
export function carriedPositions(c: PatchIntersectionCurve): Vector3[] {
    const out: Vector3[] = [...c.points];
    for (const s of c.surfaces) {
        if ('grid' in s) out.push(...gridControlPoints(s.grid, true));
        else {
            railPositions(s.rails.railA, out);
            railPositions(s.rails.railB, out);
        }
    }
    return [...new Set(out)];
}

/**
 * The node parameters of a rail that is an intersection chart, where its
 * derivative may jump (uniform in its spans, so the same read from either
 * end); none for any other curve. A quadrature along the rail breaks there.
 * @internal
 */
export function chartBreaks(c: EdgeCurve): number[] {
    if (c.type !== 'patch-intersection' && c.type !== 'surface-intersection') return [];
    const spans = c.nodes.length - 1;
    return Array.from({ length: Math.max(0, spans - 1) }, (_, k) => (k + 1) / spans);
}

/** Add to `breaks` each of `extra` strictly inside their range.
 * @internal */
export function addInnerBreaks(breaks: Set<number>, extra: readonly number[] | undefined): void {
    if (!extra?.length || breaks.size === 0) return;
    const lo = Math.min(...breaks), hi = Math.max(...breaks);
    for (const b of extra) if (b > lo && b < hi) breaks.add(b);
}

/**
 * The vector `b` is `a` translated by, when it is (a carried copy: the
 * top edge of a pull, the far edge of a carve's prism), else `null`. A
 * proof by value: the chart's parameters equal, and every number of `b`
 * that of `a` with all of `a`'s positions moved by the vector, to the
 * rounding of that move. Then `b(t) = a(t) + d` at every `t`, the
 * translated surfaces' intersection being the intersection translated.
 * @internal
 */
export function translationBetween(a: PatchIntersectionCurve, b: PatchIntersectionCurve): Vector3 | null {
    if (a === b || a.nodes.length !== b.nodes.length || a.points.length !== b.points.length || a.points.length === 0) return null;
    for (let k = 0; k < a.nodes.length; k++) {
        for (let i = 0; i < 4; i++) if (a.nodes[k][i] !== b.nodes[k][i]) return null;
    }
    const d = new Vector3().subVectors(b.points[0], a.points[0]);
    const moved = clonePatchIntersection(a);
    for (const p of carriedPositions(moved)) p.add(d);
    const x = edgeCurveToJSON(moved), y = edgeCurveToJSON(b);
    let size = d.length();
    for (const p of a.points) size = Math.max(size, Math.abs(p.x), Math.abs(p.y), Math.abs(p.z));
    return sameUpToRounding(x, y, TRANSLATION_ROUNDING * FLOAT64_EPSILON * size) ? d : null;
}

/**
 * Units of rounding, of the curve's size, a number of a carried copy may
 * stand off the move of its original's (one add each; the copy's first
 * point gives the vector, itself rounded).
 */
const TRANSLATION_ROUNDING = 64;

/** Two JSON values alike in shape, their numbers within `tol`, everything else equal. */
function sameUpToRounding(x: unknown, y: unknown, tol: number): boolean {
    if (typeof x === 'number' || typeof y === 'number') {
        return typeof x === 'number' && typeof y === 'number' && (x === y || Math.abs(x - y) <= tol);
    }
    if (x === null || y === null || typeof x !== 'object' || typeof y !== 'object') return x === y;
    if (Array.isArray(x) !== Array.isArray(y)) return false;
    const kx = Object.keys(x), ky = Object.keys(y);
    if (kx.length !== ky.length) return false;
    for (const k of kx) {
        if (!Object.prototype.hasOwnProperty.call(y, k)) return false;
        if (!sameUpToRounding((x as Record<string, unknown>)[k], (y as Record<string, unknown>)[k], tol)) return false;
    }
    return true;
}
