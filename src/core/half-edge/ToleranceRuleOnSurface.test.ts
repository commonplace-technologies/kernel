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

/** A flat bicubic patch over the unit square, z = 0 (as `VertexTubes.test.ts`'s). */
function flatPatch(): NurbsSurfaceBicubic {
    const controls: Vector3[] = [], weights: number[] = [];
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) { controls.push(new Vector3(i / 3, j / 3, 0)); weights.push(1); }
    return { degreeU: 3, degreeV: 3, countU: 4, countV: 4, controls, weights, knotsU: [0, 0, 0, 0, 1, 1, 1, 1], knotsV: [0, 0, 0, 0, 1, 1, 1, 1] };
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
