/**
 * NonDegenerateTriple — selection of a non-collinear reference corner
 * triple from a loop's vertex positions, for the ADR-083 exact-sign
 * planarity gates.
 *
 * `orient3d(a, b, c, p)` is identically ±0 for EVERY `p` when its
 * reference triple `(a, b, c)` is collinear (two dependent rows in the
 * determinant), so an exact-sign coplanarity gate seeded blindly with a
 * loop's first three vertices silently accepts ANY loop whose leading
 * corners happen to be collinear — e.g. a T-vertex introduced by
 * `splitEdge` or the ADR-083 Family-4 edge-interior weld. Every consumer
 * of `orient3d` as a coplanarity oracle must therefore pick its
 * reference triple with the same scale-invariant `sin(θ)` degeneracy
 * walk `PlanarPolicy.facePlane` uses. This module is that walk,
 * extracted so the gates cannot drift.
 *
 * @see ADR-083
 */

import { Vector3 } from './linear';
import { TOLERANCES } from './KernelTolerances';
import { orient3d } from './ExactPredicates';
import { facePlanarityBand, scaleFor } from './ScaleRelativeTolerance';

/**
 * Select the first non-degenerate corner triple `(p0, pᵢ, pᵢ₊₁)` from
 * `positions`: anchor at `positions[0]`, walk `i = 1…`, and accept the
 * first consecutive pair whose edges from the anchor clear the
 * scale-invariant `sin(θ) > TOLERANCES.sinThetaDegeneracy` collinearity
 * check (the `PlanarPolicy.facePlane` walk; see ADR-041 for the
 * dimensional discipline — `sin(θ) = |e₁ × e₂| / (|e₁|·|e₂|)` is
 * dimensionless, so the threshold is not a length tolerance).
 *
 * Returns the three positions BY REFERENCE (callers must not mutate),
 * or `null` when no such triple exists — the loop is collinear /
 * degenerate and defines no reference plane, so callers must fall back
 * to a distance-band-only planarity check (or, where the legacy
 * behavior treated a degenerate loop as trivially planar, keep that
 * verdict explicitly).
 * @internal
 */
export function selectNonDegenerateTriple(
    positions: readonly Vector3[],
): [Vector3, Vector3, Vector3] | null {
    if (positions.length < 3) return null;
    const p0 = positions[0];
    for (let i = 1; i < positions.length - 1; i++) {
        const e1 = new Vector3().subVectors(positions[i], p0);
        const e2 = new Vector3().subVectors(positions[i + 1], p0);
        const e1Len = e1.length();
        const e2Len = e2.length();
        if (e1Len < TOLERANCES.zeroVectorLength || e2Len < TOLERANCES.zeroVectorLength) continue;
        const sinTheta = new Vector3().crossVectors(e1, e2).length() / (e1Len * e2Len);
        if (sinTheta > TOLERANCES.sinThetaDegeneracy) {
            return [p0, positions[i], positions[i + 1]];
        }
    }
    return null;
}

/**
 * Select a reference triple that is safe to use as an EXACT coplanarity
 * oracle for points beyond the loop's own corners: a non-degenerate
 * triple (see {@link selectNonDegenerateTriple}) returned only when EVERY
 * position of the loop is exactly coplanar with it (`orient3d === 0`).
 *
 * Why the extra condition. A non-degenerate triple only has to clear
 * `sin(θ) > TOLERANCES.sinThetaDegeneracy` (1e-9), so a NEAR-collinear
 * leading triple is accepted — and its plane can be arbitrarily steep
 * against the face's actual plane. Corners `(0,0,0) (1,0,0) (2,0,0.001)`
 * span the plane `y = 0`, perpendicular to a pentagon lying in `z ≈ 0`.
 * An `orient3d === 0` skip against that plane is exact relative to the
 * WRONG plane: `(0.5, 0, -500)` sits exactly on it, so a gate that
 * short-circuits its distance band on the exact zero accepts a point 500
 * units off a 2 × 2 face (observed 2026-09-16, surfaced earlier).
 *
 * When every corner is exactly on the triple's plane, that plane IS the
 * loop's plane, so the exact-zero verdict is sound for any point. When
 * the loop is not exactly planar, no exact plane exists and callers must
 * decide every point with the distance band against their fitted plane
 * (the Newell / passed-in normal).
 *
 * Returns `null` for a collinear loop, and for a loop that is not exactly
 * planar. Positions are returned by reference (callers must not mutate).
 * @internal
 */
export function selectExactPlaneTriple(
    positions: readonly Vector3[],
): [Vector3, Vector3, Vector3] | null {
    const tri = selectNonDegenerateTriple(positions);
    if (tri === null) return null;
    for (const p of positions) {
        if (orient3d(tri[0], tri[1], tri[2], p) !== 0) return null;
    }
    return tri;
}

