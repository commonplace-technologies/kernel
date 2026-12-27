/**
 * The tip of a tongue, cut off. Where the two faces at a tolerant edge
 * leave the pushed face's sweep at a shallow angle, the sweep's wall cuts
 * them along two curves that near one another toward the edge. On the
 * solid with the edge both stop where they reach its tolerance, at one
 * corner, and the edge goes on from there. On the other solid they run on,
 * a fraction of the tolerance apart, until they meet: a tongue of that wall,
 * whose tip has two sides where the first solid has one edge (ABC 0007
 * 00072291: 9.6e-6 long and 9.8e-7 wide, at an edge of tolerance 1.1e-6).
 *
 * The tip is cut off across the two points that are the one corner there,
 * which become one, and what is left of it is a hair face, folded into the
 * side that has a partner (`HairFaceFold.ts`).
 * @internal
 */
import type { HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { dropTipFace } from './HairFaceFold';
import { contractEdge } from './SeamStubContract';
import { vertexBand } from './TouchBand';

/** Surfaces that are the same on either side of a cut: they do not hold the face's own edges. */
const KEPT_KINDS: ReadonlySet<string> = new Set(['planar', 'trimmed-patch', 'trimmed-rail']);

const lengthOf = (h: HalfEdge): number => h.vertex.position.distanceTo(h.twin!.vertex.position);

/**
 * Cut off the tip each of `lonely` (seams of `mesh` without a partner) is
 * a side of, where the tip's other side is one of `paired` and both start
 * within the band of one end of `others`, the other operand's partnered
 * seams. Returns how many went.
 * @internal
 */
export function cutTongueTips(
    mesh: HalfEdgeMesh, lonely: readonly HalfEdge[], paired: readonly HalfEdge[], others: readonly HalfEdge[], tol: number,
): number {
    if (lonely.length === 0) return 0;
    const partnered = new Set<HalfEdge>(paired.flatMap((h) => (h.twin ? [h, h.twin] : [h])));
    const corners = [...new Set<Vertex>(others.flatMap((h) => (h.twin ? [h.vertex, h.twin.vertex] : [h.vertex])))];
    const lone = new Set<HalfEdge>(lonely);
    let n = 0;
    for (const l of lonely) {
        for (const h of [l, l.twin]) {
            if (!h?.face || !h.twin || mesh.halfEdges.get(h.id) !== h || !KEPT_KINDS.has(h.face.surface.kind)) continue;
            // The tip's point is at either end of `h`; its other side starts there.
            const tip = [h.prev, h.next].flatMap((side) => {
                if (!side?.twin || !partnered.has(side)) return [];
                const [drop, keep] = side === h.prev ? [h.vertex, side.twin.vertex] : [h.twin!.vertex, side.vertex];
                const at = drop === keep ? undefined : corners.find((v) => [keep, drop].every((x) => x.position.distanceTo(v.position) <= tol + vertexBand(v)));
                // No tip where it is no longer than it is wide.
                return at && lengthOf(h) > keep.position.distanceTo(drop.position) ? [{ keep, drop, at }] : [];
            })[0];
            if (!tip) continue;
            const face = h.face, surface = face.surface, chord = mesh.splitFace(face, tip.keep, tip.drop);
            const rest = [chord, chord.twin!].find((x) => x.face !== h.face)?.face;
            for (const f of [rest, h.face]) if (f) f.surface = surface;
            // Where one face lies on both sides of the tip, it takes the tip in; the chord then goes either way.
            for (const x of rest ? [chord, chord.twin!] : []) if (mesh.getFaceHalfEdges(x.face!).length === 3 && dropTipFace(mesh, x)) break;
            if (rest && contractEdge(mesh, chord, tip.keep, tip.drop, 2 * (tol + vertexBand(tip.at)), lone)) n++;
            break;
        }
    }
    return n;
}
