/**
 * ADR-002 — Ruled surface extrusion tests.
 *
 * Covers the Level 1 fix to `extrudeFace`:
 * - base arc curves propagate to the top face as translated clones
 * - side faces with arc base edges are tagged as ruled surfaces
 * - straight-edge side faces stay planar
 * - the `out` parameter publishes the top face and top arc curves
 * - ruled descriptors round-trip through toJSON/fromJSON
 * - the ruled strip tessellator produces a well-formed triangle strip
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { normalizeArcBasis, type ArcCurve } from './EdgeCurve';
import { rewriteEdgeCurve } from './EdgeCurveCopy';
import { Ray } from '../math/linear';
import { isRuledSurface } from './FaceSurface';
import { tessellateRuledFace, raycastFace, isEffectivelyPlanar } from './RuledSurface';
import { validateMesh } from './MeshValidator';

/**
 * Build a half-disk digon in the XY plane: a chord from (-1,0,0) to
 * (1,0,0) and the upper semicircular arc between the same two
 * vertices. Returns the mesh + the digon face + its vertices.
 */
function makeHalfDiskDigon() {
    const mesh = new HalfEdgeMesh();
    const v1 = mesh.addVertex(new Vector3(-1, 0, 0));
    const v2 = mesh.addVertex(new Vector3(1, 0, 0));
    // Straight chord wire first.
    mesh.makeFaceEdge(v1, v2);

    // Upper semicircular arc on top, forming a digon with the chord.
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

    let digonFace: Face | null = null;
    for (const f of mesh.faces.values()) {
        if (mesh.getFaceHalfEdges(f).length === 2) {
            digonFace = f;
            break;
        }
    }
    if (!digonFace) throw new Error('test setup: digon face not formed');
    return { mesh, face: digonFace, v1, v2 };
}

/**
 * Build an axis-aligned unit quad in the XY plane. No arcs. Used as
 * the regression oracle: its side faces must never be tagged as ruled.
 */
function makeUnitQuad() {
    const mesh = new HalfEdgeMesh();
    const v1 = mesh.addVertex(new Vector3(0, 0, 0));
    const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(1, 0, 0));
    const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(1, 1, 0));
    const { vertex: v4 } = mesh.makeEdgeVertex(v3, new Vector3(0, 1, 0));
    mesh.makeFaceEdge(v4, v1);
    const face = [...mesh.faces.values()][0];
    return { mesh, face, v1, v2, v3, v4 };
}

