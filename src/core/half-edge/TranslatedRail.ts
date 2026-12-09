/**
 * The two rails of a `ruled` wall as `railsOfFace` reads them, rail B read
 * through rail A when it is A's translated copy.
 * @internal
 */
import type { Vector3 } from '../math/linear';
import type { HalfEdge } from './HalfEdgeMesh';
import type { PatchIntersectionCurve } from './EdgeCurve';
import { sampleHalfEdgeAtParameters } from './EdgeTessellation';
import { patchIntersectionImplOrNull } from './PatchIntersectionCore';
import { translationBetween } from './PatchIntersectionCarry';
import { withRailDerivative } from '../math/RailDerivatives';

/**
 * Readers of rails A and B at the surface `u` (rail B reversed when
 * `flip`), each through `sampleHalfEdgeAtParameters` unless B is A's
 * translated copy (`translatedRail`).
 * @internal
 */
export function railReaders(railA: HalfEdge, railB: HalfEdge, flip: boolean): { a: (u: number) => Vector3; b: (u: number) => Vector3 } {
    const a = (u: number) => sampleHalfEdgeAtParameters(railA, [u])[0];
    const b = translatedRail(railA, railB, flip);
    if (!b) return { a, b: (u) => sampleHalfEdgeAtParameters(railB, [flip ? 1 - u : u])[0] };
    // A carve prism's wall: both rails one curve, so both `u` partials are
    // its tangent from the solve, not differences of two more solves.
    const ca = railA.curve as PatchIntersectionCurve, impl = patchIntersectionImplOrNull()!;
    const along = (fwd: boolean) => (u: number) => {
        const t = impl.tangentAt(ca, fwd ? u : 1 - u);
        return fwd ? t : t.negate();
    };
    return { a: withRailDerivative(a, along(walksForward(ca, railA))), b: withRailDerivative(b.read, along(b.forward)) };
}

/** Does the half-edge walk its curve from `t = 0` (`samplePatchIntersection`'s test)? */
function walksForward(c: PatchIntersectionCurve, he: HalfEdge): boolean {
    const first = c.points[0];
    return !first || first.distanceToSquared(he.twin!.vertex.position) <= first.distanceToSquared(he.vertex.position);
}

/**
 * Rail B read through rail A when its `patch-intersection` curve is A's
 * translated (a carve prism's wall, a pull's side wall:
 * `translationBetween`): A's point at the same curve parameter, moved.
 * The same points as B's own solve, to rounding, at one solve instead of
 * two, and the solve A's own read at that `u` already made (NIST CTC 02
 * rc's carve, 2026-11-16). Ends and direction as
 * `sampleHalfEdgeAtParameters` reads them; `null` for any other pair.
 */
function translatedRail(
    railA: HalfEdge, railB: HalfEdge, flip: boolean,
): { read: (u: number) => Vector3; forward: boolean } | null {
    const ca = railA.curve, cb = railB.curve;
    if (ca.type !== 'patch-intersection' || cb.type !== 'patch-intersection' || !railA.twin || !railB.twin) return null;
    const impl = patchIntersectionImplOrNull();
    const d = impl ? translationBetween(ca, cb) : null;
    if (!impl || !d) return null;
    // `forward ? p : 1 − p` with `p` itself `u` or `1 − u`, read straight
    // off `u`: where it is A's own parameter, it is that number, and A's
    // solve is the one kept.
    const forward = walksForward(cb, railB) !== flip;
    const read = (u: number) => {
        const p = flip ? 1 - u : u;
        if (p <= 0) return railB.twin!.vertex.position.clone();
        if (p >= 1) return railB.vertex.position.clone();
        return impl.pointsAt(ca, [forward ? u : 1 - u])[0].add(d);
    };
    return { read, forward };
}
