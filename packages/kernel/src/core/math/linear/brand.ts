import type { Vector3 } from './Vector3';

/**
 * Whether `value` is a 3D vector object: the kernel's `Vector3` or a
 * three.js one, which a host may still hand in (both carry
 * `isVector3: true`, and they are interchangeable as types). Where the
 * kernel tells a vector from plain data, it asks this rather than
 * `instanceof`, so a host's three.js vectors are read as vectors.
 * @internal
 */
export function isVector3(value: unknown): value is Vector3 {
    return typeof value === 'object' && value !== null && (value as { isVector3?: unknown }).isVector3 === true;
}
