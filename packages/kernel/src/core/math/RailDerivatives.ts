/**
 * Rail readers that know their own derivative. A ruled wall known only
 * through point readers of its rails (`sampledRailPairSurface`) takes its
 * `u` partial by central differences of the readers, two more reads at
 * each `u`; a reader whose curve gives its tangent exactly (a carve
 * prism's wall on a `patch-intersection` edge, `TranslatedRail.ts`)
 * registers it here, and the wall reads that instead.
 * @internal
 */
import type { Vector3 } from './linear';

type Reader = (u: number) => Vector3;

const DERIVATIVES = new WeakMap<Reader, Reader>();

/**
 * `read`, registered with `derivative` (`d read / du`, in the same `u`).
 * @internal
 */
export function withRailDerivative(read: Reader, derivative: Reader): Reader {
    DERIVATIVES.set(read, derivative);
    return read;
}

/**
 * The derivative registered for `read`, or `null`.
 * @internal
 */
export function railDerivativeOf(read: Reader): Reader | null {
    return DERIVATIVES.get(read) ?? null;
}
