/**
 * The planes beside a flat face pushed past an event of its slide, and how
 * its corners move along them (`OffsetPastEvent`, `HoledGrowth`).
 * @internal
 */
import type { Face, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { flatFaceNormal } from '../half-edge/FaceRegion';
import { roundedFacePlane } from '../half-edge/FaceFlatness';
import type { Vector3 } from '../math/linear';
import { TOLERANCES } from '../math/KernelTolerances';

/**
 * A plane `n · p = d`, `n` of unit length.
 * @internal
 */
export interface Plane { readonly n: Vector3; readonly d: number }

/**
 * The plane a flat face beside the pushed one holds, and how far off it the
 * face's corners stand; `null` for a face that is not flat.
 * @internal
 */
export function besidePlane(mesh: HalfEdgeMesh, f: Face): Plane & { readonly off: number } | null {
    const n = flatFaceNormal(mesh, f)?.normalize();
    return n ? { n, d: n.dot(mesh.getFaceVertices(f, 'outer')[0].position), off: 0 } : roundedFacePlane(mesh, f);
}

/**
 * How a corner between two sides moves for each unit along `normal`: on the
 * line they meet in, or straight on in the plane they share; `null` for
 * neither.
 * @internal
 */
export function cornerRate(a: Plane, b: Plane, normal: Vector3): Vector3 | null {
    if (a.n.dot(b.n) >= TOLERANCES.coplanarNormalDot) {
        const lean = a.n.dot(normal);
        const across = 1 - lean * lean;
        return across < TOLERANCES.planeResolveMinDet ? null : normal.clone().addScaledVector(a.n, -lean).divideScalar(across);
    }
    const line = a.n.clone().cross(b.n);
    const along = line.dot(normal);
    return Math.abs(along) < TOLERANCES.planeResolveMinDet ? null : line.divideScalar(along);
}
