/**
 * ADR-006 addendum (2026-05-12), built 2026-10-18 — the parametric trim
 * curve: a half-edge's run along its face's surface, in that surface's own
 * `(u, v)` (decision 2026-10-18, "Sew and trim", part 2).
 *
 * A `trimmed-patch` face is a region of a grid surface (a NURBS surface
 * here) bounded by its loops. Its boundary half-edges carry 3D curves, the
 * authority for topology and for where the face meets its neighbors; a
 * half-edge may also carry the curve its 3D curve is the image of on the
 * face's surface, `S(trim(s))`. That is how openNURBS (`ON_BrepTrim`, the
 * 2D curve per edge use) and OpenCascade (the pcurve per edge and face)
 * hold a trimmed face, and it is what a `.3dm` import has from the file:
 * placing the face's loops in `(u, v)` then starts from the source's own
 * trim instead of searching the surface for each point.
 *
 * **Per half-edge, not per edge.** The twin borders another face, on
 * another surface (or the same one at other parameters: a seam), so each
 * half carries its own trim, running its own way, as each `ON_BrepTrim`
 * does. A half-edge whose face is not a `trimmed-patch` carries none.
 *
 * **Form.** Rational cubic Bézier pieces end to end in the surface's own
 * parameters (a NURBS surface's knot domain, not the unit square), each a
 * span of the source's trim curve converted exactly (knot insertion, then
 * degree elevation). `tolerance` is how far the half-edge's 3D curve may
 * stand from `S(trim)`, the edge tolerance openNURBS and OpenCascade
 * record (`ON_BrepEdge::m_tolerance`, `BRep_TEdge::Tolerance`).
 *
 * **The 3D curve stays the authority.** A consumer uses the trim only
 * while its ends still map onto the half-edge's vertices (`usableTrim` in
 * `ParametricTrimEval.ts`); an edit that changes a half-edge's curve
 * drops the trim, and the face is then placed by projection, as every
 * `trimmed-patch` face was before. `splitEdge` cuts the trim where the
 * new vertex is, each piece keeping `tolerance` (`splitTrimAt`; dropped
 * when the vertex is not on it). Validator rule 27(e) checks a trim that
 * is present.
 *
 * This module is the eager part: the type and its JSON. Evaluation is in
 * `ParametricTrimEval.ts`, which only the lazy consumers import.
 * @internal
 */

import type { HalfEdgeMesh, Vertex } from './HalfEdgeMesh';

/** A point of a surface's parameter domain.
 * @internal */
export type TrimUV = readonly [number, number];

/** One rational cubic Bézier in `(u, v)`.
 * @internal */
export interface ParametricTrimPiece {
    /** The four control points, in the surface's `(u, v)`. */
    readonly controls: readonly [TrimUV, TrimUV, TrimUV, TrimUV];
    /** One positive weight for each control point. */
    readonly weights: readonly [number, number, number, number];
}

/**
 * A half-edge's trim curve on its face's surface (ADR-006 addendum).
 * @internal
 */
export interface ParametricTrimCurve {
    /** Marks a trim curve made of rational cubic Bézier pieces in `(u, v)`. */
    readonly type: 'parametric-rational-bezier-cubic';
    /** End to end, in the half-edge's direction; at least one. */
    readonly pieces: readonly ParametricTrimPiece[];
    /** Largest distance between the half-edge's 3D curve and the surface's image of `pieces`. */
    readonly tolerance: number;
}

/** The saved form: each piece's controls flat (`u0, v0, … u3, v3`).
 * @internal */
export interface ParametricTrimJSON {
    type: 'parametric-rational-bezier-cubic';
    pieces: { c: number[]; w: number[] }[];
    tolerance: number;
}

/** @internal */
export function paramTrimToJSON(t: ParametricTrimCurve): ParametricTrimJSON {
    return {
        type: t.type,
        pieces: t.pieces.map((p) => ({ c: p.controls.flatMap((q) => [q[0], q[1]]), w: [...p.weights] })),
        tolerance: t.tolerance,
    };
}

/**
 * Parse a saved trim. Anything malformed (a wrong count, a non-finite
 * number, a weight that is not positive) parses to `undefined`: the
 * half-edge then has no trim, and its face is placed by projection.
 * @internal
 */
export function paramTrimFromJSON(data: unknown): ParametricTrimCurve | undefined {
    const d = data as Partial<ParametricTrimJSON> | null;
    if (!d || d.type !== 'parametric-rational-bezier-cubic' || !Array.isArray(d.pieces) || d.pieces.length === 0) return undefined;
    if (!(typeof d.tolerance === 'number' && Number.isFinite(d.tolerance) && d.tolerance >= 0)) return undefined;
    const pieces: ParametricTrimPiece[] = [];
    for (const p of d.pieces) {
        if (!p || !Array.isArray(p.c) || p.c.length !== 8 || !Array.isArray(p.w) || p.w.length !== 4) return undefined;
        if (!p.c.every((x) => typeof x === 'number' && Number.isFinite(x))) return undefined;
        if (!p.w.every((x) => typeof x === 'number' && Number.isFinite(x) && x > 0)) return undefined;
        const c = p.c;
        pieces.push({
            controls: [[c[0], c[1]], [c[2], c[3]], [c[4], c[5]], [c[6], c[7]]],
            weights: [p.w[0], p.w[1], p.w[2], p.w[3]],
        });
    }
    return { type: 'parametric-rational-bezier-cubic', pieces, tolerance: d.tolerance };
}

/**
 * The same curve run the other way.
 * @internal
 */
export function reverseParamTrim(t: ParametricTrimCurve): ParametricTrimCurve {
    return {
        type: t.type,
        pieces: [...t.pieces].reverse().map((p) => ({
            controls: [p.controls[3], p.controls[2], p.controls[1], p.controls[0]],
            weights: [p.weights[3], p.weights[2], p.weights[1], p.weights[0]],
        })),
        tolerance: t.tolerance,
    };
}

/**
 * The same curve with `u` and `v` exchanged: its trim on the surface
 * transposed (a face turned over by exchanging its surface's directions).
 * @internal
 */
export function transposeParamTrim(t: ParametricTrimCurve): ParametricTrimCurve {
    return {
        type: t.type,
        pieces: t.pieces.map((p) => ({
            controls: p.controls.map((q) => [q[1], q[0]] as const) as unknown as ParametricTrimPiece['controls'],
            weights: p.weights,
        })),
        tolerance: t.tolerance,
    };
}

/**
 * Each vertex's tube (ADR-041(b), amended 2026-11-13): the widest trim
 * tolerance of the half-edges that start or end at it, whatever face they
 * border. A vertex holds no tolerance of its own: it lies on every edge it
 * ends, so it is as wide as the widest (vertex ≥ edge), and every face and
 * curve at it is judged within that band. `lent` adds tubes a vertex
 * borrows for one check: the exact imprint lends a seam vertex of one
 * solid the tube of its partner on the other, the vertex the two become
 * when the result is sewn. Vertices with no trim at them are absent.
 * @internal
 */
export function vertexTubes(mesh: HalfEdgeMesh, lent?: ReadonlyMap<Vertex, number>): Map<Vertex, number> {
    const out = new Map<Vertex, number>(lent);
    for (const h of mesh.halfEdges.values()) {
        const t = h.paramTrim?.tolerance;
        if (!(t !== undefined && t > 0)) continue;
        for (const v of [h.vertex, h.twin?.vertex]) {
            if (v && !((out.get(v) ?? 0) >= t)) out.set(v, t);
        }
    }
    return out;
}
