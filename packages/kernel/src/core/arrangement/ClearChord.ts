/**
 * Is a straight line between two corners of a flat face a clear chord of
 * it (plan 080 P8)? It is when nothing of the face or its wires comes
 * within the weld of the line between its ends, and each end is a corner
 * the face passes through once, with no wire there and the line inside
 * the corner. The line then meets the plane's arrangement at two of its
 * vertices only, in one sector at each, and dividing the face is a splice
 * of the loops it already has: `HalfEdgeMesh.splitFace` makes it, and
 * building the arrangement to read the same answer off it would cost
 * about ten times as much (a sheet cut 400 times). Any other line goes
 * through the arrangement.
 * @internal
 */
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from '../half-edge/HalfEdgeMesh';
import type { Vector3 } from '../math/linear';
import { boxAround, halfEdgesNearBox } from '../half-edge/LocalReach';
import { collectVertexRing, isDetachedWire } from '../half-edge/VertexRing';
import { planeTolerance, segSegDistSq2D } from './ArrangementSync';
import { orient2d, type Pt } from './predicates';

/** The Newell normal's largest axis over a closed walk, signed: which two coordinates to read, and which way the walk turns. */
function readPlane(walk: readonly HalfEdge[]): { x: 0 | 1 | 2; y: 0 | 1 | 2 } | null {
    const n = [0, 0, 0];
    let p = walk[walk.length - 1].vertex.position;
    for (const h of walk) {
        const q = h.vertex.position;
        n[0] += (p.y - q.y) * (p.z + q.z);
        n[1] += (p.z - q.z) * (p.x + q.x);
        n[2] += (p.x - q.x) * (p.y + q.y);
        p = q;
    }
    const k = Math.abs(n[0]) > Math.abs(n[1]) ? (Math.abs(n[0]) > Math.abs(n[2]) ? 0 : 2) : Math.abs(n[1]) > Math.abs(n[2]) ? 1 : 2;
    if (!(Math.abs(n[k]) > 0)) return null;
    const x = ((k + 1) % 3) as 0 | 1 | 2;
    const y = ((k + 2) % 3) as 0 | 1 | 2;
    return n[k] > 0 ? { x, y } : { x: y, y: x };
}

/** @internal */
export function isClearChord(mesh: HalfEdgeMesh, face: Face, a: Vertex, b: Vertex): boolean {
    if (!face.outerLoop || a === b) return false;
    const outer = mesh.getFaceHalfEdges(face, 'outer');
    const read = readPlane(outer);
    if (!read) return false;
    const at = (v: Vector3): Pt => {
        const c = [v.x, v.y, v.z];
        return { x: c[read.x], y: c[read.y] };
    };
    const A = at(a.position), B = at(b.position);
    // A length read in two of the coordinates is at most √3 times shorter.
    const near = 2 * planeTolerance(mesh, []);
    const minX = Math.min(A.x, B.x) - near, maxX = Math.max(A.x, B.x) + near;
    const minY = Math.min(A.y, B.y) - near, maxY = Math.max(A.y, B.y) + near;
    let intoA: HalfEdge | null = null, intoB: HalfEdge | null = null;
    const loops = face.innerLoops.length > 0 ? mesh.getFaceHalfEdges(face, 'all') : outer;
    for (const h of loops) {
        const from = h.twin?.vertex;
        if (!from || h.curve.type !== 'line') return false;
        if (h.vertex === a) {
            if (intoA) return false;
            intoA = h;
        } else if (h.vertex === b) {
            if (intoB) return false;
            intoB = h;
        }
        const P = at(from.position), Q = at(h.vertex.position);
        if (Math.max(P.x, Q.x) < minX || Math.min(P.x, Q.x) > maxX || Math.max(P.y, Q.y) < minY || Math.min(P.y, Q.y) > maxY) continue;
        const atEnd = from === a || from === b ? Q : h.vertex === a || h.vertex === b ? P : null;
        if (!atEnd) {
            if (segSegDistSq2D(P, Q, A, B) <= near * near) return false;
            continue;
        }
        // An edge at one of the line's ends: neither runs along the other.
        const end = from === a || h.vertex === a ? A : B;
        const far = end === A ? B : A;
        if (from === b && h.vertex === a || from === a && h.vertex === b) return false;
        if (segSegDistSq2D(atEnd, atEnd, A, B) <= near * near || segSegDistSq2D(far, far, end, atEnd) <= near * near) return false;
    }
    if (!intoA || !intoB) return false;
    return inCorner(intoA, B) && inCorner(intoB, A) && !wireNear();

    /** Does the line to `to` leave the corner `into` arrives at inside the face, with no wire at that vertex? */
    function inCorner(into: HalfEdge, to: Pt): boolean {
        if (!into.next) return false;
        const o = at(into.vertex.position), p = at(into.twin!.vertex.position), q = at(into.next.vertex.position);
        const turn = orient2d(p, o, q);
        if (turn === 0 && (p.x - o.x) * (q.x - o.x) + (p.y - o.y) * (q.y - o.y) > 0) return false; // doubles back
        const inside = turn > 0
            ? orient2d(o, q, to) > 0 && orient2d(o, to, p) > 0
            : !(orient2d(o, p, to) >= 0 && orient2d(o, to, q) >= 0);
        return inside && !collectVertexRing(into.vertex, mesh.loopWalkBound(), 'isClearChord').some(isDetachedWire);
    }

    function wireNear(): boolean {
        const { min, max } = boxAround([a.position, b.position], near);
        return (halfEdgesNearBox(mesh, min, max) ?? [...mesh.halfEdges.values()]).some(isDetachedWire);
    }
}
