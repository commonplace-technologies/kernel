/**
 * Which edges are the seam of a closed curved band (kept out of
 * `KernelTessellation.ts` so the tessellation cache can read the same
 * rule without importing the tessellation at run time).
 * @internal
 */
import type { HalfEdge } from './HalfEdgeMesh';

/**
 * The seam of a closed curved band (a cylinder's wall built from a
 * circle): an edge with the same curved face on both sides. It is a
 * real edge, kept for topology and picked like any other, but no crease
 * is there: the surface runs on smoothly across it. It is drawn as a
 * soft edge (hidden, or dashed where the style dashes soft edges), and
 * a renderer's profile line on the curved face marks the outline where
 * the seam would otherwise have stood in for it. A flat face with an edge
 * on both sides (a line across an opening, `HoleBridge`) is a drawn line
 * and stays hard.
 * @internal
 */
export function isClosedBandSeam(edge: HalfEdge): boolean {
    const face = edge.face;
    return !!face && face === edge.twin?.face && face.surface.kind !== 'planar';
}
