/**
 * Targeted unit tests for the L2 fuzz ops. These pin behavior
 * independent of fuzz randomness — the property runs in
 * `fuzz.test.ts` exercise the ops in random sequences, but a regression
 * that, say, breaks `filletEdgePair` on the simplest possible mesh
 * could go unnoticed if the random sequences happen to skip it.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../../../../../packages/kernel/src/core/math/linear';
import { HalfEdgeMesh } from '../../../../../packages/kernel/src/core/half-edge/HalfEdgeMesh';
import { validateMesh } from '../../../../../packages/kernel/src/core/half-edge/MeshValidator';
import { extrudeFaceOp, filletEdgePairOp } from './L2-constructors';

describe('filletEdgePairOp', () => {
    it('canApply returns false on an empty mesh (no faces)', () => {
        const mesh = new HalfEdgeMesh();
        expect(filletEdgePairOp.canApply(mesh)).toBe(false);
    });

    it('canApply returns true once a triangle face exists', () => {
        const mesh = new HalfEdgeMesh();
        const v0 = mesh.addVertex(new Vector3(0, 0, 0));
        const v1 = mesh.addVertex(new Vector3(1, 0, 0));
        const v2 = mesh.addVertex(new Vector3(0, 1, 0));
        mesh.makeFaceEdge(v0, v1);
        mesh.makeFaceEdge(v1, v2);
        mesh.makeFaceEdge(v2, v0);
        expect(mesh.faces.size).toBe(1);
        expect(filletEdgePairOp.canApply(mesh)).toBe(true);
    });

    it('apply on a planar quad leaves the mesh validating cleanly', () => {
        const mesh = new HalfEdgeMesh();
        const v0 = mesh.addVertex(new Vector3(0, 0, 0));
        const v1 = mesh.addVertex(new Vector3(2, 0, 0));
        const v2 = mesh.addVertex(new Vector3(2, 2, 0));
        const v3 = mesh.addVertex(new Vector3(0, 2, 0));
        mesh.makeFaceEdge(v0, v1);
        mesh.makeFaceEdge(v1, v2);
        mesh.makeFaceEdge(v2, v3);
        mesh.makeFaceEdge(v3, v0);
        expect(validateMesh(mesh)).toEqual([]);

        filletEdgePairOp.apply(mesh, {
            faceIdx: 0,
            cornerIdx: 0,
            radiusFrac: 0.25,
        });

        // Whatever the op did (apply may bail silently if the picked
        // corner is geometrically degenerate), the mesh must validate.
        // This is the regression guard for a phantom face.
        expect(validateMesh(mesh)).toEqual([]);
        // The op runs the kernel's `filletCorner`: the
        // corner is rounded by a tangent arc, the face kept whole.
        const arcs = [...mesh.halfEdges.values()].filter((h) => h.curve.type === 'arc');
        expect(arcs.length).toBe(2);
        expect(mesh.faces.size).toBe(1);
    });

    it('apply repeatedly across all four corners stays valid', () => {
        // Stack 4 fillet ops back-to-back on a 4×4 square. Each picks a
        // different `cornerIdx` so different corners get filleted.
        // After all four, the mesh should still validate — covers the
        // case where one fillet's leftover topology feeds into the
        // next.
        const mesh = new HalfEdgeMesh();
        const v0 = mesh.addVertex(new Vector3(0, 0, 0));
        const v1 = mesh.addVertex(new Vector3(4, 0, 0));
        const v2 = mesh.addVertex(new Vector3(4, 4, 0));
        const v3 = mesh.addVertex(new Vector3(0, 4, 0));
        mesh.makeFaceEdge(v0, v1);
        mesh.makeFaceEdge(v1, v2);
        mesh.makeFaceEdge(v2, v3);
        mesh.makeFaceEdge(v3, v0);

        for (let cornerIdx = 0; cornerIdx < 8; cornerIdx++) {
            filletEdgePairOp.apply(mesh, { faceIdx: 0, cornerIdx, radiusFrac: 0.2 });
            expect(validateMesh(mesh)).toEqual([]);
        }
    });
});

describe('extrudeFaceOp (smoke — pinned alongside filletEdgePair)', () => {
    it('canApply returns false on an empty mesh', () => {
        const mesh = new HalfEdgeMesh();
        expect(extrudeFaceOp.canApply(mesh)).toBe(false);
    });
});
