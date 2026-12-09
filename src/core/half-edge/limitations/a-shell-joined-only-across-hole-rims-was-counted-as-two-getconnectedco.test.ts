// Regression for docs/limitations/retired/a-shell-joined-only-across-hole-rims-was-counted-as-two-getconnectedco.md
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../../math/linear';
import { HalfEdgeMesh } from '../HalfEdgeMesh';
import { validateMesh } from '../MeshValidator';
import { addCuboidShell } from '../CuboidBuilder';
import { meshDifference } from '../../bsp/MeshBoolean';

// ---------------------------------------------------------------------------
// One shell counted as two across a hole's rim — CLOSED 2026-10-01
// ---------------------------------------------------------------------------
// The limitations list: "A shell joined only across hole rims was counted as
// two".
describe('regression: a drilled box is one shell, and its cap is one holed face — CLOSED 2026-10-01', () => {
    const cuboid = (min: [number, number, number], max: [number, number, number]) => {
        const m = new HalfEdgeMesh();
        addCuboidShell(m, { min: new Vector3(...min), max: new Vector3(...max) });
        return m;
    };

    it('box minus a through-shaft: both mouths are inner loops, and every start face reaches the whole shell', () => {
        const r = meshDifference(cuboid([0, 0, 0], [4, 4, 4]), cuboid([1, 1, -1], [2, 2, 5]));
        if (!r.ok) throw new Error('Boolean failed');
        const mesh = r.mesh;
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        // Before the sliver fold fix one cap was a single loop bridged to
        // its hole, with a 17th vertex left on an edge of the box.
        expect(mesh.vertices.size).toBe(16);
        expect([...mesh.faces.values()].filter((f) => f.innerLoops.length === 1).length).toBe(2);
        // Before the walk read inner loops, a start on a cap never reached
        // the tunnel's walls.
        const every = new Set(mesh.faces.keys());
        for (const f of mesh.faces.values()) {
            const reached = [...mesh.getConnectedComponent(f.id)].filter((id) => mesh.faces.has(id));
            expect(new Set(reached)).toEqual(every);
        }
    });
});