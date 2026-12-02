/**
 * ADR-108 K2.2 — a face pick lands on the face's true surface.
 *
 * `RuledSurface.raycastFace` used to intersect a curved face's TESSELLATED
 * strip (or grid), so the reported point sat on a chord, up to a sagitta off
 * the surface (measured against `intersectCurveFace`: 4.96e-3 on an R = 2
 * cylinder, 5.74e-2 on a twisted quad, 9.65e-3 on a bicubic patch), and a ray
 * through a hole in a grid-kind face (bicubic patch, NURBS,
 * tangent-developable) reported the face, since the grid never read
 * `face.innerLoops`. ADR-108 principle 1: a tessellated answer is not an
 * answer.
 *
 * {@link raycastFaceExact} asks the one curve × face function instead:
 * `intersectCurveFace` with a `ray`. Every pierce it returns is solved
 * against the surface's own evaluator (closed forms for planes, right
 * cylinders and cones; the ruling equation for any rail pair; subdivision
 * plus Newton for the grid kinds and lifted patches), and carries `inside`,
 * the trimmed-face test (outer loop minus holes, each loop read in its own
 * form — a decal by the analytic developed-disc test, a polygonal window
 * in `(u, v)`, the grid kinds' holes too). The pick is the nearest pierce
 * that is inside; a pierce in a hole is skipped, so a ray through a window
 * reaches whatever is behind it — the same face's far side included.
 *
 * Contract, kept from `raycastFace`:
 *
 *  - Two-sided: a ray from behind the surface hits it.
 *  - Tangential contacts are hits (the point is on the surface).
 *  - A ray lying IN the surface for a stretch (along a cylinder's ruling, a
 *    bump wall's normal ruling, in a curved-boundary face's plane) meets the
 *    face where the stretch enters the trimmed face: the stretch's `t0`,
 *    when the ray reaches it (`t0 > 0`). A ray that STARTS in the stretch
 *    (cast from a point of the face, along it) does not meet the face. The
 *    tessellated pick answered such rays by whichever triangle they
 *    happened to graze; the straight-edged planar path (not this module)
 *    keeps `Ray.intersectTriangle`'s parity, a ray in the plane misses.
 *  - Never throws. `null` means "cannot answer" — a refused intersection
 *    (a `host-patch` whose host cannot be resolved without a mesh, a
 *    degenerate ray) or a solver exception — and the caller falls back to
 *    the tessellated pick, as before this slice.
 *
 * **Off the first-paint path.** This module imports the solver
 * (`CurveSurfaceIntersection.ts`, `CurveSurfaceSolve.ts`,
 * `FaceTrimRegion.ts`), and rides in the developed-arc evaluator's lazy chunk
 * as `DEVELOPED_ARC_IMPL.pick.raycastExact`. Until that chunk is loaded,
 * `raycastFace` takes the tessellated path and starts the load.
 *
 * @see ADR-108
 * @internal
 */
import type { Ray, Vector3 } from 'three';
import type { Face } from './HalfEdgeMesh';
import { intersectCurveFace } from '../math/CurveSurfaceIntersection';

/**
 * Work counters for the pick cost tests (count-based, never wall-clock).
 * `calls` is the number of exact solves this module ran.
 * @internal
 */
export const EXACT_PICK_STATS = { calls: 0 };

/**
 * The nearest point where `ray` meets the TRIMMED `face`, on the face's true
 * surface. Writes it into `out` and returns `true`; `false` when the ray
 * misses the trimmed face; `null` when the face cannot be answered here
 * (the caller falls back). `out` is untouched unless the result is `true`.
 * @internal
 */
export function raycastFaceExact(face: Face, ray: Ray, out: Vector3): boolean | null {
    EXACT_PICK_STATS.calls++;
    let res: ReturnType<typeof intersectCurveFace>;
    try {
        res = intersectCurveFace({ type: 'ray', origin: ray.origin, direction: ray.direction }, face);
    } catch {
        // A pick never throws: an evaluator that cannot run here (an
        // unresolvable trim, a degenerate rail) falls back.
        return null;
    }
    if (res.kind === 'refused') return null;
    // Both lists come by increasing `t` (distance along the normalized ray).
    const pierce = res.points.find((p) => p.inside);
    // A stretch the ray STARTS in (`t0 = 0`: a probe cast from a point of
    // the face along it) is not a meeting — the ray never reaches the face,
    // it slides along it from its own origin. The wall-depth probes cast
    // from a cap's rim straight down its wall's rulings; they must see the
    // far cap, not the wall they start on.
    const overlap = res.overlaps.find((o) => o.inside && o.t0 > 0);
    if (!pierce && !overlap) return false;
    if (pierce && (!overlap || pierce.t <= overlap.t0)) {
        out.copy(pierce.point);
        return true;
    }
    const len = ray.direction.length();
    out.copy(ray.direction).multiplyScalar(Math.max(0, overlap!.t0) / len).add(ray.origin);
    return true;
}
