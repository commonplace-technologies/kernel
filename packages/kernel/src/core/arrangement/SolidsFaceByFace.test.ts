/**
 * Solids drawn face by face with the Line tool, the faces in any order. A
 * section through the solid (the pentagon round a corner of an icosahedron)
 * closes on edges that have a face each and may be a sheet for a while: it
 * never crosses another section, and goes when the solid closes round it.
 * Each order below left a broken model or an extra face once.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { loadKernel } from '../kernelLoad';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { resolveDrawVertex } from '../controller/DrawCommit';
import { sketchDrawSegment } from './ArrangementFaceSync';

type Corners = Record<string, [number, number, number]>;

const P = (1 + Math.sqrt(5)) / 4;
const ICOSAHEDRON: Corners = {
    A: [P, 0, -0.5],
    B: [0, -0.5, -P],
    C: [0, 0.5, -P],
    D: [P, 0, 0.5],
    E: [0.5, -P, 0],
    F: [0.5, P, 0],
    G: [-0.5, -P, 0],
    H: [0, -0.5, P],
    I: [-P, 0, 0.5],
    J: [-P, 0, -0.5],
    K: [-0.5, P, 0],
    L: [0, 0.5, P],
};

const BIPYRAMID: Corners = {
    A: [-3, 0, 0],
    B: [0, -3, 0],
    C: [0, 0, 4],
    D: [0, 0, -4],
    E: [0, 3, 0],
    F: [3, 0, 0],
};

/** Draw each face as a closed line through its corners, checking the model after every line. */
function drawFaces(corners: Corners, faces: string): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    const at = (c: string) => resolveDrawVertex(mesh, new Vector3(...corners[c]));
    for (const face of faces.split(' ')) {
        for (let i = 0; i < face.length; i++) {
            const a = at(face[i]);
            const b = at(face[(i + 1) % face.length]);
            if (mesh.findHalfEdge(a, b)) continue;
            sketchDrawSegment(mesh, a, b);
            expect(validateMesh(mesh), `${face}, line ${i + 1}`).toEqual([]);
        }
    }
    return mesh;
}

/** The corners of every face, sorted. */
function drawnFaces(mesh: HalfEdgeMesh, corners: Corners): string[] {
    const name = (p: Vector3) => Object.keys(corners).find((c) => p.distanceTo(new Vector3(...corners[c])) < 1e-6);
    return [...mesh.faces.values()].map((f) => mesh.getFaceVertices(f).map((v) => name(v.position)).sort().join('')).sort();
}

const sorted = (faces: string) => faces.split(' ').map((f) => [...f].sort().join('')).sort();

describe('a solid drawn face by face has its own faces only', () => {
    beforeAll(async () => { await loadKernel(); }, 60_000);

    it.each([
        ['a section across another on a corner of its own',
            'ABC ADE AFD GHI JKI BEA LKF GHE KFC AFC IHL LIK DHL BJG DFL IGJ CKJ EGB CBJ HDE'],
        ['sections round two corners that would cross',
            'GBE FCK HED GIH ACF FDA ABE LDF HIL HLD GIJ JCK LIK HGE KJI CAB LKF GBJ CJB DAE'],
        ['one line closing two triangles and a section',
            'CFK EDA CKJ IJK GEH IKL FLD FDA BEA BAC GBE JCB DEH BJG GIH CFA ILH KLF JIG HDL'],
        ['a section taken out at a corner where it leaves two fans',
            'FKC LIK HLD JGB EHD KJC JCB BEA DFA IGH LFD GJI FKL IJK HIL GHE DEA GBE BAC CFA'],
    ])('icosahedron: %s', (_, faces) => {
        expect(drawnFaces(drawFaces(ICOSAHEDRON, faces), ICOSAHEDRON)).toEqual(sorted(faces));
    });

    it('two pyramids base to base: a line across a bent face of four corners', () => {
        const faces = 'ABC ADB CEF BCF EDF DBF ACE EAD';
        expect(drawnFaces(drawFaces(BIPYRAMID, faces), BIPYRAMID)).toEqual(sorted(faces));
    });
});
