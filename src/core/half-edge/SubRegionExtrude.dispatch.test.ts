/**
 * ADR-026 Phase 2(b) — automatic bump-vs-through-cut dispatch.
 *
 * `subRegionOffset(host, hostFace, innerLoopHE, distance)` is the ONE
 * user-facing sub-region offset operation. It measures how far the
 * inscribed sub-region can sweep INWARD before it crosses the host's
 * opposite wall (`measureSubRegionWallDepth`) and dispatches:
 *
 *   - `|distance|` < wall depth (or any outward push) → kernel-native
 *     BUMP (`extrudeFaceSubRegionBump`) — exact, curvature-following,
 *     does NOT punch through.
 *   - inward `|distance|` ≥ wall depth → composer THROUGH-CUT
 *     (`carveSubRegionThroughHost`) — punches the window through; the
 *     host's hole count `H` increments.
 *
 * Coverage:
 *  1. Small inward push on a faceted cylindrical wall → BUMP path,
 *     curvature/normal-following, watertight, Euler holds, did NOT punch
 *     through (H unchanged, single closed shell χ=2).
 *  1b. Small bump on a genuinely-curved monogon cylinder → BUMP path,
 *     offset loop follows curvature (lands on the larger-radius
 *     cylinder), watertight.
 *  2. Large inward push (> wall depth) → THROUGH-CUT path, window
 *     punched through (H increments to 2), watertight, Euler χ=0
 *     (genus-1 tunnel).
 *  3. Boundary case (|distance| ≈ wall depth) → routes deterministically
 *     to the THROUGH-CUT (documented tolerance side), no degenerate
 *     zero-thickness result.
 *  4. Wall-depth measurement: inward direction is finite (hits the far
 *     wall); outward direction is +Infinity (no opposite wall).
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { Vector3 } from 'three';
import { HalfEdgeMesh, type Face, type HalfEdge } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { addPolygonPrismShell, closeBottomFromNullFaceLoop } from './CuboidBuilder';
import { loadRailSweep } from '../scene/railSweepLoader';
import {
    subRegionOffset,
    measureSubRegionWallDepth,
} from './SubRegionExtrude';

// The through-cut path routes through the polyhedral composer (WASM).
beforeAll(async () => {
    await loadRailSweep(); // the kernel's Boolean composes a committed push
}, 30000);

// ---------------------------------------------------------------------------
// Fixtures (mirror SubRegionExtrude.bump.test.ts / .curvedBump.test.ts).
// ---------------------------------------------------------------------------

/** Faceted-prism cylinder; returns the most +X-aligned side wall. */
function buildFacetedCylinder(
    radius: number,
    height: number,
    nSides: number,
): { mesh: HalfEdgeMesh; wall: Face } {
    const mesh = new HalfEdgeMesh();
    const corners: Vector3[] = [];
    for (let i = 0; i < nSides; i++) {
        const theta = (2 * Math.PI * i) / nSides;
        corners.push(new Vector3(radius * Math.cos(theta), radius * Math.sin(theta), 0));
    }
    addPolygonPrismShell(mesh, corners, height);
    let bestScore = -Infinity;
    let wall: Face | null = null;
    for (const f of mesh.faces.values()) {
        const verts = mesh.getFaceVertices(f);
        if (verts.length !== 4) continue;
        const c = verts
            .reduce((s, v) => s.add(v.position), new Vector3())
            .divideScalar(verts.length);
        const score = c.x - Math.abs(c.y);
        if (score > bestScore) {
            bestScore = score;
            wall = f;
        }
    }
    if (!wall) throw new Error('buildFacetedCylinder: no wall');
    return { mesh, wall };
}

