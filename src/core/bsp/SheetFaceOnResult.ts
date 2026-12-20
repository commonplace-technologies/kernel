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
import { flatFaceNormal } from '../half-edge/FaceRegion';
import { TOLERANCES } from '../math/KernelTolerances';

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
