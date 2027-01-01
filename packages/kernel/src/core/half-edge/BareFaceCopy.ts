/**
 * Two open faces that are one, where nothing stands round the older but the
 * newer: a sheet folded, and the floor beside the flap pushed up along it.
 * The floor's new wall is a copy of the flap. Taking the wall away, as a
 * copy is taken elsewhere (`joinFacesLyingOnSolidFaces`), leaves the walls
 * beside it with nothing to join: a free edge takes no second use, and the
 * flap stayed loose in the gap. The wall is joined all round already, so it
 * stays, and the flap goes (fuzz hunt 9469d959f3). A copy with only faces
 * in its own plane round it is no such wall: a piece of a disc drawn over a
 * fin that lies on the ground, where the fin is the one to keep.
 * @internal
 */
import { TOLERANCES } from '../math/KernelTolerances';
import { flatFaceNormal } from './FaceRegion';
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';

/**
 * Remove `o`, whose outline is `p`'s edge for edge (`pairs`: `h` of `p`, `g`
 * of `o`), where no other face is on its edges and
 * `p` is joined to a face that leaves its plane; `p` takes its color when it
 * has none. Returns whether it did.
 * @internal
 */
export function dropBareCopy(mesh: HalfEdgeMesh, p: Face, o: Face, pairs: ReadonlyArray<{ h: HalfEdge; g: HalfEdge }>): boolean {
    if (!pairs.every(({ g }) => !g.twin?.face || g.twin.face === p)) return false;
    const n = flatFaceNormal(mesh, p);
    const leaves = (f: Face | null | undefined): boolean => {
        const m = f && f !== o ? flatFaceNormal(mesh, f) : null;
        return !!f && f !== o && !(n && m && 1 - Math.abs(n.dot(m)) <= TOLERANCES.tangentParallelism);
    };
    if (!pairs.some(({ h }) => leaves(h.twin?.face))) return false;
    if (p.color === undefined && o.color !== undefined) p.color = o.color;
    const own = pairs.filter(({ h, g }) => g !== h.twin && g !== h).flatMap(({ g }) => [g.id, g.twin!.id]);
    mesh.deleteEntities(new Set([o.id]));
    if (own.length > 0) mesh.deleteEntities(new Set(own));
    return true;
}
