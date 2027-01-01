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
import { pointInFaceTrimmedTriState } from '../half-edge/PointLocation';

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

/**
 * The sheet faces of `mesh` (of `sheets`) that lie on a wall the edit made:
 * flat, in the plane of one result face, every part of them on it, where
 * the solid had no face before (`before`). The wall covers such a piece as
 * it covers the one {@link sheetFacesOnResult} reads, but need not match it
 * corner for corner: a pocket's new wall joins the wall in its plane beside
 * it, or has a corner more where an arc of its outline is cut in two (fuzz
 * hunt 9469d959f3).
 *
 * @internal
 */
export function sheetFacesOnNewWall(mesh: HalfEdgeMesh, sheets: ReadonlySet<Face>, before: HalfEdgeMesh, tolOf: (h: HalfEdge) => number): Face[] {
    const results = [...mesh.faces.values()].filter((f) => !sheets.has(f));
    const lieOn = (on: HalfEdgeMesh, faces: readonly Face[], n: Vector3, points: readonly Vector3[], tol: number, all: boolean): boolean => faces.some((f) => {
        const nf = flatFaceNormal(on, f);
        if (!nf || 1 - Math.abs(nf.dot(n)) > TOLERANCES.tangentParallelism) return false;
        const d = on.getFaceVertices(f, 'outer')[0].position.dot(nf);
        const covers = (p: Vector3): boolean => Math.abs(p.dot(nf) - d) <= tol && pointInFaceTrimmedTriState(on, p, f) === 'inside';
        return all ? points.every(covers) : points.some(covers);
    });
    return [...sheets].filter((s) => {
        const n = flatFaceNormal(mesh, s), fill = n ? faceFillTriangles(mesh, s) : null;
        if (!n || !fill || fill.length === 0) return false;
        const middles: Vector3[] = [];
        for (let i = 0; i + 8 < fill.length; i += 9) {
            middles.push(new Vector3(fill[i] + fill[i + 3] + fill[i + 6], fill[i + 1] + fill[i + 4] + fill[i + 7], fill[i + 2] + fill[i + 5] + fill[i + 8]).divideScalar(3));
        }
        const tol = Math.max(...mesh.getFaceHalfEdges(s, 'outer').map(tolOf));
        return lieOn(mesh, results, n, middles, tol, true) && !lieOn(before, [...before.faces.values()], n, middles, tol, false);
    });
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
