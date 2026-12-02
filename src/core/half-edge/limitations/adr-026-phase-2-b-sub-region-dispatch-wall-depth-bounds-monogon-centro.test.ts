// Regression for docs/limitations/live/adr-026-phase-2-b-sub-region-offset-dispatch-wall-depth-measurement-bo.md
import { describe, it, expect, beforeAll } from 'vitest';
import { Vector3 } from 'three';
import { HalfEdgeMesh, type Face, type HalfEdge } from '../HalfEdgeMesh';
import { validateMesh } from '../MeshValidator';
import { addCuboidShell, addPolygonPrismShell, closeBottomFromNullFaceLoop } from '../CuboidBuilder';
import { loadKernel } from '../../kernelLoad';
import { measureSubRegionWallDepth, subRegionOffset } from '../SubRegionExtrude';

// =====================================================================
// ADR-026 Phase 2(b) — sub-region offset dispatch wall-depth bounds.
//
// The limitations list: "ADR-026 sub-region offset dispatch — centroid-granular
// wall depth." `subRegionOffset(host, hostFace, innerLoopHE, distance)`
// auto-routes an inward push to the kernel-native BUMP (sweep stays
// inside the wall) or the composer THROUGH-CUT (sweep crosses the
// opposite wall) by measuring how far the inscribed sub-region can sweep
// inward before it hits the host's opposite wall
// (`measureSubRegionWallDepth`). That depth is ONE scalar: a raycast from
// the window's CENTROID along ONE representative inward normal, taking
// the nearest opposite-face hit, skipping the origin (inscribed) face and
// the host wall face the loop sits on.
//
// TWO bounded scope boundaries follow from that measurement, both locked
// below (both PASS — documented contract, not kernel bugs):
//
//   (1) MONOGON (single-face) host — through-cut not reachable. On a
//       monogon cylinder the ENTIRE curved wall is one ruled face
//       (`hostFace`). The ray skips `hostFace` as the near/origin wall —
//       but that face is ALSO the far wall, so no separate opposite face
//       is hit and the depth is +Infinity. The dispatcher then
//       conservatively BUMPS for any inward distance — a validator-clean
//       deep recess, never a silent wrong dispatch. The faceted cylinder
//       (separate far-wall quads) reaches the through-cut; the monogon
//       does not via this op. Structural close: raycast the host face's
//       own FAR side (its back-facing tessellation), or split the monogon
//       wall, in a follow-up sub-phase.
//
//   (2) CENTROID-granular depth on a varying-depth host (below).
//
// The bounded scope: when the opposite wall is SLANTED so the true wall
// depth varies sharply across the window, the centroid depth is not the
// minimum over the window. A push whose magnitude is under the centroid
// depth (→ dispatched to BUMP) could, in principle, cross the opposite
// wall at the SHALLOWEST corner — a geometry the single-scalar dispatch
// does not detect. The matching-granularity argument: the operation
// itself takes a single scalar `distance`, so a single-scalar depth is
// the natural dispatch granularity; a per-corner depth field (and the
// partial-through-cut topology it would imply) is out of Phase 2(b)'s
// scope.
//
// This regression LOCKS the documented behavior: on a wedge host whose
// back wall slants, the measured depth equals the CENTROID depth (not the
// per-corner minimum), and a same-magnitude push on a UNIFORM-depth host
// dispatches correctly. It PASSES — the limitation is a documented scope
// boundary, not a kernel bug (the dispatch correctly implements what it
// documents). The structural close (a per-corner / minimum-over-window
// depth field) is a future sub-phase if a workflow demands partial
// through-cuts.
// =====================================================================
describe('regression: ADR-026 Phase 2(b) sub-region dispatch wall-depth bounds (monogon + centroid-granular)', () => {
    beforeAll(async () => {
        await loadKernel();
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

    it('MONOGON host, POLYGONAL window: through-cut is NOT reachable — dispatch safely falls back to a clean bump', () => {
        // The lone ruled face is both near + far wall, so the inward ray
        // (which skips the origin host face) finds no opposite face ⇒
        // depth +Infinity ⇒ conservative bump for any inward distance.
        //
        // NARROWED 2026-09-24 (ADR-026 4c-9): a DEVELOPED-CIRCLE disc now
        // counts the host and measures its far side (see the 4c-7 / 4c-8
        // blocks). Counting the host for a polygonal window was tried in
        // the same slice and is NOT safe yet: the window's pane stays in
        // the host during the composer carve, and the result came back
        // validator-clean at G = 3 / H = 1 (not the genus-1 tunnel), and a
        // window straddling the seam was refused by manifold outright. So
        // this path keeps the conservative bump.
        const radius = 5;
        const { mesh, sideFace } = buildMonogonCylinder(radius, 8);
        const innerHE = authorCylinderWindow(
            mesh, sideFace, radius, Math.PI / 4, Math.PI / 2, 3, 5,
        );
        expect(validateMesh(mesh)).toEqual([]);

        const { depth } = measureSubRegionWallDepth(mesh, sideFace, innerHE);
        expect(depth).toBe(Infinity); // no separate opposite wall to hit

        // A deep inward push (far past the true ~2·radius wall) still
        // bumps — validator-clean recess, no through-cut, no corruption.
        const result = subRegionOffset(mesh, sideFace, innerHE, -3);
        expect(result.path).toBe('bump');
        expect(validateMesh(mesh)).toEqual([]);
        expect(holeCount(mesh)).toBe(1); // unchanged — no punch-through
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

    it('measures the wall depth at the window centroid on a varying-depth wedge (documented scope boundary)', () => {
        const { mesh, frontWall } = buildWedge();
        const innerHE = authorInscribedQuadHole(mesh, frontWall, 0.25);
        expect(validateMesh(mesh)).toEqual([]);

        const { depth, inwardNormal } = measureSubRegionWallDepth(
            mesh, frontWall, innerHE,
        );

        // The inward normal is +X (into the wedge from the x=0 front wall).
        expect(inwardNormal).not.toBeNull();
        expect(inwardNormal!.x).toBeGreaterThan(0.99);

        // The window centroid sits at y≈5 (the inscribe is centered). The
        // back wall there is at x≈5, so the measured depth is the
        // CENTROID depth ≈5 — NOT the per-corner minimum (the shallowest
        // corner, nearer y=10's x=2 edge, is shallower). This is the
        // documented single-scalar granularity.
        expect(depth).toBeCloseTo(5, 1);

        // The true depth VARIES across the window: at the y=0 side the
        // back wall is at x=8, at the y=10 side it is at x=2. So the
        // centroid value (5) genuinely is not the minimum — confirming
        // the granularity boundary is real (and why this is a documented
        // limitation, not a claim that depth is uniform).
        const fverts = mesh.getFaceVertices(frontWall);
        const ys = fverts.map((v) => v.position.y);
        expect(Math.max(...ys) - Math.min(...ys)).toBeGreaterThan(1); // tall window → depth spread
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