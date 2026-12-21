// Ported from three.js r181 `Matrix3` (MIT License, Copyright © 2010-2025
// three.js authors; see THIRD_PARTY_NOTICES.md) to TypeScript for the kernel, so
// the kernel needs no `three` at run time. The arithmetic is three's, line for
// line: results match three's bit for bit. Typed from three's JSDoc; inputs it
// only reads take the structural `*Like` types of ./likeTypes.
import type { Matrix3Tuple, SameKind, Vector2Like } from './likeTypes';
import type { Matrix4 } from './Matrix4';
import type { Vector3 } from './Vector3';
import * as libm from '../fdlibm';
/**
 * Represents a 3x3 matrix.
 *
 * A Note on Row-Major and Column-Major Ordering:
 *
 * The constructor and `Matrix3.set` method take arguments in
 * [row-major](https://en.wikipedia.org/wiki/Row-_and_column-major_order#Column-major_order)
 * order, while internally they are stored in the `Matrix3.elements` array in column-major order.
 * This means that calling:
 * ```js
 * const m = new Matrix();
 * m.set( 11, 12, 13,
 *        21, 22, 23,
 *        31, 32, 33 );
 * ```
 * will result in the elements array containing:
 * ```js
 * m.elements = [ 11, 21, 31,
 *                12, 22, 32,
 *                13, 23, 33 ];
 * ```
 * and internally all calculations are performed using column-major ordering.
 * However, as the actual ordering makes no difference mathematically and
 * most people are used to thinking about matrices in row-major order, the
 * three.js documentation shows matrices in row-major order. Just bear in
 * mind that if you are reading the source code, you'll have to take the
 * transpose of any matrices outlined here to make sense of the calculations.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export class Matrix3 {
    /** Always `true`: marks the value as a `Matrix3`. */
    declare readonly isMatrix3: true;

    /** The nine entries, column-major. */
    declare elements: Matrix3Tuple;

    /**
     * Constructs a new 3x3 matrix. The arguments are supposed to be
     * in row-major order. If no arguments are provided, the constructor
     * initializes the matrix as an identity matrix.
     *
     * The nine arguments, `n11` to `n33`, are the matrix elements in
     * row-major order.
     */

    constructor(n11?: number, n12?: number, n13?: number, n21?: number, n22?: number, n23?: number, n31?: number, n32?: number, n33?: number) {
        /**
         * This flag can be used for type testing.
         *
         * @readonly
         * @default true
         */
        (Matrix3.prototype as {
            isMatrix3: boolean;
        }).isMatrix3 = true;
        /**
         * A column-major list of matrix values.
         *
         */
        this.elements = [
            1, 0, 0,
            0, 1, 0,
            0, 0, 1
        ];
        if (n11 !== undefined) {
            this.set(n11, n12 as number, n13 as number, n21 as number, n22 as number, n23 as number, n31 as number, n32 as number, n33 as number);
        }
    }

    /**
     * Sets the elements of the matrix.The arguments are supposed to be
     * in row-major order.
     *
     * The nine arguments, `n11` to `n33`, are the matrix elements in
     * row-major order.
     *
     * @return A reference to this matrix.
     */

    set(n11: number, n12: number, n13: number, n21: number, n22: number, n23: number, n31: number, n32: number, n33: number): this {
        const te = this.elements;
        te[0] = n11;
        te[1] = n21;
        te[2] = n31;
        te[3] = n12;
        te[4] = n22;
        te[5] = n32;
        te[6] = n13;
        te[7] = n23;
        te[8] = n33;
        return this;
    }

    /**
     * Sets this matrix to the 3x3 identity matrix.
     *
     * @return A reference to this matrix.
     */

    identity(): this {
        this.set(1, 0, 0, 0, 1, 0, 0, 0, 1);
        return this;
    }

    /**
     * Copies the values of the given matrix to this instance.
     *
     * @param m - The matrix to copy.
     * @return A reference to this matrix.
     */

    copy(m: Matrix3): this {
        const te = this.elements;
        const me = m.elements;
        te[0] = me[0];
        te[1] = me[1];
        te[2] = me[2];
        te[3] = me[3];
        te[4] = me[4];
        te[5] = me[5];
        te[6] = me[6];
        te[7] = me[7];
        te[8] = me[8];
        return this;
    }

    /**
     * Extracts the basis of this matrix into the three axis vectors provided.
     *
     * @param xAxis - The basis's x axis.
     * @param yAxis - The basis's y axis.
     * @param zAxis - The basis's z axis.
     * @return A reference to this matrix.
     */

    extractBasis(xAxis: Vector3, yAxis: Vector3, zAxis: Vector3): this {
        xAxis.setFromMatrix3Column(this, 0);
        yAxis.setFromMatrix3Column(this, 1);
        zAxis.setFromMatrix3Column(this, 2);
        return this;
    }

    /**
     * Set this matrix to the upper 3x3 matrix of the given 4x4 matrix.
     *
     * @param m - The 4x4 matrix.
     * @return A reference to this matrix.
     */

    setFromMatrix4(m: Matrix4): this {
        const me = m.elements;
        this.set(me[0], me[4], me[8], me[1], me[5], me[9], me[2], me[6], me[10]);
        return this;
    }

    /**
     * Post-multiplies this matrix by the given 3x3 matrix.
     *
     * @param m - The matrix to multiply with.
     * @return A reference to this matrix.
     */

    multiply(m: Matrix3): Matrix3 {
        return this.multiplyMatrices(this, m);
    }

    /**
     * Pre-multiplies this matrix by the given 3x3 matrix.
     *
     * @param m - The matrix to multiply with.
     * @return A reference to this matrix.
     */

    premultiply(m: Matrix3): Matrix3 {
        return this.multiplyMatrices(m, this);
    }

    /**
     * Multiples the given 3x3 matrices and stores the result
     * in this matrix.
     *
     * @param a - The first matrix.
     * @param b - The second matrix.
     * @return A reference to this matrix.
     */

    multiplyMatrices(a: Matrix3, b: Matrix3): this {
        const ae = a.elements;
        const be = b.elements;
        const te = this.elements;
        const a11 = ae[0], a12 = ae[3], a13 = ae[6];
        const a21 = ae[1], a22 = ae[4], a23 = ae[7];
        const a31 = ae[2], a32 = ae[5], a33 = ae[8];
        const b11 = be[0], b12 = be[3], b13 = be[6];
        const b21 = be[1], b22 = be[4], b23 = be[7];
        const b31 = be[2], b32 = be[5], b33 = be[8];
        te[0] = a11 * b11 + a12 * b21 + a13 * b31;
        te[3] = a11 * b12 + a12 * b22 + a13 * b32;
        te[6] = a11 * b13 + a12 * b23 + a13 * b33;
        te[1] = a21 * b11 + a22 * b21 + a23 * b31;
        te[4] = a21 * b12 + a22 * b22 + a23 * b32;
        te[7] = a21 * b13 + a22 * b23 + a23 * b33;
        te[2] = a31 * b11 + a32 * b21 + a33 * b31;
        te[5] = a31 * b12 + a32 * b22 + a33 * b32;
        te[8] = a31 * b13 + a32 * b23 + a33 * b33;
        return this;
    }

    /**
     * Multiplies every component of the matrix by the given scalar.
     *
     * @param s - The scalar.
     * @return A reference to this matrix.
     */

    multiplyScalar(s: number): this {
        const te = this.elements;
        te[0] *= s;
        te[3] *= s;
        te[6] *= s;
        te[1] *= s;
        te[4] *= s;
        te[7] *= s;
        te[2] *= s;
        te[5] *= s;
        te[8] *= s;
        return this;
    }

    /**
     * Computes and returns the determinant of this matrix.
     *
     * @return The determinant.
     */

    determinant(): number {
        const te = this.elements;
        const a = te[0], b = te[1], c = te[2], d = te[3], e = te[4], f = te[5], g = te[6], h = te[7], i = te[8];
        return a * e * i - a * f * h - b * d * i + b * f * g + c * d * h - c * e * g;
    }

    /**
     * Inverts this matrix, using the [analytic method](https://en.wikipedia.org/wiki/Invertible_matrix#Analytic_solution).
     * You can not invert with a determinant of zero. If you attempt this, the method produces
     * a zero matrix instead.
     *
     * @return A reference to this matrix.
     */

    invert(): Matrix3 {
        const te = this.elements, n11 = te[0], n21 = te[1], n31 = te[2], n12 = te[3], n22 = te[4], n32 = te[5], n13 = te[6], n23 = te[7], n33 = te[8], t11 = n33 * n22 - n32 * n23, t12 = n32 * n13 - n33 * n12, t13 = n23 * n12 - n22 * n13, det = n11 * t11 + n21 * t12 + n31 * t13;
        if (det === 0)
            return this.set(0, 0, 0, 0, 0, 0, 0, 0, 0);
        const detInv = 1 / det;
        te[0] = t11 * detInv;
        te[1] = (n31 * n23 - n33 * n21) * detInv;
        te[2] = (n32 * n21 - n31 * n22) * detInv;
        te[3] = t12 * detInv;
        te[4] = (n33 * n11 - n31 * n13) * detInv;
        te[5] = (n31 * n12 - n32 * n11) * detInv;
        te[6] = t13 * detInv;
        te[7] = (n21 * n13 - n23 * n11) * detInv;
        te[8] = (n22 * n11 - n21 * n12) * detInv;
        return this;
    }

    /**
     * Transposes this matrix in place.
     *
     * @return A reference to this matrix.
     */

    transpose(): this {
        let tmp;
        const m = this.elements;
        tmp = m[1];
        m[1] = m[3];
        m[3] = tmp;
        tmp = m[2];
        m[2] = m[6];
        m[6] = tmp;
        tmp = m[5];
        m[5] = m[7];
        m[7] = tmp;
        return this;
    }

    /**
     * Computes the normal matrix which is the inverse transpose of the upper
     * left 3x3 portion of the given 4x4 matrix.
     *
     * @param matrix4 - The 4x4 matrix.
     * @return A reference to this matrix.
     */

    getNormalMatrix(matrix4: Matrix4): Matrix3 {
        return this.setFromMatrix4(matrix4).invert().transpose();
    }

    /**
     * Transposes this matrix into the supplied array, and returns itself unchanged.
     *
     * @param r - An array to store the transposed matrix elements.
     * @return A reference to this matrix.
     */

    transposeIntoArray(r: Array<number>): this {
        const m = this.elements;
        r[0] = m[0];
        r[1] = m[3];
        r[2] = m[6];
        r[3] = m[1];
        r[4] = m[4];
        r[5] = m[7];
        r[6] = m[2];
        r[7] = m[5];
        r[8] = m[8];
        return this;
    }

    /**
     * Sets the UV transform matrix from offset, repeat, rotation, and center.
     *
     * @param tx - Offset x.
     * @param ty - Offset y.
     * @param sx - Repeat x.
     * @param sy - Repeat y.
     * @param rotation - Rotation, in radians. Positive values rotate counterclockwise.
     * @param cx - Center x of rotation.
     * @param cy - Center y of rotation
     * @return A reference to this matrix.
     */

    setUvTransform(tx: number, ty: number, sx: number, sy: number, rotation: number, cx: number, cy: number): this {
        const c = libm.cos(rotation);
        const s = libm.sin(rotation);
        this.set(sx * c, sx * s, -sx * (c * cx + s * cy) + cx + tx, -sy * s, sy * c, -sy * (-s * cx + c * cy) + cy + ty, 0, 0, 1);
        return this;
    }

    /**
     * Scales this matrix with the given scalar values.
     *
     * @param sx - The amount to scale in the X axis.
     * @param sy - The amount to scale in the Y axis.
     * @return A reference to this matrix.
     */

    scale(sx: number, sy: number): this {
        this.premultiply(_m3.makeScale(sx, sy));
        return this;
    }

    /**
     * Rotates this matrix by the given angle.
     *
     * @param theta - The rotation in radians.
     * @return A reference to this matrix.
     */

    rotate(theta: number): this {
        this.premultiply(_m3.makeRotation(-theta));
        return this;
    }

    /**
     * Translates this matrix by the given scalar values.
     *
     * @param tx - The amount to translate in the X axis.
     * @param ty - The amount to translate in the Y axis.
     * @return A reference to this matrix.
     */

    translate(tx: number, ty: number): this {
        this.premultiply(_m3.makeTranslation(tx, ty));
        return this;
    }
    // for 2D Transforms

    /**
     * Sets this matrix as a 2D translation transform.
     *
     * @param v - The translation vector.
     * @return A reference to this matrix.
     */
    makeTranslation(v: Vector2Like): this;
    /**
     * Sets this matrix as a 2D translation transform by the given amounts.
     *
     * @param x - The amount to translate in the X axis.
     * @param y - The amount to translate in the Y axis.
     * @return A reference to this matrix.
     */
    makeTranslation(x: number, y: number): this;

    makeTranslation(x: number | Vector2Like, y?: number): this {
        if (typeof x !== 'number') {
            this.set(1, 0, x.x, 0, 1, x.y, 0, 0, 1);
        }
        else {
            this.set(1, 0, x, 0, 1, y as number, 0, 0, 1);
        }
        return this;
    }

    /**
     * Sets this matrix as a 2D rotational transformation.
     *
     * @param theta - The rotation in radians.
     * @return A reference to this matrix.
     */

    makeRotation(theta: number): this {
        // counterclockwise
        const c = libm.cos(theta);
        const s = libm.sin(theta);
        this.set(c, -s, 0, s, c, 0, 0, 0, 1);
        return this;
    }

    /**
     * Sets this matrix as a 2D scale transform.
     *
     * @param x - The amount to scale in the X axis.
     * @param y - The amount to scale in the Y axis.
     * @return A reference to this matrix.
     */

    makeScale(x: number, y: number): this {
        this.set(x, 0, 0, 0, y, 0, 0, 0, 1);
        return this;
    }

    /**
     * Returns `true` if this matrix is equal with the given one.
     *
     * @param matrix - The matrix to test for equality.
     * @return Whether this matrix is equal with the given one.
     */

    equals(matrix: Matrix3): boolean {
        const te = this.elements;
        const me = matrix.elements;
        for (let i = 0; i < 9; i++) {
            if (te[i] !== me[i])
                return false;
        }
        return true;
    }

    /**
     * Sets the elements of the matrix from the given array.
     *
     * @param array - The matrix elements in column-major order.
     * @param [offset=0] - Index of the first element in the array.
     * @return A reference to this matrix.
     */

    fromArray(array: ArrayLike<number>, offset: number = 0): this {
        for (let i = 0; i < 9; i++) {
            this.elements[i] = array[i + offset];
        }
        return this;
    }

    /**
     * Writes the elements of this matrix to a new array.
     *
     * @return The matrix elements in column-major order.
     */
    toArray(): Matrix3Tuple;
    /**
     * Writes the elements of this matrix to the given array.
     *
     * @param array - The target array holding the matrix elements in column-major order.
     * @param offset - Index of the first element in the array (0 by default).
     * @return The array, holding the matrix elements in column-major order.
     */
    toArray<TArray extends ArrayLike<number>>(array: TArray, offset?: number): TArray;
    toArray(array: {
        [index: number]: number;
        readonly length: number;
    } = [], offset: number = 0): ArrayLike<number> {
        const te = this.elements;
        array[offset] = te[0];
        array[offset + 1] = te[1];
        array[offset + 2] = te[2];
        array[offset + 3] = te[3];
        array[offset + 4] = te[4];
        array[offset + 5] = te[5];
        array[offset + 6] = te[6];
        array[offset + 7] = te[7];
        array[offset + 8] = te[8];
        return array;
    }

    /**
     * Returns a matrix with copied values from this instance.
     *
     * @return A clone of this instance.
     */

    clone(): Matrix3 {
        return new (this.constructor as SameKind<this>)().fromArray(this.elements);
    }
}
const _m3 = /*@__PURE__*/ new Matrix3();
