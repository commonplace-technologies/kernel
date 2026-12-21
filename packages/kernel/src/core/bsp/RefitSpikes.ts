/**
 * A flat face of a re-fitted BSP Boolean result whose loop runs down one
 * edge, across a step no longer than the weld, and back up another edge
 * lying on the first: a spike of no width. The kernel's moments read the
 * loop as it is and are right, but the soup's triangulation of a loop that
 * runs back along itself is not (fuzz hunt bucket d51db0e2ea, run 78: a box
 * whose corner edge stands 1.2e-6 inside a half cylinder's wall united with
 * it; the box side through the cylinder's axis enclosed 2.4% more than the
 * kernel's volume of the whole result).
 *
 * Where it comes from: the BSP engine reads the wall as chords, which pass
 * inside the box's corner edge, so a strip of the box side 3e-5 wide lies
 * between the wall and that edge in its soup. The re-fit moves the chord's
 * ends onto the wall, which is 1.3e-6 from the edge: the strip closes to no
 * width, its two long sides now one line, and its short end (the wall's
 * foot to the box's corner, across the floor the two share within the weld)
 * stays in the loop.
 *
 * What this pass does: the longer of the two sides is split where the
 * shorter one ends, the short end is contracted to one corner, and the two
 * sides are zipped into one edge between the faces across them
 * (`ImprintSpikes.zipSpike`), as the imprint zips a cut lying beside an
 * edge. The face keeps the region it bounds; the faces across the two
 * sides become neighbors across one edge.
 *
 * @see ./AssembleBrep.ts
 */
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from '../half-edge/HalfEdgeMesh';
import { splitEdge } from '../half-edge/MeshSplitEdge';
import { contractEdge, curveEndsOntoVertices } from '../half-edge/SeamStubContract';
import { zipSpike } from '../half-edge/ImprintSpikes';
import { collectVertexFans } from '../half-edge/RadialRingCore';
import { Vector3 } from '../math/linear';
import { toleranceContext } from '../ToleranceContext';

/** Each face is read again after a zip, at most this many times. */
const MAX_ZIPS_PER_FACE = 8;

/**
 * Zip every spike of no width in the loops of `mesh`'s flat faces (the
 * module doc), to the weld (`weldEpsilon`) or the operation's linear
 * tolerance (the operands' weld, `withOperandWeld`), the wider: the strip
 * is as wide as the operands' corner lay from the wall, which their weld
 * reads as one. Returns how many were zipped.
 * @internal
 */
export function zipRefitSpikes(mesh: HalfEdgeMesh, weldEpsilon: number): number {
    const band = Math.max(weldEpsilon, toleranceContext.linear);
    let zipped = 0;
    for (const face of [...mesh.faces.values()]) {
        if (face.surface.kind !== 'planar') continue;
        for (let k = 0; k < MAX_ZIPS_PER_FACE && mesh.faces.get(face.id) === face; k++) {
            const p = mesh.getFaceHalfEdges(face, 'all').find((h) => zipAt(mesh, face, h, band));
            if (!p) break;
            zipped++;
        }
    }
    return zipped;
}

const isLine = (h: HalfEdge | null): h is HalfEdge => !!h && !!h.twin && h.curve.type === 'line';
const originOf = (h: HalfEdge): Vertex => h.twin!.vertex;

/** The spike starting with `p` (down `p`, across `p.next`, back up the edge after it), zipped. */
function zipAt(mesh: HalfEdgeMesh, face: Face, p: HalfEdge, band: number): boolean {
    const r = p.next, q = r?.next ?? null;
    if (!isLine(p) || !isLine(r) || !isLine(q) || q === p || q.face !== face || r.face !== face) return false;
    // The faces across the two sides become neighbors (`zipSpike`): two others, and the face keeps three edges or more.
    const pf = p.twin!.face, qf = q.twin!.face;
    if (!pf || !qf || pf === qf || pf === face || qf === face || mesh.getFaceHalfEdges(face, 'outer').length < 6) return false;
    const b = originOf(p).position, c = p.vertex.position, d = originOf(q).position, e = q.vertex.position;
    if (c.distanceTo(d) > band) return false;
    const lp = b.distanceTo(c), lq = d.distanceTo(e);
    if (lp <= 2 * band || lq <= 2 * band) return false;
    const up = c.clone().sub(b).divideScalar(lp), uq = e.clone().sub(d).divideScalar(lq);
    // Back along the same line: the two sides antiparallel, each end of the shorter on the longer.
    if (up.dot(uq) > -1 + (band / Math.min(lp, lq)) ** 2) return false;
    const offLine = (x: Vector3, o: Vector3, u: Vector3): number => x.clone().sub(o).addScaledVector(u, -x.clone().sub(o).dot(u)).length();
    if (lq >= lp ? offLine(b, d, uq) > band : offLine(e, b, up) > band) return false;
    // The short end to one corner: the longer side's, whose line the zipped edge keeps (below).
    const keep = lq >= lp ? originOf(q) : p.vertex;
    const drop = keep === p.vertex ? originOf(q) : p.vertex;
    const across = keep.position.distanceTo(drop.position);
    if (!contractEdge(mesh, r, keep, drop, 2 * band)) return false;
    // The edges that ended at the dropped corner end within the step of the kept one (ADR-126 D8).
    if (across > 0) keep.tol = Math.max(keep.tol ?? 0, across);
    // The longer side split where the shorter ends, and that end moved onto it, so the two run between the same
    // corners on the longer side's line: the edge the face had (the box's corner edge, not the chord the re-fit moved).
    let pIn = p;
    if (lq > lp + band) {
        // On the line through its far end, which the contraction did not move.
        moveOnto(mesh, originOf(p), splitEdge(mesh, q, e.clone().addScaledVector(uq, b.clone().sub(e).dot(uq))), band);
    } else if (lp > lq + band) {
        moveOnto(mesh, q.vertex, splitEdge(mesh, p, b.clone().addScaledVector(up, e.clone().sub(b).dot(up))), band);
        pIn = p.next!;
    }
    return zipSpike(mesh, face, pIn, pIn.next!, band);
}

/** `v` moved to `to`'s point, its tolerance the move (ADR-126 D8), the arcs and Béziers at it put back on their ends. */
function moveOnto(mesh: HalfEdgeMesh, v: Vertex, to: Vertex, band: number): void {
    const moved = v.position.distanceTo(to.position);
    if (moved === 0) return;
    v.position.copy(to.position);
    v.tol = Math.max(v.tol ?? 0, moved);
    const halves = collectVertexFans(v, mesh.halfEdges.size + 1, 'RefitSpikes').flat().flatMap((h) => (h.twin ? [h, h.twin] : [h]));
    curveEndsOntoVertices(halves, 2 * band);
    mesh.spatialIndex.update({ id: v.id, position: v.position, type: 'vertex' });
}

