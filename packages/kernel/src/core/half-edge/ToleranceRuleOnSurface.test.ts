/**
 * ADR-126 D8 — validator rule 35, its on-surface half: a tolerant edge,
 * and a vertex with a tolerance of its own, lie within it of each flat
 * face at them.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type HalfEdge, type Vertex } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { setEdgeTolerance, setVertexTolerance } from './ToleranceOps';
import { checkFlatFacesWithinTolerance } from './ToleranceRule';
import { validateMesh } from './MeshValidator';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import type { NurbsSurfaceBicubic } from '../math/NurbsSurfaceMath';
import type { TrimmedPatchFaceSurface } from './FaceSurface';

beforeAll(async () => { await loadDevelopedArcEvaluator(); });

/**
 * A unit cube with the corner at (1, 1, 1) pushed out along +z by `dz`,
 * its faces `planar` as an import makes them (the cuboid builder's are
 * straight-railed `ruled` quads, which a lifted corner would twist).
 */
function cubeWithLiftedCorner(dz: number): { mesh: HalfEdgeMesh; corner: Vertex; edges: HalfEdge[] } {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
    const corner = [...mesh.vertices.values()].find((v) => v.position.distanceTo(new Vector3(1, 1, 1)) < 1e-12)!;
    corner.position.z += dz;
    for (const f of mesh.faces.values()) f.surface = { kind: 'planar' };
    const edges = [...mesh.halfEdges.values()].filter((h) => h.vertex === corner);
    return { mesh, corner, edges };
}

describe('ADR-126 D8: rule 35, on-surface half', () => {
    it('reports nothing on a face with no tolerant entity, flat or not', () => {
        const { mesh } = cubeWithLiftedCorner(1e-5);
        expect(checkFlatFacesWithinTolerance(mesh)).toEqual([]);
    });

    it('accepts a corner off its faces by less than the tolerance of its edges', () => {
        const { mesh, edges } = cubeWithLiftedCorner(1e-5);
        for (const h of edges) setEdgeTolerance(h, 2e-5);
        expect(checkFlatFacesWithinTolerance(mesh)).toEqual([]);
    });

    it('accepts it through a tolerance the vertex carries itself', () => {
        const { mesh, corner, edges } = cubeWithLiftedCorner(1e-5);
        for (const h of edges) setEdgeTolerance(h, 1e-7);
        setVertexTolerance(corner, 2e-5);
        expect(checkFlatFacesWithinTolerance(mesh)).toEqual([]);
    });

    it('reports a corner off its faces by more than the tolerances allow', () => {
        const { mesh, edges } = cubeWithLiftedCorner(1e-3);
        for (const h of edges) setEdgeTolerance(h, 1e-6);
        const errors = checkFlatFacesWithinTolerance(mesh);
        expect(errors.length).toBeGreaterThan(0);
        expect(errors[0]).toMatch(/\[rule35\] its tolerant edge .* off the face's plane/);
    });
});

describe('a wall cut down to a strip, its points along one side a few tenths of a micron off', () => {
    /** NIST CTC 02's leaning wall under a cut 58 mm down: each corner, and the tolerance of the edge that ends at it. */
    const STRIP: ReadonlyArray<readonly [number, number, number, number]> = [
        [0.248036506, 0.044473317, -0.056227108, 4.32e-07],
        [0.248101582, 0.039780045, -0.054363577, 2.26e-07],
        [0.248204566, 0.035751595, -0.051414501, 1.19e-07],
        [0.248339148, 0.032608323, -0.047560578, 1.19e-07],
        [0.248497228, 0.030535999, -0.043033762, 1.19e-07],
        [0.248670274, 0.029663736, -0.038078919, 2.04e-07],
        [0.250000000, 0.027871788, -0.000000000, 1.19e-07],
        [0.250000000, 0.024984771, 0.000000000, 0],
        [0.247962290, 0.027022481, -0.058352378, 1.19e-07],
        [0.247962290, 0.392763989, -0.058352378, 0],
        [0.250000000, 0.393309641, 0.000000000, 1.19e-07],
        [0.250000000, 0.372128212, 0.000000000, 0],
        [0.248670255, 0.370336264, -0.038078918, 1.19e-07],
        [0.248497228, 0.369464001, -0.043033762, 2.02e-07],
        [0.248339148, 0.367391677, -0.047560578, 1.19e-07],
        [0.248204566, 0.364248405, -0.051414501, 1.19e-07],
        [0.248101582, 0.360219955, -0.054363577, 1.19e-07],
        [0.248036506, 0.355526683, -0.056227107, 2.26e-07],
        [0.248014467, 0.350483560, -0.056862560, 4.31e-07],
        [0.248014467, 0.049516440, -0.056862560, 2.27e-07],
    ];
    const strip = (lift = 0): HalfEdgeMesh => {
        const mesh = new HalfEdgeMesh();
        const vs = [mesh.addVertex(new Vector3(STRIP[0][0], STRIP[0][1], STRIP[0][2]))];
        for (const [x, y, z] of STRIP.slice(1)) vs.push(mesh.makeEdgeVertex(vs[vs.length - 1], new Vector3(x, y, z)).vertex);
        mesh.makeFaceEdge(vs[vs.length - 1], vs[0]);
        vs[3].position.x += lift;
        const face = [...mesh.faces.values()][0];
        face.surface = { kind: 'planar' };
        for (const h of mesh.getFaceHalfEdges(face, 'outer')) {
            const to = STRIP[vs.indexOf(h.vertex)], from = STRIP[vs.indexOf(h.twin!.vertex)];
            // Whichever way the face runs, an edge is the one that ends at the later corner.
            const tol = (vs.indexOf(h.vertex) - vs.indexOf(h.twin!.vertex) + vs.length) % vs.length === 1 ? to[3] : from[3];
            if (tol > 0) setEdgeTolerance(h, tol);
        }
        return mesh;
    };

    it('lies on its least-squares plane, though its Newell plane leans away from the far side', () => {
        expect(checkFlatFacesWithinTolerance(strip())).toEqual([]);
    });

    it('is still reported where a corner stands off every plane near it', () => {
        expect(checkFlatFacesWithinTolerance(strip(3e-6)).length).toBeGreaterThan(0);
    });
});

/** A flat bicubic patch over the unit square, z = 0 (as `VertexTubes.test.ts`'s). */
function flatPatch(): NurbsSurfaceBicubic {
    const controls: Vector3[] = [], weights: number[] = [];
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) { controls.push(new Vector3(i / 3, j / 3, 0)); weights.push(1); }
    return { degreeU: 3, degreeV: 3, uCount: 4, vCount: 4, controls, weights, knotsU: [0, 0, 0, 0, 1, 1, 1, 1], knotsV: [0, 0, 0, 0, 1, 1, 1, 1] };
}