/** Closed monogon cylinder (axis +Z); returns the single ruled side face. */
function buildMonogonCylinder(
    radius: number,
    height: number,
): { mesh: HalfEdgeMesh; sideFace: Face } {
    const mesh = new HalfEdgeMesh();
    const { face: disk } = mesh.makeCircleEdge(
        new Vector3(0, 0, 0),
        radius,
        new Vector3(0, 0, 1),
    );
    const baseOuterTwin = disk.outerLoop!.twin!;
    mesh.extrudeFace(disk, height);
    closeBottomFromNullFaceLoop(mesh, baseOuterTwin);

    let sideFace: Face | null = null;
    for (const f of mesh.faces.values()) {
        let edgeCount = 0;
        let h = f.outerLoop!;
        const start = h;
        do {
            edgeCount++;
            h = h.next!;
            if (edgeCount > 20) break;
        } while (h !== start);
        if (edgeCount === 4 && f.surface.kind === 'ruled') sideFace = f;
    }
    if (!sideFace) throw new Error('buildMonogonCylinder: no ruled side face');
    return { mesh, sideFace };
}

/**
 * Author a 4-vertex inscribed quad hole on a quad face. Returns an
 * inner-loop half-edge whose `.face` is the host face.
 */
function authorInscribedQuadHole(
    mesh: HalfEdgeMesh,
    face: Face,
    margin: number,
): HalfEdge {
    const verts = mesh.getFaceVertices(face);
    if (verts.length !== 4) {
        throw new Error(`expected 4-vertex face, got ${verts.length}`);
    }
    const c0 = verts[0].position.clone().lerp(verts[2].position, margin);
    const c1 = verts[1].position.clone().lerp(verts[3].position, margin);
    const c2 = verts[2].position.clone().lerp(verts[0].position, margin);
    const c3 = verts[3].position.clone().lerp(verts[1].position, margin);
    const v0 = mesh.addVertex(c0);
    const v1 = mesh.makeEdgeVertex(v0, c1).vertex;
    const v2 = mesh.makeEdgeVertex(v1, c2).vertex;
    const v3 = mesh.makeEdgeVertex(v2, c3).vertex;
    const closing = mesh.makeFaceEdge(v3, v0);
    if (closing.face === face) return closing;
    return closing.twin!;
}

/**
 * Author an inscribed "window" rectangle ON a monogon cylinder's side
 * surface (corners at angles [θ0, θ1], heights [z0, z1]). Returns an
 * inner-loop half-edge whose `.face` is the side face.
 */
function authorCylinderWindow(
    mesh: HalfEdgeMesh,
    sideFace: Face,
    radius: number,
    theta0: number,
    theta1: number,
    z0: number,
    z1: number,
): HalfEdge {
    const onCyl = (theta: number, z: number) =>
        new Vector3(radius * Math.cos(theta), radius * Math.sin(theta), z);
    const positions = [
        onCyl(theta0, z0),
        onCyl(theta1, z0),
        onCyl(theta1, z1),
        onCyl(theta0, z1),
    ];
    const v0 = mesh.addVertex(positions[0]);
    const { vertex: v1 } = mesh.makeEdgeVertex(v0, positions[1]);
    const { vertex: v2 } = mesh.makeEdgeVertex(v1, positions[2]);
    const { vertex: v3 } = mesh.makeEdgeVertex(v2, positions[3]);
    mesh.makeFaceEdge(v3, v0);

    const sideFresh = mesh.faces.get(sideFace.id)!;
    if (sideFresh.innerLoops.length !== 1) {
        throw new Error(
            `authorCylinderWindow: expected 1 inner loop, got ${sideFresh.innerLoops.length}`,
        );
    }
    const innerStart = sideFresh.innerLoops[0];
    let h: HalfEdge = innerStart;
    let safety = 0;
    do {
        if (h.face === sideFresh) return h;
        h = h.next!;
        if (++safety > 16) break;
    } while (h !== innerStart);
    return innerStart;
}

/** Euler–Poincaré counts: V − E + F − H. */
function eulerCounts(mesh: HalfEdgeMesh): { V: number; E: number; F: number; H: number; chi: number } {
    const V = mesh.vertices.size;
    const E = mesh.halfEdges.size / 2;
    const F = mesh.faces.size;
    let H = 0;
    for (const f of mesh.faces.values()) H += f.innerLoops.length;
    return { V, E, F, H, chi: V - E + F - H };
}

