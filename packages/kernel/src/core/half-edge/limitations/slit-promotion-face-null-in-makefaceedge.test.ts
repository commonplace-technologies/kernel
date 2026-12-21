// Regression for docs/limitations/retired/slit-promotion-face-null-in-makefaceedge.md
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../../math/linear';
import { HalfEdgeMesh } from '../HalfEdgeMesh';
import { validateMesh } from '../MeshValidator';
import { addPolygonPrismShell } from '../CuboidBuilder';

// ---------------------------------------------------------------------------
// Limitation 4: slit-promotion face=null
// ---------------------------------------------------------------------------
//
// The limitations list: "The slit-promotion face=null case is closed
// by `HalfEdgeMesh.propagateFaceAlongWireChain`."
//
// Existing coverage is in `MakeFaceEdge.slitChain.test.ts`. This
// regression pins the minimal reproducer cited in the
// `sortEdgesAtVertex` doc-comment chain (PHASE-2 KERNEL-BUG GATE block
// in a host test).
// ---------------------------------------------------------------------------
describe('regression: makeFaceEdge from free-with-wire vertex to prism corner', () => {
    it('preserves face-loop ownership when bridging across a wire chain', () => {
        const mesh = new HalfEdgeMesh();

        // Free vertex at origin with a single wire edge along +x.
        const v = mesh.addVertex(new Vector3(0, 0, 0));
        const tail = mesh.addVertex(new Vector3(3, 0, 0));
        mesh.makeFaceEdge(v, tail);

        // Author a triangle prism at the origin. Its base[0] corner
        // sits along the +x direction from v, sharing the wire's
        // tangent. The slit-handling pass must propagate the new
        // face attribution along the wire chain.
        const baseCorners: Vector3[] = [];
        for (let i = 0; i < 3; i++) {
            const t = (i / 3) * Math.PI * 2;
            baseCorners.push(new Vector3(0.5 * Math.cos(t), 0.5 * Math.sin(t), 0));
        }
        addPolygonPrismShell(mesh, baseCorners, 0.5);
        expect(validateMesh(mesh)).toEqual([]);

        const baseCorner0 = mesh.findVertexAt(baseCorners[0], 1e-9);
        if (!baseCorner0) throw new Error('test setup: base corner vertex missing');
        mesh.makeFaceEdge(v, baseCorner0);

        // The propagateFaceAlongWireChain fix means this passes
        // without "in loop has face=null" errors. If that fix
        // ever regresses, validateMesh surfaces it here.
        expect(validateMesh(mesh)).toEqual([]);
    });
});