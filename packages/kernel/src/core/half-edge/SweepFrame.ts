/**
 * A sweep's station frame and the profile's authoring basis (ADR-107):
 * {@link fixedUpFrame} and {@link computeProfileBasis}.
 *
 * Out of `Sweep.ts` (which re-exports them) so `SweepExact.ts` reads them
 * without importing `Sweep.ts` back (plan 132 W1: no runtime import cycles
 * in the kernel package).
 */
import { Vector3 } from '../math/linear';
import type { HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { TOLERANCES } from '../math/KernelTolerances';
import { isUnitLengthNormal } from './FaceDetection';
import type { Frame } from './Sweep';

const WORLD_Z = new Vector3(0, 0, 1);
const WORLD_X = new Vector3(1, 0, 0);

/**
 * Build a **fixed-up frame** at a path station from the station point and
 * the path tangent. forward = tangent; up = world-Z; right =
 * normalize(up × forward); up = normalize(forward × right) (re-orthogonalized
 * so the triad is exactly orthonormal even when the tangent is not
 * perpendicular to world-Z).
 *
 * **Vertical-tangent singularity guard:** when `|forward · worldZ| ≈ 1` the
 * cross product `up × forward` collapses, so the up reference falls back to
 * world-X (the standard degenerate-up handling for a fixed-up frame).
 * @internal
 */
export function fixedUpFrame(origin: Vector3, tangent: Vector3, reference: Vector3 = WORLD_Z): Frame {
    const forward = tangent.clone().normalize();
    // Choose the up reference: world-Z (or the caller's), unless the tangent
    // is (near-)parallel to it, in which case world-X.
    const upRef =
        Math.abs(forward.dot(reference)) > (1 - TOLERANCES.tangentParallelism) * reference.length()
            ? WORLD_X.clone()
            : reference.clone();
    const right = new Vector3().crossVectors(upRef, forward);
    if (right.lengthSq() < TOLERANCES.minWeight) {
        // Defensive: upRef still parallel to forward (should not happen given
        // the guard above). Pick any perpendicular.
        right.crossVectors(WORLD_X, forward);
        if (right.lengthSq() < TOLERANCES.minWeight) right.crossVectors(new Vector3(0, 1, 0), forward);
    }
    right.normalize();
    const up = new Vector3().crossVectors(forward, right).normalize();
    return { origin: origin.clone(), right, up, forward };
}

/**
 * The profile's authoring frame: its centroid + Newell-normal + an in-plane
 * basis. The sweep maps each profile vertex's local 2D coordinates
 * `(a = (p − C)·u, b = (p − C)·v)` into a station frame's `(right, up)`
 * plane, so the profile's NORMAL lands on the station's `forward` (the path
 * tangent) — i.e. the profile faces along the path, like a cross-section.
 * @internal
 */
export interface ProfileBasis {
    centroid: Vector3;
    u: Vector3;
    v: Vector3;
}

/**
 * Compute the profile's authoring basis from its outer-loop vertices.
 * `u` is the first non-degenerate edge direction projected into the profile
 * plane; `v = normal × u`. The profile normal comes from
 * `mesh.computePathNormal` (the canonical Newell normal).
 * @internal
 */
export function computeProfileBasis(
    mesh: HalfEdgeMesh,
    profileVerts: Vertex[],
): ProfileBasis {
    const centroid = new Vector3();
    for (const vtx of profileVerts) centroid.add(vtx.position);
    centroid.divideScalar(profileVerts.length);

    const normal = mesh.computePathNormal(profileVerts);
    // `computePathNormal` returns a unit vector or, for a degenerate loop,
    // the raw sub-floor Newell vector, which on a large profile can be far
    // above any absolute floor: test the unit band (ADR-083 Note S).
    if (!isUnitLengthNormal(normal.lengthSq())) {
        throw new Error(
            'sweepProfileAlongPath: profile is degenerate (collinear / ' +
            'zero-area); cannot derive a profile normal.',
        );
    }
    normal.normalize();

    // In-plane u: first profile edge direction with its normal component
    // removed. Fall back to any axis not parallel to the normal.
    let u = new Vector3();
    for (let i = 0; i < profileVerts.length; i++) {
        const a = profileVerts[i].position;
        const b = profileVerts[(i + 1) % profileVerts.length].position;
        const dir = b.clone().sub(a);
        dir.addScaledVector(normal, -dir.dot(normal)); // project into plane
        if (dir.lengthSq() > TOLERANCES.inPlaneProjectionLengthSq) {
            u = dir.normalize();
            break;
        }
    }
    if (u.lengthSq() < TOLERANCES.zeroVectorLength) {
        const seed = Math.abs(normal.dot(WORLD_X)) < 0.9 ? WORLD_X : WORLD_Z;
        u = seed.clone().addScaledVector(normal, -seed.dot(normal)).normalize();
    }
    const v = new Vector3().crossVectors(normal, u).normalize();
    return { centroid, u, v };
}
