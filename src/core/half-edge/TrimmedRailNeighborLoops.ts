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
import { LOOP_BOX_PAD_REL } from '../math/tolerances/halfEdge';
import { hypot2 } from '../math/hypot';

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
 * `true` when every inner loop of `neighbor` that `cap` bounds lies
 * inside the neighbor's outer loop and clear of its other inner loops.
 * `normal` is the neighbor's plane normal.
 * @internal
 */
export function capLoopsStayInNeighbor(mesh: HalfEdgeMesh, cap: Face, neighbor: Face, normal: Vector3): boolean {
    if (!neighbor.outerLoop || neighbor.innerLoops.length === 0) return true;
    const ax = Math.abs(normal.x), ay = Math.abs(normal.y), az = Math.abs(normal.z);
    const drop: 0 | 1 | 2 = ax >= ay && ax >= az ? 0 : ay >= az ? 1 : 2;
    const keep = (p: Vector3): [number, number] =>
        drop === 0 ? [p.y, p.z] : drop === 1 ? [p.z, p.x] : [p.x, p.y];
    const inside = (p: Vector3, ring: Vector3[]): boolean => {
        const [a, b] = keep(p);
        return pointInLoopDropAxis(a, b, ring, drop);
    };
    const inner = neighbor.innerLoops.map((head) => ({ head, ring: loopPoints(mesh, head) }));
    const outer = loopPoints(mesh, neighbor.outerLoop);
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

/**
 * `true` unless `neighbor`'s outer loop, curved edges followed at the
 * render sag, now crosses itself in its plane (`normal`). A sliding edge
 * carried past an arc of the same face (a cap pushed down beside the end
 * of a torus, the verb fuzzer, December 2026) leaves a figure-eight that
 * validator rule 8g, which reads straight edges only, passes, and whose
 * triangulation encloses more than the solid. Only a crossing through
 * the inside of both pieces counts: a loop running out along a line and
 * back over it is straightened afterwards (`PillarSpike.ts`).
 * @internal
 */
export function outerLoopStaysSimple(mesh: HalfEdgeMesh, neighbor: Face, normal: Vector3): boolean {
    if (!neighbor.outerLoop) return true;
    const ax = Math.abs(normal.x), ay = Math.abs(normal.y), az = Math.abs(normal.z);
    const drop: 0 | 1 | 2 = ax >= ay && ax >= az ? 0 : ay >= az ? 1 : 2;
    const ring = loopPoints(mesh, neighbor.outerLoop).map((p): [number, number] =>
        drop === 0 ? [p.y, p.z] : drop === 1 ? [p.z, p.x] : [p.x, p.y]);
    const n = ring.length;
    if (n < 4) return true;
    let lo0 = Infinity, lo1 = Infinity, hi0 = -Infinity, hi1 = -Infinity;
    for (const [a, b] of ring) { lo0 = Math.min(lo0, a); hi0 = Math.max(hi0, a); lo1 = Math.min(lo1, b); hi1 = Math.max(hi1, b); }
    // The band rule 8g pads a crossing by: ends nearer the other piece's line than that do not cross it.
    const band = LOOP_BOX_PAD_REL * hypot2(hi0 - lo0, hi1 - lo1);
    /** Signed distance of `r` from the line through `p` and `q`. */
    const side = (p: [number, number], q: [number, number], r: [number, number]): number => {
        const dx = q[0] - p[0], dy = q[1] - p[1];
        const len = hypot2(dx, dy);
        return len === 0 ? 0 : (dx * (r[1] - p[1]) - dy * (r[0] - p[0])) / len;
    };
    for (let i = 0; i < n; i++) {
        const a = ring[i], b = ring[(i + 1) % n];
        for (let j = i + 2; j < n; j++) {
            if (i === 0 && j === n - 1) continue; // the segments meet at ring[0]
            const c = ring[j], d = ring[(j + 1) % n];
            if (Math.max(a[0], b[0]) < Math.min(c[0], d[0]) || Math.max(c[0], d[0]) < Math.min(a[0], b[0])
                || Math.max(a[1], b[1]) < Math.min(c[1], d[1]) || Math.max(c[1], d[1]) < Math.min(a[1], b[1])) continue;
            const s1 = side(a, b, c), s2 = side(a, b, d), s3 = side(c, d, a), s4 = side(c, d, b);
            if (((s1 > band && s2 < -band) || (s1 < -band && s2 > band))
                && ((s3 > band && s4 < -band) || (s3 < -band && s4 > band))) return false;
        }
    }
    return true;
}
