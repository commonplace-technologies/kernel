/**
 * Does a developable strip fold over itself? The strip between two rails
 * is `S(u, v) = (1 − v)·A(u) + v·B(u)`; over a strip that is a surface its
 * normal `S_u × S_v` turns smoothly. Where a ruling is tangent to a rail
 * (a flat cone's rail turning back past a ray from its apex), or where
 * the rulings cross inside the strip (an apex between the two rails),
 * the normal vanishes and comes back reversed: the strip doubles back
 * over itself, and a point of the face lies on two of its sheets. A strip
 * a hair off flat turns the same way in a sliver of its length, its two
 * sheets a hair apart. Such a strip was made a face and passed the
 * validator, but no operation on it could tell which sheet a point is
 * on: a vertex put on its rail was read off the surface (fuzz hunt bucket
 * 0cd1dc38f7). It is refused, as a strip whose rulings twist is.
 */
import { Vector3 } from '../math/linear';
import { sampleHalfEdgeUniform } from './EdgeTessellation';
import type { HalfEdge } from './HalfEdgeMesh';

/** Rail samples, enough to catch a fold between two of them. */
const FOLD_SAMPLES = 65;

/**
 * Two readings of the normal point apart when the angle between them is
 * past this cosine. Across a fold the normal turns half round (cosine
 * −1); between neighboring samples of a strip that is a surface it turns
 * a little (cosine near 1).
 */
const REVERSED_COS = -0.5;

/**
 * Whether the strip on `railA` (walked `A(0) → A(1)`) and `railB` (walked
 * `B(1) → B(0)`, the developable-bezier convention) folds over itself:
 * its normal turns back between two neighboring rail samples (along
 * either rail or the strip's middle), or points two ways along one
 * ruling (the rulings cross inside the strip). Read locally, so a strip
 * that bends round (half a cylinder, whose ends face apart) is not a fold.
 * @internal
 */
export function developableStripFolds(railA: HalfEdge, railB: HalfEdge): boolean {
    const a = sampleHalfEdgeUniform(railA, FOLD_SAMPLES);
    const b = sampleHalfEdgeUniform(railB, FOLD_SAMPLES).slice().reverse();
    const reversed = (n: Vector3, m: Vector3): boolean => n.dot(m) < REVERSED_COS * n.length() * m.length();
    let last: Vector3[] | null = null;
    for (let i = 0; i + 1 < FOLD_SAMPLES; i++) {
        // The ruling at the middle of the step, and the step along each
        // of three lines across the strip.
        const sv = b[i].clone().add(b[i + 1]).sub(a[i]).sub(a[i + 1]).multiplyScalar(0.5);
        const here = [0, 0.5, 1].map((v) => a[i + 1].clone().lerp(b[i + 1], v).sub(a[i].clone().lerp(b[i], v)).cross(sv));
        if (reversed(here[0], here[2])) return true;
        if (last && here.some((n, k) => reversed(n, last![k]))) return true;
        last = here;
    }
    return false;
}