/** The unit square as one `trimmed-patch` face on {@link flatPatch}, its corner (1, 1) raised by `lift`. */
function liftedSquare(lift: number): { mesh: HalfEdgeMesh; corner: Vertex } {
    const mesh = new HalfEdgeMesh();
    const a = mesh.addVertex(new Vector3(0, 0, 0));
    const b = mesh.makeEdgeVertex(a, new Vector3(1, 0, 0)).vertex;
    const c = mesh.makeEdgeVertex(b, new Vector3(1, 1, lift)).vertex;
    const d = mesh.makeEdgeVertex(c, new Vector3(0, 1, 0)).vertex;
    mesh.makeFaceEdge(d, a);
    const face = [...mesh.faces.values()].find((f) => mesh.getFaceHalfEdges(f, 'outer').length === 4)!;
    const patch = { kind: 'nurbs-surface-bicubic', surface: flatPatch() } as TrimmedPatchFaceSurface['patch'];
    face.surface = { kind: 'trimmed-patch', patch, reversed: false };
    return { mesh, corner: c };
}

const offPatch = (mesh: HalfEdgeMesh) => validateMesh(mesh).filter((e) => /trimmed-patch boundary/.test(e));

describe('ADR-126 D8: rule 27 reads the tolerance band on a trimmed-patch face', () => {
    it('a corner off the patch is refused when exact, and accepted within the tolerance of its edges', () => {
        const { mesh, corner } = liftedSquare(1e-7);
        expect(offPatch(mesh).length).toBeGreaterThan(0);
        for (const h of mesh.halfEdges.values()) if (h.vertex === corner) setEdgeTolerance(h, 2e-7);
        expect(offPatch(mesh)).toEqual([]);
        expect(validateMesh(mesh).filter((e) => e.includes('[rule35]'))).toEqual([]);
    });

    it('a corner off the patch by more than the tolerance is still refused', () => {
        const { mesh, corner } = liftedSquare(1e-5);
        for (const h of mesh.halfEdges.values()) if (h.vertex === corner) setEdgeTolerance(h, 2e-7);
        expect(offPatch(mesh).length).toBeGreaterThan(0);
    });
});
