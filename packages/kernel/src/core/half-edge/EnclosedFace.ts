/**
 * A face drawn on its own gives way when a solid closes around it (decision
 * 2026-11-28: treat it as a temporary lid). The
 * case is an octahedron drawn middle square first: the square closes as
 * a face, the upper triangles close on its edges, and the lower ones then
 * close as second uses of the same edges (`closeSheetOnSharedEdges`). The
 * square is then inside the solid, with a face above and a face below at
 * every edge: it goes, and the delete's radial settle pairs the two faces
 * left on each edge (ADR-110 D3), so the edge is an ordinary one again.
 *
 * Only a face every edge of which holds exactly two other faces, one on
 * each side of its plane and not in one plane with each other, goes. A
 * partition across a box is kept: where it meets a box face, the two
 * faces beside it lie in one plane. So is a box's top when a fin is drawn
 * on one of its edges: its other edges hold one other face each.
 */
import type { Face, HalfEdgeMesh } from './HalfEdgeMesh';
import { facesAroundEdge } from './RadialRingCore';
import { flatFaceNormal } from './FaceRegion';
import { activeWeldTolerance } from './Cutter';
import { TOLERANCES } from '../math/KernelTolerances';

/**
 * Remove the faces next to `sheet` (a sheet just closed on shared edges)
 * that a solid now encloses (see the module note). Returns their ids.
 * @internal
 */
export function removeEnclosedFaces(mesh: HalfEdgeMesh, sheet: Face): string[] {
    const near = new Set<Face>();
    for (const h of mesh.getFaceHalfEdges(sheet)) for (const f of facesAroundEdge(h)) if (f !== sheet) near.add(f);
    const gone = [...near].filter((f) => isEnclosed(mesh, f));
    if (gone.length > 0) mesh.deleteEntities(new Set(gone.map((f) => f.id)));
    return gone.map((f) => f.id);
}

function isEnclosed(mesh: HalfEdgeMesh, face: Face): boolean {
    if (face.innerLoops.length > 0) return false;
    const n = flatFaceNormal(mesh, face);
    if (!n) return false;
    const at = mesh.getFaceVertices(face)[0].position;
    const tol = activeWeldTolerance();
    const side = (f: Face): number => {
        let far = 0;
        for (const v of mesh.getFaceVertices(f)) {
            const d = v.position.clone().sub(at).dot(n);
            if (Math.abs(d) > Math.abs(far)) far = d;
        }
        return Math.abs(far) <= tol ? 0 : Math.sign(far);
    };
    for (const h of mesh.getFaceHalfEdges(face)) {
        const others = facesAroundEdge(h).filter((f) => f !== face);
        if (others.length !== 2) return false;
        const [a, b] = others;
        if (side(a) * side(b) !== -1) return false;
        const na = flatFaceNormal(mesh, a);
        const nb = flatFaceNormal(mesh, b);
        if (na && nb && Math.abs(Math.abs(na.dot(nb)) - 1) < TOLERANCES.sheetParallel) return false;
    }
    return true;
}
