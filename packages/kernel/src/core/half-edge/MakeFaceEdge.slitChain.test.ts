import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import type { BezierCurve } from './EdgeCurve';
import { addPolygonPrismShell } from './CuboidBuilder';
import { validateMesh } from './MeshValidator';

/**
 * Surface the kernel bug discovered by the Phase-2 random
 * alphabet fuzz: `makeFaceEdge` leaves face-loop ownership broken on a
 * face that is geometrically separate from the new wire's endpoints.
 *
 * Scenarios — all minimized from the fuzz corpus seed.
 */
describe('makeFaceEdge — bridge from isolated wire to prism corner', () => {
    it('preserves face-loop ownership: solo free vertex → prism corner (no incident wire)', () => {
        // Even simpler than the original fuzz seed — single isolated
        // vertex with NO incident edges, sitting inside the prism's
        // bottom face. makeFaceEdge bridges it to a prism corner.
        // (Passes — this is the control case.)
        const mesh = new HalfEdgeMesh();

        const v = mesh.addVertex(new Vector3(0, 0, 0));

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

        expect(validateMesh(mesh)).toEqual([]);
    });

    it('preserves face-loop ownership: free vertex with one plain wire edge along +x (coincident direction)', () => {
        // The minimal triggering scenario. Existing wire from v goes to
        // (3,0,0) along +x. The new edge from v to base[0] at (0.5,0,0)
        // ALSO points along +x. At v, sortEdgesAtVertex sees two
        // coincident-direction outgoing edges and can't sort them.
        // This is the same underlying root cause as an earlier bug, leaking through a
        // different surface (bridging-into-face's-corner topology).
        const mesh = new HalfEdgeMesh();

        const v = mesh.addVertex(new Vector3(0, 0, 0));
        const tail = mesh.addVertex(new Vector3(3, 0, 0)); // along +x — coincident with base[0]
        mesh.makeFaceEdge(v, tail);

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

        expect(validateMesh(mesh)).toEqual([]);
    });

    it('non-coincident wire direction at v: bridge to prism corner is clean (control case)', () => {
        // Same setup but tail is along +y instead of +x. The new edge
        // to base[0] (along +x) has a distinct direction from the
        // existing wire. sortEdgesAtVertex CAN distinguish them and the
        // bug should not fire.
        const mesh = new HalfEdgeMesh();

        const v = mesh.addVertex(new Vector3(0, 0, 0));
        const tail = mesh.addVertex(new Vector3(0, 3, 0)); // along +y — NOT coincident with base[0]
        mesh.makeFaceEdge(v, tail);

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

        expect(validateMesh(mesh)).toEqual([]);
    });

    it('preserves face-loop ownership after bridging a Bezier-rail vertex to a prism corner (fuzz seed)', () => {
        const mesh = new HalfEdgeMesh();

        const railA: BezierCurve = {
            type: 'bezier-cubic',
            controls: [
                new Vector3(0, 0, 0),
                new Vector3(1, 2, 0),
                new Vector3(2, 2, 0),
                new Vector3(3, 0, 0),
            ],
        };
        const offset = new Vector3(0, 0.5, 0.5);
        const twist = 0.1;
        const railB: BezierCurve = {
            type: 'bezier-cubic',
            controls: [
                railA.controls[0].clone().add(offset),
                railA.controls[1].clone().add(offset).add(new Vector3(0, twist, 0)),
                railA.controls[2].clone().add(offset),
                railA.controls[3].clone().add(offset),
            ],
        };

        const va0 = mesh.addVertex(railA.controls[0].clone());
        const va3 = mesh.addVertex(railA.controls[3].clone());
        const vb0 = mesh.addVertex(railB.controls[3].clone());
        const vb3 = mesh.addVertex(railB.controls[0].clone());
        mesh.makeBezierEdge(va0, va3, railA);
        const railBReversed: BezierCurve = {
            type: 'bezier-cubic',
            controls: [
                railB.controls[3].clone(),
                railB.controls[2].clone(),
                railB.controls[1].clone(),
                railB.controls[0].clone(),
            ],
        };
        mesh.makeBezierEdge(vb0, vb3, railBReversed);
        void va3; void vb0; void vb3;

        expect(validateMesh(mesh)).toEqual([]);

        const baseCorners: Vector3[] = [];
        for (let i = 0; i < 3; i++) {
            const t = (i / 3) * Math.PI * 2;
            baseCorners.push(new Vector3(0.5 * Math.cos(t), 0.5 * Math.sin(t), 0));
        }
        addPolygonPrismShell(mesh, baseCorners, 0.5);
        expect(validateMesh(mesh)).toEqual([]);

        const baseCorner0 = mesh.findVertexAt(baseCorners[0], 1e-9);
        if (!baseCorner0) throw new Error('test setup: base corner vertex missing');
        mesh.makeFaceEdge(va0, baseCorner0);

        expect(validateMesh(mesh)).toEqual([]);
    });
});
