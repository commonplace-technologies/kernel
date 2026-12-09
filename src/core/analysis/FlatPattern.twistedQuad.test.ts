/**
 * A flat pattern is exact only when the face
 * is. A quad with one corner lifted is a hyperbolic paraboloid: no flat
 * sheet bends onto it, so laying its corners on a plane and calling the
 * result exact is false. The kernel's 1% planarity band (the tolerant
 * reader's band for faces DECLARED planar) admitted a 1 m quad lifted
 * 30 mm as an exact flat sheet, while Buildability called it twisted.
 *
 * Every lift here is past the kernel's face-planarity tolerance, so no
 * piece may come back `exact`; a face declared planar keeps the band.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { loadHostPatchImpl } from '../half-edge/HostPatchCore';
import { flatPieceOfFace } from './FlatPattern';

beforeAll(async () => { await loadHostPatchImpl(); });

/** A unit quad, corner (1, 1) lifted by `h`, as the kernel builds it from four edges. */
function liftedQuad(h: number): { mesh: HalfEdgeMesh; face: Face } {
    const mesh = new HalfEdgeMesh();
    const pts = [new Vector3(0, 0, 0), new Vector3(1, 0, 0), new Vector3(1, 1, h), new Vector3(0, 1, 0)];
    const vs = pts.map((p) => mesh.addVertex(p));
    for (let i = 0; i < 4; i++) mesh.makeFaceEdge(vs[i], vs[(i + 1) % 4]);
    return { mesh, face: [...mesh.faces.values()].at(-1)! };
}

describe('flat pattern of a lifted quad', () => {
    it('a flat quad lies flat, exactly', () => {
        const { mesh, face } = liftedQuad(0);
        const piece = flatPieceOfFace(mesh, face);
        expect(typeof piece).not.toBe('string');
        if (typeof piece === 'string') return;
        expect(piece.kind).toBe('planar');
        expect(piece.exact).toBe(true);
    });

    it.each([0.001, 0.003, 0.01, 0.03])('lifted %s: never an exact flat sheet', (h) => {
        const { mesh, face } = liftedQuad(h);
        expect(face.surface.kind).not.toBe('planar');
        const piece = flatPieceOfFace(mesh, face);
        if (typeof piece === 'string') return;
        expect(piece.exact).toBe(false);
        expect(piece.kind).not.toBe('planar');
    });

    it('a face declared planar keeps the tolerant band', () => {
        const { mesh, face } = liftedQuad(0.003);
        face.surface = { kind: 'planar' };
        const piece = flatPieceOfFace(mesh, face);
        expect(typeof piece).not.toBe('string');
        if (typeof piece === 'string') return;
        expect(piece.kind).toBe('planar');
    });
});
