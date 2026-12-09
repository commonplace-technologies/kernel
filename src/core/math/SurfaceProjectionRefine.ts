/**
 * A point's foot on a surface by Gauss–Newton from a seed: the step
 * `projectToSurface` refines its seed and its coarse grid's best
 * nodes with, and {@link projectFromSeed} for a run of points along a curve.
 * @module
 */
import { Vector3 } from './linear';
import type { SurfaceEval } from './CurveSurfaceSolve';
import { surfacePartialsInto, surfacePointInto } from './SurfaceEvalInto';
import { FLOAT64_EPSILON } from './tolerances/basis';

/** A move of the surface point below this fraction of its coordinates is their rounding. */
const ROUNDING_MOVE = 8 * FLOAT64_EPSILON;

/**
 * `p`'s foot on `surf` by Gauss–Newton from `seed` alone, never the coarse
 * grid `projectToSurface` falls back to when the foot lies farther
 * than the surface's agreement tolerance: for a run of points along a curve,
 * each seeded by the last one's foot, that may lie off the surface by more
 * than that (an imported tolerant edge), where the fallback would search the
 * whole surface for every point.
 * @internal
 */
export function projectFromSeed(surf: SurfaceEval, p: Vector3, seed: { u: number; v: number }): { u: number; v: number; dist: number } {
    return refineProjection(surf, p, seed.u, seed.v);
}

/**
 * Gauss–Newton on `|S(u, v) − p|` from `(u, v)`, each step halved until it
 * comes nearer (or no longer moves `(u, v)`); stops when no step does.
 * @internal
 */
export function refineProjection(surf: SurfaceEval, p: Vector3, u: number, v: number): { u: number; v: number; dist: number } {
    const clampU = (x: number) => (surf.closedU ? x : Math.min(surf.u1, Math.max(surf.u0, x)));
    const clampV = (x: number) => Math.min(surf.v1, Math.max(surf.v0, x));
    // The surface point at `(u, v)`, kept from the step that reached it
    // (the evaluator is deterministic). Points and partials are read into
    // this call's own vectors: a projection takes up to hundreds of reads.
    let at = surfacePointInto(surf, u, v, new Vector3());
    let q = new Vector3();
    const su = new Vector3(), sv = new Vector3();
    let d = at.distanceTo(p);
    for (let it = 0; it < 60; it++) {
        surfacePartialsInto(surf, u, v, su, sv);
        const rx = at.x - p.x, ry = at.y - p.y, rz = at.z - p.z;
        const a11 = su.dot(su), a12 = su.dot(sv), a22 = sv.dot(sv);
        const b1 = -(su.x * rx + su.y * ry + su.z * rz), b2 = -(sv.x * rx + sv.y * ry + sv.z * rz);
        const det = a11 * a22 - a12 * a12;
        let du: number, dv: number;
        if (Math.abs(det) > 64 * FLOAT64_EPSILON * a11 * a22 && det !== 0) {
            du = (b1 * a22 - b2 * a12) / det;
            dv = (a11 * b2 - a12 * b1) / det;
        } else if (a22 > 0) { du = 0; dv = b2 / a22; } else if (a11 > 0) { du = b1 / a11; dv = 0; } else break;
        // The move the step predicts in space, and the rounding of the
        // point's coordinates: a step that moves the point by less than
        // that cannot come nearer except by rounding. Halving on until
        // `(u, v)` stopped changing in its last bit was half of the
        // projection's surface reads (NIST CTC 02).
        const reach = Math.abs(du) * Math.sqrt(a11) + Math.abs(dv) * Math.sqrt(a22);
        const rounding = ROUNDING_MOVE * Math.max(Math.abs(at.x), Math.abs(at.y), Math.abs(at.z), d);
        let step = 1, moved = false;
        for (let k = 0; k < 30; k++) {
            if (step * reach <= rounding) break;
            const nu = clampU(u + step * du), nv = clampV(v + step * dv);
            // Halved to nothing, the step reads the point it stands on, and
            // every shorter one does too: none comes nearer. (Halving on to 30
            // was ~60% of the surface reads, NIST CTC 02 / FTC 07 / CTC 04
            // import, 2026-11-17; the result is the same to the bit.)
            if (k > 0 && nu === u && nv === v) break;
            surfacePointInto(surf, nu, nv, q);
            const nd = q.distanceTo(p);
            if (nd < d || (nd === d && (nu !== u || nv !== v) && k === 0)) {
                moved = nd < d;
                u = nu; v = nv; d = nd;
                const t = at; at = q; q = t;
                break;
            }
            step *= 0.5;
        }
        if (!moved) break;
    }
    return { u, v, dist: d };
}
