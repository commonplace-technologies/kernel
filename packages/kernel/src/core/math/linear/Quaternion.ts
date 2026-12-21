// Ported from three.js r181 `Quaternion` (MIT License, Copyright © 2010-2025
// three.js authors; see THIRD_PARTY_NOTICES.md) to TypeScript for the kernel, so
// the kernel needs no `three` at run time. The arithmetic is three's, line for
// line: results match three's bit for bit. Typed from three's JSDoc; inputs it
// only reads take the structural `*Like` types of ./likeTypes.
import type { BufferAttributeLike, EulerLike, QuaternionLike, SameKind } from './likeTypes';
import type { Matrix4 } from './Matrix4';
import type { Vector3 } from './Vector3';
import { clamp } from './scalar';
import { warn } from './scalar';
import * as libm from '../fdlibm';
/**
 * Class for representing a Quaternion. Quaternions are used in three.js to represent rotations.
 *
 * Iterating through a vector instance will yield its components `(x, y, z, w)` in
 * the corresponding order.
 *
 * Note that three.js expects Quaternions to be normalized.
 * ```js
 * const quaternion = new Quaternion();
 * quaternion.setFromAxisAngle( new Vector3( 0, 1, 0 ), Math.PI / 2 );
 *
 * const vector = new Vector3( 1, 0, 0 );
 * vector.applyQuaternion( quaternion );
 * ```
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export class Quaternion {
    /** Always `true`: marks the value as a `Quaternion`. */
    declare readonly isQuaternion: true;

    declare _x: number;

    declare _y: number;

    declare _z: number;

    declare _w: number;

    /**
     * Constructs a new quaternion.
     *
     * @param [x=0] - The x value of this quaternion.
     * @param [y=0] - The y value of this quaternion.
     * @param [z=0] - The z value of this quaternion.
     * @param [w=1] - The w value of this quaternion.
     */

    constructor(x: number = 0, y: number = 0, z: number = 0, w: number = 1) {
        /**
         * This flag can be used for type testing.
         *
         * @readonly
         * @default true
         */
        this.isQuaternion = true;
        this._x = x;
        this._y = y;
        this._z = z;
        this._w = w;
    }

    /**
     * Interpolates between two quaternions via SLERP. This implementation assumes the
     * quaternion data are managed in flat arrays.
     *
     * @param dst - The destination array.
     * @param dstOffset - An offset into the destination array.
     * @param src0 - The source array of the first quaternion.
     * @param srcOffset0 - An offset into the first source array.
     * @param src1 -  The source array of the second quaternion.
     * @param srcOffset1 - An offset into the second source array.
     * @param t - The interpolation factor in the range `[0,1]`.
     * @see `Quaternion.slerp`
     */

    static slerpFlat(dst: Array<number>, dstOffset: number, src0: Array<number>, srcOffset0: number, src1: Array<number>, srcOffset1: number, t: number) {
        let x0 = src0[srcOffset0 + 0], y0 = src0[srcOffset0 + 1], z0 = src0[srcOffset0 + 2], w0 = src0[srcOffset0 + 3];
        let x1 = src1[srcOffset1 + 0], y1 = src1[srcOffset1 + 1], z1 = src1[srcOffset1 + 2], w1 = src1[srcOffset1 + 3];
        if (t <= 0) {
            dst[dstOffset + 0] = x0;
            dst[dstOffset + 1] = y0;
            dst[dstOffset + 2] = z0;
            dst[dstOffset + 3] = w0;
            return;
        }
        if (t >= 1) {
            dst[dstOffset + 0] = x1;
            dst[dstOffset + 1] = y1;
            dst[dstOffset + 2] = z1;
            dst[dstOffset + 3] = w1;
            return;
        }
        if (w0 !== w1 || x0 !== x1 || y0 !== y1 || z0 !== z1) {
            let dot = x0 * x1 + y0 * y1 + z0 * z1 + w0 * w1;
            if (dot < 0) {
                x1 = -x1;
                y1 = -y1;
                z1 = -z1;
                w1 = -w1;
                dot = -dot;
            }
            let s = 1 - t;
            if (dot < 0.9995) {
                // slerp
                const theta = libm.acos(dot);
                const sin = libm.sin(theta);
                s = libm.sin(s * theta) / sin;
                t = libm.sin(t * theta) / sin;
                x0 = x0 * s + x1 * t;
                y0 = y0 * s + y1 * t;
                z0 = z0 * s + z1 * t;
                w0 = w0 * s + w1 * t;
            }
            else {
                // for small angles, lerp then normalize
                x0 = x0 * s + x1 * t;
                y0 = y0 * s + y1 * t;
                z0 = z0 * s + z1 * t;
                w0 = w0 * s + w1 * t;
                const f = 1 / Math.sqrt(x0 * x0 + y0 * y0 + z0 * z0 + w0 * w0);
                x0 *= f;
                y0 *= f;
                z0 *= f;
                w0 *= f;
            }
        }
        dst[dstOffset] = x0;
        dst[dstOffset + 1] = y0;
        dst[dstOffset + 2] = z0;
        dst[dstOffset + 3] = w0;
    }

    /**
     * Multiplies two quaternions. This implementation assumes the quaternion data are managed
     * in flat arrays.
     *
     * @param dst - The destination array.
     * @param dstOffset - An offset into the destination array.
     * @param src0 - The source array of the first quaternion.
     * @param srcOffset0 - An offset into the first source array.
     * @param src1 -  The source array of the second quaternion.
     * @param srcOffset1 - An offset into the second source array.
     * @return The destination array.
     * @see `Quaternion.multiplyQuaternions`.
     */

    static multiplyQuaternionsFlat(dst: Array<number>, dstOffset: number, src0: Array<number>, srcOffset0: number, src1: Array<number>, srcOffset1: number): Array<number> {
        const x0 = src0[srcOffset0];
        const y0 = src0[srcOffset0 + 1];
        const z0 = src0[srcOffset0 + 2];
        const w0 = src0[srcOffset0 + 3];
        const x1 = src1[srcOffset1];
        const y1 = src1[srcOffset1 + 1];
        const z1 = src1[srcOffset1 + 2];
        const w1 = src1[srcOffset1 + 3];
        dst[dstOffset] = x0 * w1 + w0 * x1 + y0 * z1 - z0 * y1;
        dst[dstOffset + 1] = y0 * w1 + w0 * y1 + z0 * x1 - x0 * z1;
        dst[dstOffset + 2] = z0 * w1 + w0 * z1 + x0 * y1 - y0 * x1;
        dst[dstOffset + 3] = w0 * w1 - x0 * x1 - y0 * y1 - z0 * z1;
        return dst;
    }

    /**
     * The x value of this quaternion.
     *
     * @default 0
     */

    get x() {
        return this._x;
    }

    set x(value) {
        this._x = value;
        this._onChangeCallback();
    }

    /**
     * The y value of this quaternion.
     *
     * @default 0
     */

    get y() {
        return this._y;
    }

    set y(value) {
        this._y = value;
        this._onChangeCallback();
    }

    /**
     * The z value of this quaternion.
     *
     * @default 0
     */

    get z() {
        return this._z;
    }

    set z(value) {
        this._z = value;
        this._onChangeCallback();
    }

    /**
     * The w value of this quaternion.
     *
     * @default 1
     */

    get w() {
        return this._w;
    }

    set w(value) {
        this._w = value;
        this._onChangeCallback();
    }

    /**
     * Sets the quaternion components.
     *
     * @param x - The x value of this quaternion.
     * @param y - The y value of this quaternion.
     * @param z - The z value of this quaternion.
     * @param w - The w value of this quaternion.
     * @return A reference to this quaternion.
     */

    set(x: number, y: number, z: number, w: number): this {
        this._x = x;
        this._y = y;
        this._z = z;
        this._w = w;
        this._onChangeCallback();
        return this;
    }

    /**
     * Returns a new quaternion with copied values from this instance.
     *
     * @return A clone of this instance.
     */

    clone(): Quaternion {
        return new (this.constructor as SameKind<this>)(this._x, this._y, this._z, this._w);
    }

    /**
     * Copies the values of the given quaternion to this instance.
     *
     * @param quaternion - The quaternion to copy.
     * @return A reference to this quaternion.
     */

    copy(quaternion: QuaternionLike): this {
        this._x = quaternion.x;
        this._y = quaternion.y;
        this._z = quaternion.z;
        this._w = quaternion.w;
        this._onChangeCallback();
        return this;
    }

    /**
     * Sets this quaternion from the rotation specified by the given
     * Euler angles.
     *
     * @param euler - The Euler angles.
     * @param [update=true] - Whether the internal `onChange` callback should be executed or not.
     * @return A reference to this quaternion.
     */

    setFromEuler(euler: EulerLike, update: boolean = true): this {
        const x = euler.x, y = euler.y, z = euler.z, order = euler.order;
        // http://www.mathworks.com/matlabcentral/fileexchange/
        // 	20696-function-to-convert-between-dcm-euler-angles-quaternions-and-euler-vectors/
        //	content/SpinCalc.m
        const cos = libm.cos;
        const sin = libm.sin;
        const c1 = cos(x / 2);
        const c2 = cos(y / 2);
        const c3 = cos(z / 2);
        const s1 = sin(x / 2);
        const s2 = sin(y / 2);
        const s3 = sin(z / 2);
        switch (order) {
            case 'XYZ':
                this._x = s1 * c2 * c3 + c1 * s2 * s3;
                this._y = c1 * s2 * c3 - s1 * c2 * s3;
                this._z = c1 * c2 * s3 + s1 * s2 * c3;
                this._w = c1 * c2 * c3 - s1 * s2 * s3;
                break;
            case 'YXZ':
                this._x = s1 * c2 * c3 + c1 * s2 * s3;
                this._y = c1 * s2 * c3 - s1 * c2 * s3;
                this._z = c1 * c2 * s3 - s1 * s2 * c3;
                this._w = c1 * c2 * c3 + s1 * s2 * s3;
                break;
            case 'ZXY':
                this._x = s1 * c2 * c3 - c1 * s2 * s3;
                this._y = c1 * s2 * c3 + s1 * c2 * s3;
                this._z = c1 * c2 * s3 + s1 * s2 * c3;
                this._w = c1 * c2 * c3 - s1 * s2 * s3;
                break;
            case 'ZYX':
                this._x = s1 * c2 * c3 - c1 * s2 * s3;
                this._y = c1 * s2 * c3 + s1 * c2 * s3;
                this._z = c1 * c2 * s3 - s1 * s2 * c3;
                this._w = c1 * c2 * c3 + s1 * s2 * s3;
                break;
            case 'YZX':
                this._x = s1 * c2 * c3 + c1 * s2 * s3;
                this._y = c1 * s2 * c3 + s1 * c2 * s3;
                this._z = c1 * c2 * s3 - s1 * s2 * c3;
                this._w = c1 * c2 * c3 - s1 * s2 * s3;
                break;
            case 'XZY':
                this._x = s1 * c2 * c3 - c1 * s2 * s3;
                this._y = c1 * s2 * c3 - s1 * c2 * s3;
                this._z = c1 * c2 * s3 + s1 * s2 * c3;
                this._w = c1 * c2 * c3 + s1 * s2 * s3;
                break;
            default:
                warn('Quaternion: .setFromEuler() encountered an unknown order: ' + order);
        }
        if (update === true)
            this._onChangeCallback();
        return this;
    }

    /**
     * Sets this quaternion from the given axis and angle.
     *
     * @param axis - The normalized axis.
     * @param angle - The angle in radians.
     * @return A reference to this quaternion.
     */

    setFromAxisAngle(axis: Vector3, angle: number): this {
        // http://www.euclideanspace.com/maths/geometry/rotations/conversions/angleToQuaternion/index.htm
        const halfAngle = angle / 2, s = libm.sin(halfAngle);
        this._x = axis.x * s;
        this._y = axis.y * s;
        this._z = axis.z * s;
        this._w = libm.cos(halfAngle);
        this._onChangeCallback();
        return this;
    }

    /**
     * Sets this quaternion from the given rotation matrix.
     *
     * @param m - A 4x4 matrix of which the upper 3x3 of matrix is a pure rotation matrix (i.e. unscaled).
     * @return A reference to this quaternion.
     */

    setFromRotationMatrix(m: Matrix4): this {
        // http://www.euclideanspace.com/maths/geometry/rotations/conversions/matrixToQuaternion/index.htm
        // assumes the upper 3x3 of m is a pure rotation matrix (i.e, unscaled)
        const te = m.elements, m11 = te[0], m12 = te[4], m13 = te[8], m21 = te[1], m22 = te[5], m23 = te[9], m31 = te[2], m32 = te[6], m33 = te[10], trace = m11 + m22 + m33;
        if (trace > 0) {
            const s = 0.5 / Math.sqrt(trace + 1.0);
            this._w = 0.25 / s;
            this._x = (m32 - m23) * s;
            this._y = (m13 - m31) * s;
            this._z = (m21 - m12) * s;
        }
        else if (m11 > m22 && m11 > m33) {
            const s = 2.0 * Math.sqrt(1.0 + m11 - m22 - m33);
            this._w = (m32 - m23) / s;
            this._x = 0.25 * s;
            this._y = (m12 + m21) / s;
            this._z = (m13 + m31) / s;
        }
        else if (m22 > m33) {
            const s = 2.0 * Math.sqrt(1.0 + m22 - m11 - m33);
            this._w = (m13 - m31) / s;
            this._x = (m12 + m21) / s;
            this._y = 0.25 * s;
            this._z = (m23 + m32) / s;
        }
        else {
            const s = 2.0 * Math.sqrt(1.0 + m33 - m11 - m22);
            this._w = (m21 - m12) / s;
            this._x = (m13 + m31) / s;
            this._y = (m23 + m32) / s;
            this._z = 0.25 * s;
        }
        this._onChangeCallback();
        return this;
    }

    /**
     * Sets this quaternion to the rotation required to rotate the direction vector
     * `vFrom` to the direction vector `vTo`.
     *
     * @param vFrom - The first (normalized) direction vector.
     * @param vTo - The second (normalized) direction vector.
     * @return A reference to this quaternion.
     */

    setFromUnitVectors(vFrom: Vector3, vTo: Vector3): Quaternion {
        // assumes direction vectors vFrom and vTo are normalized
        let r = vFrom.dot(vTo) + 1;
        if (r < 1e-8) {
            // vFrom and vTo point in opposite directions
            r = 0;
            if (Math.abs(vFrom.x) > Math.abs(vFrom.z)) {
                this._x = -vFrom.y;
                this._y = vFrom.x;
                this._z = 0;
                this._w = r;
            }
            else {
                this._x = 0;
                this._y = -vFrom.z;
                this._z = vFrom.y;
                this._w = r;
            }
        }
        else {
            // crossVectors( vFrom, vTo ); // inlined to avoid cyclic dependency on Vector3
            this._x = vFrom.y * vTo.z - vFrom.z * vTo.y;
            this._y = vFrom.z * vTo.x - vFrom.x * vTo.z;
            this._z = vFrom.x * vTo.y - vFrom.y * vTo.x;
            this._w = r;
        }
        return this.normalize();
    }

    /**
     * Returns the angle between this quaternion and the given one in radians.
     *
     * @param q - The quaternion to compute the angle with.
     * @return The angle in radians.
     */

    angleTo(q: QuaternionLike): number {
        return 2 * libm.acos(Math.abs(clamp(this.dot(q), -1, 1)));
    }

    /**
     * Rotates this quaternion by a given angular step to the given quaternion.
     * The method ensures that the final quaternion will not overshoot `q`.
     *
     * @param q - The target quaternion.
     * @param step - The angular step in radians.
     * @return A reference to this quaternion.
     */

    rotateTowards(q: QuaternionLike, step: number): this {
        const angle = this.angleTo(q);
        if (angle === 0)
            return this;
        const t = Math.min(1, step / angle);
        this.slerp(q, t);
        return this;
    }

    /**
     * Sets this quaternion to the identity quaternion; that is, to the
     * quaternion that represents "no rotation".
     *
     * @return A reference to this quaternion.
     */

    identity(): Quaternion {
        return this.set(0, 0, 0, 1);
    }

    /**
     * Inverts this quaternion via `Quaternion.conjugate`. The
     * quaternion is assumed to have unit length.
     *
     * @return A reference to this quaternion.
     */

    invert(): Quaternion {
        return this.conjugate();
    }

    /**
     * Returns the rotational conjugate of this quaternion. The conjugate of a
     * quaternion represents the same rotation in the opposite direction about
     * the rotational axis.
     *
     * @return A reference to this quaternion.
     */

    conjugate(): this {
        this._x *= -1;
        this._y *= -1;
        this._z *= -1;
        this._onChangeCallback();
        return this;
    }

    /**
     * Calculates the dot product of this quaternion and the given one.
     *
     * @param v - The quaternion to compute the dot product with.
     * @return The result of the dot product.
     */

    dot(v: QuaternionLike): number {
        return this._x * v.x + this._y * v.y + this._z * v.z + this._w * v.w;
    }

    /**
     * Computes the squared Euclidean length (straight-line length) of this quaternion,
     * considered as a 4 dimensional vector. This can be useful if you are comparing the
     * lengths of two quaternions, as this is a slightly more efficient calculation than
     * `Quaternion.length`.
     *
     * @return The squared Euclidean length.
     */

    lengthSq(): number {
        return this._x * this._x + this._y * this._y + this._z * this._z + this._w * this._w;
    }

    /**
     * Computes the Euclidean length (straight-line length) of this quaternion,
     * considered as a 4 dimensional vector.
     *
     * @return The Euclidean length.
     */

    length(): number {
        return Math.sqrt(this._x * this._x + this._y * this._y + this._z * this._z + this._w * this._w);
    }

    /**
     * Normalizes this quaternion - that is, calculated the quaternion that performs
     * the same rotation as this one, but has a length equal to `1`.
     *
     * @return A reference to this quaternion.
     */

    normalize(): this {
        let l = this.length();
        if (l === 0) {
            this._x = 0;
            this._y = 0;
            this._z = 0;
            this._w = 1;
        }
        else {
            l = 1 / l;
            this._x = this._x * l;
            this._y = this._y * l;
            this._z = this._z * l;
            this._w = this._w * l;
        }
        this._onChangeCallback();
        return this;
    }

    /**
     * Multiplies this quaternion by the given one.
     *
     * @param q - The quaternion.
     * @return A reference to this quaternion.
     */

    multiply(q: QuaternionLike): Quaternion {
        return this.multiplyQuaternions(this, q);
    }

    /**
     * Pre-multiplies this quaternion by the given one.
     *
     * @param q - The quaternion.
     * @return A reference to this quaternion.
     */

    premultiply(q: QuaternionLike): Quaternion {
        return this.multiplyQuaternions(q, this);
    }

    /**
     * Multiplies the given quaternions and stores the result in this instance.
     *
     * @param a - The first quaternion.
     * @param b - The second quaternion.
     * @return A reference to this quaternion.
     */

    multiplyQuaternions(a: QuaternionLike, b: QuaternionLike): this {
        // from http://www.euclideanspace.com/maths/algebra/realNormedAlgebra/quaternions/code/index.htm
        const qax = a.x, qay = a.y, qaz = a.z, qaw = a.w;
        const qbx = b.x, qby = b.y, qbz = b.z, qbw = b.w;
        this._x = qax * qbw + qaw * qbx + qay * qbz - qaz * qby;
        this._y = qay * qbw + qaw * qby + qaz * qbx - qax * qbz;
        this._z = qaz * qbw + qaw * qbz + qax * qby - qay * qbx;
        this._w = qaw * qbw - qax * qbx - qay * qby - qaz * qbz;
        this._onChangeCallback();
        return this;
    }

    /**
     * Performs a spherical linear interpolation between quaternions.
     *
     * @param qb - The target quaternion.
     * @param t - The interpolation factor in the closed interval `[0, 1]`.
     * @return A reference to this quaternion.
     */

    slerp(qb: QuaternionLike, t: number): Quaternion {
        if (t <= 0)
            return this;
        if (t >= 1)
            return this.copy(qb); // copy calls _onChangeCallback()
        let x = qb.x, y = qb.y, z = qb.z, w = qb.w;
        let dot = this.dot(qb);
        if (dot < 0) {
            x = -x;
            y = -y;
            z = -z;
            w = -w;
            dot = -dot;
        }
        let s = 1 - t;
        if (dot < 0.9995) {
            // slerp
            const theta = libm.acos(dot);
            const sin = libm.sin(theta);
            s = libm.sin(s * theta) / sin;
            t = libm.sin(t * theta) / sin;
            this._x = this._x * s + x * t;
            this._y = this._y * s + y * t;
            this._z = this._z * s + z * t;
            this._w = this._w * s + w * t;
            this._onChangeCallback();
        }
        else {
            // for small angles, lerp then normalize
            this._x = this._x * s + x * t;
            this._y = this._y * s + y * t;
            this._z = this._z * s + z * t;
            this._w = this._w * s + w * t;
            this.normalize(); // normalize calls _onChangeCallback()
        }
        return this;
    }

    /**
     * Performs a spherical linear interpolation between the given quaternions
     * and stores the result in this quaternion.
     *
     * @param qa - The source quaternion.
     * @param qb - The target quaternion.
     * @param t - The interpolation factor in the closed interval `[0, 1]`.
     * @return A reference to this quaternion.
     */

    slerpQuaternions(qa: QuaternionLike, qb: QuaternionLike, t: number): Quaternion {
        return this.copy(qa).slerp(qb, t);
    }

    /**
     * Sets this quaternion to a uniformly random, normalized quaternion.
     *
     * @return A reference to this quaternion.
     */

    random(): Quaternion {
        // Ken Shoemake
        // Uniform random rotations
        // D. Kirk, editor, Graphics Gems III, pages 124-132. Academic Press, New York, 1992.
        const theta1 = 2 * Math.PI * Math.random();
        const theta2 = 2 * Math.PI * Math.random();
        const x0 = Math.random();
        const r1 = Math.sqrt(1 - x0);
        const r2 = Math.sqrt(x0);
        return this.set(r1 * libm.sin(theta1), r1 * libm.cos(theta1), r2 * libm.sin(theta2), r2 * libm.cos(theta2));
    }

    /**
     * Returns `true` if this quaternion is equal with the given one.
     *
     * @param quaternion - The quaternion to test for equality.
     * @return Whether this quaternion is equal with the given one.
     */

    equals(quaternion: QuaternionLike): boolean {
        return (quaternion.x === this._x) && (quaternion.y === this._y) && (quaternion.z === this._z) && (quaternion.w === this._w);
    }

    /**
     * Sets this quaternion's components from the given array.
     *
     * @param array - An array holding the quaternion component values.
     * @param [offset=0] - The offset into the array.
     * @return A reference to this quaternion.
     */

    fromArray(array: ArrayLike<number>, offset: number = 0): this {
        this._x = array[offset];
        this._y = array[offset + 1];
        this._z = array[offset + 2];
        this._w = array[offset + 3];
        this._onChangeCallback();
        return this;
    }

    /**
     * Writes the components of this quaternion to the given array. If no array is provided,
     * the method returns a new instance.
     *
     * @param [array=[]] - The target array holding the quaternion components.
     * @param [offset=0] - Index of the first element in the array.
     * @return The quaternion components.
     */
    toArray(array?: number[], offset?: number): number[];
    toArray(array?: [
        number,
        number,
        number,
        number
    ], offset?: 0): [
        number,
        number,
        number,
        number
    ];
    toArray(array: ArrayLike<number>, offset?: number): ArrayLike<number>;
    toArray(array: {
        [index: number]: number;
        readonly length: number;
    } = [], offset: number = 0): ArrayLike<number> {
        array[offset] = this._x;
        array[offset + 1] = this._y;
        array[offset + 2] = this._z;
        array[offset + 3] = this._w;
        return array;
    }

    /**
     * Sets the components of this quaternion from the given buffer attribute.
     *
     * @param attribute - The buffer attribute holding quaternion data.
     * @param index - The index into the attribute.
     * @return A reference to this quaternion.
     */

    fromBufferAttribute(attribute: BufferAttributeLike, index: number): this {
        this._x = attribute.getX(index);
        this._y = attribute.getY(index);
        this._z = attribute.getZ(index);
        this._w = attribute.getW(index);
        this._onChangeCallback();
        return this;
    }

    /**
     * This methods defines the serialization result of this class. Returns the
     * numerical elements of this quaternion in an array of format `[x, y, z, w]`.
     *
     * @return The serialized quaternion.
     */

    toJSON(): Array<number> {
        return this.toArray();
    }

    _onChange(callback: () => void): this {
        this._onChangeCallback = callback;
        return this;
    }

    _onChangeCallback(): void { }

    *[Symbol.iterator](): Iterator<number> {
        yield this._x;
        yield this._y;
        yield this._z;
        yield this._w;
    }
}
