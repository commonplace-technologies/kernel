/**
 * A sheet drawn again from its template (`drawSheetFromTemplate`) lays its
 * sides as wires and then puts the face on them, threading each corner
 * from its vertex ring. A side may run along an edge already there, from
 * the same corner the same way (a rectangle drawn beside a revolve's start
 * cap, its bottom along a flat sheet's top edge): the two edges leave the
 * corner in one direction, and the ring's place for the wire among them is
 * a tie the wire's insertion broke either way. Broken the wrong way, the
 * sheet's two sides at the corner are not next to each other in the ring,
 * and the face's loop threads on along the other face's edge (validator:
 * a face's loop holding half-edges of no face).
 *
 * The sheet touches nothing that has a face, so nothing lies between its
 * two sides at a corner: they are neighbors in the ring. Where they are
 * not, the side is moved within the run of ring members leaving in its
 * direction to where they are. The geometric order of the ring is kept.
 * @internal
 */
import type { HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { collectVertexRing, isDetachedWire, writeFanOrder } from './VertexRing';
import { TOLERANCES } from '../math/KernelTolerances';

const SITE = 'seatSheetSidesAtCorners';
const PAR = TOLERANCES.sheetParallel;

/**
 * Seat the sides of the sheet on the wire loop through `corners` (in loop
 * order) next to each other in the ring at every corner, moving a side
 * only among ring members that leave the corner along it. Corners where
 * the sides are already neighbors, or no such move makes them so, are left
 * as they are.
 * @internal
 */
export function seatSheetSidesAtCorners(mesh: HalfEdgeMesh, corners: readonly Vertex[]): void {
    const n = corners.length;
    if (n < 3) return;
    const bound = mesh.loopWalkBound();
    for (let i = 0; i < n; i++) {
        const v = corners[i];
        const out = mesh.findHalfEdge(v, corners[(i + 1) % n]);
        const back = mesh.findHalfEdge(v, corners[(i + n - 1) % n]);
        if (!out || !back || out === back) continue;
        const ring = collectVertexRing(v, bound, SITE, out);
        if (ring.length <= 3 || neighbors(ring, out, back)) continue;
        const seated = seatSide(ring, out, back) ?? seatSide(ring, back, out);
        if (!seated) continue;
        const detached = new Set(seated.filter(isDetachedWire));
        writeFanOrder([...seated].reverse(), detached);
    }
}

/** `ring` with `side` moved next to a member leaving along it, where that makes it `other`'s neighbor; `null` when none does. */
function seatSide(ring: readonly HalfEdge[], side: HalfEdge, other: HalfEdge): HalfEdge[] | null {
    const dir = lineDirection(side);
    if (!dir) return null;
    const rest = ring.filter((h) => h !== side);
    for (let k = 0; k < rest.length; k++) {
        const d = lineDirection(rest[k]);
        if (!d || d.dot(dir) < 1 - PAR) continue;
        for (const at of [k, k + 1]) {
            const trial = [...rest.slice(0, at), side, ...rest.slice(at)];
            if (neighbors(trial, side, other)) return trial;
        }
    }
    return null;
}

/** The unit direction a straight half-edge leaves its origin in; `null` for a curve or an edge of no length. */
function lineDirection(h: HalfEdge) {
    if (h.curve.type !== 'line' || !h.twin) return null;
    const d = h.vertex.position.clone().sub(h.twin.vertex.position);
    const len = d.length();
    return len > 0 ? d.divideScalar(len) : null;
}

function neighbors(ring: readonly HalfEdge[], a: HalfEdge, b: HalfEdge): boolean {
    const i = ring.indexOf(a);
    const j = ring.indexOf(b);
    if (i < 0 || j < 0) return false;
    const m = ring.length;
    return (i + 1) % m === j || (j + 1) % m === i;
}
