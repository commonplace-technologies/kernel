/**
 * ADR-026 §G slice 2 — does a moved `trimmed-rail` cap still leave each
 * flat neighbor a valid face? A wall standing on a plate (a boss) or cut
 * into one (a hole) bounds an INNER loop of the plate's face. Its offset
 * grows or shrinks that loop in the plate's plane; past the plate's side
 * the loop leaves the plate's outline (validator rule 8d), and past
 * another hole it runs into that one (8f). The drag limit stops there, so
 * a push further goes to the sweep (`bsp/TrimmedRailSweep`), which
 * re-derives the outline.
 * @internal
 */
import type { Vector3 } from 'three';
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { tessellateHalfEdge } from './EdgeTessellation';
import { deviationOf } from './RenderDeviation';
import { pointInLoopDropAxis } from './PointInLoop2D';

function loopPoints(mesh: HalfEdgeMesh, head: HalfEdge): Vector3[] {
    const pts: Vector3[] = [];
    let h = head;
    do {
        const s = tessellateHalfEdge(h, deviationOf(h), mesh);
        for (let i = 0; i + 1 < s.length; i++) pts.push(s[i]);
        h = h.next!;
    } while (h && h !== head);
    return pts;
}

function touches(head: HalfEdge, cap: Face): boolean {
    let h = head;
    do {
        if (h.twin?.face === cap) return true;
        h = h.next!;
    } while (h && h !== head);
    return false;
}

/**
 * `true` when every inner loop of `neighbour` that `cap` bounds lies
 * inside the neighbor's outer loop and clear of its other inner loops.
 * `normal` is the neighbor's plane normal.
 * @internal
 */
export function capLoopsStayInNeighbour(mesh: HalfEdgeMesh, cap: Face, neighbour: Face, normal: Vector3): boolean {
    if (!neighbour.outerLoop || neighbour.innerLoops.length === 0) return true;
    const ax = Math.abs(normal.x), ay = Math.abs(normal.y), az = Math.abs(normal.z);
    const drop: 0 | 1 | 2 = ax >= ay && ax >= az ? 0 : ay >= az ? 1 : 2;
    const keep = (p: Vector3): [number, number] =>
        drop === 0 ? [p.y, p.z] : drop === 1 ? [p.z, p.x] : [p.x, p.y];
    const inside = (p: Vector3, ring: Vector3[]): boolean => {
        const [a, b] = keep(p);
        return pointInLoopDropAxis(a, b, ring, drop);
    };
    const inner = neighbour.innerLoops.map((head) => ({ head, ring: loopPoints(mesh, head) }));
    const outer = loopPoints(mesh, neighbour.outerLoop);
    for (const loop of inner) {
        if (!touches(loop.head, cap)) continue;
        if (!loop.ring.every((p) => inside(p, outer))) return false;
        for (const other of inner) {
            if (other === loop) continue;
            if (loop.ring.some((p) => inside(p, other.ring)) || other.ring.some((p) => inside(p, loop.ring))) return false;
        }
    }
    return true;
}
