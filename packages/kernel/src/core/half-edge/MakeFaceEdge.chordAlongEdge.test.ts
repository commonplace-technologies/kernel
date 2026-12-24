/**
 * `makeFaceEdge` from a corner of a flat Bézier patch (a developable face
 * whose rails are cubics, its end rulings straight) to the tip of a wire
 * in it that stands on one of the patch's straight sides (fuzz hunt bucket
 * b0bbe82b7a). The tip is a vertex of its own, not joined to the side:
 * here it stands on the side's far corner. Split along the line, the
 * piece holding the side ran back along itself (validator rule 43): the
 * line and the side are two edges on one line with no width between them.
 *
 * A flat `planar` face refuses such a line already (`chordLeavesFlatFace`:
 * an end on a side is no corner the split can start from;
 * `MakeFaceEdge.tipNearSide.test.ts`). A patch with curved rails took only
 * the off-surface test; it now reads its straight sides too, and refuses
 * the line, typed, the mesh untouched.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Vertex } from './HalfEdgeMesh';
import { NonManifoldRejection } from './NonManifoldRejection';
import { validateMesh } from './MeshValidator';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import './CurvedSurfaceBuilders';

const four = (p: Vector3[]) => p as [Vector3, Vector3, Vector3, Vector3];

/**
 * The fuzz find's patch (the L3 fuzz op `makeDevelopableBezierFace`, conic
 * regime, written out): rail A a cubic arch from the origin to (3, 0, 0),
 * rail B its image scaled by 0.3 about (0, -1, 0), from (0, -0.7, 0) to
 * (0.9, -0.7, 0). The side from (0, -0.7, 0) to the origin is straight.
 */
function bezierPatch(): { mesh: HalfEdgeMesh; a0: Vertex; a3: Vertex; b0: Vertex } {
    const mesh = new HalfEdgeMesh();
    const a = [new Vector3(0, 0, 0), new Vector3(1, 2, 0), new Vector3(2, 2, 0), new Vector3(3, 0, 0)];
    const apex = new Vector3(0, -1, 0);
    const b = a.map((p) => apex.clone().add(p.clone().sub(apex).multiplyScalar(0.3)));
    const a0 = mesh.addVertex(a[0].clone());
    const a3 = mesh.addVertex(a[3].clone());
    const b3 = mesh.addVertex(b[3].clone());
    const b0 = mesh.addVertex(b[0].clone());
    // Rail B runs reversed, so the boundary walk is the developable-bezier u-convention.
    const railA = mesh.makeBezierEdge(a0, a3, { type: 'bezier-cubic', controls: four(a.map((p) => p.clone())) });
    const railB = mesh.makeBezierEdge(b3, b0, { type: 'bezier-cubic', controls: four([...b].reverse().map((p) => p.clone())) });
    mesh.makeDevelopableBezierFace(railA, railB);
    return { mesh, a0, a3, b0 };
}

/** A wire into the patch from corner `from`, ending at a free point placed at `at`. */
function wireTipAt(mesh: HalfEdgeMesh, from: Vertex, at: Vector3): Vertex {
    const tip = mesh.addVertex(at);
    mesh.makeFaceEdge(tip, from);
    return tip;
}

describe('makeFaceEdge: a line along a straight side of a flat Bézier patch', () => {
    beforeAll(async () => { await loadDevelopedArcEvaluator(); }, 60000);

    it('refuses a line up the side to a tip standing on the side\'s far corner, the mesh untouched', () => {
        const { mesh, a0, a3, b0 } = bezierPatch();
        const tip = wireTipAt(mesh, a3, a0.position.clone());
        expect(mesh.faces.size).toBe(1);
        expect(validateMesh(mesh)).toEqual([]);
        const before = JSON.stringify(mesh.toJSON());
        expect(() => mesh.makeFaceEdge(b0, tip)).toThrow(NonManifoldRejection);
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
    });

    it('refuses a line to a tip lying on the side between its corners, the mesh untouched', () => {
        const { mesh, a3, b0 } = bezierPatch();
        const tip = wireTipAt(mesh, a3, new Vector3(0, -0.3, 0));
        const before = JSON.stringify(mesh.toJSON());
        expect(() => mesh.makeFaceEdge(b0, tip)).toThrow(NonManifoldRejection);
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
    });

    it('still takes a line to a tip inside the patch, off its sides', () => {
        const { mesh, a3, b0 } = bezierPatch();
        const tip = wireTipAt(mesh, a3, new Vector3(0.3, 0, 0));
        mesh.makeFaceEdge(b0, tip);
        expect(validateMesh(mesh)).toEqual([]);
    });
});
