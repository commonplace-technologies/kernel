/**
 * ADR-041(b), amended 2026-11-13 — the deviation a grid-kind face's
 * boundary already has, recorded when the face becomes a `trimmed-patch`.
 *
 * A grid-kind face (`nurbs-surface-bicubic`, …) is bounded by its
 * surface's domain: its loop is the image of the domain's sides, and no
 * rule measures how far its vertices stand from the surface. An imported
 * one stands as far as the import welded it (NIST CTC 02 AP242-e2: 1.6e-8
 * off). When an edge of it is split, the face is kept as a `trimmed-patch`
 * on its surface by value (`Imprint.protectNeighbor`), and validator rule
 * 27(b) then holds its vertices to the patch band, 2e-10 there.
 *
 * Each half-edge of the loop that runs along a side of the domain is given
 * the trim of that side, `u` or `v` held at the side, with the tolerance
 * the half-edge's curve stands from its image: a tube the edge already
 * had, now written down. A half-edge that does not run along a side, or
 * that stands off it by more than rule 27(c) lets a boundary edge stand
 * off its surface (`TRIM_EDGE_SAG_REL` of its scale: CTC 02's edges stand
 * up to 2.5e-6 off, which the face accepted as it was), is left as it
 * was, and the check refuses as before; so is one whose ends lie on the surface within the
 * patch band (rule 27's `TRIMMED_PATCH_ON_SURFACE_REL`), which needs none. Lazy: reached through the `trimmed-patch` impl.
 * @internal
 */
import type { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import type { ParametricTrimCurve, TrimUV } from './ParametricTrim';
import { sampleHalfEdgeUniform } from './EdgeTessellation';
import { trimDeviation } from './ParametricTrimEval';
import { gridScale, gridSurfaceEval, projectToGrid, type GridSurfaceValue } from '../math/GridSurface';
import { TOLERANCES } from '../math/KernelTolerances';
import { TRIM_EDGE_SAG_REL } from '../math/tolerances/halfEdge';

/** Samples of a half-edge's curve the deviation is measured at. */
const SIDE_SAMPLES = 17;

/** The side of the domain both ends of a half-edge lie on, snapped onto it; `null` when none holds both. */
function sideRun(g: GridSurfaceValue, from: Vector3, to: Vector3): { run: [TrimUV, TrimUV]; off: number } | null {
    const s = gridSurfaceEval(g);
    const a = projectToGrid(g, from), b = projectToGrid(g, to);
    const du = s.u1 - s.u0, dv = s.v1 - s.v0;
    const near = (x: number, side: number, span: number) => Math.abs(x - side) <= TOLERANCES.paramTrimJoinRel * span;
    const snap = (u: number, v: number): [number, number] => [
        near(u, s.u0, du) ? s.u0 : near(u, s.u1, du) ? s.u1 : u,
        near(v, s.v0, dv) ? s.v0 : near(v, s.v1, dv) ? s.v1 : v,
    ];
    const p = snap(a.u, a.v), q = snap(b.u, b.v);
    const onSide = [s.u0, s.u1].some((side) => p[0] === side && q[0] === side)
        || [s.v0, s.v1].some((side) => p[1] === side && q[1] === side);
    return onSide && (p[0] !== q[0] || p[1] !== q[1]) ? { run: [p, q], off: Math.max(a.dist, b.dist) } : null;
}

/** The straight trim from `p` to `q`, a cubic with its controls at thirds. */
function straightTrim(p: TrimUV, q: TrimUV): ParametricTrimCurve {
    const at = (t: number): TrimUV => [p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1])];
    return {
        type: 'parametric-rational-bezier-cubic',
        pieces: [{ controls: [at(0), at(1 / 3), at(2 / 3), at(1)], weights: [1, 1, 1, 1] }],
        tolerance: 0,
    };
}

/**
 * Give each half-edge of `face`'s loops that has no trim and runs along a
 * side of `g`'s domain that side's trim, with its measured tolerance. `face` is about to be, or is, a `trimmed-patch` on `g`.
 * Returns how many half-edges were given one.
 * @internal
 */
export function recordBoundaryTrims(mesh: HalfEdgeMesh, face: Face, g: GridSurfaceValue): number {
    const loops: HalfEdge[][] = [mesh.getFaceHalfEdges(face, 'outer'), ...face.innerLoops.map((_, i) => mesh.getFaceHalfEdges(face, i))];
    const scale = gridScale(g);
    const onTol = TOLERANCES.railSurfaceIncidenceRel * scale;
    const maxTube = TRIM_EDGE_SAG_REL * scale;
    let given = 0;
    for (const loop of loops) {
        for (const he of loop) {
            if (he.paramTrim || !he.twin) continue;
            const side = sideRun(g, he.twin.vertex.position, he.vertex.position);
            // Only where an end stands off the surface past the patch band:
            // elsewhere the face validates as it is.
            if (!side || !(side.off > onTol)) continue;
            const trim = straightTrim(side.run[0], side.run[1]);
            const tolerance = trimDeviation(g, trim, sampleHalfEdgeUniform(he, SIDE_SAMPLES, mesh));
            if (!(tolerance <= maxTube)) continue;
            he.paramTrim = { ...trim, tolerance };
            given++;
        }
    }
    return given;
}
