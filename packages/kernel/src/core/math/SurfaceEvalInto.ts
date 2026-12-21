/**
 * Reading a {@link SurfaceEval} into vectors the caller owns: its
 * `pointInto` / `partialsInto` where it has them (the patch evaluator,
 * the kernel's most called), else a copy of what `point` / `partials`
 * return. Either way the values are the ones `point` / `partials` give.
 * @internal
 */
import type { Vector3 } from './linear';
import type { SurfaceEval } from './CurveSurfaceSolve';

/**
 * `surf`'s point at `(u, v)` into `out`: the same value `surf.point`
 * returns, with no new vector where the surface has `pointInto`.
 * @internal
 */
export function surfacePointInto(surf: SurfaceEval, u: number, v: number, out: Vector3): Vector3 {
    return surf.pointInto ? surf.pointInto(u, v, out) : out.copy(surf.point(u, v));
}

/**
 * `surf`'s partials at `(u, v)` into `su` and `sv`: the same values
 * `surf.partials` returns, with no new vectors where the surface has
 * `partialsInto`.
 * @internal
 */
export function surfacePartialsInto(surf: SurfaceEval, u: number, v: number, su: Vector3, sv: Vector3): void {
    if (surf.partialsInto) { surf.partialsInto(u, v, su, sv); return; }
    const d = surf.partials(u, v);
    su.copy(d.su);
    sv.copy(d.sv);
}
