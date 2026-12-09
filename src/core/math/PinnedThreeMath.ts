/**
 * The few three.js math routines whose answers changed between the three
 * releases the kernel supports, kept here as the kernel's own so that a
 * result does not depend on which three a host installs.
 *
 * three 0.182 and later rewrote `Matrix4.determinant` and `Matrix4.invert`
 * (same values, different rounding), made `extractBasis`,
 * `extractRotation` and `decompose` answer the identity for a singular
 * matrix, gave `Line3.closestPointToPointParameter` an answer for a
 * zero-length segment, and (0.186) replaced `Ray.intersectTriangle` with a
 * watertight algorithm that decides a ray on a shared edge differently.
 * Each routine below is the three 0.181.2 one, step for step and in the
 * same `Vector3` calls, so on 0.181.2 every result is the same to the bit
 * as calling three, and on a later three it is still that result.
 *
 * Since ADR-132 §4 the kernel's own `Matrix4`, `Ray` and `Line3`
 * (`./linear`) are ports of three 0.181.2, so these now answer as their
 * methods do; they stay the names kernel code calls. Kernel code calls
 * these, not the methods named above, on a `Matrix4`, `Ray` or `Line3`. A column of a matrix is read with
 * `Vector3.setFromMatrixColumn`, which has not changed.
 */
import { Vector3, type Line3, type Matrix4, type Quaternion, type Ray } from './linear';

/**
 * `m`'s determinant, as three 0.181.2's `Matrix4.determinant`.
 *
 * @internal
 */
export function matrix4Determinant(m: Matrix4): number {
    const te = m.elements;
    const n11 = te[0], n12 = te[4], n13 = te[8], n14 = te[12];
    const n21 = te[1], n22 = te[5], n23 = te[9], n24 = te[13];
    const n31 = te[2], n32 = te[6], n33 = te[10], n34 = te[14];
    const n41 = te[3], n42 = te[7], n43 = te[11], n44 = te[15];
    return (
        n41 * (
            + n14 * n23 * n32
            - n13 * n24 * n32
            - n14 * n22 * n33
            + n12 * n24 * n33
            + n13 * n22 * n34
            - n12 * n23 * n34
        ) +
        n42 * (
            + n11 * n23 * n34
            - n11 * n24 * n33
            + n14 * n21 * n33
            - n13 * n21 * n34
            + n13 * n24 * n31
            - n14 * n23 * n31
        ) +
        n43 * (
            + n11 * n24 * n32
            - n11 * n22 * n34
            - n14 * n21 * n32
            + n12 * n21 * n34
            + n14 * n22 * n31
            - n12 * n24 * n31
        ) +
        n44 * (
            - n13 * n22 * n31
            - n11 * n23 * n32
            + n11 * n22 * n33
            + n13 * n21 * n32
            - n12 * n21 * n33
            + n12 * n23 * n31
        )
    );
}

/**
 * `m` inverted in place and returned, as three 0.181.2's `Matrix4.invert`:
 * a singular `m` becomes the zero matrix.
 *
 * @internal
 */
export function invertMatrix4(m: Matrix4): Matrix4 {
    const te = m.elements;
    const n11 = te[0], n21 = te[1], n31 = te[2], n41 = te[3];
    const n12 = te[4], n22 = te[5], n32 = te[6], n42 = te[7];
    const n13 = te[8], n23 = te[9], n33 = te[10], n43 = te[11];
    const n14 = te[12], n24 = te[13], n34 = te[14], n44 = te[15];
    const t11 = n23 * n34 * n42 - n24 * n33 * n42 + n24 * n32 * n43 - n22 * n34 * n43 - n23 * n32 * n44 + n22 * n33 * n44;
    const t12 = n14 * n33 * n42 - n13 * n34 * n42 - n14 * n32 * n43 + n12 * n34 * n43 + n13 * n32 * n44 - n12 * n33 * n44;
    const t13 = n13 * n24 * n42 - n14 * n23 * n42 + n14 * n22 * n43 - n12 * n24 * n43 - n13 * n22 * n44 + n12 * n23 * n44;
    const t14 = n14 * n23 * n32 - n13 * n24 * n32 - n14 * n22 * n33 + n12 * n24 * n33 + n13 * n22 * n34 - n12 * n23 * n34;
    const det = n11 * t11 + n21 * t12 + n31 * t13 + n41 * t14;
    if (det === 0) return m.set(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0);
    const detInv = 1 / det;
    te[0] = t11 * detInv;
    te[1] = (n24 * n33 * n41 - n23 * n34 * n41 - n24 * n31 * n43 + n21 * n34 * n43 + n23 * n31 * n44 - n21 * n33 * n44) * detInv;
    te[2] = (n22 * n34 * n41 - n24 * n32 * n41 + n24 * n31 * n42 - n21 * n34 * n42 - n22 * n31 * n44 + n21 * n32 * n44) * detInv;
    te[3] = (n23 * n32 * n41 - n22 * n33 * n41 - n23 * n31 * n42 + n21 * n33 * n42 + n22 * n31 * n43 - n21 * n32 * n43) * detInv;
    te[4] = t12 * detInv;
    te[5] = (n13 * n34 * n41 - n14 * n33 * n41 + n14 * n31 * n43 - n11 * n34 * n43 - n13 * n31 * n44 + n11 * n33 * n44) * detInv;
    te[6] = (n14 * n32 * n41 - n12 * n34 * n41 - n14 * n31 * n42 + n11 * n34 * n42 + n12 * n31 * n44 - n11 * n32 * n44) * detInv;
    te[7] = (n12 * n33 * n41 - n13 * n32 * n41 + n13 * n31 * n42 - n11 * n33 * n42 - n12 * n31 * n43 + n11 * n32 * n43) * detInv;
    te[8] = t13 * detInv;
    te[9] = (n14 * n23 * n41 - n13 * n24 * n41 - n14 * n21 * n43 + n11 * n24 * n43 + n13 * n21 * n44 - n11 * n23 * n44) * detInv;
    te[10] = (n12 * n24 * n41 - n14 * n22 * n41 + n14 * n21 * n42 - n11 * n24 * n42 - n12 * n21 * n44 + n11 * n22 * n44) * detInv;
    te[11] = (n13 * n22 * n41 - n12 * n23 * n41 - n13 * n21 * n42 + n11 * n23 * n42 + n12 * n21 * n43 - n11 * n22 * n43) * detInv;
    te[12] = t14 * detInv;
    te[13] = (n13 * n24 * n31 - n14 * n23 * n31 + n14 * n21 * n33 - n11 * n24 * n33 - n13 * n21 * n34 + n11 * n23 * n34) * detInv;
    te[14] = (n14 * n22 * n31 - n12 * n24 * n31 - n14 * n21 * n32 + n11 * n24 * n32 + n12 * n21 * n34 - n11 * n22 * n34) * detInv;
    te[15] = (n12 * n23 * n31 - n13 * n22 * n31 + n13 * n21 * n32 - n11 * n23 * n32 - n12 * n21 * n33 + n11 * n22 * n33) * detInv;
    return m;
}

