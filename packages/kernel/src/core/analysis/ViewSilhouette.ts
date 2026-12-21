/**
 * The exact silhouettes of a view drawing's developable faces
 * (`ViewDrawing.ts`): on a rail-pair face whose rulings are straight and
 * whose normal is constant along each ruling (a cylinder, a cone, a
 * developable sweep), the silhouette seen along `forward` is a set of
 * whole rulings, the ones where the normal is square to the view. Each is
 * found by bisection on the sign of `N(u) · forward` along the rails and
 * drawn as the straight line it is, not the tessellation's nearest chord.
 * @internal
 */
import type { Face, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { hasRails } from '../half-edge/FaceSurface';
import { normalAt, resolveRailBFlip } from '../half-edge/RuledSurface';
import { sampleHalfEdgeAtParameters } from '../half-edge/EdgeTessellation';
import { ANGULAR_RESOLUTION, PARAM_RESOLUTION } from '../math/tolerances/basis';
import type { ViewVec } from './ViewGeometry';
import type { Point3 } from '../half-edge/KernelQuery';

/**
 * A silhouette ruling: its two ends on the rails, in model space.
 * @internal
 */
export interface SilhouetteRuling {
    a: Point3;
    b: Point3;
}

/** Samples along the rails a sign change is looked for between. */
const SAMPLES = 96;

/**
 * The silhouette rulings of `face` seen along `forward`, or `null` when
 * the face has no rails, or a ruling the view grazes is twisted (its
 * normal turns along it, so the silhouette is a curve across the rulings,
 * which the tessellation draws).
 * @internal
 */
export function silhouetteRulings(mesh: HalfEdgeMesh, face: Face, forward: ViewVec): SilhouetteRuling[] | null {
    const s = face.surface;
    if (!s || !hasRails(s)) return null;
    const { railA, railB } = s;
    if (railA.face !== face || railB.face !== face) return null;
    const g = (u: number, v = 0.5): number => {
        const n = normalAt(mesh, face, u, v);
        return n.x * forward[0] + n.y * forward[1] + n.z * forward[2];
    };
    const flipB = resolveRailBFlip(railA, railB);
    const roots: number[] = [];
    let u0 = 0, g0 = g(0);
    if (Math.abs(g0) <= ANGULAR_RESOLUTION) roots.push(0);
    for (let i = 1; i <= SAMPLES; i++) {
        const u1 = i / SAMPLES, g1 = g(u1);
        if (Math.abs(g1) <= ANGULAR_RESOLUTION) roots.push(u1);
        else if (Math.abs(g0) > ANGULAR_RESOLUTION && Math.sign(g0) !== Math.sign(g1)) {
            let lo = u0, hi = u1, glo = g0;
            while (hi - lo > PARAM_RESOLUTION) {
                const mid = (lo + hi) / 2, gm = g(mid);
                if (Math.sign(gm) === Math.sign(glo)) { lo = mid; glo = gm; } else hi = mid;
            }
            roots.push((lo + hi) / 2);
        }
        u0 = u1; g0 = g1;
    }
    const out: SilhouetteRuling[] = [];
    for (const u of roots) {
        // A false root (the normal's orientation flipped, not the surface
        // turning) or a twisted ruling: no straight silhouette here.
        if (Math.abs(g(u)) > ANGULAR_RESOLUTION) return null;
        if (Math.abs(g(u, 0)) > ANGULAR_RESOLUTION || Math.abs(g(u, 1)) > ANGULAR_RESOLUTION) return null;
        const a = sampleHalfEdgeAtParameters(railA, [u])[0];
        const b = sampleHalfEdgeAtParameters(railB, [flipB ? 1 - u : u])[0];
        out.push({ a: [a.x, a.y, a.z], b: [b.x, b.y, b.z] });
    }
    return out;
}
