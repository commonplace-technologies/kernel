import type { Face, HalfEdgeMesh } from './HalfEdgeMesh';

/**
 * Whether `face`'s outer loop runs along one of its edges both ways: a
 * closed band (a cylinder's wall) and its seam. Its loop visits each
 * seam end twice, so a copy of it made vertex by vertex (`extrudeFace`)
 * gives each closed rim's copy two vertices at one point (ABC 00067046).
 * @internal
 */
export function isClosedBandLoop(mesh: HalfEdgeMesh, face: Face): boolean {
    const loop = mesh.getFaceHalfEdges(face, 'outer');
    const inLoop = new Set(loop);
    return loop.some((h) => !!h.twin && h.twin !== h && inLoop.has(h.twin));
}
