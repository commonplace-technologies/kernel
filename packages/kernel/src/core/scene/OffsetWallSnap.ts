/**
 * The walls beside a pushed face put on the pocket cutter's sides.
 *
 * A flat face pushed into its solid is carved with a prism on its outline
 * ({@link carvePocketIntoSolid}); each side of the prism lies in the plane
 * through an edge of the outline along the push. Where the wall beside
 * that edge is a flat face whose corners stray from that plane by more
 * than the weld, the exact Boolean finds the side and the wall neither
 * apart nor one, and refuses the carve. A mesh read from triangles (an
 * STL) has such walls: the reader joins the triangles of one plane into
 * one face, but each corner stays where the file put it, up to twice the
 * read's tolerance off the face's plane (Thingi10K 1519470: corners of the
 * side walls 2.4e-7 m off, the weld 1.2e-7 m).
 *
 * When every other cutter is refused, the walls are put on the sides:
 * every corner of a flat face lying in a side's plane (parallel within a
 * fold, every corner within the band the carrier aliases snap in) moves
 * the least distance that puts it on the planes of all the sides it lies
 * in, as {@link snapAliasedFaces} does for an alias class. The move is
 * square to the push, so the face and the far cap keep their planes.
 * Nothing moves if any corner would move past that band.
 */
import { Vector3 } from '../math/linear';
import { newellNormal } from '../half-edge/ShortCurvedLoop';
import type { Face, HalfEdgeMesh, Vertex } from '../half-edge/HalfEdgeMesh';
import { leastMove, reindex, type Constraint } from '../half-edge/AliasSnap';
import { aliasHoldRatio } from '../half-edge/CarrierAliases';
import { carrierBand } from '../half-edge/CarrierSync';
import { getPlanarityRel } from '../half-edge/useExactTopology';
import * as libm from '../math/fdlibm';

/**
 * Put the flat faces lying in the planes of the cutter's sides on them,
 * for pushing flat `face` along unit `nn`. Returns the moves' undo, or
 * `null` when nothing moved: no such face, a curved edge on the outline
 * or on a wall, or a corner that would move past the band.
 * @internal
 */
export function snapWallsToCutterSides(host: HalfEdgeMesh, face: Face, nn: Vector3): (() => void) | null {
    const outline = host.getFaceHalfEdges(face, 'outer');
    if (outline.length < 3 || outline.some((h) => h.curve && h.curve.type !== 'line')) return null;
    const band = carrierBand(host) * aliasHoldRatio();
    const fold = libm.sin(getPlanarityRel());
    // Each edge's side; edges in one line share it.
    const sides: (Constraint | null)[] = [];
    for (const h of outline) {
        const [a, b] = [h.twin!.vertex.position, h.vertex.position];
        const n = b.clone().sub(a).cross(nn);
        if (n.lengthSq() === 0) { sides.push(null); continue; }
        n.normalize();
        const same = sides.find((s) => s && s.n.dot(n) > 1 - fold * fold / 2 && Math.abs(s.d - n.dot(a)) <= band);
        sides.push(same ?? { root: `side:${sides.length}`, n, d: n.dot(a) });
    }

    // Each corner's sides: those of the flat faces round it that lie in a side's plane.
    const planesAt = new Map<Vertex, Constraint[]>();
    const lies = (f: Face, s: Constraint): boolean => {
        // Read by its corners: a wall a hair bent is what this mends, and the face-planarity check refuses it a normal.
        if (f.surface.kind !== 'planar') return false;
        const loop = host.getFaceHalfEdges(f, 'all');
        if (loop.some((h) => h.curve && h.curve.type !== 'line') || !loop.every((h) => Math.abs(s.n.dot(h.vertex.position) - s.d) <= band)) return false;
        const m = newellNormal(host.getFaceVertices(f).map((v) => v.position));
        return m.lengthSq() > 0 && m.normalize().cross(s.n).length() <= fold;
    };
    for (const s of new Set(sides)) {
        if (!s) continue;
        const seen = new Set<Face>([face]);
        const queue: Face[] = [];
        const visit = (f: Face | null | undefined) => {
            if (!f || seen.has(f)) return;
            seen.add(f);
            if (lies(f, s)) queue.push(f);
        };
        outline.forEach((h, i) => { if (sides[i] === s) visit(h.twin?.face); });
        while (queue.length > 0) {
            const f = queue.pop()!;
            for (const h of host.getFaceHalfEdges(f, 'all')) {
                const list = planesAt.get(h.vertex) ?? [];
                if (!list.includes(s)) list.push(s);
                planesAt.set(h.vertex, list);
                visit(h.twin?.face);
            }
        }
    }

    // The outline's corners stay: the sides' planes are drawn through them.
    for (const h of outline) planesAt.delete(h.vertex);
    const moves = new Map<Vertex, Vector3>();
    for (const [v, cs] of planesAt) {
        if (cs.length > 2) return null; // off the outline, three sides meet in no wall
        const delta = leastMove(v.position, cs);
        if (!delta || delta.length() > band) return null;
        if (delta.lengthSq() > 0) moves.set(v, delta);
    }
    if (moves.size === 0) return null;
    const before = new Map<Vertex, Vector3>();
    for (const [v, delta] of moves) {
        // A copy: `v.position` is the vertex's own point, which the move below writes into.
        before.set(v, v.position.clone());
        v.position = v.position.clone().add(delta);
    }
    reindex(host, new Set(moves.keys()));
    return () => {
        for (const [v, p] of before) v.position = p;
        reindex(host, new Set(before.keys()));
    };
}
