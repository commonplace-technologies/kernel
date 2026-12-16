/**
 * The seams of a folded net joined, closing it.
 *
 * A net folded up (`netVerb.foldUpNet`) brings each cut edge onto its
 * mate: two boundary edges, one on each of two faces, running opposite
 * ways between the same two points. Joining them is
 * `FaceWeld.weldFaces`'s edge onto edge: the corners at each end become
 * one vertex (each an open fan put in the other's gap, ADR-109), and the
 * two edges one edge whose halves are the two faces' own, so the shell
 * closes where every seam met. Nothing here moves a vertex: a seam whose
 * edges are apart by more than the weld band stays open.
 *
 * What is left open is reported edge by edge, each with the boundary
 * edge most likely to have been its mate (a boundary edge of another face
 * of nearly its length, running the other way, whose ends lie within
 * half its length of this one's) and how far apart they are, so a caller
 * can say which seam missed and by how much.
 * @internal
 */
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { weldFaces } from './FaceWeld';

/**
 * A boundary edge of the joined faces left open.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface OpenSeam {
    /** The open edge's half on its face. */
    readonly halfEdgeId: string;
    /** The face it bounds. */
    readonly faceId: string;
    /** The boundary half most likely to have been its mate, if any. */
    readonly mateHalfEdgeId: string | null;
    /** The larger of the two end-to-end distances to that mate. */
    readonly gap: number | null;
}

/**
 * What {@link joinSeams} did.
 * @internal
 */
export interface SeamJoinReport {
    /** Edge pairs made one edge. */
    joined: number;
    /** Vertices welded into another. */
    welds: number;
    /** Boundary edges of the faces still open, with their likely mates. */
    open: OpenSeam[];
}

/** Lengths within this fraction of each other may be a seam's two edges. */
const MATE_LENGTH_REL = 0.1;
/** A mate's ends lie within this fraction of the edge's length of its ends. */
const MATE_GAP_REL = 0.5;

const originOf = (h: HalfEdge): Vertex => h.twin!.vertex;
const isOpen = (h: HalfEdge): boolean => !!h.face && !!h.twin && !h.twin.face;

/**
 * Join the seams of `faces` that meet (see the module header). Changes
 * the mesh; throws what `weldFaces` throws (the caller puts the mesh
 * back).
 * @internal
 */
export function joinSeams(mesh: HalfEdgeMesh, faces: readonly Face[]): SeamJoinReport {
    const vertices = new Set<Vertex>();
    for (const f of faces) for (const v of mesh.getFaceVertices(f)) vertices.add(v);
    const report = weldFaces(mesh, { faces, vertices });
    const live = faces.filter((f) => mesh.faces.get(f.id) === f);
    return { joined: report.merges, welds: report.welds, open: openSeams(mesh, live) };
}

/**
 * The open boundary edges of `faces`, each with its likely mate.
 * @internal
 */
export function openSeams(mesh: HalfEdgeMesh, faces: readonly Face[]): OpenSeam[] {
    const open: HalfEdge[] = [];
    for (const f of faces) {
        for (const h of mesh.getFaceHalfEdges(f, 'outer')) if (isOpen(h)) open.push(h);
        for (let i = 0; i < f.innerLoops.length; i++) for (const h of mesh.getFaceHalfEdges(f, i)) if (isOpen(h)) open.push(h);
    }
    return open.map((h) => {
        const a = originOf(h).position, b = h.vertex.position;
        const length = a.distanceTo(b);
        let mate: HalfEdge | null = null;
        let gap = Infinity;
        for (const g of open) {
            if (g === h || g.face === h.face) continue;
            const ga = originOf(g).position, gb = g.vertex.position;
            if (Math.abs(ga.distanceTo(gb) - length) > MATE_LENGTH_REL * length) continue;
            const d = Math.max(a.distanceTo(gb), b.distanceTo(ga));
            if (d < gap) { gap = d; mate = g; }
        }
        const near = mate !== null && gap <= MATE_GAP_REL * length;
        return { halfEdgeId: h.id, faceId: h.face!.id, mateHalfEdgeId: near ? mate!.id : null, gap: near ? gap : null };
    });
}