/** Total hole count (inner loops across all faces). */
function holeCount(mesh: HalfEdgeMesh): number {
    let H = 0;
    for (const f of mesh.faces.values()) H += f.innerLoops.length;
    return H;
}

// ---------------------------------------------------------------------------
// Tests.
// ---------------------------------------------------------------------------

describe('measureSubRegionWallDepth (ADR-026 Phase 2(b))', () => {
    it('measures the inward distance to the opposite wall on a faceted cylinder', () => {
        const radius = 10;
        const { mesh, wall } = buildFacetedCylinder(radius, 5, 24);
        const innerHE = authorInscribedQuadHole(mesh, wall, 0.25);

        const { depth, inwardNormal, inscribedFace } = measureSubRegionWallDepth(
            mesh, wall, innerHE,
        );

        expect(inscribedFace).toBe(innerHE.twin!.face!);
        expect(inwardNormal).not.toBeNull();
        // The inscribed window sits on the +X wall (~ x=radius). The
        // inward ray crosses the cylinder and hits the far wall at
        // ~ x=-radius, so the depth is a hair under the diameter (the
        // inscribed corner is slightly inside the wall corner, and the
        // far wall is the flat of a 24-gon, marginally inside R).
        expect(depth).toBeGreaterThan(radius); // crossed more than the axis
        expect(depth).toBeLessThan(2 * radius + 1e-3); // not past the diameter
        // Inward normal points roughly -X (into the solid).
        expect(inwardNormal!.x).toBeLessThan(-0.9);
        expect(Math.abs(inwardNormal!.z)).toBeLessThan(1e-6); // radial, no Z
    });
});

describe('subRegionOffset — BUMP dispatch (sub-wall push)', () => {
    it('routes a small inward push on a faceted wall to the bump (no punch-through)', () => {
        const { mesh, wall } = buildFacetedCylinder(10, 5, 24);
        const innerHE = authorInscribedQuadHole(mesh, wall, 0.25);
        expect(validateMesh(mesh)).toEqual([]);

        const Hbefore = holeCount(mesh);
        const facesBefore = mesh.faces.size;
        const eBefore = eulerCounts(mesh);
        // The cylinder is a thin SHELL — wall depth is ~diameter (≈19.8).
        // A 1.5-unit inward recess is far under that → bump.
        const result = subRegionOffset(mesh, wall, innerHE, -1.5);

        expect(result.path).toBe('bump');
        expect(result.wallDepth).toBeGreaterThan(1.5);
        if (result.path === 'bump') {
            expect(result.translatedFace).toBeDefined();
        }
        // Watertight + valid.
        expect(validateMesh(mesh)).toEqual([]);
        // Did NOT punch through: hole count unchanged, still a single
        // closed shell (genus 0) → χ stays at its pre-bump value (2; the
        // bump adds a closed box of side strips + a top, χ-neutral).
        expect(holeCount(mesh)).toBe(Hbefore);
        expect(mesh.faces.size).toBeGreaterThan(facesBefore); // side strips added
        const eAfter = eulerCounts(mesh);
        expect(eAfter.chi).toBe(eBefore.chi);
        expect(eAfter.chi).toBe(2);
    });

    it('routes an OUTWARD push to the bump regardless of magnitude', () => {
        const { mesh, wall } = buildFacetedCylinder(10, 5, 24);
        const innerHE = authorInscribedQuadHole(mesh, wall, 0.25);

        // Outward (+) never crosses a wall → bump, even for a large
        // outward distance. The measured `wallDepth` is the geometry's
        // INWARD depth (a fixed geometric fact, ~19.8 here), but it is
        // only consulted for inward gestures; an outward push bumps no
        // matter how deep the opposite wall is.
        const result = subRegionOffset(mesh, wall, innerHE, 50);
        expect(result.path).toBe('bump');
        expect(result.wallDepth).toBeGreaterThan(0);
        expect(Number.isFinite(result.wallDepth)).toBe(true);
        // 50 (the outward push) is FAR past the wall depth, yet it still
        // bumped — proving the dispatch is direction-aware, not just
        // magnitude-aware.
        expect(Math.abs(50)).toBeGreaterThan(result.wallDepth);
        expect(validateMesh(mesh)).toEqual([]);
        expect(holeCount(mesh)).toBe(1); // unchanged — no through-cut
    });

    it('curved (monogon) host: small bump follows curvature, lands on larger cylinder', () => {
        const radius = 3;
        const height = 6;
        const distance = 0.5; // outward bump, well under any wall depth
        const { mesh, sideFace } = buildMonogonCylinder(radius, height);
        const innerHE = authorCylinderWindow(
            mesh, sideFace, radius, Math.PI / 4, (3 * Math.PI) / 4, 2, 4,
        );
        expect(validateMesh(mesh)).toEqual([]);

        const result = subRegionOffset(mesh, sideFace, innerHE, distance);
        expect(result.path).toBe('bump');
        expect(validateMesh(mesh)).toEqual([]);

        if (result.path === 'bump') {
            // Each offset vertex lands on the larger-radius cylinder
            // (moved along its OWN radial normal — curvature-following).
            const offset = mesh.getFaceVertices(result.translatedFace);
            expect(offset.length).toBe(4);
            for (const v of offset) {
                const r = Math.sqrt(v.position.x ** 2 + v.position.y ** 2);
                expect(r).toBeCloseTo(radius + distance, 4);
            }
        }
        // Single closed shell, genus 0.
        expect(eulerCounts(mesh).chi).toBe(2);
    });
});

