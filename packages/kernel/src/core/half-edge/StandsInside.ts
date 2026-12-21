/**
 * A face standing on another along free edges of its own (the commit
 * imprint's test, moved out of `CommitImprint.ts`).
 * @internal
 */
import type { Vector3 } from '../math/linear';
import { TOLERANCES } from '../math/KernelTolerances';
import { activeWeldTolerance } from './Cutter';
import { faceSize, outlineDistance } from './FaceOutlineMeasure';
import { flatFaceNormal } from './FaceRegion';
import type { Face, HalfEdgeMesh } from './HalfEdgeMesh';
import { edgeStoresRadialRing } from './RadialRingCore';

/**
 * Does flat `face` meet flat `host`'s plane only along free straight edges
 * of its own that lie wholly inside `host` (off its outline)? `face` then
 * lies on one side of the plane, touching `host` along those edges.
 * @internal
 */
export function standsInside(
    mesh: HalfEdgeMesh, face: Face, host: Face, closed: (f: Face) => boolean,
    normalOf: (f: Face) => Vector3 | null = (f) => flatFaceNormal(mesh, f),
): boolean {
    // A face of a closed shell has no free side to stand on.
    if (!face.outerLoop || !host.outerLoop || closed(face)) return false;
    const n = normalOf(host);
    const m = normalOf(face);
    if (!n || !m || n.clone().cross(m).length() <= TOLERANCES.sinThetaDegeneracy) return false;
    const tol = activeWeldTolerance() * Math.max(1, faceSize(mesh, host));
    const o0 = host.outerLoop.vertex.position;
    const height = (p: Vector3) => p.clone().sub(o0).dot(n);
    const ring = mesh.getFaceHalfEdges(face, 'all');
    const onPlane = (p: Vector3) => Math.abs(height(p)) <= tol;
    let above = false, below = false, feet = 0;
    for (const g of ring) {
        const p = g.twin?.vertex.position, q = g.vertex.position;
        if (!p) return false;
        const h = height(q);
        if (h > tol) above = true;
        else if (h < -tol) below = true;
        if (!onPlane(p) || !onPlane(q)) continue;
        // A foot is a free side of `face`: an edge another face also uses
        // (a wall's top on a solid's lid) is the other face's to meet.
        if (g.curve.type !== 'line' || g.twin!.face || edgeStoresRadialRing(g)) return false;
        for (const x of [p, q, p.clone().lerp(q, 0.5)]) {
            if (outlineDistance(mesh, host, x) <= tol || !mesh.pointInFaceTrimmed(x, host, tol)) return false;
        }
        feet++;
    }
    return feet > 0 && !(above && below);
}
