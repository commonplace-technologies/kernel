// Regression for docs/limitations/retired/adr-026-surfacetrim-descriptor-level-not-boolean-level-fidelity-adr-02.md
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../../math/linear';
import { HalfEdgeMesh } from '../HalfEdgeMesh';
import { isRuledSurface, hasRails } from '../FaceSurface';
import { tessellateHalfEdge, tessellateSurfaceTrim } from '../EdgeTessellation';
import type { SurfaceTrim } from '../EdgeCurve';
import { SurfaceTrimUnresolved, bindSurfaceTrimHost, unbindSurfaceTrimHost } from '../EdgeCurve';
import { buildMonogonSolid, attachDecal } from '../DevelopedArcTrim.testutil';

// =====================================================================
// ADR-026 Phase 3 — SurfaceTrim fidelity is descriptor-level only
// (the composer is descriptor-blind).
//
// The limitations list: "ADR-026 SurfaceTrim — descriptor-level, not Boolean-
// level." A `surface-trim` edge carries its geometry as a 2D (u, v)
// curve on a host face's rail-pair surface; tessellation back-
// substitutes through S(u, v) to a CURVED 3D polyline only when the
// host face can be resolved (the resolving mesh is supplied to
// `tessellateHalfEdge` / `sampleHalfEdgeUniform`). Two bounded,
// intentional degradations follow, and this regression LOCKS them so a
// future Phase 6 (post-Boolean re-tagging) — or a regression that
// silently drops the host resolution — is caught:
//
//   (a) WITHOUT the resolving mesh, `tessellateHalfEdge` reads the
//       trim's bound host; with none bound it throws
//       `SurfaceTrimUnresolved` (until 2026-11-28 it degraded to the
//       origin→dest CHORD). The polyhedral Boolean
//       substrate (manifold-3d) consumes tessellated soup with no mesh
//       handle, so a SurfaceTrim-bounded void carved from a curved host
//       contributes chord edges, not curvature-following ones — the
//       fidelity benefit is pre-Boolean (render / selection) only.
//   (b) WITH the mesh, the SAME edge tessellates to a curved polyline
//       that lies on the host surface — proving the loss in (a) is the
//       missing-mesh degradation, not a tessellation bug.
//
// This is a MITIGATION-style entry (the degradation is bounded and
// documented, like ADR-026 §1's chord-line carve-out), so it PASSES.
// Phase 6's best-effort re-tagging is the structural close; until then
// the chord fallback is the contract.
// =====================================================================
describe('regression: ADR-026 SurfaceTrim fidelity is descriptor-level (chord fallback without mesh)', () => {
    it(
        'a surface-trim edge tessellates curved WITH the mesh, reads its bound host WITHOUT it, and never degrades to the chord',
        () => {
            // Build a full cylinder; grab its ruled side face.
            const mesh = new HalfEdgeMesh();
            const { face } = mesh.makeCircleEdge(
                new Vector3(0, 0, 0), 3, new Vector3(0, 0, 1),
            );
            mesh.extrudeFace(face, 4);
            const sideFace = [...mesh.faces.values()].find(
                (f) => isRuledSurface(f.surface) &&
                    hasRails(f.surface) &&
                    f.surface.railA.curve.type === 'arc',
            )!;

            // A horizontal (constant-v) trim that follows the curvature.
            const trim: SurfaceTrim = {
                type: 'surface-trim',
                hostFaceId: sideFace.id,
                uvCurve: { type: 'uv-line', start: [0.0, 0.5], end: [0.5, 0.5] },
            };
            const ref = tessellateSurfaceTrim(trim, sideFace, mesh)!;
            const vA = mesh.addVertex(ref[0].clone());
            const vB = mesh.addVertex(ref[ref.length - 1].clone());
            // Mint a free wire (degenerate straight cubic) and swap in
            // the trim curve on both halves — Phase 3 has no authoring
            // tool that emits SurfaceTrim (that's Phase 4).
            const straight = {
                type: 'bezier-cubic' as const,
                controls: [
                    vA.position.clone(), vA.position.clone(),
                    vB.position.clone(), vB.position.clone(),
                ] as [Vector3, Vector3, Vector3, Vector3],
            };
            const he = mesh.makeBezierEdge(vA, vB, straight);
            he.curve = trim;
            if (he.twin) he.twin.curve = trim;

            // (a) CLOSED 2026-11-28: without the mesh and with no host
            // bound, a typed throw, never the chord.
            expect(() => tessellateHalfEdge(he)).toThrow(SurfaceTrimUnresolved);

            // (b) With the mesh → curved polyline ON the cylinder.
            const withMesh = tessellateHalfEdge(he, undefined, mesh);
            expect(withMesh.length).toBeGreaterThan(2);
            for (const p of withMesh) {
                expect(Math.hypot(p.x, p.y)).toBeCloseTo(3, 4); // radius
            }
            // The curved version departs from the chord midpoint — this
            // is the fidelity the composer cannot see.
            const curvedMid = withMesh[Math.floor(withMesh.length / 2)];
            const chordMid = new Vector3()
                .addVectors(vA.position, vB.position)
                .multiplyScalar(0.5);
            expect(curvedMid.distanceTo(chordMid)).toBeGreaterThan(1e-2);

            // (c) Every kernel op that makes a trim binds its host, and a
            // bound trim reads it with no mesh, exactly as with one. A
            // trim with no host bound (this hand-built one) has no chord
            // to fall back to since 2026-11-28: it throws.
            bindSurfaceTrimHost(trim, sideFace);
            expect(tessellateHalfEdge(he)).toEqual(withMesh);
            unbindSurfaceTrimHost(trim);
            expect(() => tessellateHalfEdge(he)).toThrow(SurfaceTrimUnresolved);
        },
    );

    it(
        'NARROWED (ADR-026 4c-2): a SELF-LOOP developed-arc never chords — the resolved-host cache evaluates it mesh-free, and an unbound one throws',
        () => {
            const { mesh, wall } = buildMonogonSolid({ radius: 3, height: 4 });
            const d = attachDecal(mesh, wall, { center: [0.3, 0.5], radius: 1 });
            // No mesh, yet the full ring on the cylinder (not a point).
            const ring = tessellateHalfEdge(d.discEdge);
            expect(ring.length).toBeGreaterThan(8);
            for (const p of ring) expect(Math.hypot(p.x, p.y)).toBeCloseTo(3, 9);
            // Unbound: a typed throw, never a zero-area loop.
            const u = attachDecal(mesh, wall, { center: [0.8, 0.5], radius: 0.5, unbound: true });
            expect(() => tessellateHalfEdge(u.discEdge)).toThrow(SurfaceTrimUnresolved);
        },
    );
});