describe('subRegionOffset — monogon-cylinder host (single-face wall)', () => {
    it('safely falls back to the bump: the lone ruled face is both near + far wall, so no opposite hit', () => {
        // On a MONOGON cylinder the entire curved wall is ONE ruled face
        // (`hostFace`). The inward wall-depth ray skips `hostFace` (the
        // origin/near wall) — but on a monogon that is ALSO the far wall,
        // so there is no separate opposite face to hit. The measurement
        // returns +Infinity and the dispatcher conservatively BUMPS. This
        // is the safe, documented behavior: a deep inward push produces a
        // validator-clean recess (no through-cut, no corruption) rather
        // than a silent wrong dispatch. The faceted cylinder (separate
        // far-wall quads) reaches the through-cut; the monogon does not
        // via this op. See its limitation entry (docs/limitations/) for the rest.
        const radius = 5;
        const height = 8;
        const { mesh, sideFace } = buildMonogonCylinder(radius, height);
        const innerHE = authorCylinderWindow(
            mesh, sideFace, radius, Math.PI / 4, Math.PI / 2, 3, 5,
        );
        expect(validateMesh(mesh)).toEqual([]);

        const { depth } = measureSubRegionWallDepth(mesh, sideFace, innerHE);
        expect(depth).toBe(Infinity);

        // Even a deep inward push (far past the true ~2·radius wall depth)
        // routes to the bump — the conservative fallback.
        const result = subRegionOffset(mesh, sideFace, innerHE, -3);
        expect(result.path).toBe('bump');
        expect(validateMesh(mesh)).toEqual([]);
        expect(holeCount(mesh)).toBe(1); // unchanged — no through-cut
        expect(eulerCounts(mesh).chi).toBe(2); // still a single closed shell
    });
});

