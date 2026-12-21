/**
 * Degrees in `radians`: the public API gives angles in degrees, the
 * kernel computes in radians.
 * @internal
 */
export const toDegrees = (radians: number): number => radians * 180 / Math.PI;
