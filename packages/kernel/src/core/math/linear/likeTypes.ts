/**
 * Structural stand-ins for the three.js scene types a few math methods read
 * (a camera's matrices, a buffer attribute's components, a color's
 * channels). The kernel has no scene; a three.js object of the named kind
 * satisfies each one.
 */
import type { Vector3 } from './Vector3';

/**
 * What `Vector3.project`/`unproject` read from a camera.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface CameraLike {
    /** The view matrix: world to camera. */
    readonly matrixWorldInverse: Matrix4Like;
    /** The projection matrix: camera to clip space. */
    readonly projectionMatrix: Matrix4Like;
    /** The inverse of the projection matrix. */
    readonly projectionMatrixInverse: Matrix4Like;
    /** The camera's placement: camera to world. */
    readonly matrixWorld: Matrix4Like;
}

/**
 * A 4×4 transform as its sixteen entries in column-major order (three's
 * `Matrix4.elements` layout, which a `Matrix4` is).
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface Matrix4Like {
    /** The sixteen entries, column-major. */
    readonly elements: ArrayLike<number>;
}

/**
 * What `fromBufferAttribute` reads from a buffer attribute.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface BufferAttributeLike {
    /** The first component of item `index`. */
    getX(index: number): number;
    /** The second component of item `index`. */
    getY(index: number): number;
    /** The third component of item `index`. */
    getZ(index: number): number;
    /** The fourth component of item `index`. */
    getW(index: number): number;
    /** The number of items. */
    readonly count: number;
}

/**
 * A color's linear channels.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface ColorLike {
    /** Red, from 0 to 1. */
    readonly r: number;
    /** Green, from 0 to 1. */
    readonly g: number;
    /** Blue, from 0 to 1. */
    readonly b: number;
}

/**
 * Spherical coordinates.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface SphericalLike {
    /** The distance from the origin. */
    readonly radius: number;
    /** The polar angle from +y, in radians. */
    readonly phi: number;
    /** The angle around +y, from +z, in radians. */
    readonly theta: number;
}

/**
 * Cylindrical coordinates.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface CylindricalLike {
    /** The distance from the y axis. */
    readonly radius: number;
    /** The angle around +y, from +z, in radians. */
    readonly theta: number;
    /** The height along y. */
    readonly y: number;
}

/**
 * A triangle by its three corners.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface TriangleLike {
    /** The first corner. */
    readonly a: Vector3;
    /** The second corner. */
    readonly b: Vector3;
    /** The third corner. */
    readonly c: Vector3;
}

/**
 * The orders in which `Euler` applies its rotations.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type EulerOrder = 'XYZ' | 'YXZ' | 'ZXY' | 'ZYX' | 'YZX' | 'XZY';

/**
 * The constructor of a value's own class, as `clone` calls it.
 * @internal
 */
export type SameKind<T> = new (...args: ReadonlyArray<number | string>) => T;

/**
 * A point or vector: three finite coordinates. What the kernel's public
 * methods take, and how the package's declarations name the `Vector3`s
 * it gives out.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface Vector3Like {
    /** The x coordinate. */
    readonly x: number;
    /** The y coordinate. */
    readonly y: number;
    /** The z coordinate. */
    readonly z: number;
}

/**
 * Any rotation quaternion: what the math classes read from one.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface QuaternionLike {
    /** The x component of the vector part. */
    readonly x: number;
    /** The y component of the vector part. */
    readonly y: number;
    /** The z component of the vector part. */
    readonly z: number;
    /** The scalar part. */
    readonly w: number;
}

/**
 * Any Euler rotation: what the math classes read from one.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface EulerLike {
    /** The turn about x, in radians. */
    readonly x: number;
    /** The turn about y, in radians. */
    readonly y: number;
    /** The turn about z, in radians. */
    readonly z: number;
    /** The order the three turns are applied in. */
    readonly order: EulerOrder;
}

/**
 * A 3 x 3 matrix's entries, column-major.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type Matrix3Tuple = [number, number, number, number, number, number, number, number, number];

/**
 * A 4 x 4 matrix's entries, column-major.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type Matrix4Tuple = [
    number, number, number, number, number, number, number, number,
    number, number, number, number, number, number, number, number,
];

/**
 * Any value with `x` and `y`.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface Vector2Like {
    /** The x coordinate. */
    readonly x: number;
    /** The y coordinate. */
    readonly y: number;
}

/**
 * A quaternion `Matrix4.decompose` writes the rotation into.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface QuaternionTarget {
    /** Set the quaternion from the rotation part of a matrix. */
    setFromRotationMatrix(m: Matrix4Like): unknown;
}
