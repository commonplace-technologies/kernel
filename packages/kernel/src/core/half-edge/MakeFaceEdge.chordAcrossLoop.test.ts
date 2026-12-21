/**
 * `makeFaceEdge` between two vertices of a flat face whose straight line
 * crosses one of the face's loops (found by a fuzz run). A flat
 * developable patch's lower rail bulges across the diagonal from one rail
 * end to the far end of the other rail, so part of the diagonal runs
 * outside the patch. Splitting along it wound the piece between the
 * diagonal and the rail backward (validator rule 20). It is refused,
 * typed, the mesh untouched; a chord inside the face still splits it.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Vertex } from './HalfEdgeMesh';
import { NonManifoldRejection } from './NonManifoldRejection';
import { validateMesh } from './MeshValidator';
import { addCuboidShell } from './CuboidBuilder';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import './CurvedSurfaceBuilders';

const strict = (mesh: HalfEdgeMesh): string[] =>
    validateMesh(mesh, undefined, { checkCoplanarFold: true, checkPlanarFlatness: true, checkZeroArea: true });

const four = (p: Vector3[]) => p as [Vector3, Vector3, Vector3, Vector3];

/**
 * The fuzz find's flat patch (the L3 fuzz op `makeDevelopableBezierFace`,
 * conic regime, written out): rail A a cubic from the origin, rail B its
 * image scaled by `conicScale` about an apex, rails at y ≈ 0.227 and
 * y = 0.1, the second bulging (and the soak's variant, apex a hair off).
 */
function flatPatch(originY = 0.2271738499403, apexZ = 0, conicScale = 0.4401915371417999): { mesh: HalfEdgeMesh; verts: Vertex[] } {
    const mesh = new HalfEdgeMesh();
    mesh.addVertex(new Vector3(0, 0, 0));
    const origin = new Vector3(0, originY, 0);
    const a = [new Vector3(0, 0, 0), new Vector3(1, 2, 0), new Vector3(2, 2, 0), new Vector3(3, 0, 0)].map((d) => origin.clone().add(d));
    const apex = new Vector3(0, 0, apexZ);
    const b = a.map((p) => apex.clone().add(p.clone().sub(apex).multiplyScalar(conicScale)));
    const va0 = mesh.addVertex(a[0].clone());
    const va3 = mesh.addVertex(a[3].clone());
    const vb0 = mesh.addVertex(b[3].clone());
    const vb3 = mesh.addVertex(b[0].clone());
    // Rail B runs reversed, so the boundary walk is the developable-bezier u-convention.
    const railA = mesh.makeBezierEdge(va0, va3, { type: 'bezier-cubic', controls: four(a.map((p) => p.clone())) });
    const railB = mesh.makeBezierEdge(vb0, vb3, { type: 'bezier-cubic', controls: four([...b].reverse().map((p) => p.clone())) });
    mesh.makeDevelopableBezierFace(railA, railB);
    return { mesh, verts: [...mesh.vertices.values()] };
}

describe('makeFaceEdge: a straight line across a loop of a flat face', () => {
    beforeAll(async () => { await loadDevelopedArcEvaluator(); }, 60000);

    it('refuses the diagonal of a flat patch that a rail bulges across, the mesh untouched', () => {
        const { mesh, verts } = flatPatch();
        expect(mesh.faces.size).toBe(1);
        expect(strict(mesh)).toEqual([]);
        const before = JSON.stringify(mesh.toJSON());
        expect(() => mesh.makeFaceEdge(verts[4], verts[2])).toThrow(NonManifoldRejection);
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
    });

    it('refuses it on a patch a hair off flat (its apex 6.7e-7 off the plane), the mesh untouched', () => {
        const { mesh, verts } = flatPatch(0.2947748899459839, -6.681564173049992e-7, 0.6607580780982971);
        expect(mesh.faces.size).toBe(1);
        const before = JSON.stringify(mesh.toJSON());
        expect(() => mesh.makeFaceEdge(verts[4], verts[2])).toThrow(NonManifoldRejection);
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
    });

    it('still splits a flat face along a chord inside it', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(2, 1, 1) });
        const top = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f, 'outer').every((v) => v.position.z === 1))!;
        const [a, , c] = mesh.getFaceVertices(top, 'outer');
        const faces = mesh.faces.size;
        mesh.makeFaceEdge(a, c);
        expect(mesh.faces.size).toBe(faces + 1);
        expect(strict(mesh)).toEqual([]);
    });
});
