/**
 * ADR-026 Phase 2(a-curved) — curved-host sub-region bump.
 *
 * Companion to `SubRegionExtrude.bump.test.ts` (the G3 planar slice).
 * This file exercises the curved-host path of `extrudeFaceSubRegionBump`:
 * when the host face is genuinely curved (a monogon-cylinder side face,
 * not a faceted-prism wall), each inscribed-loop vertex translates along
 * its OWN host surface normal (`RuledSurface.normalAt`), so the offset
 * boundary FOLLOWS the curvature instead of collapsing onto a flat
 * wedge.
 *
 * Verified invariants on every curved result:
 *  - The offset (top) vertices land on the expected larger-radius
 *    cylinder (each moved along its radial normal by `distance`).
 *  - The offset loop is NOT flat — its vertices span the host's
 *    curvature (distinct radial directions), so it is non-coplanar /
 *    not a flat-wedge sweep.
 *  - `validateMesh` is clean.
 *  - Euler–Poincaré `V − E + F − H = 2(C − G)` holds.
 *
 * Regression guard: the planar/faceted bump tests live in
 * `SubRegionExtrude.bump.test.ts` and must stay green (the planar
 * fast-path is untouched by this sub-phase) — they are not duplicated
 * here.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge } from './HalfEdgeMesh';
import { closeBottomFromNullFaceLoop } from './CuboidBuilder';
import { extrudeFaceSubRegionBump } from './SubRegionExtrude';
import { validateMesh } from './MeshValidator';

/**
 * Build a closed monogon cylinder (axis +Z, base disk at z=0) and
 * return the mesh and its single ruled side face. Mirrors the
 * `buildCylinder` helper in `CylinderInnerLoop.test.ts`.
 */
function buildCylinder(radius: number, height: number): {
    mesh: HalfEdgeMesh;
    sideFace: Face;
} {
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
    if (!sideFace) throw new Error('buildCylinder: no ruled side face');
    return { mesh, sideFace };
}

/**
 * Author a 4-vertex inscribed "window" rectangle on the monogon
 * cylinder's side face. The corners lie ON the cylinder surface at
 * angles `[θ0, θ1]` and heights `[z0, z1]`. Returns an inner-loop
 * half-edge of the side face (suitable for `extrudeFaceSubRegionBump`).
 *
 * Mirrors the monogon authoring sequence proven in
 * `CylinderInnerLoop.test.ts` (addVertex → makeEdgeVertex chain →
 * makeFaceEdge closure → detectFace H2 hole-routing).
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
    // Return an inner-loop half-edge whose `.face` is the side face.
    const innerStart = sideFresh.innerLoops[0];
    let h: HalfEdge = innerStart;
    let safety = 0;
    do {
        if (h.face === sideFresh) return h;
        h = h.next!;
        if (++safety > 16) break;
    } while (h !== innerStart);
    // Fallback: the inner-loop start itself.
    return innerStart;
}

/**
 * Newell normal of a planar corner polygon (the inscribed window's
 * chord plane), normalized. This is the SINGLE normal `extrudeFace`
 * would translate every corner along in the pre-a-curved flat-wedge
 * path; the test contrasts the curved result against it.
 */
function chordPlaneNewell(corners: ReadonlyArray<Vector3>): Vector3 {
    const n = new Vector3();
    for (let i = 0; i < corners.length; i++) {
        const a = corners[i];
        const b = corners[(i + 1) % corners.length];
        n.x += (a.y - b.y) * (a.z + b.z);
        n.y += (a.z - b.z) * (a.x + b.x);
        n.z += (a.x - b.x) * (a.y + b.y);
    }
    return n.normalize();
}

/**
 * Find the point in `candidates` closest to `ref` by (xy-angle, z) — a
 * geometry-robust match between a base corner and its offset corner
 * that doesn't depend on loop-order preservation.
 */