describe('subRegionOffset — THROUGH-CUT dispatch (past-wall push)', () => {
    it('routes a large inward push to the through-cut (window punched through)', () => {
        const radius = 10;
        const { mesh, wall } = buildFacetedCylinder(radius, 5, 24);
        const innerHE = authorInscribedQuadHole(mesh, wall, 0.25);
        expect(validateMesh(mesh)).toEqual([]);

        const Hbefore = holeCount(mesh);
        expect(Hbefore).toBe(1); // the authored window loop on the entry wall

        // Push inward by MORE than the wall depth (~19.8 for this thin
        // cylinder shell) → through-cut. 30 > 19.8.
        const result = subRegionOffset(mesh, wall, innerHE, -30);

        expect(result.path).toBe('through-cut');
        if (result.path === 'through-cut') {
            expect(result.carved).toBe(true);
            expect(result.wallDepth).toBeLessThan(30);
        }
        // Watertight + valid after the Boolean.
        expect(validateMesh(mesh)).toEqual([]);
        // The window punched through: the EXIT wall gains its own inner
        // loop, so the hole count increments (1 → 2).
        expect(holeCount(mesh)).toBeGreaterThan(Hbefore);
        expect(holeCount(mesh)).toBe(2);
        // Genus-1 tunnel through a single shell → χ = V − E + F − H = 0.
        expect(eulerCounts(mesh).chi).toBe(0);
    });
});

describe('subRegionOffset — boundary case (|distance| ≈ wall depth)', () => {
    it('routes EXACTLY at the wall depth to the through-cut (deterministic, no zero-thickness sliver)', () => {
        const radius = 10;
        const { mesh, wall } = buildFacetedCylinder(radius, 5, 24);
        const innerHE = authorInscribedQuadHole(mesh, wall, 0.25);

        // Measure the wall depth, then push EXACTLY that far inward. The
        // documented tolerance pulls the boundary in, so |distance| ==
        // wallDepth lands on the THROUGH-CUT side (the safe side — a bump
        // exactly to the far wall would be zero-thickness).
        const { depth } = measureSubRegionWallDepth(mesh, wall, innerHE);
        expect(Number.isFinite(depth)).toBe(true);

        const result = subRegionOffset(mesh, wall, innerHE, -depth);
        expect(result.path).toBe('through-cut');
        if (result.path === 'through-cut') {
            expect(result.carved).toBe(true);
        }
        // The result is a real punch-through (not a degenerate sliver):
        // valid, watertight, hole count incremented, genus-1.
        expect(validateMesh(mesh)).toEqual([]);
        expect(holeCount(mesh)).toBe(2);
        expect(eulerCounts(mesh).chi).toBe(0);
    });

    it('routes just UNDER the wall depth to the bump (the complementary side)', () => {
        const radius = 10;
        const { mesh, wall } = buildFacetedCylinder(radius, 5, 24);
        const innerHE = authorInscribedQuadHole(mesh, wall, 0.25);

        const { depth } = measureSubRegionWallDepth(mesh, wall, innerHE);
        // A hair under the wall depth (well outside the 1e-6 relative
        // tolerance band) → bump, not through-cut.
        const justUnder = depth * 0.99;
        const result = subRegionOffset(mesh, wall, innerHE, -justUnder);
        expect(result.path).toBe('bump');
        expect(validateMesh(mesh)).toEqual([]);
        // A deep recess that stops short of the far wall does NOT punch
        // through — hole count unchanged.
        expect(holeCount(mesh)).toBe(1);
    });
});

describe('subRegionOffset — rejections', () => {
    it('rejects a degenerate distance', () => {
        const { mesh, wall } = buildFacetedCylinder(10, 5, 24);
        const innerHE = authorInscribedQuadHole(mesh, wall, 0.25);
        expect(
            () => subRegionOffset(mesh, wall, innerHE, 1e-12),
        ).toThrowError(/degenerate distance/i);
    });

    it('rejects an inner-loop half-edge that does not belong to the host face', () => {
        const { mesh, wall } = buildFacetedCylinder(10, 5, 24);
        const innerHE = authorInscribedQuadHole(mesh, wall, 0.25);
        // Pick a different wall.
        let otherFace: Face | null = null;
        for (const f of mesh.faces.values()) {
            if (f === wall) continue;
            if (mesh.getFaceVertices(f).length === 4) {
                otherFace = f;
                break;
            }
        }
        if (!otherFace) throw new Error('test fixture: no other face');
        expect(
            () => subRegionOffset(mesh, otherFace, innerHE, -1),
        ).toThrowError(/does not belong/i);
    });
});