/**
 * Select a WELL-CONDITIONED corner triple whose plane is a sound fitted
 * reference plane for the loop: two corners realizing (approximately)
 * the loop's diameter, plus the corner farthest from the line through
 * them. Returned in loop order, so a convex loop's triple winds with it.
 *
 * Why not {@link selectNonDegenerateTriple}. That walk takes the FIRST
 * triple clearing `sin(θ) > TOLERANCES.sinThetaDegeneracy` (1e-9), which
 * says the triple is not collinear, not that its plane is the loop's: a
 * near-collinear lead `(0,0,0) (1,0,0) (2,0,0.001)` spans `y = 0`,
 * perpendicular to a pentagon lying in `z ≈ 0`, so an in-plane corner
 * `(2,2,0)` measures 2 units "off plane". Maximizing the triangle's
 * height over the diameter pair ties the tilt of the triple's plane to
 * the loop's own non-planarity: if every corner is within `d` of some
 * plane, every corner is within `O(d · D / w)` of the triple's plane,
 * where `D` is the loop's diameter and `w` its width across the diameter
 * line — `O(d)` for any face that is not a sliver, instead of unbounded.
 *
 * Corner-spanned rather than a Newell / centroid fit on purpose: the
 * measured deviation stays "corner off the plane of other corners", so a
 * quad with one corner nudged by `h` still reads `≈ h` (a least-squares
 * plane would split it to `≈ h/4` and silently move every legacy
 * planarity threshold), and the exact-arithmetic triple stays available
 * to callers. Farthest-point selection is `O(n)`.
 *
 * Returns `null` when the loop has fewer than three positions or is
 * collinear — every corner within `TOLERANCES.sinThetaDegeneracy × |ij|`
 * of the diameter line (a dimensionless test; see ADR-041). Positions
 * are returned by reference (callers must not mutate).
 * @internal
 */
export function selectWellConditionedTriple(
    positions: readonly Vector3[],
): [Vector3, Vector3, Vector3] | null {
    const n = positions.length;
    if (n < 3) return null;
    const farthestFrom = (q: Vector3): number => {
        let best = 0;
        let bestD = -1;
        for (let m = 0; m < n; m++) {
            const d = positions[m].distanceToSquared(q);
            if (d > bestD) { bestD = d; best = m; }
        }
        return best;
    };
    const i = farthestFrom(positions[0]);
    const j = farthestFrom(positions[i]);
    const base = new Vector3().subVectors(positions[j], positions[i]);
    const baseLen = base.length();
    if (baseLen < TOLERANCES.zeroVectorLength) return null;
    const cross = new Vector3();
    const rel = new Vector3();
    let k = -1;
    let bestArea = -1;
    for (let m = 0; m < n; m++) {
        const area = cross.crossVectors(base, rel.subVectors(positions[m], positions[i])).lengthSq();
        if (area > bestArea) { bestArea = area; k = m; }
    }
    // Height of the farthest corner over the diameter line, relative to
    // the diameter: dimensionless, so the same threshold at every scale.
    const height = Math.sqrt(bestArea) / baseLen;
    if (!(height / baseLen > TOLERANCES.sinThetaDegeneracy)) return null;
    const [a, b, c] = [i, j, k].sort((x, y) => x - y);
    return [positions[a], positions[b], positions[c]];
}

/**
 * Do a face's corners lie in one plane, the way the kernel reads a
 * `ruled` quad between straight rails as flat (`isEffectivelyPlanar`)?
 * Fewer than four corners pass; a line-like boundary does not.
 *
 * The plane is fitted through a WELL-CONDITIONED corner triple
 * ({@link selectWellConditionedTriple}), not blindly the first three: a
 * near-collinear lead such as `(0,0,0) (1,0,0) (2,0,0.001)` spans `y = 0`
 * under a face in `z ≈ 0` and called a flat face curved (ADR-083 §Family
 * 1; R3 fuzz seed 63971592's silent top-face kill). The verdict is
 * the scale-relative band (`facePlanarityBand`, the face's OWN extent,
 * operand-first, D2) or, failing that, every corner exactly coplanar
 * ({@link selectExactPlaneTriple}): the cheap half first, since
 * the compose converter asks it per face.
 *
 * It reads positions only, so a `trimmed-rail` piece of such a quad can
 * be read on its rails' ends the way the uncut face was on its corners
 * (`PaperCertificate`: a cut keeps its certificate). `atLeast` widens the
 * band (an exact Boolean's weld, `ExactBoolean`).
 * @internal
 */
export function cornersEffectivelyPlanar(positions: readonly Vector3[], atLeast = 0): boolean {
    if (positions.length < 4) return true;
    const triple = selectWellConditionedTriple(positions);
    if (triple === null) return false;
    const [p0, p1, p2] = triple;
    const n = new Vector3().subVectors(p1, p0).cross(new Vector3().subVectors(p2, p0)).normalize();
    const band = Math.max(atLeast, facePlanarityBand(scaleFor(positions), TOLERANCES.facePlanarity, TOLERANCES.facePlanarity));
    const withinBand = positions.every((p) => Math.abs((p.x - p0.x) * n.x + (p.y - p0.y) * n.y + (p.z - p0.z) * n.z) <= band);
    return withinBand || selectExactPlaneTriple(positions) !== null;
}
