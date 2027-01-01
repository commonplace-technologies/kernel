/**
 * ADR-110 Q6 — a carried sheet face that lies exactly on a face of the
 * Boolean's result: the same flat region, corner for corner. A sheet that
 * stood inside a solid and was joined to it on an edge becomes the wall
 * of a pocket cut along it (a push of that sheet face into the solid, fuzz
 * hunt e371f566fe): the result's new wall and the sheet face are one face.
 * Kept as two, they lie stacked, and the sheet's edge on the solid could
 * no longer be joined (two faces of one edge in the same direction), so
 * the sheet came away from the solid it was joined to. The sheet face
 * goes, and the rest of its sheet is joined to the result along the
 * result face's edges.
 *
 * @module
 */
import type { Face, HalfEdge, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { Vector3 } from '../math/linear';
import { faceFillTriangles } from '../half-edge/FaceFillTriangles';
import { flatFaceNormal } from '../half-edge/FaceRegion';
import { TOLERANCES } from '../math/KernelTolerances';
import { pointInFaceTrimmedTriState, prepareFaceTrimmedTriState } from '../half-edge/PointLocation';
import { distanceToEdgeCurve } from '../half-edge/SplitPiece';
import { tessellateHalfEdge } from '../half-edge/EdgeTessellation';

/**
 * The sheet faces of `mesh` (of `sheets`) that lie on a result face (any
 * other face): both flat and without holes, in one plane, their outer
 * corners the same points within `tol`. Only a face with an edge that was
 * joined to a solid before (`wasAttached`) is read: a sheet laid apart on
 * a face stays its own.
 *
 * @internal
 */
export function sheetFacesOnResult(
    mesh: HalfEdgeMesh,
    sheets: ReadonlySet<Face>,
    wasAttached: (h: HalfEdge) => boolean,
    tolOf: (h: HalfEdge) => number,
): Face[] {
    const out: Face[] = [];
    const results = [...mesh.faces.values()].filter((f) => !sheets.has(f) && f.innerLoops.length === 0);
    for (const s of sheets) {
        if (s.innerLoops.length > 0) continue;
        const loop = mesh.getFaceHalfEdges(s, 'outer');
        if (!loop.some(wasAttached)) continue;
        const ns = flatFaceNormal(mesh, s);
        if (!ns) continue;
        const tol = Math.max(...loop.map(tolOf));
        const corners = loop.map((h) => h.vertex.position);
        const on = results.find((r) => {
            const rc = mesh.getFaceVertices(r, 'outer').map((v) => v.position);
            if (rc.length !== corners.length) return false;
            if (!corners.every((p) => rc.some((q) => q.distanceTo(p) <= tol))) return false;
            if (!rc.every((q) => corners.some((p) => p.distanceTo(q) <= tol))) return false;
            const nr = flatFaceNormal(mesh, r);
            return !!nr && 1 - Math.abs(nr.dot(ns)) <= TOLERANCES.tangentParallelism;
        });
        if (on) out.push(s);
    }
    return out;
}

/** A flat face and the plane it lies in. */
interface FlatFace { face: Face; n: Vector3; d: number }

/** The flat faces of `faces`, each with its plane. */
function flatFaces(mesh: HalfEdgeMesh, faces: Iterable<Face>): FlatFace[] {
    const out: FlatFace[] = [];
    for (const face of faces) {
        const n = flatFaceNormal(mesh, face);
        if (n) out.push({ face, n, d: mesh.getFaceVertices(face, 'outer')[0].position.dot(n) });
    }
    return out;
}

/** Every half-edge of a face, its holes' too. */
function boundaryOf(mesh: HalfEdgeMesh, face: Face): HalfEdge[] {
    return [...mesh.getFaceHalfEdges(face, 'outer'), ...face.innerLoops.flatMap((_, i) => mesh.getFaceHalfEdges(face, i))];
}

/**
 * Whether the edge `h` of `on` enters the inside of a flat face of `mesh`
 * (`inside`, its boundary `edges`), farther than `tol` from its boundary.
 * A straight edge is read between each two places where it crosses the
 * boundary; a curved one at the points it is drawn through, which are on it.
 */
function entersFace(on: HalfEdgeMesh, h: HalfEdge, mesh: HalfEdgeMesh, inside: (p: Vector3) => boolean, edges: readonly HalfEdge[], n: Vector3, tol: number): boolean {
    let points = tessellateHalfEdge(h, undefined, on);
    if (h.curve.type === 'line') {
        const a = h.twin!.vertex.position, along = h.vertex.position.clone().sub(a);
        const across = along.clone().cross(n), cuts = [0, 1];
        for (const e of edges) {
            const line = tessellateHalfEdge(e, undefined, mesh);
            for (let i = 1; i < line.length; i++) {
                const p = line[i - 1].clone().sub(a), q = line[i].clone().sub(a), sp = p.dot(across), sq = q.dot(across);
                if (sp === sq || sp * sq > 0) continue;
                const t = p.lerp(q, sp / (sp - sq)).dot(along) / along.lengthSq();
                if (t > 0 && t < 1) cuts.push(t);
            }
        }
        cuts.sort((x, y) => x - y);
        points = cuts.slice(1).map((t, i) => a.clone().addScaledVector(along, (t + cuts[i]) / 2));
    }
    return points.some((p) => inside(p) && edges.every((e) => distanceToEdgeCurve(mesh, e, p) > tol));
}

/**
 * How much of the flat face `s` of `mesh` lies on the faces `flat` of `on`:
 * all of it, some or none. `s` is one piece, so where no outline of the
 * faces in its plane runs through its inside it is on them whole or not at
 * all, and one point of it says which. An edge between two of those faces
 * is no outline: together they are one region.
 */
function partOnFaces(mesh: HalfEdgeMesh, s: FlatFace, on: HalfEdgeMesh, flat: readonly FlatFace[], tol: number): 'all' | 'some' | 'none' {
    const corner = mesh.getFaceVertices(s.face, 'outer')[0].position;
    const level = new Set(flat.filter((f) => 1 - Math.abs(f.n.dot(s.n)) <= TOLERANCES.tangentParallelism && Math.abs(corner.dot(f.n) - f.d) <= tol).map((f) => f.face));
    if (level.size === 0) return 'none';
    const contains = prepareFaceTrimmedTriState(mesh, s.face), edges = boundaryOf(mesh, s.face);
    for (const f of level) for (const h of boundaryOf(on, f)) {
        if (h.twin?.face && level.has(h.twin.face)) continue;
        if (entersFace(on, h, mesh, (p) => contains(p) === 'inside', edges, s.n, tol)) return 'some';
    }
    const fill = faceFillTriangles(mesh, s.face);
    if (!fill || fill.length === 0) return 'some';
    // The middle of the largest triangle it is drawn with: a point well inside it.
    let middle = corner, most = -1;
    for (let i = 0; i + 8 < fill.length; i += 9) {
        const [a, b, c] = [0, 3, 6].map((k) => new Vector3(fill[i + k], fill[i + k + 1], fill[i + k + 2]));
        const area = b.clone().sub(a).cross(c.clone().sub(a)).lengthSq();
        if (area > most) { most = area; middle = a.add(b).add(c).divideScalar(3); }
    }
    return [...level].some((f) => pointInFaceTrimmedTriState(on, middle, f) !== 'outside') ? 'all' : 'none';
}

/**
 * The sheet faces of `mesh` (of `sheets`) that lie on a wall the edit made:
 * flat, the whole of each on result faces in its plane, where the solid had
 * no face before (`before`). The wall covers such a piece as it covers the
 * one {@link sheetFacesOnResult} reads, but need not match it corner for
 * corner: a pocket's new wall joins the wall in its plane beside it, or has
 * a corner more where an arc of its outline is cut in two (fuzz hunt
 * 9469d959f3). A piece that reaches past the wall stays.
 *
 * @internal
 */
export function sheetFacesOnNewWall(mesh: HalfEdgeMesh, sheets: ReadonlySet<Face>, before: HalfEdgeMesh, tolOf: (h: HalfEdge) => number): Face[] {
    const pieces = flatFaces(mesh, sheets);
    if (pieces.length === 0) return [];
    const now = flatFaces(mesh, [...mesh.faces.values()].filter((f) => !sheets.has(f)));
    let old: FlatFace[] | null = null;
    return pieces.filter((s) => {
        const tol = Math.max(...mesh.getFaceHalfEdges(s.face, 'outer').map(tolOf));
        return partOnFaces(mesh, s, mesh, now, tol) === 'all'
            && partOnFaces(mesh, s, before, old ??= flatFaces(before, before.faces.values()), tol) === 'none';
    }).map((s) => s.face);
}

/**
 * Whether the result edge `t` runs through the inside of another flat
 * face of `mesh`, one that does not hold it: the result touches itself
 * along `t` (a pocket's edge cut up to a far wall, its line lying in that
 * wall). A sheet joined there would leave that face's side of the edge
 * unordered (fuzz hunt e371f566fe: the cells count one fewer), so it is
 * not joined there and stays the sheet's own edge.
 *
 * @internal
 */
export function edgeRunsInFace(mesh: HalfEdgeMesh, t: HalfEdge, sheets: ReadonlySet<Face>, tol: number): boolean {
    const a = t.twin!.vertex.position, b = t.vertex.position;
    const mid = a.clone().lerp(b, 0.5);
    for (const f of mesh.faces.values()) {
        if (sheets.has(f) || f === t.face || f === t.twin?.face) continue;
        const n = flatFaceNormal(mesh, f);
        if (!n) continue;
        const p0 = mesh.getFaceVertices(f, 'outer')[0].position;
        if (Math.abs(a.clone().sub(p0).dot(n)) > tol || Math.abs(b.clone().sub(p0).dot(n)) > tol) continue;
        if (pointInFaceTrimmedTriState(mesh, mid, f) === 'inside') return true;
    }
    return false;
}
