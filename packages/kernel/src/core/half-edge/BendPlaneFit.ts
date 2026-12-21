/**
 * The least-change plane fit of the ADR-100 bend re-solve: the plane
 * through a face's pinned corners that moves its other corners least.
 * Split out of `BendResolve.ts` (file-size ratchet).
 */
import { Vector3 } from '../math/linear';
import { TOLERANCES } from '../math/KernelTolerances';

/**
 * A plane `n · X = c`, `n` unit length.
 * @internal
 */
export interface BendPlane { n: Vector3; c: number }

/** Conditioning floor of the plane fit's normal equations (`det / trace²`). */
const FIT_GAP = TOLERANCES.bendResolveFitGap;
/** Targets this close (as a fraction of the face, squared) are one point. */
const COLLAPSED_AREA = TOLERANCES.planeResolveCollapse * TOLERANCES.planeResolveCollapse;

type Fit = { ok: true; plane: BendPlane } | { ok: false; reason: 'ill-conditioned' };

/**
 * The plane through `targets` (where a face's pinned corners land) that
 * moves the face's other corners least.
 *
 * The new plane is written as a height `h(P)` over the old one, measured
 * along the old normal, and affine in the position `P` in the old plane.
 * It passes through every target, and among such planes it minimizes the
 * sum of `h²` over `others` (the corners that are not pinned, where they
 * were): how far each of them is carried off the old plane. That is a
 * linear least-squares problem with a closed form:
 *
 *  - one target: two slopes, a 2 × 2 solve;
 *  - targets over one line of the old plane: the slope along the line is
 *    given, the slope across it is one division;
 *  - targets that span the plane: no freedom left.
 *
 * Measuring along the OLD normal (not perpendicular to the new plane) is
 * what keeps the answer linear in the drag: on a box, each corner's
 * height is exactly how far it slides along its own edge, so the fit is
 * the least vertex motion, and it never turns the plane edge-on.
 *
 * `ill-conditioned` when the corners that stay do not determine the
 * slope (they are on one line with the targets).
 * @internal exported for tests.
 */
export function fitPlaneThroughPinned(
    targets: readonly Vector3[],
    others: readonly Vector3[],
    old: { n: Vector3; c: number },
): Fit {
    const n = old.n;
    const height = (p: Vector3) => n.dot(p) - old.c;
    const lateral = (p: Vector3, from: Vector3, out: Vector3) =>
        out.subVectors(p, from).addScaledVector(n, -out.dot(n));

    const q = targets[0];
    const hq = height(q);
    const r = new Vector3();
    // The face's extent in its own plane, for the conditioning tests.
    let extentSq = 0;
    for (const p of others) extentSq = Math.max(extentSq, lateral(p, q, r).lengthSq());
    let far: Vector3 | null = null;
    let farSq = 0;
    for (const p of targets) {
        const dSq = lateral(p, q, r).lengthSq();
        if (dSq > farSq) { farSq = dSq; far = p; }
    }
    extentSq = Math.max(extentSq, farSq);
    if (!(extentSq > 0)) return { ok: false, reason: 'ill-conditioned' };
    // Targets this close together (relative to the face) are one point.
    const samePointSq = extentSq * COLLAPSED_AREA;

    // The slope: a vector in the old plane, `h(P) = hq + G · (P − q)`.
    const G = new Vector3();
    if (!far || farSq <= samePointSq) {
        // One target. Minimize Σ (hq + G·rᵢ − hᵢ)² over G = gu·U + gv·V.
        const U = new Vector3().crossVectors(n, Math.abs(n.x) < 0.9 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0)).normalize();
        const V = new Vector3().crossVectors(n, U);
        let auu = 0, auv = 0, avv = 0, bu = 0, bv = 0;
        for (const p of others) {
            lateral(p, q, r);
            const u = r.dot(U);
            const v = r.dot(V);
            const rhs = height(p) - hq;
            auu += u * u; auv += u * v; avv += v * v;
            bu += u * rhs; bv += v * rhs;
        }
        const det = auu * avv - auv * auv;
        const trace = auu + avv;
        if (!(trace > 0) || det <= FIT_GAP * trace * trace) return { ok: false, reason: 'ill-conditioned' };
        G.addScaledVector(U, (bu * avv - bv * auv) / det).addScaledVector(V, (bv * auu - bu * auv) / det);
    } else {
        // Two or more targets: the slope along the line through the
        // first and the farthest is theirs.
        const t = lateral(far, q, new Vector3());
        const len = t.length();
        t.divideScalar(len);
        const m = new Vector3().crossVectors(n, t);
        const along = (height(far) - hq) / len;
        // A target off that line settles the slope across it.
        let across: number | null = null;
        let offSq = samePointSq;
        for (const p of targets) {
            lateral(p, q, r);
            const w = r.dot(m);
            if (w * w > offSq) {
                offSq = w * w;
                across = (height(p) - hq - along * r.dot(t)) / w;
            }
        }
        if (across === null) {
            // Minimize Σ (hq + along·(t·rᵢ) + across·(m·rᵢ) − hᵢ)².
            let num = 0;
            let den = 0;
            let spread = 0;
            for (const p of others) {
                lateral(p, q, r);
                const w = r.dot(m);
                num += w * (height(p) - hq - along * r.dot(t));
                den += w * w;
                spread += r.lengthSq();
            }
            if (!(spread > 0) || den <= FIT_GAP * spread) return { ok: false, reason: 'ill-conditioned' };
            across = num / den;
        }
        G.addScaledVector(t, along).addScaledVector(m, across);
    }

    // n·X − c = hq + G·(X − q)  ⇔  (n − G)·X = (n − G)·q.
    const normal = new Vector3().subVectors(n, G).normalize();
    return { ok: true, plane: { n: normal, c: normal.dot(q) } };
}