describe('extrudeFace — Level 1 ruled surface support (ADR-002)', () => {
    it('extruding a half-disk digon tags the curved side face as ruled', () => {
        const { mesh, face } = makeHalfDiskDigon();

        const out: { topFace?: Face; topArcCurves?: ArcCurve[] } = {};
        mesh.extrudeFace(face, 2.0, out);

        expect(validateMesh(mesh)).toEqual([]);

        // One curved side face (from the arc) and one straight side
        // face (from the chord), plus a new top face.
        let ruledCount = 0;
        let planarSideCount = 0;
        for (const f of mesh.faces.values()) {
            if (f === out.topFace) continue;
            const edges = mesh.getFaceHalfEdges(f);
            if (edges.length !== 4) continue; // skip anything that isn't a quad side
            if (isRuledSurface(f.surface)) {
                ruledCount++;
                expect(f.surface!.kind).toBe('ruled');
            } else {
                planarSideCount++;
            }
        }
        expect(ruledCount).toBe(2);
        expect(planarSideCount).toBe(0);
    });

    it('ruled side face rails both lie on the side face boundary loop', () => {
        const { mesh, face } = makeHalfDiskDigon();
        mesh.extrudeFace(face, 1.5);

        const ruledFace = [...mesh.faces.values()].find(f => isRuledSurface(f.surface))!;
        expect(ruledFace).toBeTruthy();
        const surface = ruledFace.surface!;
        if (surface.kind !== 'ruled') throw new Error('expected ruled');

        const boundaryEdges = mesh.getFaceHalfEdges(ruledFace);
        expect(boundaryEdges).toContain(surface.railA);
        expect(boundaryEdges).toContain(surface.railB);
        // Rail A should be the curved base edge; rail B the curved top edge twin.
        expect(surface.railA.curve?.type).toBe('arc');
        expect(surface.railB.curve?.type).toBe('arc');
    });

    it('top face receives a congruent arc curve translated by the extrude vector', () => {
        const { mesh, face } = makeHalfDiskDigon();
        const out: { topFace?: Face; topArcCurves?: ArcCurve[] } = {};
        const distance = 3.0;
        mesh.extrudeFace(face, distance, out);

        // Exactly one top arc for the half-disk digon.
        expect(out.topArcCurves?.length).toBe(1);
        const topArc = out.topArcCurves![0];
        expect(topArc.radius).toBeCloseTo(1, 10);
        expect(topArc.sweepAngle).toBeCloseTo(-Math.PI, 10);
        expect(topArc.startAngle).toBeCloseTo(Math.PI, 10);
        // Normal is +Z; extrude along +Z by distance => center at (0,0,distance).
        expect(topArc.normal.z).toBeCloseTo(1, 10);
        expect(topArc.center.x).toBeCloseTo(0, 10);
        expect(topArc.center.y).toBeCloseTo(0, 10);
        expect(topArc.center.z).toBeCloseTo(distance, 10);
    });

    it('top arc is an independent object (not aliasing the base arc)', () => {
        const { mesh, face } = makeHalfDiskDigon();

        // Find the base arc before extruding.
        const baseArc = [...mesh.halfEdges.values()]
            .find(h => h.face === face && h.curve?.type === 'arc')!.curve as ArcCurve;

        const out: { topFace?: Face; topArcCurves?: ArcCurve[] } = {};
        mesh.extrudeFace(face, 1.0, out);

        const topArc = out.topArcCurves![0];
        expect(topArc).not.toBe(baseArc);
        expect(topArc.center).not.toBe(baseArc.center);
        expect(topArc.normal).not.toBe(baseArc.normal);
        expect(topArc.refAxis).not.toBe(baseArc.refAxis);
        // Base arc center must be unchanged by the extrude.
        expect(baseArc.center.x).toBeCloseTo(0, 10);
        expect(baseArc.center.y).toBeCloseTo(0, 10);
        expect(baseArc.center.z).toBeCloseTo(0, 10);
    });

    it('topology-only extrude (tiny seed distance) publishes topFace and topArcCurves', () => {
        // ADR-018 Phase 2 finding: distance=0 is rejected in the
        // untapered path (zero-length pillars break sortEdgesAtVertex
        // downstream). The drag-start idiom uses a tiny seed instead.
        // The kernel's reject threshold is `Math.abs(distance) < 1e-12`
        // (strict less-than), so 1e-12 is the smallest accepted value.
        // It's also well below `toBeCloseTo(0, 10)`'s ~5e-11 tolerance
        // so existing assertions about "top at base" still hold.
        // (Real callers should use `MIN_EXTRUDE_DRAG_SEED` from
        // the extrude tool, which sits at 1e-9 with a comfortable safety
        // margin; this test pins the exact-boundary acceptance.)
        const { mesh, face } = makeHalfDiskDigon();
        const out: { topFace?: Face; topArcCurves?: ArcCurve[] } = {};
        mesh.extrudeFace(face, 1e-12, out);

        expect(out.topFace).toBeTruthy();
        expect(out.topArcCurves?.length).toBe(1);

        // At tiny seed distance, the top arc center is essentially at
        // the base plane (well within the 1e-10 toBeCloseTo tolerance).
        const topArc = out.topArcCurves![0];
        expect(topArc.center.length()).toBeCloseTo(0, 10);

        // Simulated drag: translate top vertices + arc centers by (0,0,1).
        const offset = new Vector3(0, 0, 1);
        const topVerts = mesh.getFaceVertices(out.topFace!);
        for (const v of topVerts) v.position.add(offset);
        for (const h of mesh.getFaceHalfEdges(out.topFace!, 'all')) {
            if (h.curve.type === 'arc') rewriteEdgeCurve<ArcCurve>(h, (c) => { c.center.add(offset); });
        }

        // After the simulated drag the top face should be at z=1.
        for (const v of topVerts) expect(v.position.z).toBeCloseTo(1, 10);
        // The drag wrote a new record (`EdgeCurveCopy.ts`): read the edge.
        const dragged = mesh.getFaceHalfEdges(out.topFace!, 'all').find((h) => h.curve.type === 'arc')!;
        expect((dragged.curve as ArcCurve).center.z).toBeCloseTo(1, 10);
    });

    it('extruding a plain quad produces ruled side + top faces (ADR-003)', () => {
        const { mesh, face } = makeUnitQuad();
        mesh.extrudeFace(face, 1.0);

        expect(validateMesh(mesh)).toEqual([]);
        // ADR-003 — every quad face is ruled. Extruding a unit quad
        // yields 4 side quads + 1 top-cap quad = 5 ruled faces.
        let ruledCount = 0;
        for (const f of mesh.faces.values()) {
            if (isRuledSurface(f.surface)) ruledCount++;
        }
        expect(ruledCount).toBe(5);
    });

    it('ruled side face JSON round-trip preserves the ruled descriptor', () => {
        const { mesh, face } = makeHalfDiskDigon();
        mesh.extrudeFace(face, 2.0);

        const snapshot = mesh.toJSON();
        const restored = new HalfEdgeMesh();
        restored.fromJSON(snapshot);

        expect(validateMesh(restored)).toEqual([]);

        let ruledCount = 0;
        for (const f of restored.faces.values()) {
            if (isRuledSurface(f.surface)) {
                ruledCount++;
                const s = f.surface!;
                if (s.kind !== 'ruled') throw new Error('expected ruled');
                // Rails must be resolved to actual half-edges in the
                // restored mesh — not dangling references.
                expect(restored.halfEdges.has(s.railA.id)).toBe(true);
                expect(restored.halfEdges.has(s.railB.id)).toBe(true);
                // Both rails must belong to this restored face.
                const boundary = restored.getFaceHalfEdges(f);
                expect(boundary).toContain(s.railA);
                expect(boundary).toContain(s.railB);
            }
        }
        expect(ruledCount).toBe(2);
    });

    it('tessellateRuledFace produces a triangle strip with matching samples', () => {
        const { mesh, face } = makeHalfDiskDigon();
        mesh.extrudeFace(face, 2.0);

        const ruledFace = [...mesh.faces.values()].find(f => isRuledSurface(f.surface))!;
        const strip = tessellateRuledFace(ruledFace, 0.01);

        expect(strip).not.toBeNull();
        if (!strip) return;
        // A proper strip emits 6 vertex coordinates per quad (2 tris × 3 verts).
        expect(strip.positions.length % 18).toBe(0);
        expect(strip.normals.length).toBe(strip.positions.length);
        // For a unit semicircle, we should get multiple quads at 0.01 deviation.
        const quadCount = strip.positions.length / 18;
        expect(quadCount).toBeGreaterThan(4);

        // First and last rung of the strip should touch the straight
        // ruling endpoints: (-1,0,0)→(-1,0,2) and (1,0,0)→(1,0,2).
        // We don't know rail orientation a priori, so just check that
        // SOME vertex is at each of the four corner positions.
        const corners = [
            new Vector3(-1, 0, 0),
            new Vector3(1, 0, 0),
            new Vector3(-1, 0, 2),
            new Vector3(1, 0, 2),
        ];
        for (const corner of corners) {
            let found = false;
            for (let k = 0; k < strip.positions.length; k += 3) {
                const p = new Vector3(
                    strip.positions[k],
                    strip.positions[k + 1],
                    strip.positions[k + 2],
                );
                if (p.distanceTo(corner) < 1e-6) {
                    found = true;
                    break;
                }
            }
            expect(found).toBe(true);
        }
    });

    it('raycastFace hits the curved bulge of a ruled side face (not just its corners)', () => {
        const { mesh, face } = makeHalfDiskDigon();
        // Extrude the half-disk +Z by 2. The ruled side face is the
        // half-cylinder whose bulge apex at mid-height sits at
        // (0, 1, 1) — a point that is NOT inside the flat quad spanned
        // by the four topological corners (-1,0,0)(1,0,0)(1,0,2)(-1,0,2),
        // all of which lie on the plane y = 0. A fan raycast over
        // corners would miss a ray fired at (0, 1, 1).
        mesh.extrudeFace(face, 2.0);

        const ruledFace = [...mesh.faces.values()].find(f => isRuledSurface(f.surface))!;
        expect(ruledFace).toBeTruthy();
        const verts = mesh.getFaceVertices(ruledFace);

        // Ray fired from +Y toward -Y at mid-height. Should pierce the
        // cylinder at (0, 1, 1).
        const ray = new Ray(new Vector3(0, 5, 1), new Vector3(0, -1, 0));
        const hit = new Vector3();
        const didHit = raycastFace(ruledFace, verts, ray, hit);
        expect(didHit).toBe(true);
        expect(hit.x).toBeCloseTo(0, 2);
        expect(hit.y).toBeCloseTo(1, 2);
        expect(hit.z).toBeCloseTo(1, 2);

        // Regression witness: the naive triangle-fan over the four
        // topological corners (all at y=0) *does* produce a hit — but
        // at the wrong point. The corners form a flat quad at y=0, so
        // the fan reports an "inside the cylinder" hit at (0, 0, 1)
        // rather than the correct surface hit at (0, 1, 1). This is
        // the exact UX bug the ruled-surface dispatch fixes: picks
        // teleporting to the back wall instead of landing on the
        // visible curved surface.
        const v0 = verts[0].position;
        const fanTmp = new Vector3();
        let fanHit = false;
        for (let i = 1; i < verts.length - 1; i++) {
            if (ray.intersectTriangle(v0, verts[i].position, verts[i + 1].position, false, fanTmp)) {
                fanHit = true;
                break;
            }
        }
        expect(fanHit).toBe(true);
        expect(fanTmp.y).toBeCloseTo(0, 6); // Flat quad plane, NOT the bulge.
        // And the ruled hit is ~1 unit closer to the ray origin than
        // the fan hit would be.
        expect(fanTmp.y).not.toBeCloseTo(hit.y, 2);
    });

    it('raycastFace still works on planar faces via the triangle fan', () => {
        const { mesh, face } = makeUnitQuad();
        const verts = mesh.getFaceVertices(face);

        // Ray from +Z down through the unit-quad center at (0.5, 0.5, 0).
        const ray = new Ray(new Vector3(0.5, 0.5, 5), new Vector3(0, 0, -1));
        const hit = new Vector3();
        expect(raycastFace(face, verts, ray, hit)).toBe(true);
        expect(hit.x).toBeCloseTo(0.5, 10);
        expect(hit.y).toBeCloseTo(0.5, 10);
        expect(hit.z).toBeCloseTo(0, 10);
    });

    it('tessellateRuledFace returns null for a non-ruled face', () => {
        const { mesh, face } = makeUnitQuad();
        mesh.extrudeFace(face, 1.0);

        // The top face is planar.
        for (const f of mesh.faces.values()) {
            if (!isRuledSurface(f.surface)) {
                expect(tessellateRuledFace(f)).toBeNull();
            }
        }
    });

    // Regression — extruding a curved ruled face (arc rails) used to
    // produce a top cap whose `makeQuadRuledSurface` re-pick chose the
    // straight side edges as rails (twist symmetry on a coplanar source
    // means the heuristic falls through to `edges[0]+[2]`, which after
    // the (i+1)-shift is the orthogonal pair). The cap then read as
    // `isEffectivelyPlanar` and rendered flat — the user-visible
    // "offset of a curved face produces a flat result" bug. The fix
    // propagates source rails to the cap via the same shift the
    // developable-bezier path uses.
    it('extruding a curved-rail ruled quad preserves arc rails on the top cap', () => {
        // Build a coplanar "lens" quad in the XY plane: two arcs (rails)
        // bulging in opposite ±X directions, connected by two straight
        // lines along Y.
        //   v1 (0,0,0) ──line──→ v2 (0,2,0)
        //   v2 (0,2,0) ──arc───→ v3 (4,2,0)   [arc bulging +Y, normal +Z]
        //   v3 (4,2,0) ──line──→ v4 (4,0,0)
        //   v4 (4,0,0) ──arc───→ v1 (0,0,0)   [arc bulging −Y, normal +Z]
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(0, 0, 0));
        const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(0, 2, 0));

        const arcTop: ArcCurve = normalizeArcBasis({
            type: 'arc',
            center: new Vector3(2, 1, 0),
            normal: new Vector3(0, 0, 1),
            // Angles below are read in the world xy frame, so the arc's
            // own frame is that one (with `-x` here its ends were not its
            // vertices: validator rule 31).
            refAxis: new Vector3(1, 0, 0),
            radius: Math.sqrt(5),
            startAngle: 0,
            sweepAngle: 0,
        });
        // Recompute startAngle/sweep from the actual endpoint geometry.
        // v2 = (0,2,0) and v3 will be (4,2,0); both lie on a circle of
        // radius sqrt(5) centered at (2,1,0). The arc passes through
        // (2, 1 + sqrt(5), 0), bulging in +Y, away from the quad: bulging
        // in, the two arcs crossed (#861). Use atan2 to get angles:
        const startA = Math.atan2(2 - 1, 0 - 2); // v2 relative to center
        const endA = Math.atan2(2 - 1, 4 - 2);   // v3 relative to center
        arcTop.startAngle = startA;
        arcTop.sweepAngle = endA - startA;       // short arc

        const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(4, 2, 0));
        // Replace the line just created with an arc edge between v2 and
        // v3. Simpler: undo and re-create with makeArcEdge.
        // Actually, the cleanest path is to delete the auto-created
        // line edge and call makeArcEdge — but for the regression we
        // only need a 4-edge ruled face with arc CURVES on two opposite
        // edges. We can patch the line-edge curve fields in place:
        const sourceEdges_v2v3 = [...mesh.halfEdges.values()].filter(
            (h) => h.vertex === v3 && h.twin?.vertex === v2,
        );
        if (sourceEdges_v2v3.length > 0) {
            sourceEdges_v2v3[0].curve = arcTop;
            if (sourceEdges_v2v3[0].twin) sourceEdges_v2v3[0].twin.curve = arcTop;
        }

        const { vertex: v4 } = mesh.makeEdgeVertex(v3, new Vector3(4, 0, 0));

        // Bottom arc: from v4 (4,0,0) to v1 (0,0,0), bulging in −Y, away
        // from the quad (so the face stays simple). Circle of radius
        // sqrt(5) centered at (2,1,0); the arc passes through
        // (2, 1 - sqrt(5), 0):
        const arcBot: ArcCurve = normalizeArcBasis({
            type: 'arc',
            center: new Vector3(2, 1, 0),
            normal: new Vector3(0, 0, 1),
            refAxis: new Vector3(1, 0, 0),
            radius: Math.sqrt(5),
            startAngle: Math.atan2(0 - 1, 4 - 2),
            sweepAngle: Math.atan2(0 - 1, 0 - 2) - Math.atan2(0 - 1, 4 - 2),
        });

        mesh.makeArcEdge(v4, v1, arcBot, false, true);

        // Find the closed 4-edge face.
        let lensFace: Face | null = null;
        for (const f of mesh.faces.values()) {
            if (mesh.getFaceHalfEdges(f).length === 4) {
                lensFace = f;
                break;
            }
        }
        expect(lensFace).toBeTruthy();
        if (!lensFace) return;

        // Pin the source face's surface explicitly to the arc rails so
        // the regression doesn't depend on `makeQuadRuledSurface`'s
        // heuristic happening to pick them. We need the rail indices
        // in `getFaceEdges(face, 'outer')` to point at the two arc
        // edges.
        const sourceOuter = mesh.getFaceEdges(lensFace, 'outer');
        expect(sourceOuter).toHaveLength(4);
        const arcIndices = sourceOuter
            .map((e, i) => (e.curve.type === 'arc' ? i : -1))
            .filter((i) => i >= 0);
        expect(arcIndices).toHaveLength(2);
        lensFace.surface = {
            kind: 'ruled',
            railA: sourceOuter[arcIndices[0]],
            railB: sourceOuter[arcIndices[1]],
        };

        // Extrude — this is what the offset tool's offset invokes on a
        // 2D-sketch source.
        const out: { topFace?: Face; topArcCurves?: ArcCurve[] } = {};
        mesh.extrudeFace(lensFace, 1.0, out);

        expect(validateMesh(mesh)).toEqual([]);
        expect(out.topFace).toBeTruthy();
        if (!out.topFace) return;

        // The top cap must still be ruled.
        expect(isRuledSurface(out.topFace.surface)).toBe(true);
        const topSurface = out.topFace.surface;
        if (topSurface.kind !== 'ruled') throw new Error('expected ruled');

        // Both top rails must be arcs — not the straight side edges.
        // This is the bug fix: pre-fix, `makeQuadRuledSurface` re-picked
        // `edges[0]+[2]` on the shifted top loop, which corresponded to
        // the straight edges, giving a top cap that read as
        // effectively-planar.
        expect(topSurface.railA.curve.type).toBe('arc');
        expect(topSurface.railB.curve.type).toBe('arc');

        // And the user-visible consequence: the top cap is NOT
        // effectively planar — the renderer's strip tessellator path
        // (`MeshGLConverter.isCurvedRuledFace` / `TessellationGateway`)
        // takes the curved-cap branch.
        expect(isEffectivelyPlanar(mesh, out.topFace)).toBe(false);
    });

    // Unit-level oracle for the same fix: the shift formula matches the
    // developable-bezier path. Source rails at `sourceEdges[1]+[3]` map
    // to `topEdges[0]+[2]` via `topEdges[(idx - 1 + n) % n]`.
    it('extrudeFace propagates explicit ruled rails using the (idx-1) shift', () => {
        const { mesh, face } = makeUnitQuad();
        const sourceOuter = mesh.getFaceEdges(face, 'outer');
        expect(sourceOuter).toHaveLength(4);

        // Pin rails at indices [1] and [3] — opposite to the
        // `makeQuadRuledSurface` default of [0]+[2].
        face.surface = {
            kind: 'ruled',
            railA: sourceOuter[1],
            railB: sourceOuter[3],
        };

        const out: { topFace?: Face } = {};
        mesh.extrudeFace(face, 1.0, out);
        expect(out.topFace).toBeTruthy();
        if (!out.topFace) return;

        const topOuter = mesh.getFaceEdges(out.topFace, 'outer');
        expect(topOuter).toHaveLength(4);

        const topSurface = out.topFace.surface;
        if (topSurface.kind !== 'ruled') throw new Error('expected ruled');

        // (1 - 1 + 4) % 4 = 0; (3 - 1 + 4) % 4 = 2.
        expect(topSurface.railA).toBe(topOuter[0]);
        expect(topSurface.railB).toBe(topOuter[2]);
    });
});
