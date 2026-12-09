// Regression for docs/limitations/retired/adr-026-phase-2-b-sub-region-offset-dispatch-wall-depth-measurement-bo.md
import { describe, it, expect, beforeAll } from 'vitest';
import { Vector3 } from '../../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge } from '../HalfEdgeMesh';
import { computeEulerPoincareCounts, computeSignedVolume, validateMesh } from '../MeshValidator';
import { addCuboidShell, addPolygonPrismShell, closeBottomFromNullFaceLoop } from '../CuboidBuilder';
import { loadKernel } from '../../kernelLoad';
import { measureSubRegionWallDepth, subRegionOffset } from '../SubRegionExtrude';
import { loadRailSweep } from '../../scene/railSweepLoader';

// =====================================================================
// ADR-026 Phase 2(b) — sub-region offset dispatch wall-depth bounds.
// RETIRED 2026-12-06.
//
// `subRegionOffset` (and the Offset verb's plan, `OffsetPlan.planOffset`)
// decide between a recess (the window's floor follows the wall) and a cut
// by measuring how far the window can go in. That measure was ONE ray,
// from the window's centroid, skipping the wall the window lies on, and
// two scope boundaries followed:
//
//   (1) MONOGON host: the whole curved wall is one face, so skipping it
//       left no far wall: depth +Infinity, and every inward push was a
//       recess, however deep (past the axis its floor turned inside out:
//       validator-clean, the wrong solid).
//   (2) CENTROID depth: on a far wall that slants, a push under the
//       centroid depth but past the shallowest corner was a recess whose
//       floor came out through the far wall (validator-clean, the wrong
//       solid).
//
// Both closed by `SubRegionReach.subRegionReach`: rays from the centroid
// and every outline point (along the cut and along the wall's own
// normal), the wall the window lies on counted, the NEAREST hit taken;
// plus the wall's focal distance under the window. Past either the window
// is cut by a Boolean (it cuts through where it reaches the far wall, and
// only there), which the tests below check by volume.
// =====================================================================
describe('regression: ADR-026 Phase 2(b) sub-region dispatch wall-depth bounds (monogon + centroid-granular)', () => {
    beforeAll(async () => {
        await loadKernel();
        // The kernel's Boolean, which a cut composes with.
        await loadRailSweep();
    }, 30000);

    /**
     * Closed monogon cylinder (axis +Z); returns its single ruled side
     * face — the WHOLE curved wall as one face.
     */
    function buildMonogonCylinder(
        radius: number,
        height: number,
    ): { mesh: HalfEdgeMesh; sideFace: Face } {
        const mesh = new HalfEdgeMesh();
        const { face: disk } = mesh.makeCircleEdge(
            new Vector3(0, 0, 0), radius, new Vector3(0, 0, 1),
        );
        const baseOuterTwin = disk.outerLoop!.twin!;
        mesh.extrudeFace(disk, height);
        closeBottomFromNullFaceLoop(mesh, baseOuterTwin);
        let sideFace: Face | null = null;
        for (const f of mesh.faces.values()) {
            let ec = 0;
            let h = f.outerLoop!;
            const s = h;
            do { ec++; h = h.next!; if (ec > 20) break; } while (h !== s);
            if (ec === 4 && f.surface.kind === 'ruled') sideFace = f;
        }
        if (!sideFace) throw new Error('buildMonogonCylinder: no ruled side face');
        return { mesh, sideFace };
    }

    /** Author an inscribed window ON a monogon cylinder's surface. */
    function authorCylinderWindow(
        mesh: HalfEdgeMesh,
        sideFace: Face,
        radius: number,
        t0: number,
        t1: number,
        z0: number,
        z1: number,
    ): HalfEdge {
        const oc = (t: number, z: number) =>
            new Vector3(radius * Math.cos(t), radius * Math.sin(t), z);
        const p = [oc(t0, z0), oc(t1, z0), oc(t1, z1), oc(t0, z1)];
        const v0 = mesh.addVertex(p[0]);
        const v1 = mesh.makeEdgeVertex(v0, p[1]).vertex;
        const v2 = mesh.makeEdgeVertex(v1, p[2]).vertex;
        const v3 = mesh.makeEdgeVertex(v2, p[3]).vertex;
        mesh.makeFaceEdge(v3, v0);
        const sf = mesh.faces.get(sideFace.id)!;
        const start = sf.innerLoops[0];
        let h = start;
        let g = 0;
        do { if (h.face === sf) return h; h = h.next!; if (++g > 16) break; } while (h !== start);
        return start;
    }

    function holeCount(mesh: HalfEdgeMesh): number {
        let H = 0;
        for (const f of mesh.faces.values()) H += f.innerLoops.length;
        return H;
    }

    /** The analytic volume a straight cut of depth `d` (from the window's corners) removes from the cylinder. */
    function cutVolume(radius: number, halfAngle: number, height: number, d: number): number {
        const a = radius * Math.sin(halfAngle);
        const base = radius * Math.cos(halfAngle) - d;
        const n = 20000;
        let s = 0;
        for (let i = 0; i < n; i++) {
            const y = -a + ((i + 0.5) * 2 * a) / n;
            const top = Math.sqrt(radius * radius - y * y);
            s += Math.max(0, top - Math.max(base, -top));
        }
        return (height * s * 2 * a) / n;
    }

    it('CLOSED 2026-12-06: MONOGON host, POLYGONAL window: the far side of the one-face wall is measured, and a deep push cuts', () => {
        // Before: the lone ruled face was skipped as the near wall, so
        // the depth was +Infinity and every inward push a recess, past
        // the axis an inside-out one.
        const radius = 5;
        const { mesh, sideFace } = buildMonogonCylinder(radius, 8);
        const innerHE = authorCylinderWindow(mesh, sideFace, radius, Math.PI / 4, Math.PI / 2, 3, 5);
        expect(validateMesh(mesh)).toEqual([]);
        const full = Math.PI * radius * radius * 8;

        // Nearest far side: under the window's side edges, a chord of
        // 2·R·cos(22.5°); the focal distance is the radius.
        const measured = measureSubRegionWallDepth(mesh, sideFace, innerHE);
        expect(measured.depth).toBeCloseTo(2 * radius * Math.cos(Math.PI / 8), 3);
        expect(measured.focalIn).toBeCloseTo(radius, 3);

        const result = subRegionOffset(mesh, sideFace, innerHE, -12);
        expect(result.path).toBe('through-cut');
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(computeEulerPoincareCounts(mesh)).toMatchObject({ C: 1, G: 1 });
        expect(computeSignedVolume(mesh)).toBeCloseTo(full - cutVolume(radius, Math.PI / 8, 2, 12), 1);
    });

    it('CLOSED 2026-12-06: past the focal distance, short of the far side, the window is cut straight in (not recessed inside out)', () => {
        const radius = 5;
        const { mesh, sideFace } = buildMonogonCylinder(radius, 8);
        const innerHE = authorCylinderWindow(mesh, sideFace, radius, Math.PI / 4, Math.PI / 2, 3, 5);
        const full = Math.PI * radius * radius * 8;
        const result = subRegionOffset(mesh, sideFace, innerHE, -6);
        expect(result.path).toBe('carve');
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(computeEulerPoincareCounts(mesh)).toMatchObject({ C: 1, G: 0 });
        expect(computeSignedVolume(mesh)).toBeCloseTo(full - cutVolume(radius, Math.PI / 8, 2, 6), 1);
    });

    it('a push short of the focal distance is still a recess', () => {
        const radius = 5;
        const { mesh, sideFace } = buildMonogonCylinder(radius, 8);
        const innerHE = authorCylinderWindow(mesh, sideFace, radius, Math.PI / 4, Math.PI / 2, 3, 5);
        const result = subRegionOffset(mesh, sideFace, innerHE, -3);
        expect(result.path).toBe('bump');
        expect(validateMesh(mesh)).toEqual([]);
        expect(holeCount(mesh)).toBe(1);
    });

    /**
     * Wedge prism: a trapezoidal cross-section extruded along an axis so
     * one side wall (the "front", inscribed-on face) sits at constant
     * depth-origin while the opposite ("back") wall SLANTS — the inward
     * wall depth therefore varies along the front wall. Returns the front
     * wall (all-x≈0 side face).
     */
    function buildWedge(): { mesh: HalfEdgeMesh; frontWall: Face } {
        const mesh = new HalfEdgeMesh();
        // Trapezoid in xy: front edge at x=0 (y 0→10); back edge slants
        // from x=8 @ y=0 to x=2 @ y=10, so inward (+X) depth shrinks with
        // y. Extruded in Z.
        const base = [
            new Vector3(0, 0, 0),
            new Vector3(0, 10, 0),
            new Vector3(2, 10, 0),
            new Vector3(8, 0, 0),
        ];
        addPolygonPrismShell(mesh, base, 6);
        let frontWall: Face | null = null;
        for (const f of mesh.faces.values()) {
            const verts = mesh.getFaceVertices(f);
            if (verts.length !== 4) continue;
            if (verts.every((v) => Math.abs(v.position.x) < 1e-6)) {
                frontWall = f;
                break;
            }
        }
        if (!frontWall) throw new Error('buildWedge: no front wall');
        return { mesh, frontWall };
    }

    function authorInscribedQuadHole(
        mesh: HalfEdgeMesh,
        face: Face,
        margin: number,
    ): HalfEdge {
        const verts = mesh.getFaceVertices(face);
        const c0 = verts[0].position.clone().lerp(verts[2].position, margin);
        const c1 = verts[1].position.clone().lerp(verts[3].position, margin);
        const c2 = verts[2].position.clone().lerp(verts[0].position, margin);
        const c3 = verts[3].position.clone().lerp(verts[1].position, margin);
        const v0 = mesh.addVertex(c0);
        const v1 = mesh.makeEdgeVertex(v0, c1).vertex;
        const v2 = mesh.makeEdgeVertex(v1, c2).vertex;
        const v3 = mesh.makeEdgeVertex(v2, c3).vertex;
        const closing = mesh.makeFaceEdge(v3, v0);
        return closing.face === face ? closing : closing.twin!;
    }

    it('CLOSED 2026-12-06: on a varying-depth wedge the depth is the nearest over the window, and a push past it cuts through where it reaches', () => {
        const { mesh, frontWall } = buildWedge();
        const innerHE = authorInscribedQuadHole(mesh, frontWall, 0.25);
        expect(validateMesh(mesh)).toEqual([]);

        const { depth, inwardNormal } = measureSubRegionWallDepth(mesh, frontWall, innerHE);
        expect(inwardNormal).not.toBeNull();
        expect(inwardNormal!.x).toBeGreaterThan(0.99);
        // The window spans y 2.5 → 7.5; the back wall is x = 8 − 0.6·y,
        // so the nearest far wall is at y = 7.5: x = 3.5 (the centroid
        // read 5).
        expect(depth).toBeCloseTo(3.5, 4);

        // A push of 4: under the centroid depth, past the shallowest
        // corner. Before, a recess whose floor came out through the back
        // wall; now cut, through for y > 6.67 and a pocket below.
        const result = subRegionOffset(mesh, frontWall, innerHE, -4);
        expect(result.path).toBe('through-cut');
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(computeEulerPoincareCounts(mesh)).toMatchObject({ C: 1, G: 1 });
        // 300 − 3·(∫ min(4, 8 − 0.6·y) dy over 2.5 → 7.5) = 240.625.
        expect(computeSignedVolume(mesh)).toBeCloseTo(240.625, 6);
    });

    it('dispatches correctly on a UNIFORM-depth host at the same magnitude (the supported case)', () => {
        // Contrast: a straight cuboid wall has uniform depth, so the
        // centroid measurement IS the true depth everywhere and the
        // dispatch is exact. A push under the depth bumps; the supported
        // common case is unaffected by the wedge granularity boundary.
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(10, 10, 4) });
        let frontWall: Face | null = null;
        for (const f of mesh.faces.values()) {
            const verts = mesh.getFaceVertices(f);
            if (verts.length !== 4) continue;
            if (verts.every((v) => Math.abs(v.position.x) < 1e-6)) {
                frontWall = f;
                break;
            }
        }
        if (!frontWall) throw new Error('no cuboid front wall');
        const innerHE = authorInscribedQuadHole(mesh, frontWall, 0.25);

        // Cuboid is 10 deep in X. A 3-unit inward push is well under that
        // and uniform everywhere → bump, no punch-through.
        const result = subRegionOffset(mesh, frontWall, innerHE, -3);
        expect(result.path).toBe('bump');
        expect(result.wallDepth).toBeCloseTo(10, 1);
        expect(validateMesh(mesh)).toEqual([]);
    });
});