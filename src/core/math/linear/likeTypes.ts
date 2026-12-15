/**
 * Structural stand-ins for the three.js scene types a few math methods read
 * (a camera's matrices, a buffer attribute's components, a color's
 * channels). The kernel has no scene; a three.js object of the named kind
 * satisfies each one.
 */
import type { Vector3 } from './Vector3';

/**
 * What `Vector3.project`/`unproject` read from a camera.
 * @internal
 */
export interface CameraLike {
    readonly matrixWorldInverse: Matrix4Elements;
    readonly projectionMatrix: Matrix4Elements;
    readonly projectionMatrixInverse: Matrix4Elements;
    readonly matrixWorld: Matrix4Elements;
}

/**
 * A 4 x 4 matrix by its entries alone, column-major.
 * @internal
 */
export interface Matrix4Elements {
    readonly elements: ArrayLike<number>;
}

/**
 * What `fromBufferAttribute` reads from a buffer attribute.
 * @internal
 */
export interface BufferAttributeLike {
    getX(index: number): number;
    getY(index: number): number;
    getZ(index: number): number;
    getW(index: number): number;
    readonly count: number;
}

/**
 * A color's linear channels.
 * @internal
 */
export interface ColorLike {
    readonly r: number;
    readonly g: number;
    readonly b: number;
}

/**
 * Spherical coordinates.
 * @internal
 */
export interface SphericalLike {
    readonly radius: number;
    readonly phi: number;
    readonly theta: number;
}

/**
 * Cylindrical coordinates.
 * @internal
 */
export interface CylindricalLike {
    readonly radius: number;
    readonly theta: number;
    readonly y: number;
}

/**
 * A triangle by its three corners.
 * @internal
 */
export interface TriangleLike {
    readonly a: Vector3;
    readonly b: Vector3;
    readonly c: Vector3;
}

/**
 * The orders in which `Euler` applies its rotations.
 * @internal
 */
export type EulerOrder = 'XYZ' | 'YXZ' | 'ZXY' | 'ZYX' | 'YZX' | 'XZY';

/**
 * The constructor of a value's own class, as `clone` calls it.
 * @internal
 */
export type SameKind<T> = new (...args: ReadonlyArray<number | string>) => T;

/**
 * Any value with `x`, `y` and `z`.
 * @internal
 */
export interface Vector3Like {
    readonly x: number;
    readonly y: number;
    readonly z: number;
}

/**
 * Any rotation quaternion: what the math classes read from one.
 * @internal
 */
export interface QuaternionLike {
    readonly x: number;
    readonly y: number;
    readonly z: number;
    readonly w: number;
}

/**
 * Any Euler rotation: what the math classes read from one.
 * @internal
 */
export interface EulerLike {
    readonly x: number;
    readonly y: number;
    readonly z: number;
    readonly order: EulerOrder;
}

/**
 * A 3 x 3 matrix's entries, column-major.
 * @internal
 */
export type Matrix3Tuple = [number, number, number, number, number, number, number, number, number];

/**
 * A 4 x 4 matrix's entries, column-major.
 * @internal
 */
export type Matrix4Tuple = [
    number, number, number, number, number, number, number, number,
    number, number, number, number, number, number, number, number,
];

/**
 * Any value with `x` and `y`.
 * @internal
 */
export interface Vector2Like {
    readonly x: number;
    readonly y: number;
}

/**
 * A quaternion `Matrix4.decompose` writes the rotation into.
 * @internal
 */
export interface QuaternionTarget {
    setFromRotationMatrix(m: Matrix4Elements): unknown;
}
