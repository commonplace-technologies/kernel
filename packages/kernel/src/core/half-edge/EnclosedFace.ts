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
 * on one of its edges: its other edges hold one other face each. A bent
 * face goes too when a line across it closes a face on each side.
 */
import type { Face, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { facesAroundEdge } from './RadialRingCore';
import { flatFaceNormal } from './FaceRegion';
import { activeWeldTolerance } from './Cutter';
import { TOLERANCES } from '../math/KernelTolerances';

/**
 * Remove `sheet` (just closed on shared edges) or the faces next to it
 * when a solid now encloses them (see the module note). Returns their ids;
 * their corners are added to `corners`.
 * @internal
 */
export function removeEnclosedFaces(mesh: HalfEdgeMesh, sheet: Face, corners?: Set<Vertex>): string[] {
    // Two that meet along an edge (sections round two corners of an
    // icosahedron) are enclosed together: each is judged without the other.
    const none = new Set<Face>();
    const inside = new Set<Face>();
    const queue = [sheet, ...facesBeside(mesh, sheet)];
    const seen = new Set(queue);
    for (let f = queue.pop(); f; f = queue.pop()) {
        if (!isEnclosed(mesh, f, none, true)) continue;
        inside.add(f);
        for (const g of facesBeside(mesh, f)) if (!seen.has(g)) { seen.add(g); queue.push(g); }
    }
    for (let out = [...inside]; out.length > 0;) {
        out = [...inside].filter((f) => !isEnclosed(mesh, f, inside, false));
        for (const f of out) inside.delete(f);
    }
    for (const f of inside) for (const v of mesh.getFaceVertices(f)) corners?.add(v);
    // (Together: at a corner of two, one that stays keeps the edges of the
    // other from pairing again.)
    const ids = [...inside].map((f) => f.id);
    if (ids.length > 0) mesh.deleteEntities(new Set(ids));
    return ids;
}

function facesBeside(mesh: HalfEdgeMesh, face: Face): Set<Face> {
    const near = new Set(mesh.getFaceHalfEdges(face).flatMap((h) => facesAroundEdge(h)));
    near.delete(face);
    return near;
}

/**
 * Whether `face` has one face on each side at every edge, the faces of
 * `without` left out; with `more`, whether it has at least that.
 */
function isEnclosed(mesh: HalfEdgeMesh, face: Face, without: ReadonlySet<Face>, more: boolean): boolean {
    if (face.innerLoops.length > 0) return false;
    const n = flatFaceNormal(mesh, face);
    if (!n) return isDividedByFaces(mesh, face);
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
        const others = facesAroundEdge(h).filter((f) => f !== face && !without.has(f));
        if (others.length < 2) return false;
        if (more && others.length > 2) continue;
        if (others.length !== 2) return false;
        const [a, b] = others;
        if (side(a) * side(b) !== -1) return false;
        const na = flatFaceNormal(mesh, a);
        const nb = flatFaceNormal(mesh, b);
        if (na && nb && Math.abs(Math.abs(na.dot(nb)) - 1) < TOLERANCES.sheetParallel) return false;
    }
    return true;
}

/**
 * Whether the bent `face` (four straight edges not in one plane) has a face either
 * side of a diagonal: two that share the diagonal, each with the rest of its
 * edges on the face's, between them all of these. They divide it, so it goes.
 */
function isDividedByFaces(mesh: HalfEdgeMesh, face: Face): boolean {
    const edges = mesh.getFaceHalfEdges(face);
    if (edges.length !== 4 || edges.some((h) => h.curve.type !== 'line')) return false;
    const rim = edges.map((h) => facesAroundEdge(h));
    const parts = [...facesBeside(mesh, face)].flatMap((f) => {
        const on = rim.map((faces) => faces.includes(f));
        const shared = on.filter(Boolean).length;
        return f.innerLoops.length === 0 && shared === mesh.getFaceHalfEdges(f).length - 1 ? [{ f, on }] : [];
    });
    return parts.some((a) => parts.some((b) => a.on.every((x, i) => x !== b.on[i])
        && mesh.getFaceHalfEdges(a.f).some((h) => facesAroundEdge(h).includes(b.f) && !facesAroundEdge(h).includes(face))));
}
