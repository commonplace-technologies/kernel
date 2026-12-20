// Regression for docs/limitations/retired/a-zero-area-sliver-folded-into-the-wrong-neighbor-and-a-coplanar-frag.md
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../../math/linear';
import { HalfEdgeMesh } from '../HalfEdgeMesh';
import { validateMesh } from '../MeshValidator';
import { addCuboidShell, closeBottomFromNullFaceLoop } from '../CuboidBuilder';
import { meshDifference, meshUnion } from '../../bsp/MeshBoolean';

// ---------------------------------------------------------------------------
// Two BSP assembly defects found by ADR-026 §G slice 4 — CLOSED 2026-10-01
// ---------------------------------------------------------------------------
// The limitations list: "A zero-area sliver folded into the wrong neighbor"
// and "A coplanar fragment against a non-convex face was taken whole".
describe('regression: BSP assembly — a sliver folded across its short edge, and a fragment taken whole against a non-convex coplanar face — CLOSED 2026-10-01', () => {
    const cuboid = (min: [number, number, number], max: [number, number, number]) => {
        const m = new HalfEdgeMesh();
        addCuboidShell(m, { min: new Vector3(...min), max: new Vector3(...max) });
        return m;
    };

    it('a pipe cut from two cylinders: no wall facet reaches across the end annulus to the other wall', () => {
        const solid = (r: number, z0: number, z1: number) => {
            const m = new HalfEdgeMesh();
            const { face } = m.makeCircleEdge(new Vector3(0, 0, z0), r, new Vector3(0, 0, 1));
            const under = face.outerLoop!.twin!;
            m.extrudeFace(face, z1 - z0);
            closeBottomFromNullFaceLoop(m, under);
            return m;
        };
        const pipe = meshDifference(solid(5.5, -1, 9), solid(4, -2, 10));
        if (!pipe.ok) throw new Error('Boolean failed');
        expect(validateMesh(pipe.mesh, '+1', { expectClosed: true })).toEqual([]);
        for (const f of pipe.mesh.faces.values()) {
            const verts = pipe.mesh.getFaceVertices(f, 'outer').map((v) => v.position);
            if (verts.every((p) => Math.abs(p.z + 1) < 1e-9) || verts.every((p) => Math.abs(p.z - 9) < 1e-9)) continue;
            const radii = verts.map((p) => Math.hypot(p.x, p.y));
            // One facet had a vertex on EACH wall (a spread of 1.5) before the fix.
            expect(Math.max(...radii) - Math.min(...radii)).toBeLessThan(0.1);
        }
    }, 240_000);

    it('a box standing on a notched top face and overhanging the notch keeps its floor over the notch', () => {
        const block = meshDifference(cuboid([-5, -5, 0], [5, 5, 8]), cuboid([-1.5, 3, 4.8], [1.5, 7, 10]));
        if (!block.ok) throw new Error('fixture failed');
        const r = meshUnion(block.mesh, cuboid([-4, -4, 8], [4, 4.5, 10]));
        // `open-result` before the fix: the floor over the notch was dropped.
        expect(r.ok).toBe(true);
        if (r.ok) expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
    });
});