// The kernel package's `./math` entry, `@commonplace-technologies/kernel/math`:
// the vector, matrix and box classes the kernel computes with. Verbs and
// reads take and give the structural `Vector3Like` and `Matrix4Like`, so a host
// needs these only to compute with the kernel's own classes; three.js
// vectors and plain `[x, y, z]` work everywhere a point is taken.
export { Box3 } from '../core/math/linear/Box3';
export { Euler } from '../core/math/linear/Euler';
export { Line3 } from '../core/math/linear/Line3';
export { Matrix3 } from '../core/math/linear/Matrix3';
export { Matrix4 } from '../core/math/linear/Matrix4';
export { Plane } from '../core/math/linear/Plane';
export { Quaternion } from '../core/math/linear/Quaternion';
export { Ray } from '../core/math/linear/Ray';
export { Sphere } from '../core/math/linear/Sphere';
export { Vector2 } from '../core/math/linear/Vector2';
export { Vector3 } from '../core/math/linear/Vector3';
// The plain-data shapes the classes' methods take and give, so a host can
// name them (the same shapes three.js objects have).
export type {
    BufferAttributeLike,
    CameraLike,
    ColorLike,
    CylindricalLike,
    EulerLike,
    EulerOrder,
    Matrix3Tuple,
    Matrix4Like,
    Matrix4Tuple,
    QuaternionLike,
    QuaternionTarget,
    SphericalLike,
    TriangleLike,
    Vector2Like,
    Vector3Like,
} from '../core/math/linear/likeTypes';
export type { CoordinateSystem } from '../core/math/linear/scalar';
