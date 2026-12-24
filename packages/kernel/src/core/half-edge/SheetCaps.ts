/**
 * An open sheet closed for a moment: each loop of edges with a face of the
 * sheet on one side only, where it lies flat, given a face of its own (a
 * cap), so that the sheet is read as the solid it would be with those faces
 * (an open box with its erased end back). What a Boolean makes of that
 * solid is the sheet's answer once the caps' pieces are taken out again
 * (`capPieces`). An Offset push on an open box whose pocket runs through
 * the box's own floor is cut so (#1218).
 *
 * @module
 */
import { Vector3 } from '../math/linear';
import { FACE_PLANARITY } from '../math/tolerances/halfEdge';
import { closeBottomFromNullFaceLoop } from './CuboidBuilder';
import type { HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';

/**
 * Where a cap was: its plane (a point on it and its unit normal) and its
 * corners in loop order.
 * @internal
 */
export interface SheetCap {
    readonly point: Vector3;
    readonly normal: Vector3;
    readonly corners: readonly Vector3[];
}

/**
 * Caps every open loop of the sheet that holds `faceId`, in place.
 * `null` (the mesh unchanged) when the sheet has no open loop, or a loop
 * is not closed, not flat, or bounds a hole in a face (a free loop that a
 * face also holds as an inner loop is a hole, not an opening).
 * @internal
 */
export function capSheetLoops(mesh: HalfEdgeMesh, faceId: string): SheetCap[] | null {
    const first = mesh.faces.get(faceId);
    if (!first) return null;
    const sheet = new Set([first]);
    const stack = [first];
    const free: HalfEdge[] = [];
    while (stack.length > 0) {
        const f = stack.pop()!;
        for (const h of mesh.getFaceHalfEdges(f, 'all')) {
            const other = h.twin?.face;
            if (!other) { if (h.twin) free.push(h.twin); continue; }
            if (!sheet.has(other)) { sheet.add(other); stack.push(other); }
        }
    }
    if (free.length === 0) return null;
    const loops: HalfEdge[][] = [];
    const seen = new Set<HalfEdge>();
    for (const start of free) {
        if (seen.has(start)) continue;
        const loop: HalfEdge[] = [];
        let h: HalfEdge | null = start;
        for (let i = 0; h && !seen.has(h) && i < mesh.loopWalkBound(); i++) {
            if (h.face || !h.twin?.face) return null;
            seen.add(h);
            loop.push(h);
            h = h.next;
        }
        if (h !== start || loop.length < 3) return null;
        loops.push(loop);
    }
    const caps = loops.map((loop) => flatLoop(loop.map((h) => h.vertex)));
    if (caps.some((c) => !c)) return null;
    for (const loop of loops) {
        closeBottomFromNullFaceLoop(mesh, loop[0]);
        const cap = loop[0].face!;
        cap.surface = { kind: 'planar' };
        mesh.reindexFace(cap);
    }
    return caps as SheetCap[];
}

/**
 * The faces of `mesh` that lie in a cap: in its plane, every corner inside
 * the cap or on its edge. `keep` is never one.
 * @internal
 */
export function capPieces(mesh: HalfEdgeMesh, caps: readonly SheetCap[], keep?: string): Set<string> {
    const out = new Set<string>();
    for (const f of mesh.faces.values()) {
        if (f.id === keep || f.surface.kind !== 'planar') continue;
        const corners = mesh.getFaceVertices(f).map((v) => v.position);
        if (caps.some((cap) => corners.every((p) => inCap(cap, p)))) out.add(f.id);
    }
    return out;
}

/**
 * Deletes `faces`, then the edges they used that are left with no face on
 * either side, then the corners they used that are left with no edge.
 * @internal
 */
export function deleteFacesAndLeftovers(mesh: HalfEdgeMesh, faces: ReadonlySet<string>): void {
    const edges = new Set<string>();
    const corners = new Set<Vertex>();
    for (const id of faces) {
        for (const h of mesh.getFaceHalfEdges(mesh.faces.get(id)!, 'all')) { edges.add(h.id); corners.add(h.vertex); }
    }
    mesh.deleteEntities(new Set(faces));
    const loose = new Set<string>();
    for (const id of edges) {
        const h = mesh.halfEdges.get(id);
        if (h && !h.face && !h.twin?.face) loose.add(h.id);
    }
    if (loose.size > 0) mesh.deleteEntities(loose);
    const bare = new Set([...corners].filter((v) => mesh.vertices.has(v.id) && !v.halfEdge).map((v) => v.id));
    if (bare.size > 0) mesh.deleteEntities(bare);
}

/** The loop's plane, by Newell's method, when every corner lies on it. */
function flatLoop(vs: readonly Vertex[]): SheetCap | null {
    const corners = vs.map((v) => v.position.clone());
    const normal = new Vector3();
    const point = new Vector3();
    for (let i = 0; i < corners.length; i++) {
        const a = corners[i];
        const b = corners[(i + 1) % corners.length];
        normal.x += (a.y - b.y) * (a.z + b.z);
        normal.y += (a.z - b.z) * (a.x + b.x);
        normal.z += (a.x - b.x) * (a.y + b.y);
        point.add(a);
    }
    if (normal.lengthSq() === 0) return null;
    normal.normalize();
    point.divideScalar(corners.length);
    const cap = { point, normal, corners };
    return corners.every((p) => Math.abs(offPlane(cap, p)) <= FACE_PLANARITY) ? cap : null;
}

function offPlane(cap: SheetCap, p: Vector3): number {
    return new Vector3().subVectors(p, cap.point).dot(cap.normal);
}

/** Whether `p` is in the cap's plane, inside the cap or on its edge (even-odd, in the plane's dominant projection). */
function inCap(cap: SheetCap, p: Vector3): boolean {
    if (Math.abs(offPlane(cap, p)) > FACE_PLANARITY) return false;
    const n = cap.normal;
    const ax = Math.abs(n.x), ay = Math.abs(n.y), az = Math.abs(n.z);
    const [u, w]: ['x' | 'y' | 'z', 'x' | 'y' | 'z'] = ax >= ay && ax >= az ? ['y', 'z'] : ay >= az ? ['z', 'x'] : ['x', 'y'];
    const c = cap.corners;
    let inside = false;
    for (let i = 0, j = c.length - 1; i < c.length; j = i++) {
        const a = c[i], b = c[j];
        // On the edge from b to a.
        const ex = a[u] - b[u], ey = a[w] - b[w];
        const len2 = ex * ex + ey * ey;
        const t = len2 > 0 ? ((p[u] - b[u]) * ex + (p[w] - b[w]) * ey) / len2 : 0;
        const dx = b[u] + t * ex - p[u], dy = b[w] + t * ey - p[w];
        if (t >= 0 && t <= 1 && dx * dx + dy * dy <= FACE_PLANARITY * FACE_PLANARITY) return true;
        if ((a[w] > p[w]) !== (b[w] > p[w]) && p[u] < ((b[u] - a[u]) * (p[w] - a[w])) / (b[w] - a[w]) + a[u]) inside = !inside;
    }
    return inside;
}
