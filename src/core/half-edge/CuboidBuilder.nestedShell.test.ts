import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { addPolygonPrismShell, addCuboidShell } from './CuboidBuilder';

// Cuboid and polygon prism: a coplanar nested shell
// trips `closeBottomFromNullFaceLoop` because detectFace's H2 hole-
// routing path reassigns the outer-twin half-edge to the outer shell's
// base face when the inner shell's base lies geometrically inside the
// outer's base on the same plane. Fix: `detachH2HoleIfRouted` reverses
// the H2 routing before `extrudeFace` runs (CuboidBuilder.ts:131-147).

describe('CuboidBuilder — coplanar nested shells', () => {
    // Direct reproducer: two triangle prisms at the same height /
    // origin on z=0, inner radius < outer radius. Pre-fix, the second
    // `addPolygonPrismShell` threw "closeBottomFromNullFaceLoop:
    // start half-edge already belongs to a face".
    it('authors a triangle prism inside another triangle prism (same base plane)', () => {
        const mesh = new HalfEdgeMesh();
        const corners = (r: number) => {
            const cs: Vector3[] = [];
            for (let i = 0; i < 3; i++) {
                const t = (i / 3) * Math.PI * 2;
                cs.push(new Vector3(r * Math.cos(t), r * Math.sin(t), 0));
            }
            return cs;
        };

        addPolygonPrismShell(mesh, corners(0.6), 0.5);
        expect(mesh.faces.size).toBe(5);

        addPolygonPrismShell(mesh, corners(0.5), 0.5);
        expect(mesh.faces.size).toBe(10);
    });

    it('authors a cuboid inside another cuboid (shared base plane)', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        expect(mesh.faces.size).toBe(6);

        addCuboidShell(mesh, { min: new Vector3(0.2, 0.2, 0), max: new Vector3(0.8, 0.8, 1) });
        expect(mesh.faces.size).toBe(12);
    });

    it('authors a fully-interior cuboid inside another cuboid (no shared geometry)', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        addCuboidShell(mesh, {
            min: new Vector3(0.2, 0.2, 0.2),
            max: new Vector3(0.8, 0.8, 0.8),
        });
        expect(mesh.faces.size).toBe(12);
    });
});
