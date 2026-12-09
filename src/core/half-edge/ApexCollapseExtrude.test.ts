/**
 * ADR-002 Level 2b — Pure apex-collapse extrusion (`scale === 0`).
 *
 * `HalfEdgeMesh.extrudeFace` now handles the
 * pyramid/cone case where rail B degenerates to a single apex vertex.
 *
 * Topology produced for an N-gon base:
 *   - 1 apex vertex at `baseCentroid + faceNormal * distance`.
 *   - N triangular side faces sharing the apex.
 *   - The original base face is reused with reversed winding as the
 *     bottom cap, producing a closed manifold pyramid (Path A(b) in
 *     the design discussion).
 *
 * These tests complement `RuledTaperExtrude.test.ts` which covers the
 * continuous `scale > 0` taper path.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type Vertex } from './HalfEdgeMesh';
import type { ArcCurve } from './EdgeCurve';
import { validateMesh } from './MeshValidator';

/** Axis-aligned unit quad in XY at z=0. CCW from above. */
function makeUnitQuad() {
    const mesh = new HalfEdgeMesh();
    const v1 = mesh.addVertex(new Vector3(0, 0, 0));
    const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(1, 0, 0));
    const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(1, 1, 0));
    const { vertex: v4 } = mesh.makeEdgeVertex(v3, new Vector3(0, 1, 0));
    mesh.makeFaceEdge(v4, v1);
    const face = [...mesh.faces.values()][0];
    return { mesh, face };
}

/** Equilateral-ish triangle in XY at z=0. CCW from above. */
function makeTriangle() {
    const mesh = new HalfEdgeMesh();
    const v1 = mesh.addVertex(new Vector3(0, 0, 0));
    const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(2, 0, 0));
    const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(1, 1.732, 0));
    mesh.makeFaceEdge(v3, v1);
    const face = [...mesh.faces.values()][0];
    return { mesh, face };
}

/** Regular hexagon in XY at z=0. CCW from above. */
function makeHexagon() {
    const mesh = new HalfEdgeMesh();
    const verts: Vertex[] = [];
    for (let i = 0; i < 6; i++) {
        const theta = (i / 6) * Math.PI * 2;
        const pos = new Vector3(Math.cos(theta), Math.sin(theta), 0);
        if (i === 0) verts.push(mesh.addVertex(pos));
        else {
            const { vertex } = mesh.makeEdgeVertex(verts[i - 1], pos);
            verts.push(vertex);
        }
    }
    mesh.makeFaceEdge(verts[5], verts[0]);
    const face = [...mesh.faces.values()][0];
    return { mesh, face, verts };
}