function nearestByAngleZ(candidates: ReadonlyArray<Vector3>, ref: Vector3): Vector3 {
    const refAngle = Math.atan2(ref.y, ref.x);
    let best = candidates[0];
    let bestScore = Infinity;
    for (const c of candidates) {
        const cAngle = Math.atan2(c.y, c.x);
        let dAngle = Math.abs(cAngle - refAngle);
        if (dAngle > Math.PI) dAngle = 2 * Math.PI - dAngle;
        const score = dAngle + Math.abs(c.z - ref.z);
        if (score < bestScore) {
            bestScore = score;
            best = c;
        }
    }
    return best;
}

/** Euler–Poincaré characteristic counts for a mesh. */
function eulerCounts(mesh: HalfEdgeMesh): {
    V: number;
    E: number;
    F: number;
    H: number;
} {
    const V = mesh.vertices.size;
    // Each undirected edge is one twin pair; `halfEdges.size` counts
    // directed half-edges, so E = halfEdges / 2.
    const E = mesh.halfEdges.size / 2;
    const F = mesh.faces.size;
    // H = total inner loops across all faces (handles/holes term in the
    // V − E + F − H = 2(C − G) form the kernel uses).
    let H = 0;
    for (const f of mesh.faces.values()) H += f.innerLoops.length;
    return { V, E, F, H };
}