const D_SCALE = new Vector3();

/**
 * `m` split into translation, rotation and scale, as three 0.181.2's
 * `Matrix4.decompose`: a mirror flips the x scale, and a singular `m` is
 * divided through as it is, not replaced by the identity.
 *
 * @internal
 */
export function decomposeMatrix4(m: Matrix4, position: Vector3, quaternion: Quaternion, scale: Vector3): void {
    const te = m.elements;
    let sx = D_SCALE.set(te[0], te[1], te[2]).length();
    const sy = D_SCALE.set(te[4], te[5], te[6]).length();
    const sz = D_SCALE.set(te[8], te[9], te[10]).length();
    if (matrix4Determinant(m) < 0) sx = -sx;
    position.x = te[12];
    position.y = te[13];
    position.z = te[14];
    const r = m.clone();
    const invSX = 1 / sx;
    const invSY = 1 / sy;
    const invSZ = 1 / sz;
    r.elements[0] *= invSX;
    r.elements[1] *= invSX;
    r.elements[2] *= invSX;
    r.elements[4] *= invSY;
    r.elements[5] *= invSY;
    r.elements[6] *= invSY;
    r.elements[8] *= invSZ;
    r.elements[9] *= invSZ;
    r.elements[10] *= invSZ;
    quaternion.setFromRotationMatrix(r);
    scale.x = sx;
    scale.y = sy;
    scale.z = sz;
}

const T_EDGE1 = new Vector3();
const T_EDGE2 = new Vector3();
const T_NORMAL = new Vector3();
const T_DIFF = new Vector3();

/**
 * Where `ray` meets triangle `abc` (written to `target`), or `null`, as
 * three 0.181.2's `Ray.intersectTriangle` (Geometric Tools' ray–triangle
 * test): a ray in the triangle's plane misses, and with `backfaceCulling`
 * a triangle facing away from the ray misses.
 *
 * @internal
 */
export function rayTriangle(
    ray: Ray, a: Vector3, b: Vector3, c: Vector3, backfaceCulling: boolean, target: Vector3,
): Vector3 | null {
    T_EDGE1.subVectors(b, a);
    T_EDGE2.subVectors(c, a);
    T_NORMAL.crossVectors(T_EDGE1, T_EDGE2);
    // Solve Q + t·D = b1·E1 + b2·E2 (Q = origin − a, D = direction,
    // N = E1 × E2): |D·N|·b1 = sign(D·N)·D·(Q × E2),
    // |D·N|·b2 = sign(D·N)·D·(E1 × Q), |D·N|·t = −sign(D·N)·Q·N.
    let DdN = ray.direction.dot(T_NORMAL);
    let sign: number;
    if (DdN > 0) {
        if (backfaceCulling) return null;
        sign = 1;
    } else if (DdN < 0) {
        sign = -1;
        DdN = -DdN;
    } else {
        return null;
    }
    T_DIFF.subVectors(ray.origin, a);
    const DdQxE2 = sign * ray.direction.dot(T_EDGE2.crossVectors(T_DIFF, T_EDGE2));
    if (DdQxE2 < 0) return null;
    const DdE1xQ = sign * ray.direction.dot(T_EDGE1.cross(T_DIFF));
    if (DdE1xQ < 0) return null;
    if (DdQxE2 + DdE1xQ > DdN) return null;
    const QdN = -sign * T_DIFF.dot(T_NORMAL);
    if (QdN < 0) return null;
    return target.copy(ray.origin).addScaledVector(ray.direction, QdN / DdN);
}

const L_START_P = new Vector3();
const L_START_END = new Vector3();

/**
 * The point of `line` nearest `point` (written to `target`), as three
 * 0.181.2's `Line3.closestPointToPoint`; with `clampToLine` it stays on
 * the segment.
 *
 * @internal
 */
export function closestPointOnLine(line: Line3, point: Vector3, clampToLine: boolean, target: Vector3): Vector3 {
    L_START_P.subVectors(point, line.start);
    L_START_END.subVectors(line.end, line.start);
    const startEnd2 = L_START_END.dot(L_START_END);
    const startEndStartP = L_START_END.dot(L_START_P);
    let t = startEndStartP / startEnd2;
    if (clampToLine) t = Math.max(0, Math.min(1, t));
    return target.subVectors(line.end, line.start).multiplyScalar(t).add(line.start);
}
