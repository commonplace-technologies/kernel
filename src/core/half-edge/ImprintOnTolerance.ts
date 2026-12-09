/**
 * ADR-126: a piece of an imported flat face that lies on the other solid's
 * boundary only to its own edges' tolerance (ABC 00064735: a pocket wall of
 * the host, its corners 1.2e-7 off the cutter's coplanar wall). Its sample
 * point stands off the other's face by more than the classifier's band, so
 * it reads `in` or `out`, and both of the seam's sides are kept. Stepping
 * off by twice the tolerance both ways crosses the other's boundary if the
 * piece lies on it.
 * @internal
 */
import type { Vector3 } from '../math/linear';
import type { Face, HalfEdgeMesh } from './HalfEdgeMesh';
import type { SolidClassification } from './ExactSolidClassify';
import { newellNormal } from './ShortCurvedLoop';

/**
 * The tolerance to which the flat piece `face` of `own`, sampled at
 * `point`, lies on `other`'s boundary: its loop's largest edge tolerance
 * when stepping that far twice either way along its normal reads `in` on
 * one side and `out` on the other; 0 otherwise (and for any face that is
 * not flat or carries no tolerance).
 * @internal
 */
export function onWithinTolerance(
    own: HalfEdgeMesh, other: HalfEdgeMesh, face: Face, point: Vector3,
    classify: (mesh: HalfEdgeMesh, p: Vector3) => SolidClassification,
): number {
    if (face.surface.kind !== 'planar') return 0;
    let slack = 0;
    for (const h of own.getFaceHalfEdges(face, 'outer')) slack = Math.max(slack, h.tol ?? 0);
    if (!(slack > 0)) return 0;
    const n = newellNormal(own.getFaceVertices(face, 'outer').map((v) => v.position));
    const len = n.length();
    if (!(len > 0) || !Number.isFinite(len)) return 0;
    n.divideScalar(len);
    const side = (q: Vector3): string | null => {
        const c = classify(other, q);
        return c.kind === 'classified' && c.side !== 'on' ? c.side : null;
    };
    const ahead = side(point.clone().addScaledVector(n, 2 * slack));
    const behind = side(point.clone().addScaledVector(n, -2 * slack));
    return ahead && behind && ahead !== behind ? slack : 0;
}
