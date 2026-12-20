// Regression for docs/limitations/retired/a-shell-authored-on-another-shell-s-corners-was-refused.md
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../../math/linear';
import { HalfEdgeMesh } from '../HalfEdgeMesh';
import { validateMesh } from '../MeshValidator';
import { addCuboidShell, addPolygonPrismShell } from '../CuboidBuilder';

// ---------------------------------------------------------------------------
// Limitation 2: coincident-shell authoring — CLOSED 2026-10-04
// ---------------------------------------------------------------------------
//
// The shell builders refused a shell whose every base corner coincided
// with an existing vertex (`coincident-shell`, ADR-034). ADR-108
// K9 row 4 lifted the refusal: the builders add fresh vertices, so the new
// shell is a second closed shell (nothing shared, the mesh valid), the live
// compositor shows the two welded (ADR-090), and a line drawn from a corner
// the two share lands on the shell it is drawn on (`CoincidentVertices.ts`).
// These assertions previously pinned the refusal; they now pin the answer.
// Full coverage: `CuboidBuilder.coincidentShell.test.ts`.
// ---------------------------------------------------------------------------
describe('regression: a shell authored on another shell\'s corners — CLOSED 2026-10-04', () => {
    it('addCuboidShell authors an identical second cuboid as a second closed shell', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        expect(mesh.faces.size).toBe(12);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
    });

    it('addPolygonPrismShell authors an identical second prism, and one stacked on its top', () => {
        const mesh = new HalfEdgeMesh();
        const corners: Vector3[] = [];
        for (let i = 0; i < 5; i++) {
            const t = (i / 5) * Math.PI * 2;
            corners.push(new Vector3(0.5 * Math.cos(t), 0.5 * Math.sin(t), 0));
        }
        addPolygonPrismShell(mesh, corners, 0.5);
        addPolygonPrismShell(mesh, corners, 0.5);
        addPolygonPrismShell(mesh, corners.map((c) => c.clone().setZ(0.5)), 0.5);
        expect(mesh.faces.size).toBe(21);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
    });
});