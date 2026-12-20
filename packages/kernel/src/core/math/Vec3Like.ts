/**
 * The kernel's points and vectors as its public signatures name them (plan
 * 132 W3). At run time every point the kernel holds or gives out is the
 * kernel's own `Vector3` (packages/kernel/src/core/math/linear, ADR-132 §4: three's math,
 * no `three`); the signatures name a structural type, so a consumer can
 * pass `{ x, y, z }`, or a three.js `Vector3`, and reads the results as
 * plain points.
 *
 * - An input is a {@link Vec3Like}: the method takes `toVector3(p)` of it,
 *   which is `p` itself when it already is the kernel's `Vector3` and a
 *   copy otherwise (a three.js `Vector3` included), so the kernel never
 *   holds a host's object.
 * - An output is a {@link Vec3Out}: a `Vector3` to the host, and a
 *   `Vec3Like` in the package's declarations (`build-kernel-package.mjs`
 *   rewrites the alias), which a `Vector3` is.
 */
import { Matrix4, Vector3 } from './linear';

/**
 * A point or vector: three finite coordinates. What the kernel's public
 * methods take, and how the package's declarations name the `Vector3`s
 * it gives out.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface Vec3Like {
    /** The x coordinate. */
    readonly x: number;
    /** The y coordinate. */
    readonly y: number;
    /** The z coordinate. */
    readonly z: number;
}

/**
 * A point or vector the kernel gives out: a `Vector3`, which the package's
 * declarations call {@link Vec3Like} (plan 132 W3).
 * @internal
 */
export type Vec3Out = Vector3;

/**
 * The `Vector3` a {@link Vec3Like} input stands for: the input itself when it
 * is one (the host's calls, unchanged), otherwise a new `Vector3` with its
 * coordinates.
 * @internal
 */
export function toVector3(p: Vec3Like): Vector3 {
    return p instanceof Vector3 ? p : new Vector3(p.x, p.y, p.z);
}

/**
 * {@link toVector3} over a list: the list itself when every entry already is
 * a `Vector3` (so a caller that keeps the array sees the same one).
 * @internal
 */
export function toVector3s(ps: readonly Vec3Like[]): readonly Vector3[] {
    return ps.every((p) => p instanceof Vector3) ? ps as readonly Vector3[] : ps.map(toVector3);
}

/**
 * A 4×4 transform as its sixteen entries in column-major order (three's
 * `Matrix4.elements` layout, which a `Matrix4` is).
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface Mat4Like {
    /** The sixteen entries, column-major. */
    readonly elements: ArrayLike<number>;
}

/**
 * The `Matrix4` a {@link Mat4Like} input stands for: itself when it is one,
 * otherwise a new `Matrix4` from its entries.
 * @internal
 */
export function toMatrix4(m: Mat4Like): Matrix4 {
    return m instanceof Matrix4 ? m : new Matrix4().fromArray(Array.from(m.elements));
}
