/**
 * The cubic curve decomposition as `NurbsMath` made it before the NURBS
 * core (repeated single-knot insertion), kept to hold the core's to it
 * bit for bit.
 */
import { Vector3 } from './linear';
import type { RationalBezierCubic } from '../half-edge/EdgeCurve';
import type { NurbsCurveCubic } from './NurbsMath';

/** @internal */
export function decomposeCubicReference(
    nurbs: NurbsCurveCubic,
): RationalBezierCubic[] {
    const p = 3;
    const n = nurbs.controls.length - 1;

    // 1. Lift to homogeneous coordinates: H_i = (w_i·P_i, w_i).
    // Stored as flat (x, y, z, w) tuples for clarity.
    const H: [number, number, number, number][] = [];
    for (let i = 0; i <= n; i++) {
        const w = nurbs.weights[i];
        H.push([
            nurbs.controls[i].x * w,
            nurbs.controls[i].y * w,
            nurbs.controls[i].z * w,
            w,
        ]);
    }
    const U: number[] = [...nurbs.knots];

    // 2. Inflate every internal knot to multiplicity p.
    //    Walk distinct knot values in (U[p], U[n+1]); insert (p - s)
    //    times each, where s is the current multiplicity.
    const distinctInternalKnots: number[] = [];
    for (let i = p + 1; i <= n; i++) {
        if (U[i] !== U[i - 1] && distinctInternalKnots[distinctInternalKnots.length - 1] !== U[i]) {
            distinctInternalKnots.push(U[i]);
        }
    }
    for (const u of distinctInternalKnots) {
        // Compute current multiplicity in U (count of identical values).
        let s = 0;
        for (const v of U) if (v === u) s++;
        for (let r = s; r < p; r++) {
            insertKnotHomogeneous(H, U, u, p);
        }
    }

    // 3. Extract Bezier pieces. After inflation, the knot vector has
    //    every internal knot at multiplicity p, so consecutive
    //    (p+1)-blocks of control points form the Bezier control
    //    polygons. The first piece starts at index 0; subsequent
    //    pieces start at index `p, 2p, 3p, ...`.
    const numPieces = distinctInternalKnots.length + 1;
    const pieces: RationalBezierCubic[] = [];
    for (let piece = 0; piece < numPieces; piece++) {
        const base = piece * p;
        const controls: Vector3[] = [];
        const weights: number[] = [];
        for (let i = 0; i <= p; i++) {
            const h = H[base + i];
            const w = h[3];
            // Project back to 3D: (x/w, y/w, z/w), retain weight.
            controls.push(new Vector3(h[0] / w, h[1] / w, h[2] / w));
            weights.push(w);
        }
        pieces.push({
            type: 'rational-bezier-cubic',
            controls: [controls[0], controls[1], controls[2], controls[3]],
            weights: [weights[0], weights[1], weights[2], weights[3]],
        });
    }
    return pieces;
}

/**
 * Insert knot `u` once into the homogeneous control polygon `H` and
 * the knot vector `U`. Mutates both in place.
 *
 * Standard B-spline knot insertion (Piegl & Tiller §5.2): the inserted
 * knot's position is found via knot-span lookup, then `p` new control
 * points are computed as convex combinations of consecutive pairs.
 * The new control polygon has one more control point than the old,
 * and the new knot vector has `u` inserted in its sorted position.
 */
function insertKnotHomogeneous(
    H: [number, number, number, number][],
    U: number[],
    u: number,
    p: number,
): void {
    // Find span index k such that U[k] ≤ u < U[k+1].
    // For repeated knots, take the right-most match (Piegl convention).
    let k = -1;
    for (let i = 0; i < U.length - 1; i++) {
        if (U[i] <= u && u < U[i + 1]) k = i;
    }
    if (k < 0) {
        // u not strictly inside any non-degenerate span (e.g. coincident
        // with an endpoint at full multiplicity). Defensive: refuse to
        // insert.
        throw new Error(
            `insertKnotHomogeneous: knot ${u} not in any non-degenerate span of U`,
        );
    }

    // Compute new control points Q_{k-p+1}..Q_k.
    // Q_i = α_i · H_i + (1 - α_i) · H_{i-1}
    // where α_i = (u - U[i]) / (U[i + p] - U[i]).
    const Q: [number, number, number, number][] = [];
    for (let i = k - p + 1; i <= k; i++) {
        const denom = U[i + p] - U[i];
        const alpha = denom === 0 ? 0 : (u - U[i]) / denom;
        const Hi = H[i];
        const Hi1 = H[i - 1];
        Q.push([
            alpha * Hi[0] + (1 - alpha) * Hi1[0],
            alpha * Hi[1] + (1 - alpha) * Hi1[1],
            alpha * Hi[2] + (1 - alpha) * Hi1[2],
            alpha * Hi[3] + (1 - alpha) * Hi1[3],
        ]);
    }

    // Splice the new control points into H. The Q array replaces
    // H[k-p+1..k] AND extends H by one entry (the last new Q sits
    // after the original H[k]).
    // Specifically: H_new = [H[0..k-p], Q[0], Q[1], ..., Q[p-1], H[k..]].
    const Hnew: [number, number, number, number][] = [];
    for (let i = 0; i <= k - p; i++) Hnew.push(H[i]);
    for (const q of Q) Hnew.push(q);
    for (let i = k; i < H.length; i++) Hnew.push(H[i]);
    // Mutate H to match Hnew.
    H.length = 0;
    for (const h of Hnew) H.push(h);

    // Insert u into U at position k+1.
    U.splice(k + 1, 0, u);
}