describe('extrudeFace — Level 2b apex collapse (ADR-002)', () => {
    it('triangle + scale=0 produces a tetrahedron: 1 base + 3 sides + 1 apex', () => {
        const { mesh, face } = makeTriangle();
        const baseVertCount = mesh.vertices.size; // 3
        const baseFaceCount = mesh.faces.size; // 1

        const out: { topFace?: Face; apexVertex?: Vertex } = {};
        const returned = mesh.extrudeFace(face, 2.0, out, 0);

        // Topology: +1 vertex (apex), +3 faces (sides). Base is reused.
        expect(mesh.vertices.size).toBe(baseVertCount + 1);
        expect(mesh.faces.size).toBe(baseFaceCount + 3); // 1 base + 3 sides

        // No top face — there's an apex vertex instead.
        expect(out.topFace).toBeUndefined();
        expect(out.apexVertex).toBeDefined();
        expect(returned).toHaveLength(1);
        expect(returned[0]).toBe(out.apexVertex);

        // Apex sits above the base centroid at the given distance.
        // Triangle centroid is ((0+2+1)/3, (0+0+1.732)/3, 0) = (1, 0.577..., 0)
        const expectedCentroid = new Vector3(1, 1.732 / 3, 0);
        const expectedApex = expectedCentroid.clone().add(new Vector3(0, 0, 2.0));
        expect(out.apexVertex!.position.distanceTo(expectedApex)).toBeLessThan(1e-9);

        // Mesh is valid.
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('quad + scale=0 produces a 4-sided pyramid: 1 base + 4 sides + 1 apex', () => {
        const { mesh, face } = makeUnitQuad();
        const out: { topFace?: Face; apexVertex?: Vertex } = {};
        const returned = mesh.extrudeFace(face, 1.0, out, 0);

        expect(mesh.vertices.size).toBe(5); // 4 base + 1 apex
        expect(mesh.faces.size).toBe(5); // 1 base + 4 sides
        expect(out.topFace).toBeUndefined();
        expect(returned).toHaveLength(1);

        // Apex at (0.5, 0.5, 1.0).
        expect(out.apexVertex!.position.distanceTo(new Vector3(0.5, 0.5, 1.0))).toBeLessThan(1e-9);

        expect(validateMesh(mesh)).toEqual([]);
    });

    it('hexagon + scale=0 produces 1 base + 6 sides + 1 apex', () => {
        const { mesh, face } = makeHexagon();
        const out: { apexVertex?: Vertex } = {};
        mesh.extrudeFace(face, 1.5, out, 0);

        expect(mesh.vertices.size).toBe(7); // 6 base + 1 apex
        expect(mesh.faces.size).toBe(7); // 1 base + 6 sides

        // Hexagon centroid is (0, 0, 0) by symmetry.
        expect(out.apexVertex!.position.distanceTo(new Vector3(0, 0, 1.5))).toBeLessThan(1e-9);

        expect(validateMesh(mesh)).toEqual([]);
    });

    it('apex position matches baseCentroid + baseNormal * distance', () => {
        // Rotate the base onto a tilted plane and confirm the apex lands
        // along the face normal, not world Z.
        const mesh = new HalfEdgeMesh();
        // Triangle in the plane z = x (normal direction (-1, 0, 1) / sqrt(2)
        // after CCW orientation choice; we just verify consistency, not a
        // specific direction).
        const v1 = mesh.addVertex(new Vector3(0, 0, 0));
        const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(1, 0, 1));
        const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(0, 1, 0));
        mesh.makeFaceEdge(v3, v1);
        const face = [...mesh.faces.values()][0];

        const verts = mesh.getFaceVertices(face);
        const expectedCentroid = new Vector3();
        for (const v of verts) expectedCentroid.add(v.position);
        expectedCentroid.divideScalar(verts.length);
        const normal = mesh.computePathNormal(verts);
        const distance = 3.0;
        const expectedApex = expectedCentroid.clone().add(normal.clone().multiplyScalar(distance));

        const out: { apexVertex?: Vertex } = {};
        mesh.extrudeFace(face, distance, out, 0);
        expect(out.apexVertex!.position.distanceTo(expectedApex)).toBeLessThan(1e-9);
    });

    it('produces a closed manifold (every half-edge has a twin)', () => {
        const { mesh, face } = makeUnitQuad();
        mesh.extrudeFace(face, 1.0, undefined, 0);

        // Closed: every half-edge has a twin AND every half-edge belongs
        // to a face (no boundary edges).
        let boundaryCount = 0;
        for (const h of mesh.halfEdges.values()) {
            expect(h.twin).toBeTruthy();
            if (h.face === null) boundaryCount++;
        }
        expect(boundaryCount).toBe(0);
    });

    it('side faces are triangles sharing the apex; base is an N-gon with reversed winding', () => {
        const { mesh, face } = makeHexagon();
        const baseId = face.id;
        const out: { apexVertex?: Vertex } = {};
        mesh.extrudeFace(face, 1, out, 0);
        const apex = out.apexVertex!;

        let baseSeen = false;
        let sideCount = 0;
        for (const f of mesh.faces.values()) {
            const verts = mesh.getFaceVertices(f);
            if (f.id === baseId) {
                baseSeen = true;
                expect(verts).toHaveLength(6);
                // Base should NOT contain the apex.
                expect(verts.includes(apex)).toBe(false);
            } else {
                expect(verts).toHaveLength(3);
                expect(verts.includes(apex)).toBe(true);
                sideCount++;
            }
        }
        expect(baseSeen).toBe(true);
        expect(sideCount).toBe(6);
    });

    it('base face winding is reversed (normal flips relative to pre-extrude)', () => {
        const { mesh, face } = makeUnitQuad();
        // Pre-extrude: the unit quad is CCW from above, so normal is +Z.
        const preVerts = mesh.getFaceVertices(face);
        const preNormal = mesh.computePathNormal(preVerts);
        expect(preNormal.z).toBeGreaterThan(0.99);

        mesh.extrudeFace(face, 1.0, undefined, 0);

        // Post-extrude: the same face is reused as the bottom cap; its
        // outer loop now goes in the reversed direction so the normal
        // points downward (outward for a closed pyramid).
        const postVerts = mesh.getFaceVertices(face);
        const postNormal = mesh.computePathNormal(postVerts);
        expect(postNormal.z).toBeLessThan(-0.99);
    });

    it('validateMesh passes after apex collapse', () => {
        // Redundant with individual tests above, but a consolidated
        // regression gate.
        const cases = [
            makeTriangle(),
            makeUnitQuad(),
            makeHexagon(),
        ];
        for (const { mesh, face } of cases) {
            mesh.extrudeFace(face, 1.0, undefined, 0);
            const errors = validateMesh(mesh);
            expect(errors).toEqual([]);
        }
    });

    it('distance=0 + scale=0 creates topology with apex at the base centroid (drag-start support)', () => {
        // The extrude tool calls extrudeFace(face, 0, out) at drag start to
        // create the topology, then moves the top vertices during drag.
        // The apex-collapse path must support the same idiom.
        const { mesh, face } = makeUnitQuad();
        const out: { apexVertex?: Vertex } = {};
        mesh.extrudeFace(face, 0, out, 0);

        // Apex sits at the base centroid (0.5, 0.5, 0) since distance=0.
        expect(out.apexVertex!.position.distanceTo(new Vector3(0.5, 0.5, 0))).toBeLessThan(1e-9);

        // Topology is still valid (closed manifold) even though the
        // apex geometrically coincides with the base plane. The sides lie
        // flat on the base, wound against it, which rule 20 reads as a
        // fold until the drag lifts the apex; it is off for this state.
        expect(validateMesh(mesh, undefined, { checkCoplanarFold: false })).toEqual([]);
    });

    it('apex-collapse ignores arc curves on base edges (arcs would propagate to a non-existent top)', () => {
        // A half-disk digon (chord + arc) — arc collapse still produces
        // a valid topology. The apex has no arc edges associated (no top
        // face exists).
        const mesh = new HalfEdgeMesh();
        // Triangle with three arcs on its edges would be contrived; we
        // use a simple triangle to focus on the "no topArcCurves" aspect.
        const { mesh: m2, face: f2 } = makeTriangle();
        const out: { apexVertex?: Vertex; topArcCurves?: ArcCurve[] } = {};
        m2.extrudeFace(f2, 1, out, 0);
        expect(out.topArcCurves).toEqual([]);
        expect(validateMesh(m2)).toEqual([]);
        void mesh; // silence unused-binding (symmetry with other tests)
    });

    it('round-trip via toJSON/fromJSON preserves apex-collapse topology', () => {
        const { mesh, face } = makeHexagon();
        mesh.extrudeFace(face, 2, undefined, 0);

        const snapshot = mesh.toJSON();
        const restored = new HalfEdgeMesh();
        restored.fromJSON(snapshot);

        expect(restored.vertices.size).toBe(mesh.vertices.size);
        expect(restored.faces.size).toBe(mesh.faces.size);
        expect(restored.halfEdges.size).toBe(mesh.halfEdges.size);
        expect(validateMesh(restored)).toEqual([]);
    });

    it('spatial-index entries land for the new side faces (picking works)', () => {
        const { mesh, face } = makeUnitQuad();
        const baseId = face.id;
        const out: { apexVertex?: Vertex } = {};
        mesh.extrudeFace(face, 1.0, out, 0);

        // Every face (base + all sides) should be registered in the
        // spatial index as type='face'. Now that this is fixed,
        // we can assert this directly via a bounded grid query.
        const sideIds: string[] = [];
        for (const f of mesh.faces.values()) {
            if (f.id !== baseId) sideIds.push(f.id);
        }
        expect(sideIds).toHaveLength(4);

        // Query the spatial index for every face near the pyramid;
        // the fixture lives in a unit cube at the origin so a 5-unit
        // radius captures all centroids without blowing up cell count.
        const hits = mesh.spatialIndex.query(new Vector3(0.5, 0.5, 0.5), 5);
        const indexedFaceIds = new Set(
            hits.filter(h => h.type === 'face').map(h => h.id),
        );
        for (const id of sideIds) {
            const f = mesh.faces.get(id)!;
            expect(indexedFaceIds.has(id)).toBe(true);
            expect(mesh.getFaceHalfEdges(f)).toHaveLength(3);
        }
        // Base face (reused as bottom cap) is also indexed.
        expect(indexedFaceIds.has(baseId)).toBe(true);
    });

    it('apex collapse on a face with inner loops is rejected', () => {
        // An inner loop has no apex to collapse to — reject explicitly
        // rather than silently producing broken topology.
        const { mesh, face } = makeUnitQuad();
        // Fabricate a face.innerLoops entry for the test — we don't
        // have a ready-made holed-face builder in this suite, so we
        // simulate the precondition trip directly.
        face.innerLoops = [face.outerLoop!]; // not semantically valid, but trips the guard
        expect(() => mesh.extrudeFace(face, 1, undefined, 0)).toThrow(/inner loops/);
        // Restore so the mesh isn't left in a weird state for any later
        // shared-state checks. (Each test uses its own mesh, so this is
        // cosmetic.)
        face.innerLoops = [];
    });
});

