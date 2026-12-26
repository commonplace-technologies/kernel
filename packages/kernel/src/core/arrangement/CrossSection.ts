/**
 * A flat loop through the middle of a solid being drawn: the square
 * through an octahedron's equator, its corners joined by the edges of both
 * halves. A plane's arrangement sees only the plane, so the loop is a cell
 * like any other; the kernel's own face detection, which walks the edges
 * round each corner, never closes it. Made a face, it holds each of its
 * edges on the side a face of the solid needs, and the halves either side
 * of it can no longer close.
 *
 * What tells it apart: at its corners, edges of the geometry off the plane
 * run over the face it would make (their direction, projected into the
 * plane, points into the cell), from BOTH sides of the plane, at two
 * different corners at least. A face of a solid has the solid on one side
 * only: the slanted edges at a pyramid's base reach over the base from
 * above, none from below; an edge standing straight up from a corner (a
 * box's post), or one whose projection runs along the cell's own side,
 * points into no cell. A face crossing the loop at one corner (a wall a
 * triangle is drawn through) reaches over it from both sides there and
 * nowhere else: the loop is its own face, through the wall.
 */
import type { HalfEdge, HalfEdgeMesh, Vertex } from '../half-edge/HalfEdgeMesh';
import { collectVertexRing } from '../half-edge/VertexRing';
import { edgeStoresRadialRing } from '../half-edge/RadialRingCore';
import { cellContains, type Cell } from './Arrangement2D';
import type { Pt } from './predicates';
import { planeDistance, projectToPlane, type PlaneFrame } from './PlanarClusters';
import { ANGULAR_RESOLUTION } from '../math/tolerances/basis';
import { CROSS_SECTION_PROBE_FRACTION } from '../math/tolerances/other';
import { hypot2 } from '../math/hypot';
import * as libm from '../math/fdlibm';

/** How far into the cell an edge's projected direction is probed (a fraction of its shortest side). */
const PROBE_FRACTION = CROSS_SECTION_PROBE_FRACTION;
/**
 * The turn either side of the projected direction that must also point
 * into the cell: a direction along the cell's own side (the projection of
 * an edge square to that side) is on its outline, and the rounding of the
 * projection decides nothing.
 */
const PROBE_TURN = ANGULAR_RESOLUTION;

/** The shortest side of a polygon. */
function shortestSide(poly: readonly Pt[]): number {
    let out = Infinity;
    for (let i = 0; i < poly.length; i++) {
        const a = poly[i];
        const b = poly[(i + 1) % poly.length];
        const d = hypot2(b.x - a.x, b.y - a.y);
        if (d > 0) out = Math.min(out, d);
    }
    return out;
}

/**
 * Would a face on `cell` (in `frame`'s plane, its outline through
 * `corners`) cut through a solid: do edges off the plane reach over it
 * from both sides? `tol` is the plane's distance tolerance.
 * @internal
 */
export function cellCutsThroughSolid(
    mesh: HalfEdgeMesh, frame: PlaneFrame, cell: Cell, corners: Iterable<Vertex>, tol: number,
): boolean {
    if (cell.pieces) return false;
    const side = shortestSide(cell.outer);
    if (!Number.isFinite(side)) return false;
    const reach = side * PROBE_FRACTION;
    const bound = mesh.loopWalkBound();
    // The corners an edge reaches over the cell from, above and below.
    const above = new Set<Vertex>();
    const below = new Set<Vertex>();
    const cos = libm.cos(PROBE_TURN);
    const sin = libm.sin(PROBE_TURN);
    // (The edge of a sheet passing through the plane: no solid's, whose
    // faces the plane meets only on the cell's outline.)
    const ofSheetThrough = (h: HalfEdge): boolean => {
        const on = h.face && h.twin!.face ? null : h.face ?? h.twin!.face;
        if (!on || edgeStoresRadialRing(h)) return false;
        const offs = mesh.getFaceVertices(on).map((p) => planeDistance(frame, p.position));
        return Math.min(...offs) < -tol && Math.max(...offs) > tol;
    };
    for (const v of corners) {
        const at = projectToPlane(frame, v.position);
        const level = planeDistance(frame, v.position);
        let ring;
        try {
            ring = collectVertexRing(v, bound, 'cellCutsThroughSolid');
        } catch {
            return false;
        }
        for (const h of ring) {
            const w = h.vertex.position;
            const off = planeDistance(frame, w) - level;
            if (Math.abs(off) <= tol || ofSheetThrough(h)) continue;
            const q = projectToPlane(frame, w);
            const len = hypot2(q.x - at.x, q.y - at.y);
            // (Straight up from the corner: over no cell.)
            if (len <= tol) continue;
            const dx = ((q.x - at.x) / len) * reach;
            const dy = ((q.y - at.y) / len) * reach;
            const into = (s: number): boolean =>
                cellContains(cell, { x: at.x + dx * cos - dy * s, y: at.y + dx * s + dy * cos });
            if (!into(sin) || !into(-sin)) continue;
            (off > 0 ? above : below).add(v);
        }
    }
    for (const a of above) for (const b of below) if (a !== b) return true;
    return false;
}
