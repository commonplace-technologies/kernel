/**
 * The disc a bump or a through-cut starts from: a `host-patch` face
 * bounded by one full ring on its rail host (ADR-026 4c).
 *
 * Split out of `DevelopedDiscBump.ts` (which re-exports both names) so
 * that `DevelopedDiscThroughCut` can read a disc without importing the
 * bump, which imports the through-cut's drill frame (plan 132 W1: no
 * runtime import cycles in the kernel package).
 */

import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { isIntrinsicCircleTrim, surfaceTrimHostCache, type IntrinsicCircleTrim } from './EdgeCurve';
import { hasRails } from './FaceSurface';
import { railHostOf } from './RailHostView';

/**
 * A `host-patch` face bounded by ONE full ring self-loop on its rail host
 * — a `developed-arc`, or a `geodesic-circle` on a wall that does not
 * unroll (ADR-108 D7) — with no nested loops: the only shape the bump
 * takes.
 * @internal
 */
export interface DevelopedDisc {
    face: Face;
    /** The face whose RAILS give the surface: the rail host itself, or the
     * rail view of a `trimmed-rail` host (ADR-026 §G slice 4 — not a face
     * of the mesh; see `RailHostView`). Read the surface off this. */
    host: Face;
    /** The host AS A FACE OF THE MESH: what the disc's hole is in, what a
     * trim's cache is bound to, what a ray is cast against. The same
     * object as `host` unless the host is a `trimmed-rail` face. */
    meshHost: Face;
    trim: IntrinsicCircleTrim;
    /** The disc's own half of the ring (its outer loop). */
    edge: HalfEdge;
    /** The disc's current normal offset (0 for an imprint, `d` for a cap). */
    offset: number;
}

/**
 * The {@link DevelopedDisc} view of `face`, or `null` when it is not one.
 * The host comes from `mesh` when given (authoritative), else from the
 * trim's resolved-host cache.
 * @internal
 */
export function developedDiscOf(face: Face, mesh?: HalfEdgeMesh): DevelopedDisc | null {
    const s = face.surface;
    const edge = face.outerLoop;
    if (s.kind !== 'host-patch' || !edge || face.innerLoops.length > 0) return null;
    if (edge.next !== edge || !edge.twin || edge.twin.vertex !== edge.vertex) return null;
    const trim = edge.curve;
    if (!isIntrinsicCircleTrim(trim) || trim.hostFaceId !== s.hostFaceId) return null;
    const meshHost = mesh ? mesh.faces.get(s.hostFaceId) : surfaceTrimHostCache(trim);
    const host = railHostOf(meshHost);
    if (!meshHost || !host || !hasRails(host.surface)) return null;
    return { face, host, meshHost, trim, edge, offset: trim.offset ?? 0 };
}