describe('extrudeFaceSubRegionBump — curved host (ADR-026 Phase 2 a-curved)', () => {
    it('bumps a window outward on a small-radius cylinder: offset loop follows curvature', () => {
        const radius = 3;
        const height = 6;
        const distance = 0.5; // outward bump, well under the (solid) wall.
        const { mesh, sideFace } = buildCylinder(radius, height);

        // Window spanning a ~90° arc, middle third in height.
        const theta0 = Math.PI / 4;
        const theta1 = (3 * Math.PI) / 4;
        const innerHE = authorCylinderWindow(
            mesh, sideFace, radius, theta0, theta1, 2, 4,
        );
        expect(validateMesh(mesh)).toEqual([]);

        const facesBefore = mesh.faces.size;

        // Capture the base window corners + their radial directions
        // BEFORE the bump so we can contrast the curvature-following
        // result against the flat-wedge a single Newell normal produces.
        const inscribedFace = innerHE.twin!.face!;
        const baseCorners = mesh
            .getFaceVertices(inscribedFace, 'outer')
            .map((v) => v.position.clone());

        const { translatedFace } = extrudeFaceSubRegionBump(
            mesh, sideFace, innerHE, distance,
        );
        expect(translatedFace).toBeDefined();
        expect(mesh.faces.size).toBeGreaterThan(facesBefore);

        // Watertight + valid after the curved bump.
        expect(validateMesh(mesh)).toEqual([]);

        // Each offset (top) vertex must lie on the LARGER-radius
        // cylinder: it was moved along its radial normal by `distance`,
        // so its xy-radius is `radius + distance` and its z is unchanged.
        const offsetVerts = mesh.getFaceVertices(translatedFace);
        expect(offsetVerts.length).toBe(4);
        const offset = offsetVerts.map((v) => v.position.clone());
        for (const q of offset) {
            const r = Math.sqrt(q.x ** 2 + q.y ** 2);
            expect(r).toBeCloseTo(radius + distance, 4);
            // z unchanged — the radial normal has no z-component.
        }

        // CURVATURE-FOLLOWING vs FLAT-WEDGE contrast.
        //
        // A flat-wedge sweep (the pre-a-curved behavior) translates
        // EVERY corner along ONE shared normal — the inscribed window's
        // chord-plane Newell normal, which for this symmetric window
        // points at the mid-angle (θ = π/2 → +Y). Predict that flat
        // result and show the actual curved result departs from it by a
        // meaningful margin (proportional to curvature × window extent).
        const newellFlat = chordPlaneNewell(baseCorners); // ~ +Y here.
        let maxDepartureFromFlat = 0;
        for (let i = 0; i < 4; i++) {
            // Match each offset corner to its base corner by xy-angle +
            // z (the bump preserves loop order, but matching by geometry
            // is robust to any re-indexing).
            const base = baseCorners[i];
            const flatPredicted = base.clone().addScaledVector(newellFlat, distance);
            // Find the offset corner closest in z + angle to this base.
            const matched = nearestByAngleZ(offset, base);
            maxDepartureFromFlat = Math.max(
                maxDepartureFromFlat,
                matched.distanceTo(flatPredicted),
            );
        }
        // The flat prediction and the curved result differ by a clear
        // margin — the corners did NOT all move along the single Newell
        // normal. (For a 3-radius cylinder, 90° window, 0.5 bump this is
        // order ~0.1+; assert a conservative floor.)
        expect(maxDepartureFromFlat).toBeGreaterThan(1e-2);

        // The per-corner displacement vectors are NOT all parallel: the
        // radial normals at the window's two angular extremes differ.
        const disp: Vector3[] = baseCorners.map((base) =>
            new Vector3().subVectors(nearestByAngleZ(offset, base), base).normalize(),
        );
        // Corners at θ0 vs θ1 are 90° apart → their displacement
        // directions are far from parallel.
        const spread = Math.min(
            Math.abs(disp[0].dot(disp[1])),
            Math.abs(disp[1].dot(disp[2])),
        );
        expect(spread).toBeLessThan(0.8);

        // Euler–Poincaré on the result.
        const { V, E, F, H } = eulerCounts(mesh);
        // A closed monogon cylinder with a bumped window stays a single
        // closed shell (genus 0): V − E + F = 2 + H.
        expect(V - E + F - H).toBe(2);
    });

    it('bumps a window inward (recess) on a cylinder: offset loop on smaller cylinder', () => {
        const radius = 4;
        const height = 8;
        const distance = -0.6; // inward recess, smaller than wall.
        const { mesh, sideFace } = buildCylinder(radius, height);

        const innerHE = authorCylinderWindow(
            mesh, sideFace, radius, Math.PI / 3, (2 * Math.PI) / 3, 3, 5,
        );
        expect(validateMesh(mesh)).toEqual([]);

        const { translatedFace } = extrudeFaceSubRegionBump(
            mesh, sideFace, innerHE, distance,
        );
        expect(validateMesh(mesh)).toEqual([]);

        const offsetVerts = mesh.getFaceVertices(translatedFace);
        for (const v of offsetVerts) {
            const r = Math.sqrt(v.position.x ** 2 + v.position.y ** 2);
            // Inward by 0.6 → smaller radius.
            expect(r).toBeCloseTo(radius + distance, 4);
        }

        const { V, E, F, H } = eulerCounts(mesh);
        expect(V - E + F - H).toBe(2);
    });

    it('very small radius cylinder (sharp curvature) still produces a watertight curvature-following bump', () => {
        // Small radius = strong curvature = where the single-Newell
        // approximation is WORST and the per-vertex path matters most.
        const radius = 1;
        const height = 4;
        const distance = 0.25;
        const { mesh, sideFace } = buildCylinder(radius, height);

        const innerHE = authorCylinderWindow(
            mesh, sideFace, radius, Math.PI / 4, (3 * Math.PI) / 4, 1.5, 2.5,
        );
        expect(validateMesh(mesh)).toEqual([]);

        const { translatedFace } = extrudeFaceSubRegionBump(
            mesh, sideFace, innerHE, distance,
        );
        expect(validateMesh(mesh)).toEqual([]);

        const offsetVerts = mesh.getFaceVertices(translatedFace);
        for (const v of offsetVerts) {
            const r = Math.sqrt(v.position.x ** 2 + v.position.y ** 2);
            expect(r).toBeCloseTo(radius + distance, 4);
        }

        const { V, E, F, H } = eulerCounts(mesh);
        expect(V - E + F - H).toBe(2);
    });
});
