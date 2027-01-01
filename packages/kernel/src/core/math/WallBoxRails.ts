/**
 * The rails an Offset bump's side wall is boxed by when the intersection
 * solver reads it through its half-edges (`CurveSurfaceIntersection`'s
 * `railSurfaceOf`): https://github.com/commonplace-technologies/kernel/issues/729.
 * @internal
 */
import type { Vector3 } from './linear';
import type { Face } from '../half-edge/HalfEdgeMesh';
import { developedArcImplOrNull } from '../half-edge/DevelopedArcCore';
import type { RailPairValue } from './RailPairSurface';
import { railPoint } from './RailPairScale';
import { TOLERANCES } from './KernelTolerances';
import { TINY } from './tolerances/basis';

const INCIDENCE_REL = TOLERANCES.railSurfaceIncidenceRel;

/**
 * An Offset bump's side wall (rails = its two rims) read through its
 * half-edges is boxed by its rims' values (`trimRim.railsOfFace`), widened
 * by how far the two readings part at a sample of `u`, twice:
 * https://github.com/commonplace-technologies/kernel/issues/729. `undefined`
 * for any other wall, or one whose value does not read the same points.
 * @internal
 */
export function wallBoxRails(
    face: Face, r: { a: (u: number) => Vector3; b: (u: number) => Vector3 },
): { rails: RailPairValue; pad: number } | undefined {
    let rails: RailPairValue | null | undefined;
    try { rails = developedArcImplOrNull()?.trimRim.railsOfFace(face); } catch { return undefined; }
    if (!rails) return undefined;
    let apart = 0, size = 0;
    try {
        for (let i = 0; i <= 16; i++) {
            const pa = r.a(i / 16), pb = r.b(i / 16);
            apart = Math.max(apart, pa.distanceTo(railPoint(rails.railA, i / 16)), pb.distanceTo(railPoint(rails.railB, i / 16)));
            size = Math.max(size, pa.length(), pb.length());
        }
    } catch {
        return undefined;
    }
    // The rims read the mesh's points (`TrimRimRail.rimOf` checks them to a tenth of the incidence band).
    return apart <= INCIDENCE_REL * Math.max(size, TINY) ? { rails, pad: 2 * apart } : undefined;
}
