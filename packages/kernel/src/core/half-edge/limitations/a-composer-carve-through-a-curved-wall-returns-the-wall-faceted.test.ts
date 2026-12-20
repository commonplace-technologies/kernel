// Regression for docs/limitations/retired/a-composer-carve-through-a-curved-wall-returns-the-wall-faceted.md
import { describe, it, expect, beforeAll } from 'vitest';
import { Vector3 } from '../../math/linear';
import { HalfEdgeMesh } from '../HalfEdgeMesh';
import { validateMesh, computeEulerPoincareCounts } from '../MeshValidator';
import { addPolygonPrismShell } from '../CuboidBuilder';
import { cylinderWall, frustumWall, type Wall } from '../../bsp/TessellationGateway.hostPatch.testutil';
import { loadHostPatchImpl } from '../HostPatchCore';
import { carveCutterRefitted } from '../../bsp/TrimmedRailDrill';

// ─────────────────────────────────────────────────────────────────────
// CLOSED 2026-10-18. A cut through a curved wall
// went through the compositor and came back with every face flat. The
// Offset tool now carves through a rail wall with the BSP Boolean
// re-fitted (`carveCutterRefitted`), and the wall stays one face on its
// surface: a 2 × 2 window through a plain cylinder and through a cone.
// ─────────────────────────────────────────────────────────────────────
describe('regression: a composer carve through a curved wall returned the wall faceted — CLOSED 2026-10-18', () => {
    beforeAll(async () => { await loadHostPatchImpl(); }, 30000);

    /** A 2 × 2 window square to x at radius `x`, swept in through the whole solid. */
    function carveWindow(w: Wall, x: number): void {
        const prism = new HalfEdgeMesh();
        addPolygonPrismShell(prism, [
            new Vector3(x, -1, 3), new Vector3(x, 1, 3),
            new Vector3(x, 1, 5), new Vector3(x, -1, 5),
        ], -2 * x);
        carveCutterRefitted(w.mesh, prism);
    }

    for (const [name, make, x] of [
        ['a plain cylinder', () => cylinderWall('monogon cylinder', 5, 8), 5.5],
        ['a cone', () => frustumWall(5, 8, 0.6), 6],
    ] as const) {
        it(`a window through ${name}: clean, genus 1, and the wall one face on its surface`, () => {
            const w = make();
            carveWindow(w, x);
            expect(validateMesh(w.mesh, '+1', { expectClosed: true })).toEqual([]);
            expect(computeEulerPoincareCounts(w.mesh)).toMatchObject({ C: 1, G: 1 });
            const curved = [...w.mesh.faces.values()].filter((f) => f.surface.kind !== 'planar');
            expect(curved).toHaveLength(1);
            for (const v of w.mesh.getFaceVertices(curved[0])) expect(w.offSurface(v.position)).toBeLessThan(1e-6 * w.scale);
        }, 60000);
    }
});