describe('extrudeFace — untapered (scale=1) zero-distance rejection (ADR-018 Phase 2)', () => {
    // Sibling rule to the apex-collapse path's `distance=0` support:
    // for `scale === 1`, distance=0 produces top vertices coincident
    // with their base counterparts, and the resulting zero-length
    // pillars confuse `sortEdgesAtVertex`'s tangent-plane sort the
    // first time a downstream op (`makeFaceEdge`, `splitEdge`, …)
    // touches a base vertex with a coincident-position wire neighbor.
    // The fuzzer surfaced this as a 7-op L1+L2 sequence that landed
    // an invalid mesh per `validateMesh` rules 2 + 3. Rejecting at the
    // kernel boundary keeps the contract clean — the apex-collapse
    // path (scale=0) keeps its `distance=0` semantics by construction.

    it('rejects exact distance=0 in the untapered path with a clear error', () => {
        const { mesh, face } = makeUnitQuad();
        expect(() => mesh.extrudeFace(face, 0)).toThrow(/degenerate/);
        expect(() => mesh.extrudeFace(face, 0)).toThrow(/distance/);
    });

    it('rejects distance below 1e-12 in the untapered path', () => {
        const { mesh, face } = makeUnitQuad();
        expect(() => mesh.extrudeFace(face, 1e-15)).toThrow(/degenerate/);
        expect(() => mesh.extrudeFace(face, -1e-15)).toThrow(/degenerate/);
    });

    it('accepts the drag-start seed distance (1e-9) without rejection', () => {
        // The extrude tool's `MIN_EXTRUDE_DRAG_SEED`. Visually identical to
        // distance=0 but produces non-degenerate pillars.
        const { mesh, face } = makeUnitQuad();
        expect(() => mesh.extrudeFace(face, 1e-9)).not.toThrow();
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('keeps distance=0 working in the apex-collapse (scale=0) path', () => {
        // Sanity check that the new rejection does not affect the apex-
        // collapse path — its apex sits at the base centroid (NOT
        // coincident with any base vertex), so the degeneracy class the
        // rejection guards against does not arise.
        const { mesh, face } = makeUnitQuad();
        expect(() => mesh.extrudeFace(face, 0, undefined, 0)).not.toThrow();
        // Flat until the drag lifts the apex: rule 20 off (see above).
        expect(validateMesh(mesh, undefined, { checkCoplanarFold: false })).toEqual([]);
    });

    it('the prefix of the 7-op fuzz sequence stays valid up to the rejected step', () => {
        // Inline replay of the corpus reproducer's *prefix* (steps 1–5).
        // The 6th step — `extrudeFace(face, 0)` — is now rejected by
        // the kernel, and the L2 fuzz op early-returns on
        // |distance| < 1e-12 in real fuzz runs, so this test mirrors
        // that skip rather than asserting on the trailing makeFaceEdge
        // (step 7) that the original repro depended on the corrupt
        // post-extrude state to surface. Coverage of the post-fix
        // behavior for the full corpus sequence lives in the
        // fuzz-corpus replayer.
        const mesh = new HalfEdgeMesh();
        const v0 = mesh.addVertex(new Vector3(0, 0, 0));
        const { vertex: v1 } = mesh.makeEdgeVertex(v0, new Vector3(0, 0, 0.7339920997619629));
        const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(1.5489819205072308e-8, 0.000013624116036226042, 0));
        mesh.makeFaceEdge(v2, v0); // closes the triangle face
        // Degenerate MEV: new vertex at v0's position. Refused since
        // 2026-11-28 (an edge of no length has no
        // bearing), leaving the triangle as it was; the L1+L2 follow-up
        // that used to break is blocked at the extrudeFace rejection
        // too, never reaching the corruption.
        expect(() => mesh.makeEdgeVertex(v0, new Vector3(0, 0, 0))).toThrow(/no length/);
        expect(validateMesh(mesh)).toEqual([]);
    });
});

describe('extrudeFace apex collapse — vertex rotation closes', () => {
    /**
     * Apex collapse carried the same off-by-one as the frame inset
     * (`offsetFace`, see `FrameInsetRotation.test.ts`): it read
     * `baseEdges[i]` as running `baseVerts[i] → baseVerts[i+1]`, when
     * `getFaceEdges` and `getFaceVertices` are keyed on each loop
     * half-edge's DESTINATION (`baseEdges[i].vertex === baseVerts[i]`,
     * so the edge runs `v[i-1] → v[i]`). Every side triangle was
     * therefore joined to the pillars one step further round the base,
     * leaving both of its corner links pointing at a half-edge that
     * starts somewhere else.
     *
     * Nothing in `validateMesh` saw it: the triangle loops still
     * closed after three hops, `.face` agreed everywhere, and the
     * counts were exactly a pyramid's. Only the vertex rotation
     * `h → h.twin → h.twin.next` disagreed, at each of the N base
     * corners — and rule 11, which walks it, was opt-in precisely
     * because this path (and `offsetFace`) were known to fail it.
     */
    const validateAsGate = (mesh: HalfEdgeMesh): string[] =>
        validateMesh(mesh, undefined, { checkRotationClosure: true });

    it('closes the rotation at every base corner and at the apex (quad base)', () => {
        const { mesh, face } = makeUnitQuad();
        const baseVerts = mesh.getFaceVertices(face);
        mesh.extrudeFace(face, 1.0, {}, 0);

        expect(validateAsGate(mesh)).toEqual([]);

        for (const v of baseVerts) {
            const start = v.halfEdge!;
            const seen = new Set<string>();
            let h = start;
            let closed = false;
            for (let i = 0; i <= mesh.halfEdges.size; i++) {
                expect(h.twin!.vertex).toBe(v);
                seen.add(h.id);
                h = h.twin!.next!;
                if (h === start) { closed = true; break; }
            }
            expect(closed).toBe(true);
            // Two base edges + the pillar to the apex.
            expect(seen.size).toBe(3);
        }
    });

    it('closes the rotation on a triangle and a hexagon base too', () => {
        for (const make of [makeTriangle, makeHexagon]) {
            const { mesh, face } = make();
            mesh.extrudeFace(face, 1.5, {}, 0);
            expect(validateAsGate(mesh)).toEqual([]);
        }
    });
});
