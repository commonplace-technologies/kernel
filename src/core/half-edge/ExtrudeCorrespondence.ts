/**
 * Which top vertex of an `extrudeFace` is which corner of the profile.
 *
 * Sweep, Revolve and Loft build a tube by extruding the cap again and
 * again and moving each new top vertex onto the next placement of the
 * profile. `extrudeFace` returns its top vertices in the order of the
 * cap's own loop walk (`getFaceVertices(face, 'outer')`), and the cap it
 * makes starts its loop at its first top edge, whose destination is the
 * SECOND top vertex. So from the second extrude on, the returned order
 * is the profile order turned one corner further at every step, and
 * moving `topVertices[j]` onto profile corner `j` twisted every quad of
 * every strip after the first (found 2026-10-15, measuring a sweep's
 * volume against Pappus's theorem; validator-clean, since the twist is
 * geometric).
 *
 * @internal
 */
import type { Vertex } from './HalfEdgeMesh';

/**
 * The top vertices of an extrude, in PROFILE order: `profile[j]` is the
 * cap vertex that is profile corner `j`, `sourceVerts` the cap's loop
 * walk as `extrudeFace` read it (taken just before the call), and
 * `topVertices[k]` the top vertex raised from `sourceVerts[k]`.
 *
 * @internal
 */
export function topVerticesInProfileOrder(
    profile: readonly Vertex[],
    sourceVerts: readonly Vertex[],
    topVertices: readonly Vertex[],
    site: string,
): Vertex[] {
    const at = new Map<Vertex, number>();
    sourceVerts.forEach((v, k) => at.set(v, k));
    return profile.map((v, j) => {
        const k = at.get(v);
        if (k === undefined || !topVertices[k]) {
            throw new Error(`${site}: profile corner ${j} is not on the cap that was extruded. Topology drifted unexpectedly.`);
        }
        return topVertices[k];
    });
}
