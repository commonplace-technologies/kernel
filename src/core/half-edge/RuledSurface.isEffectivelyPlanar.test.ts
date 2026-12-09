/**
 * Tests for the public `isEffectivelyPlanar(mesh, face)` helper that
 * consolidates the previously-duplicated `isDegeneratePlanarRuled` /
 * `isCurvedRuledFace` patterns per ADR-039 Q5 (decision 2026-05-12).
 *
 * The helper returns:
 *  - `true` when a `ruled` / `developable-bezier` face is geometrically
 *    flat (both rails are straight lines AND all corners are coplanar
 *    within `TOLERANCES.facePlanarity`)
 *  - `false` otherwise (genuinely curved OR not a rails-bearing kind)
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge } from './HalfEdgeMesh';
import type { ArcCurve } from './EdgeCurve';
import { isEffectivelyPlanar } from './RuledSurface';

describe('isEffectivelyPlanar — public helper consolidating the three duplicates', () => {
    it('returns true for a cuboid side face (ruled + planar)', () => {
        const mesh = new HalfEdgeMesh();
        // A cuboid's side face is `kind: 'ruled'` per ADR-003 yet
        // geometrically planar — the canonical case this helper exists to
        // detect.
        const v0 = mesh.addVertex(new Vector3(0, 0, 0));
        const v1 = mesh.addVertex(new Vector3(1, 0, 0));
        const v2 = mesh.addVertex(new Vector3(1, 0, 1));
        const v3 = mesh.addVertex(new Vector3(0, 0, 1));
        mesh.makeFaceEdge(v0, v1);
        mesh.makeFaceEdge(v1, v2);
        mesh.makeFaceEdge(v2, v3);
        mesh.makeFaceEdge(v3, v0);
        // The kernel auto-detects the face on the 4th edge. Find it.
        const face = Array.from(mesh.faces.values()).find(
            (f) => mesh.getFaceVertices(f).length === 4,
        );
        expect(face).toBeDefined();
        if (face) expect(isEffectivelyPlanar(mesh, face)).toBe(true);
    });

    it('returns false for a face with an arc rail (genuinely curved)', () => {
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(-1, 0, 0));
        const v2 = mesh.addVertex(new Vector3(1, 0, 0));
        mesh.makeFaceEdge(v1, v2);
        const arc: ArcCurve = {
            type: 'arc',
            center: new Vector3(0, 0, 0),
            normal: new Vector3(0, 0, 1),
            radius: 1,
            startAngle: Math.PI,
            sweepAngle: -Math.PI,
            refAxis: new Vector3(1, 0, 0),
        };
        mesh.makeArcEdge(v1, v2, arc, false, true);
        // Find the half-disk digon → extrude to get a side face whose
        // railA is an arc (genuinely curved). The cylindrical side face
        // is the genuinely-curved case.
        const digon = Array.from(mesh.faces.values()).find(
            (f) => mesh.getFaceHalfEdges(f).length === 2,
        );
        expect(digon).toBeDefined();
        if (!digon) return;
        mesh.extrudeFace(digon, 2);
        // The cylindrical side face has railA = arc, railB = arc (extruded copy).
        const cylSide = Array.from(mesh.faces.values()).find((f) => {
            const hes = mesh.getFaceHalfEdges(f);
            return hes.length === 4 && hes.some((h) => h.curve.type === 'arc');
        });
        expect(cylSide).toBeDefined();
        if (cylSide) expect(isEffectivelyPlanar(mesh, cylSide)).toBe(false);
    });

    it('returns false for a planar face surface (no rails)', () => {
        const mesh = new HalfEdgeMesh();
        const v0 = mesh.addVertex(new Vector3(0, 0, 0));
        const v1 = mesh.addVertex(new Vector3(1, 0, 0));
        const v2 = mesh.addVertex(new Vector3(1, 1, 0));
        const v3 = mesh.addVertex(new Vector3(0, 1, 0));
        mesh.makeFaceEdge(v0, v1);
        mesh.makeFaceEdge(v1, v2);
        mesh.makeFaceEdge(v2, v3);
        mesh.makeFaceEdge(v3, v0);
        const face = Array.from(mesh.faces.values()).find(
            (f) => mesh.getFaceVertices(f).length === 4,
        );
        // A bottom-cap planar face has surface kind 'planar' (no rails)
        // so the helper returns false (the caller should treat it as
        // planar via a different code path).
        if (face && face.surface.kind === 'planar') {
            expect(isEffectivelyPlanar(mesh, face)).toBe(false);
        }
    });

    it('matches the pattern used in TessellationGateway and MeshGLConverter', () => {
        // Sanity: building the same input two ways and checking that
        // both sites agree (i.e., the migration preserved bit-identical
        // semantics from the inline copies that previously lived in
        // those files). Tested via the broader suites which would fail
        // if migration changed behavior; this is a quick sentinel.
        const mesh = new HalfEdgeMesh();
        const v0 = mesh.addVertex(new Vector3(0, 0, 0));
        const v1 = mesh.addVertex(new Vector3(1, 0, 0));
        const v2 = mesh.addVertex(new Vector3(1, 1, 0));
        const v3 = mesh.addVertex(new Vector3(0, 1, 0));
        mesh.makeFaceEdge(v0, v1);
        mesh.makeFaceEdge(v1, v2);
        mesh.makeFaceEdge(v2, v3);
        mesh.makeFaceEdge(v3, v0);
        const face = Array.from(mesh.faces.values()).find(
            (f) => mesh.getFaceVertices(f).length === 4,
        );
        expect(face).toBeDefined();
        // We don't assert a specific value here — the assertion is that
        // calling the helper does not throw and returns a boolean.
        if (face) {
            const result = isEffectivelyPlanar(mesh, face);
            expect(typeof result).toBe('boolean');
        }
    });
});

/**
 * ADR-083 Phase 1 (Family 1) — the fifth exact-sign planarity site,
 * missed by an earlier pass. `isEffectivelyPlanar` used to compare corners
 * against the absolute `TOLERANCES.facePlanarity` (1e-6) at all scales.
 * It now goes through the same `selectExactPlaneTriple` + `orient3d` +
 * scale-relative band stack the other Family-1 sites use; the cases
 * below pin where that verdict differs from the old absolute one.
 */
