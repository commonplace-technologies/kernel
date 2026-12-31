/**
 * The kernel's points and vectors as its public signatures name them (plan
 * 132 W3). At run time every point the kernel holds or gives out is the
 * kernel's own `Vector3` (packages/kernel/src/core/math/linear, ADR-132 §4: three's math,
 * no `three`); the signatures name a structural type, so a consumer can
 * pass `{ x, y, z }`, or a three.js `Vector3`, and reads the results as
 * plain points.
 *
 * - An input is a {@link Vector3Like}: the method takes `toVector3(p)` of it,
 *   which is `p` itself when it already is the kernel's `Vector3` and a
 *   copy otherwise (a three.js `Vector3` included), so the kernel never
 *   holds a host's object.
 * - An output is a {@link Vec3Out}: a `Vector3` to the host, and a
 *   `Vector3Like` in the package's declarations (`build-kernel-package.mjs`
 *   rewrites the alias), which a `Vector3` is.
 */
import { Matrix4, Vector3 } from './linear';

import type { Matrix4Like, Vector3Like } from './linear/likeTypes';

export type { Matrix4Like, Vector3Like };

/**
 * The earlier name of {@link Vector3Like}, kept until 0.5.0.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type Vec3Like = Vector3Like;

/**
 * A point or vector the kernel gives out: a `Vector3`, which the package's
 * declarations call {@link Vector3Like} (plan 132 W3).
 * @internal
 */
export type Vec3Out = Vector3;

/**
 * The `Vector3` a {@link Vector3Like} input stands for: the input itself when it
 * is one (the host's calls, unchanged), otherwise a new `Vector3` with its
 * coordinates.
 * @internal
 */
export function toVector3(p: Vector3Like): Vector3 {
    return p instanceof Vector3 ? p : new Vector3(p.x, p.y, p.z);
}

/**
 * {@link toVector3} over a list: the list itself when every entry already is
 * a `Vector3` (so a caller that keeps the array sees the same one).
 * @internal
 */
export function toVector3s(ps: readonly Vector3Like[]): readonly Vector3[] {
    return ps.every((p) => p instanceof Vector3) ? ps as readonly Vector3[] : ps.map(toVector3);
}

/**
 * The earlier name of {@link Matrix4Like}, kept until 0.5.0.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type Mat4Like = Matrix4Like;

/**
 * The `Matrix4` a {@link Matrix4Like} input stands for: itself when it is one,
 * otherwise a new `Matrix4` from its entries.
 * @internal
 */
export function toMatrix4(m: Matrix4Like): Matrix4 {
    return m instanceof Matrix4 ? m : new Matrix4().fromArray(Array.from(m.elements));
}
