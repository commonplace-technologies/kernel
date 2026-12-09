// Regression for docs/limitations/retired/rule-10-measured-a-curved-shell-by-its-corners.md
import { describe, it, expect, beforeAll } from 'vitest';
import { Vector3 } from '../../math/linear';
import { HalfEdgeMesh } from '../HalfEdgeMesh';
import { validateMesh, computeSignedVolume } from '../MeshValidator';
import { addCuboidShell } from '../CuboidBuilder';
import { loadDevelopedArcEvaluator } from '../DevelopedArcCore';
import { monogonHost, localBox, refit } from '../../bsp/TrimmedRailRefit.testutil';

// ---------------------------------------------------------------------------
// Rule 10 read a curved shell's volume off its corners — CLOSED 2026-10-01
// ---------------------------------------------------------------------------
describe('regression: rule 10 measured a curved shell by its corners (found by ADR-026 §G) — CLOSED 2026-10-01', () => {
    beforeAll(async () => {
        await loadDevelopedArcEvaluator();
    });

    it('a cylinder raised from a circle has its real volume, not zero', () => {
        const host = monogonHost('cylinder', { radius: 5, height: 8 });
        const exact = Math.PI * 25 * 8;
        // Two vertices: the corner fan reads 0, which rule 10 could not
        // tell from "degenerate" — an inverted cylinder passed as a solid.
        expect(Math.abs(computeSignedVolume(host.mesh) - exact) / exact).toBeLessThan(2e-3);
    });

    it('a correctly wound notched cylinder is not reported as inverted', () => {
        const host = monogonHost('cylinder', { radius: 5, height: 8 });
        const { mesh } = refit(host, localBox(host, new Vector3(-1.5, 3, 2), new Vector3(1.5, 7, 6)));
        // Eight corners on a curved shell: the corner fan read −6.3.
        expect(computeSignedVolume(mesh)).toBeGreaterThan(600);
        expect(validateMesh(mesh, '+1')).toEqual([]);
    });

    it('control: a polyhedron is still measured exactly by its corners', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(2, 3, 4) });
        expect(computeSignedVolume(mesh)).toBe(24);
    });
});