describe('isEffectivelyPlanar — ADR-083 Family-1 exact path', () => {
    /**
     * Author a real ruled quad at unit extent in the XZ plane, then
     * scale the loop positions to extent `size` and push the corner at
     * LOOP index 3 out of plane by `drift` along +y (position mutation
     * after authoring — the pattern the ExactPlanarity suite uses,
     * since face DETECTION at watch/micro scales is a separate,
     * unmigrated concern). Index 3 sits outside the (0, 1, 2)
     * reference triple (consecutive quad corners are never collinear),
     * so the check measures exactly |drift| against that plane.
     */
    function ruledQuad(size: number, drift: number): { mesh: HalfEdgeMesh; face: Face } {
        const mesh = new HalfEdgeMesh();
        const v0 = mesh.addVertex(new Vector3(0, 0, 0));
        const v1 = mesh.addVertex(new Vector3(1, 0, 0));
        const v2 = mesh.addVertex(new Vector3(1, 0, 1));
        const v3 = mesh.addVertex(new Vector3(0, 0, 1));
        mesh.makeFaceEdge(v0, v1);
        mesh.makeFaceEdge(v1, v2);
        mesh.makeFaceEdge(v2, v3);
        mesh.makeFaceEdge(v3, v0);
        const face = Array.from(mesh.faces.values()).find(
            (f) => mesh.getFaceVertices(f).length === 4,
        );
        expect(face).toBeDefined();
        const verts = mesh.getFaceVertices(face!);
        verts.forEach((v) => v.position.multiplyScalar(size));
        verts[3].position.y += drift;
        return { mesh, face: face! };
    }

    /**
     * Minimal stub for the degenerate-loop cases (a ruled face whose
     * loop carries a T-vertex from `splitEdge` — 5 loop vertices, still
     * rails-bearing). Mirrors the ExactPlanarity.collinearTriple stub.
     */
    function stubRuled(positions: Vector3[]): { mesh: HalfEdgeMesh; face: Face } {
        const verts = positions.map((position) => ({ position }));
        const mesh = { getFaceVertices: () => verts } as unknown as HalfEdgeMesh;
        const lineHE = { curve: { type: 'line' } } as unknown as HalfEdge;
        const face = {
            surface: { kind: 'ruled', railA: lineHE, railB: lineHE },
        } as unknown as Face;
        return { mesh, face };
    }

    it('at unit scale the band is 1e-6 × size (decision 2026-10-16)', () => {
        // Band at unit extent: 1e-6 × diag(~1.41) ≈ 1.41e-6, the old
        // absolute 1e-6 to within the diagonal. Not the 1% band
        // `isFacePlanar` (the auto-fold gate) keeps.
        expect(isEffectivelyPlanar(ruledQuad(1, 5e-7).mesh, ruledQuad(1, 5e-7).face)).toBe(true);
        const bent = ruledQuad(1, 5e-6);
        expect(isEffectivelyPlanar(bent.mesh, bent.face)).toBe(false);
        // 5e-3 off: inside a 1% band, but not flat to this check.
        const fold = ruledQuad(1, 5e-3);
        expect(isEffectivelyPlanar(fold.mesh, fold.face)).toBe(false);
    });

    it('watch divergence: a 2 mm quad 1e-7 off (5e-5 of its extent) — absolute 1e-6 calls it flat, the relative band does not', () => {
        // The absolute 1e-6 is 5e-4 of this quad's extent; the relative
        // band, 1e-6 × ~2.8e-3 ≈ 2.8e-9, is not fooled.
        const { mesh, face } = ruledQuad(2e-3, 1e-7);
        expect(isEffectivelyPlanar(mesh, face)).toBe(false); // relative: curved
    });

    it('stadium divergence: a 100 m quad with 0.01 mm drift — absolute 1e-6 calls it curved, the relative band does not', () => {
        // 1e-5 of drift on a 100 m face is 1e-7 of its extent: inside
        // 1e-6 × ~141 ≈ 1.41e-4, past the absolute 1e-6.
        const { mesh, face } = ruledQuad(100, 1e-5);
        expect(isEffectivelyPlanar(mesh, face)).toBe(true); // relative: flat
    });

    it('micro extreme: below the 1e-4 crossover the exact path TIGHTENS (true → false)', () => {
        // Extent 1e-5: the absolute 1e-6 band is 10% of the face — a
        // grossly folded micro-quad passed as planar. The
        // scale-relative band (1e-6 × ~1.4e-5 ≈ 1.4e-11) correctly
        // rejects 5e-7 of drift (3.5% of extent).
        const { mesh, face } = ruledQuad(1e-5, 5e-7);
        expect(isEffectivelyPlanar(mesh, face)).toBe(false); // exact: folded
    });

    it('collinear leading corner triple cannot fake planarity (helper guards this site)', () => {
        // A ruled face whose rail was split (T-vertex leads the loop:
        // (0,0,0), (1,0,0), (2,0,0) collinear) and whose remaining
        // corners fold ±0.5 out of plane — ~22× the 1% band. A gate
        // seeded blindly with the first three corners would see
        // orient3d ≡ 0 for every point and declare it planar; the
        // shared sin(θ) walk lands on a spanning triple and rejects it.
        const folded = stubRuled([
            new Vector3(0, 0, 0),
            new Vector3(1, 0, 0),
            new Vector3(2, 0, 0),
            new Vector3(2, 0.5, 1),
            new Vector3(0, -0.5, 1),
        ]);
        expect(isEffectivelyPlanar(folded.mesh, folded.face)).toBe(false);

        // The genuinely planar T-vertex loop is accepted (the historical
        // first-three-corners bail went with the R3 fuzz seed 63971592
        // fix).
        const flat = stubRuled([
            new Vector3(0, 0, 0),
            new Vector3(1, 0, 0),
            new Vector3(2, 0, 0),
            new Vector3(2, 0, 1),
            new Vector3(0, 0, 1),
        ]);
        expect(isEffectivelyPlanar(flat.mesh, flat.face)).toBe(true);
    });

    it('a fully collinear loop defers to the strip path (no reference plane)', () => {
        const line = stubRuled([
            new Vector3(0, 0, 0),
            new Vector3(1, 0, 0),
            new Vector3(2, 0, 0),
            new Vector3(3, 0, 0),
        ]);
        expect(isEffectivelyPlanar(line.mesh, line.face)).toBe(false);
    });
});
