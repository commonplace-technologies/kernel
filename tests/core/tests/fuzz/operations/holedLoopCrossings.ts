/**
 * The fuzz ops' rule 8e skip: how many pairs of straight edges cross, or
 * run along each other, among the loops of the flat faces that have holes.
 *
 * `moveVertex` is a raw position write. The app's Move refuses a corner
 * dragged across an edge of its own face through its validation, and the
 * op skips that move as it skips a coincident vertex. For a face without
 * holes it reads rule 8g (`selfCrossingOuterLoops`); rule 8g leaves a face
 * with holes to rule 8e, so the op read nothing there. A line drawn across
 * a face's notch (ADR-108 K9 row 2, `HoleBridge.ts`) turns the notch into
 * an inner loop, so a corner of a plain notched face dragged across the
 * face's far side went unread (hunt bucket da0b2ed498). This counts what rule 8e
 * reports, for straight edges, so the op can skip a move that adds any,
 * and the corners of a hole that lie outside the face's outline (rule 8d),
 * read against the outline's dense ring, so a hole corner taken across an
 * arc of the outline counts too (hunt bucket 1605c97311: `splitEdge`'s
 * point off the edge, in the face's plane, put a hole's corner past a
 * fillet arc).
 */
import { getCollinearOverlap, getSegmentIntersection } from '../../../../../packages/kernel/src/core/math/MathUtils';
import type { HalfEdge, HalfEdgeMesh, Vertex } from '../../../../../packages/kernel/src/core/half-edge/HalfEdgeMesh';
import { curvedLoopRing } from '../../../../../packages/kernel/src/core/half-edge/ShortCurvedLoop';
import type { Vector3 } from '../../../../../packages/kernel/src/core/math/linear';

const straight = (e: HalfEdge): boolean => !e.curve || e.curve.type === 'line';

/**
 * Crossing or overlapping straight-edge pairs among the loops of every
 * `planar` face with holes.
 * @internal
 */
export function holedLoopCrossings(mesh: HalfEdgeMesh): number {
    let count = 0;
    for (const face of mesh.faces.values()) {
        if (face.innerLoops.length === 0 || face.surface.kind !== 'planar') continue;
        const edges: HalfEdge[] = [];
        edges.push(...mesh.getFaceHalfEdges(face, 'outer'));
        for (let i = 0; i < face.innerLoops.length; i++) edges.push(...mesh.getFaceHalfEdges(face, i));
        const lines = edges.filter((e) => e.twin && straight(e));
        for (let i = 0; i < lines.length; i++) {
            const a0 = lines[i].twin!.vertex, a1 = lines[i].vertex;
            for (let j = i + 1; j < lines.length; j++) {
                const b0 = lines[j].twin!.vertex, b1 = lines[j].vertex;
                if (a0 === b0 || a0 === b1 || a1 === b0 || a1 === b1) continue;
                if (getSegmentIntersection(a0.position, a1.position, b0.position, b1.position)
                    || getCollinearOverlap(a0.position, a1.position, b0.position, b1.position)) count++;
            }
        }
        count += holeCornersOutside(mesh.getFaceHalfEdges(face, 'outer'), face.innerLoops.map((_, i) => mesh.getFaceHalfEdges(face, i)));
    }
    return count;
}

/**
 * Corners of the holes `inner` strictly outside the outline `outer` (its
 * dense ring where it has a curved edge), by the even–odd rule in the
 * outline's plane. A corner the outline shares is on it, not counted.
 */
function holeCornersOutside(outer: HalfEdge[], inner: HalfEdge[][]): number {
    const ring: Vector3[] = curvedLoopRing(outer) ?? outer.map((e) => e.vertex.position);
    if (ring.length < 3) return 0;
    let nx = 0, ny = 0, nz = 0;
    for (let i = 0; i < ring.length; i++) {
        const a = ring[i], b = ring[(i + 1) % ring.length];
        nx += (a.y - b.y) * (a.z + b.z);
        ny += (a.z - b.z) * (a.x + b.x);
        nz += (a.x - b.x) * (a.y + b.y);
    }
    const ax = Math.abs(nx), ay = Math.abs(ny), az = Math.abs(nz);
    const uv = (p: Vector3): [number, number] => (ax >= ay && ax >= az ? [p.y, p.z] : ay >= az ? [p.z, p.x] : [p.x, p.y]);
    const poly = ring.map(uv);
    const onOutline = new Set<Vertex>(outer.map((e) => e.vertex));
    let count = 0;
    for (const loop of inner) {
        for (const e of loop) {
            if (onOutline.has(e.vertex)) continue;
            const [px, py] = uv(e.vertex.position);
            let inside = false;
            for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
                const [xi, yi] = poly[i], [xj, yj] = poly[j];
                if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
            }
            if (!inside) count++;
        }
    }
    return count;
}
