/**
 * The few scalar helpers the kernel's linear algebra classes use, from
 * three.js r181 MathUtils and constants (MIT; see
 * THIRD_PARTY_NOTICES.md).
 */

/**
 * Clamps `value` to the range `[min, max]`.
 * @internal
 */
export function clamp(value: number, min: number, max: number): number {
    return Math.max(min, Math.min(max, value));
}

/**
 * The projection convention of `Matrix4.makePerspective`/`makeOrthographic`: WebGL clip space (z in [-1, 1]).
 * @internal
 */
export const WebGLCoordinateSystem = 2000;
/**
 * The projection convention of `Matrix4.makePerspective`/`makeOrthographic`: WebGPU clip space (z in [0, 1]).
 * @internal
 */
export const WebGPUCoordinateSystem = 2001;

/**
 * Reports a value the classes could not use, as three.js does.
 * @internal
 */
export function warn(...message: unknown[]): void {
    console.warn('Kernel math:', ...message);
}

/**
 * A clip-space convention for `Matrix4.makePerspective`/`makeOrthographic`:
 * 2000 for WebGL (z in [-1, 1]), 2001 for WebGPU (z in [0, 1]), the values
 * of three.js's `WebGLCoordinateSystem` and `WebGPUCoordinateSystem`.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type CoordinateSystem = typeof WebGLCoordinateSystem | typeof WebGPUCoordinateSystem;
