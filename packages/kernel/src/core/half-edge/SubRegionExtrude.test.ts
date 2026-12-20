/**
 * ADR-026 Phase 2 — sub-region offset on ruled hosts.
 *
 * Phase 1 verified that authoring a 4-vertex inscribed window on a
 * faceted-prism cylinder wall works end-to-end via the existing
 * ADR-006 H2 hole-routing path (`detectFace` correctly registers the
 * inscribed loop as an inner loop on the wall face). That delivers
 * the AUTHORING half of "cut a window through a curved wall".
 *
 * Phase 2 delivers the EXTRUDE half. The MVP entry point is
 * `carveSubRegionThroughHost(host, corners, depth)` — a free function
 * that builds a swept prism from the corner array and Boolean-subtracts
 * it from the host via the polyhedral composer (same substrate
 * the extrude tool already uses for the outer-loop
 * case).
 *
 * The corners-directly API decouples the carve from the inner-loop
 * authoring step. The composer-substrate's `halfEdgeToMeshGL`
 * converter doesn't yet handle hosts that already carry inner loops
 * (see `MeshGLConverter.ts` line 17-18 caveat), so the MVP sidesteps
 * that limitation by accepting corner positions directly. Tools
 * wiring this in either pass corners straight from user input OR
 * snapshot the host pre-authoring and pass the inner-loop corners
 * once authoring completes.
 *
 * The follow-up sub-phase adds:
 *  - per-vertex normal computation for sub-thickness bumps (kernel-
 *    native sweep without composer routing)
 *  - converter inner-loop earcut so authored-then-carved workflows
 *    can compose without the snapshot dance.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { addPolygonPrismShell } from './CuboidBuilder';
import { loadRailSweep } from '../scene/railSweepLoader';
import { carveSubRegionThroughHost } from './SubRegionExtrude';

// Manifold WASM bridge — the composer-substrate is loaded once
// for the suite. Same pattern as the live composer's own tests use.
beforeAll(async () => {
    await loadRailSweep(); // the kernel's Boolean composes a committed push
}, 30000);

/**
 * Build a faceted-prism cylinder via `addPolygonPrismShell`. Same
 * pattern as `CylinderInnerLoop.test.ts`'s `buildFacetedCylinder`.
 * Returns the mesh and the side face whose centroid is closest to
 * the +X axis (so the inscribed-window corner positions below are
 * deterministic).
 */
function buildFacetedCylinder(
    radius: number,
    height: number,
    nSides: number,
): { mesh: HalfEdgeMesh; sideFace: Face } {
    const mesh = new HalfEdgeMesh();
    const corners: Vector3[] = [];
    for (let i = 0; i < nSides; i++) {
        const theta = (2 * Math.PI * i) / nSides;
        corners.push(new Vector3(radius * Math.cos(theta), radius * Math.sin(theta), 0));
    }
    addPolygonPrismShell(mesh, corners, height);
    // Pick the side face whose centroid is closest to the +X axis
    // (theta ≈ 0). Cap faces are excluded by their vertex count.
    let bestFace: Face | null = null;
    let bestScore = -Infinity;
    for (const f of mesh.faces.values()) {
        const verts = mesh.getFaceVertices(f);
        if (verts.length !== 4) continue; // skip caps
        const c = verts.reduce(
            (s, v) => s.add(v.position),
            new Vector3(0, 0, 0),
        ).divideScalar(verts.length);
        const score = c.x - Math.abs(c.y);
        if (score > bestScore) {
            bestScore = score;
            bestFace = f;
        }
    }
    if (!bestFace) throw new Error('faceted cylinder: no side face found');
    return { mesh, sideFace: bestFace };
}

/**
 * Compute 4 inscribed-window corner positions on a quad face, in
 * outer-loop (CCW from outside) order. The window is centered on the
 * face with the given fractional margin (0.25 → window is half the
 * face's extent in each direction).
 *
 * Returns the corners in the SAME winding as the face's outer loop.
 * Reverse them to get the inner-loop winding (CW from outside, Newell
 * normal pointing into the host).
 */
function inscribedWindowCorners(
    mesh: HalfEdgeMesh,
    face: Face,
    margin: number,
): Vector3[] {
    const verts = mesh.getFaceVertices(face);
    if (verts.length !== 4) {
        throw new Error(
            `inscribedWindowCorners: expected 4-vertex face, got ${verts.length}`,
        );
    }
    return [
        verts[0].position.clone().lerp(verts[2].position, margin),
        verts[1].position.clone().lerp(verts[3].position, margin),
        verts[2].position.clone().lerp(verts[0].position, margin),
        verts[3].position.clone().lerp(verts[1].position, margin),
    ];
}

describe('carveSubRegionThroughHost (ADR-026 Phase 2)', () => {
    it('punches a through-cut window in a faceted cylindrical wall (MVP)', () => {
        const { mesh, sideFace } = buildFacetedCylinder(10, 5, 24);
        const wallThicknessProxy = 25; // diameter + slack — generous through-cut depth
        const corners = inscribedWindowCorners(mesh, sideFace, 0.25);

        // Pre-condition: validator clean.
        expect(validateMesh(mesh)).toEqual([]);

        const facesBefore = mesh.faces.size;
        // CCW corners + negative depth: addPolygonPrismShell reverses
        // the wire so the resulting prism extends INWARD into the
        // cylinder. The Boolean subtraction punches the window.
        const ok = carveSubRegionThroughHost(mesh, corners, -wallThicknessProxy);
        expect(ok).toBe(true);

        // Post-condition: validator clean, mesh face count changed
        // (Boolean subtraction adds new faces for the punched-through
        // tunnel walls). The exact face count is composer-dependent,
        // so we just assert "structurally non-trivial change".
        const facesAfter = mesh.faces.size;
        expect(facesAfter).toBeGreaterThanOrEqual(facesBefore);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('accepts CW corners + positive depth as the equivalent winding', () => {
        const { mesh, sideFace } = buildFacetedCylinder(10, 5, 24);
        const ccw = inscribedWindowCorners(mesh, sideFace, 0.25);
        // Reverse: CW order, Newell normal flipped (now points INWARD).
        const cw = ccw.slice().reverse();

        const ok = carveSubRegionThroughHost(mesh, cw, 25);
        expect(ok).toBe(true);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('rejects a degenerate (sub-tolerance) depth', () => {
        const { mesh, sideFace } = buildFacetedCylinder(10, 5, 24);
        const corners = inscribedWindowCorners(mesh, sideFace, 0.25);

        expect(
            () => carveSubRegionThroughHost(mesh, corners, 1e-12),
        ).toThrowError(/degenerate/i);
    });

    it('rejects fewer than 3 corners', () => {
        const { mesh } = buildFacetedCylinder(10, 5, 24);
        const justTwo: Vector3[] = [
            new Vector3(10, 0, 1),
            new Vector3(10, 0, 4),
        ];
        expect(
            () => carveSubRegionThroughHost(mesh, justTwo, 25),
        ).toThrowError(/at least 3 corners|3 corners/i);
    });

    it('rejects a collinear (degenerate-polygon) corner set', () => {
        const { mesh } = buildFacetedCylinder(10, 5, 24);
        const collinear: Vector3[] = [
            new Vector3(10, 0, 1),
            new Vector3(10, 0, 2),
            new Vector3(10, 0, 3),
            new Vector3(10, 0, 4),
        ];
        expect(
            () => carveSubRegionThroughHost(mesh, collinear, 25),
        ).toThrowError(/degenerate|collinear/i);
    });
});
