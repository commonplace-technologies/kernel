/**
 * `dropPairedCopies`: a loose wire left without a partner after the solid
 * imprint pairs its seams goes when it lies end to end along a seam of the
 * other solid that has a partner already: a second copy of a cut the sew
 * has (ABC 00066670, a thread edge laid on a pushed slab's wall twice). A
 * wire that lies along an unpaired seam, lies off it, or bounds a face
 * stays. Each copy lies within its band of the true cut, so the two may lie
 * two bands apart (ABC 0007 00075507: a copy's end 1.01 bands off).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type HalfEdge } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { dropPairedCopies } from './SeamStubContract';

const wire = (a: Vector3, b: Vector3): { mesh: HalfEdgeMesh; h: HalfEdge } => {
    const mesh = new HalfEdgeMesh();
    const { edge } = mesh.makeEdgeVertex(mesh.addVertex(a), b);
    return { mesh, h: edge };
};

describe('dropPairedCopies', () => {
    const tol = 1e-6;
    // Built in `beforeAll`: a wire needs the edit lane, which the test
    // setup loads only once collection is over.
    let host!: ReturnType<typeof wire>;
    beforeAll(() => { host = wire(new Vector3(-0.1, 0, 0), new Vector3(1.1, 0, 0)); });

    it('drops a loose wire along a paired seam of the other solid', () => {
        const copy = wire(new Vector3(0, 5e-7, 0), new Vector3(1, 5e-7, 0));
        expect(dropPairedCopies(copy.mesh, [copy.h], host.mesh, [host.h], tol)).toBe(1);
        expect(copy.mesh.halfEdges.size).toBe(0);
        expect(copy.mesh.vertices.size).toBe(0);
    });

    it('drops a copy that leaves the seam by more than one band but less than two', () => {
        const copy = wire(new Vector3(0, 0, 0), new Vector3(1, 1.5e-6, 0));
        expect(dropPairedCopies(copy.mesh, [copy.h], host.mesh, [host.h], tol)).toBe(1);
    });

    it('keeps one along an unpaired seam, one off the seam, and an edge of a face', () => {
        const copy = wire(new Vector3(0, 5e-7, 0), new Vector3(1, 5e-7, 0));
        expect(dropPairedCopies(copy.mesh, [copy.h], host.mesh, [], tol)).toBe(0);
        const off = wire(new Vector3(0, 3e-6, 0), new Vector3(1, 3e-6, 0));
        expect(dropPairedCopies(off.mesh, [off.h], host.mesh, [host.h], tol)).toBe(0);
        const box = new HalfEdgeMesh();
        addCuboidShell(box, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        const edge = [...box.halfEdges.values()].find((h) => h.twin && h.vertex.position.y === 0 && h.vertex.position.z === 0 && h.twin.vertex.position.y === 0 && h.twin.vertex.position.z === 0)!;
        expect(dropPairedCopies(box, [edge], host.mesh, [host.h], tol)).toBe(0);
        expect(box.halfEdges.size).toBe(24);
    });
});
