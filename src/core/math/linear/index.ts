/**
 * The kernel's linear algebra value types: vectors, matrices, rotations,
 * boxes, rays and planes (ADR-132 §4). Ported from three.js r181's math
 * classes with their arithmetic unchanged, so the kernel computes the same
 * numbers it did on `three` and needs no `three` at run time. The method
 * names and behavior are three's, and `Vector2`, `Vector3`, `Matrix3`,
 * `Matrix4` and `Line3` are interchangeable with three's types in both
 * directions; a three.js app passes its own values in where these are
 * read, and `@commonplace-technologies/kernel/three` converts the rest.
 */
export { Vector2 } from './Vector2';
export { Vector3 } from './Vector3';
export { Matrix3 } from './Matrix3';
export { Matrix4 } from './Matrix4';
export { Quaternion } from './Quaternion';
export { Euler } from './Euler';
export { Box3 } from './Box3';
export { Sphere } from './Sphere';
export { Plane } from './Plane';
export { Line3 } from './Line3';
export { Ray } from './Ray';
export { clamp } from './scalar';
export { isVector3 } from './brand';
export type {
    BufferAttributeLike, CameraLike, ColorLike, CylindricalLike, EulerLike, EulerOrder, Matrix3Tuple, Matrix4Elements,
    Matrix4Tuple, QuaternionLike, QuaternionTarget, SphericalLike, TriangleLike, Vector2Like, Vector3Like,
} from './likeTypes';
