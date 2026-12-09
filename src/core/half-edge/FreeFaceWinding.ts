/**
 * The winding of a face a draw closes with no face across any of its
 * edges: away from the geometry it is joined to.
 *
 * Such a face takes its winding from whatever closed it (the direction
 * the closing edge was drawn in, or the normal of the plane whose
 * arrangement filled it). Two faces of one solid closed that way can face
 * opposite ways round it, and then a face between them needs a half-edge
 * one of them already holds: it cannot close (`SheetReorientation.ts`
 * turns a sheet over to let it only when a loop through a new edge needs
 * it, so a face whose edges were all drawn earlier stays blocked). Wound
 * away from the centroid of the vertices joined to it, every such face of
 * a convex solid faces out, as its neighbors will. That holds for a face
 * that meets others only at corners (a cuboctahedron's triangles, drawn
 * before its squares): it is turned over too.
 *
 * A face whose joined vertices lie in its own plane (a rectangle on the
 * ground, a floor drawn first) keeps its winding.
 */
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { Vector3 } from '../math/linear';
import { collectVertexRing } from './VertexRing';
import { flatFaceNormal } from './FaceRegion';
import { planarityBand, scaleFor } from '../math/ScaleRelativeTolerance';
import { getPlanarityRel } from './useExactTopology';
import { reverseFreeSheet } from './MeshReverse';

/** Vertices visited for the centroid before giving up (the face keeps its winding). */
const CENTROID_BUDGET = 4000;

/** The centroid of the vertices joined to `start` by edges, or `null` past the budget. */
function joinedCentroid(mesh: HalfEdgeMesh, start: Vertex): Vector3 | null {
    const bound = mesh.loopWalkBound();
    const seen = new Set<Vertex>([start]);
    const queue: Vertex[] = [start];
    const sum = new Vector3();
    while (queue.length > 0) {
        const v = queue.pop()!;
        sum.add(v.position);
        if (!v.halfEdge) continue;
        for (const h of collectVertexRing(v, bound, 'freeFaceWinding')) {
            if (seen.has(h.vertex)) continue;
            if (seen.size >= CENTROID_BUDGET) return null;
            seen.add(h.vertex);
            queue.push(h.vertex);
        }
    }
    return sum.multiplyScalar(1 / seen.size);
}

/**
 * Turn over each face on a side of `drawn` that has no face across any
 * edge and faces the geometry it is joined to.
 * @internal
 */
export function windFreeFacesAway(mesh: HalfEdgeMesh, drawn: readonly HalfEdge[]): void {
    // The faces the draw closed, and those at its ends: a face closed
    // earlier on its own, now joined to more by the draw.
    const faces = new Set<Face>();
    const bound = mesh.loopWalkBound();
    for (const h of drawn) {
        if (mesh.halfEdges.get(h.id) !== h) continue;
        for (const side of [h, h.twin]) if (side?.face) faces.add(side.face);
        for (const v of [h.vertex, h.twin?.vertex]) {
            if (!v?.halfEdge) continue;
            for (const r of collectVertexRing(v, bound, 'freeFaceWinding')) {
                if (r.face) faces.add(r.face);
                if (r.twin?.face) faces.add(r.twin.face);
            }
        }
    }
    for (const f of faces) {
        if (!mesh.faces.has(f.id) || !f.outerLoop || f.innerLoops.length > 0) continue;
        const loop = mesh.getFaceHalfEdges(f);
        if (loop.some((h) => h.twin?.face)) continue;
        const n = flatFaceNormal(mesh, f);
        if (!n) continue;
        const corners = loop.map((h) => h.vertex.position);
        const c = joinedCentroid(mesh, loop[0].vertex);
        if (!c) continue;
        const toward = c.sub(corners[0]).dot(n);
        const band = planarityBand(scaleFor(corners), getPlanarityRel());
        if (toward > band) reverseFreeSheet(mesh, f, turnsAtCorners(mesh, f, loop, band));
    }
}

/**
 * Whether `f` (a face with no face across any edge, `loop` its
 * half-edges) may be turned over where it meets other faces at a corner:
 * only where nothing at that corner but faces (no line), and no edge of
 * `f` there lies in the plane of another face at it (a wall standing on a
 * ground face, its foot along the ground: turned over, the corner's ring
 * would keep the wall's place but not its sense). A cuboctahedron's
 * triangles, drawn before its squares, meet that way, and must be turned
 * to face out for the squares between them to close.
 */
function turnsAtCorners(mesh: HalfEdgeMesh, f: Face, loop: readonly HalfEdge[], band: number): boolean {
    const bound = mesh.loopWalkBound();
    for (const h of loop) {
        const v = h.vertex;
        const ring = collectVertexRing(v, bound, 'freeFaceWinding');
        const others = new Set<Face>();
        for (const r of ring) {
            if (!r.face && !r.twin?.face) return false;
            for (const g of [r.face, r.twin?.face]) if (g && g !== f) others.add(g);
        }
        if (others.size === 0) continue;
        const own = ring.filter((r) => r.face === f || r.twin?.face === f);
        for (const g of others) {
            const n = flatFaceNormal(mesh, g);
            if (!n) return false;
            // The ring's members leave `v`: an edge of `f` from `v` along g's plane.
            if (own.some((r) => Math.abs(r.vertex.position.clone().sub(v.position).dot(n)) <= band)) return false;
        }
    }
    return true;
}
