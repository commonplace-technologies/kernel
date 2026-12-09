// Regression for docs/limitations/retired/coplanar-nested-prism-h2-hole-routing.md
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../../math/linear';
import { HalfEdgeMesh } from '../HalfEdgeMesh';
import { validateMesh } from '../MeshValidator';
import { addCuboidShell, addPolygonPrismShell } from '../CuboidBuilder';

// ---------------------------------------------------------------------------
// Limitation 3: coplanar-nested-prism H2 hole-routing
// ---------------------------------------------------------------------------
//
// The limitations list: "The coplanar-nested-prism H2 hole-routing case
// is closed by `CuboidBuilder.detachH2HoleIfRouted`."
//
// Existing coverage is in `CuboidBuilder.nestedShell.test.ts`. This
// regression confirms the fix's surface remains intact for both the
// triangle-in-triangle and the cuboid-in-cuboid paths cited in the limitations list note.
// ---------------------------------------------------------------------------
describe('regression: coplanar-nested-prism authoring succeeds', () => {
    function regularPolygonCorners(n: number, r: number): Vector3[] {
        const cs: Vector3[] = [];
        for (let i = 0; i < n; i++) {
            const t = (i / n) * Math.PI * 2;
            cs.push(new Vector3(r * Math.cos(t), r * Math.sin(t), 0));
        }
        return cs;
    }

    it('authors a triangle prism inside another triangle prism on the same base plane', () => {
        const mesh = new HalfEdgeMesh();
        addPolygonPrismShell(mesh, regularPolygonCorners(3, 0.6), 0.5);
        expect(mesh.faces.size).toBe(5);
        addPolygonPrismShell(mesh, regularPolygonCorners(3, 0.5), 0.5);
        expect(mesh.faces.size).toBe(10);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('authors a cuboid inside another cuboid sharing a base plane', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        expect(mesh.faces.size).toBe(6);
        addCuboidShell(mesh, { min: new Vector3(0.2, 0.2, 0), max: new Vector3(0.8, 0.8, 1) });
        expect(mesh.faces.size).toBe(12);
        expect(validateMesh(mesh)).toEqual([]);
    });
});