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
import { flatFaceNormal } from './FaceRegion';
import { Vector3 } from '../math/linear';
import { FACE_PLANARITY } from '../math/tolerances/halfEdge';
import { closeBottomFromNullFaceLoop } from './CuboidBuilder';
import { sampleHalfEdgeUniform } from './EdgeTessellation';
import type { HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';

/** Spans a curved edge of a cap's outline is read in; the curve's middle over each says how far off it they stand. */
const OUTLINE_SPANS = 512;

/**
 * Where a cap was: its plane (a point on it and its unit normal) and its
 * outline in loop order, its corners and points along its curved edges;
 * `band`, how far a point on the outline can read off it.
 * @internal
 */
export interface SheetCap {
    readonly point: Vector3;
    readonly normal: Vector3;
    readonly corners: readonly Vector3[];
    readonly band: number;
}

/**
 * Caps every open loop of the sheet that holds `faceId`, in place: a flat
 * loop by one face, one that is not flat by triangles between its corners
 * (ear clipping). `null` (the mesh unchanged) when the sheet has no open
 * loop, or a loop is not closed or bounds a hole in a face (a free loop a
 * face also holds as an inner loop), or a loop crosses itself
 * (a scan's torn floor, its triangles over each other: Thingi10K 84131), or one that is
 * not flat passes through a corner twice or spans no area seen in its own plane;
 * `null` with the mesh in some state the caller restores when a loop's
 * triangles do not come out as cut.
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
        if (h !== start || (loop.length < 3 && loop.every((e) => e.curve.type === 'line'))) return null;
        loops.push(loop);
    }
    const flat = loops.map((loop) => flatLoop(mesh, loop));
    if (flat.includes('bulges')) return null;
    // A loop that does not lie flat is capped by triangles between its corners (ear clipping); one that
    // spans no area (its corners on a line or a point) cannot be.
    if (loops.some((loop, i) => !cappable(mesh, loop.map((h) => h.vertex), !!flat[i]))) return null;
    const caps: SheetCap[] = [];
    for (let i = 0; i < loops.length; i++) {
        const loop = loops[i];
        const cap = flat[i] as SheetCap | null;
        if (cap) {
            closeBottomFromNullFaceLoop(mesh, loop[0]);
            const face = loop[0].face!;
            face.surface = { kind: 'planar' };
            mesh.reindexFace(face);
            caps.push(cap);
            continue;
        }
        const ears = earCap(mesh, loop);
        if (!ears) return null;
        caps.push(...ears);
    }
    return caps;
}

/**
 * Whether the loop through `corners` can be capped. It must not cross
 * itself, seen in the plane of its Newell normal. A flat one is then capped
 * by one face; one that is not flat by triangles, so it must pass through no
 * corner twice, span an area there, and be cut into triangles by ear
 * clipping.
 */
function cappable(mesh: HalfEdgeMesh, corners: readonly Vertex[], flat: boolean): boolean {
    const ps = corners.map((v) => v.position);
    if (crossesItself(ps)) return false;
    if (flat) return true;
    if (new Set(corners).size !== corners.length) return false;
    return spansArea(ps) && earChords(ps, joined(mesh, corners)) !== null;
}

/** Whether corners `i` and `j` of `corners` are already joined by an edge (a chord there would be a second edge). */
function joined(mesh: HalfEdgeMesh, corners: readonly Vertex[]): (i: number, j: number) => boolean {
    return (i, j) => mesh.findHalfEdge(corners[i], corners[j]) !== null;
}

/** Whether two sides of the closed polygon `ps` that share no corner cross, seen in the plane of its Newell normal. */
function crossesItself(ps: readonly Vector3[]): boolean {
    const q = inPlane(ps);
    const side = (a: readonly number[], b: readonly number[], c: readonly number[]) => Math.sign((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
    const n = q.length;
    for (let i = 0; i < n; i++) {
        const a = q[i], b = q[(i + 1) % n];
        for (let j = i + 2; j < n; j++) {
            if ((j + 1) % n === i) continue;
            const c = q[j], d = q[(j + 1) % n];
            if (side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0) return true;
        }
    }
    return false;
}

/** The corners `ps`, in two coordinates across the plane of their Newell normal. */
function inPlane(ps: readonly Vector3[]): (readonly [number, number])[] {
    const n = newellNormal(ps).normalize();
    const u = Math.abs(n.x) < 0.9 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0);
    u.sub(n.clone().multiplyScalar(u.dot(n))).normalize();
    const w = n.clone().cross(u);
    return ps.map((p) => [p.dot(u), p.dot(w)] as const);
}

/** Does the closed polygon `ps` enclose any area (its vector area, by Newell's method, above the planarity tolerance)? */
function spansArea(ps: readonly Vector3[]): boolean {
    const n = newellNormal(ps);
    const size = Math.max(...ps.map((p) => p.distanceTo(ps[0])));
    return n.length() > FACE_PLANARITY * Math.max(size, 1);
}

function newellNormal(ps: readonly Vector3[]): Vector3 {
    const n = new Vector3();
    for (let i = 0; i < ps.length; i++) {
        const a = ps[i];
        const b = ps[(i + 1) % ps.length];
        n.x += (a.y - b.y) * (a.z + b.z);
        n.y += (a.z - b.z) * (a.x + b.x);
        n.z += (a.x - b.x) * (a.y + b.y);
    }
    return n;
}

/**
 * Caps the open `loop` (half-edges with no face, in order) by triangles
 * between its own corners, found by ear clipping in the plane the loop
 * lies nearest (its Newell normal): the loop closed as one face, then
 * split along each chord. The caps, one per triangle; `null` (the mesh in
 * some state the caller restores) when the splits do not leave triangles.
 */
function earCap(mesh: HalfEdgeMesh, loop: readonly HalfEdge[]): SheetCap[] | null {
    const corners = loop.map((h) => h.vertex);
    const chords = earChords(corners.map((v) => v.position), joined(mesh, corners));
    if (!chords) return null;
    // The loop closed as one face, then split along each chord, in the face that holds both its ends.
    closeBottomFromNullFaceLoop(mesh, loop[0]);
    for (const [i, j] of chords) {
        const face = [...new Set(loop.map((h) => h.face))].find((f) => f && mesh.getFaceVertices(f).includes(corners[i]) && mesh.getFaceVertices(f).includes(corners[j]));
        if (!face) return null;
        mesh.splitFace(face, corners[i], corners[j]);
    }
    if (loop.some((h) => !h.face || mesh.getFaceVertices(h.face).length !== 3)) return null;
    const caps: SheetCap[] = [];
    const faces = new Set(loop.map((h) => h.face!));
    for (const face of faces) {
        face.surface = { kind: 'planar' };
        mesh.reindexFace(face);
        const tri = mesh.getFaceVertices(face).map((v) => v.position.clone());
        caps.push({ point: tri[0].clone(), normal: newellNormal(tri).normalize(), corners: tri, band: FACE_PLANARITY });
    }
    return caps;
}

/**
 * The chords (pairs of corner indices) that cut the closed polygon `ps`
 * into triangles by ear clipping, seen in the plane of its Newell normal;
 * `null` when no ear is left before the end (the polygon crosses itself
 * in that view).
 */
function earChords(ps: readonly Vector3[], taken: (i: number, j: number) => boolean = () => false): [number, number][] | null {
    const q = inPlane(ps);
    const cross = (a: number, b: number, c: number) => (q[b][0] - q[a][0]) * (q[c][1] - q[a][1]) - (q[b][1] - q[a][1]) * (q[c][0] - q[a][0]);
    const left = ps.map((_, i) => i);
    const chords: [number, number][] = [];
    while (left.length > 3) {
        let cut = -1;
        for (let k = 0; k < left.length && cut < 0; k++) {
            const a = left[(k + left.length - 1) % left.length], b = left[k], c = left[(k + 1) % left.length];
            if (cross(a, b, c) <= 0 || taken(a, c)) continue;
            const inside = left.some((p) => p !== a && p !== b && p !== c && cross(a, b, p) >= 0 && cross(b, c, p) >= 0 && cross(c, a, p) >= 0);
            if (!inside) cut = k;
        }
        if (cut < 0) return null;
        const a = left[(cut + left.length - 1) % left.length], c = left[(cut + 1) % left.length];
        chords.push([a, c]);
        left.splice(cut, 1);
    }
    return chords;
}

/**
 * The faces of `mesh` that lie in a cap: in its plane, every corner inside
 * the cap or on its edge. None of `keep` is one: the sheet's own faces
 * before it was capped (a floor lies in the cap over the foot of the walls
 * round it).
 * @internal
 */
export function capPieces(mesh: HalfEdgeMesh, caps: readonly SheetCap[], keep: ReadonlySet<string>): Set<string> {
    const out = new Set<string>();
    for (const f of mesh.faces.values()) {
        if (keep.has(f.id) || !flatFaceNormal(mesh, f)) continue; // (a cap of four edges can be a flat `ruled` quad)
        const corners = mesh.getFaceVertices(f).map((v) => v.position);
        if (caps.some((cap) => corners.every((p) => inCap(cap, p)))) out.add(f.id);
    }
    return out;
}

/**
 * Whether the flat face `faceId` of `mesh` lies in the plane of one of the
 * caps: a piece of a cap the push carried past the cap's own outline.
 * @internal
 */
export function inCapPlane(mesh: HalfEdgeMesh, caps: readonly SheetCap[], faceId: string): boolean {
    const f = mesh.faces.get(faceId);
    if (!f || !flatFaceNormal(mesh, f)) return false;
    const corners = mesh.getFaceVertices(f).map((v) => v.position);
    return caps.some((cap) => corners.every((p) => Math.abs(offPlane(cap, p)) <= FACE_PLANARITY));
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
        // Both halves: a delete of one half leaves its twin behind, on no
        // edge (an open sheet's outline half, faceless, is not in `edges`).
        if (h && !h.face && !h.twin?.face) { loose.add(h.id); if (h.twin) loose.add(h.twin.id); }
    }
    if (loose.size > 0) mesh.deleteEntities(loose);
    const bare = new Set([...corners].filter((v) => mesh.vertices.has(v.id) && !v.halfEdge).map((v) => v.id));
    if (bare.size > 0) mesh.deleteEntities(bare);
}

/**
 * The loop's plane, by Newell's method over its outline, when all of it
 * lies there; `bulges` when only a curved edge between the corners leaves
 * the corners' plane (neither a flat face nor triangles between the
 * corners close that); `null` when the corners lie in no one plane.
 */
function flatLoop(mesh: HalfEdgeMesh, loop: readonly HalfEdge[]): SheetCap | 'bulges' | null {
    const outline: Vector3[] = [];
    let band = FACE_PLANARITY;
    for (const h of loop) {
        if (h.curve.type === 'line') { outline.push(h.vertex.position.clone()); continue; }
        const along = sampleHalfEdgeUniform(h, 2 * OUTLINE_SPANS + 1, mesh);
        for (let i = 2; i < along.length; i += 2) {
            outline.push(along[i].clone());
            band = Math.max(band, along[i - 1].distanceTo(along[i - 2].clone().add(along[i]).multiplyScalar(0.5)));
        }
    }
    const whole = capPlane(outline, band);
    if (whole || loop.every((h) => h.curve.type === 'line')) return whole;
    return capPlane(loop.map((h) => h.vertex.position.clone()), band) ? 'bulges' : null;
}

/** The plane of the closed polygon `corners`, by Newell's method, when each of them lies on it. */
function capPlane(corners: readonly Vector3[], band: number): SheetCap | null {
    const normal = newellNormal(corners);
    if (normal.lengthSq() === 0) return null;
    const point = new Vector3();
    for (const p of corners) point.add(p);
    const cap = { point: point.divideScalar(corners.length), normal: normal.normalize(), corners, band };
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
        if (t >= 0 && t <= 1 && dx * dx + dy * dy <= cap.band * cap.band) return true;
        if ((a[w] > p[w]) !== (b[w] > p[w]) && p[u] < ((b[u] - a[u]) * (p[w] - a[w])) / (b[w] - a[w]) + a[u]) inside = !inside;
    }
    return inside;
}
