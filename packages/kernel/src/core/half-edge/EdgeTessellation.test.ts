/**
 * Phase 6 — EdgeTessellation tests.
 *
 * Verifies that adaptive arc tessellation produces direction-correct
 * polylines for individual half-edges and that the dense face boundary
 * builder yields a closed polygon with proper vertex-id ownership.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { earcut } from '../math/earcut';
import {
    tessellateHalfEdge,
    tessellateFaceBoundary,
    tessellateFaceBoundaryAllLoops,
} from './EdgeTessellation';
import type { ArcCurve } from './EdgeCurve';

/** A 5 mm chord: the bound this test was written against (the old absolute
 * render deviation); every curve here is drawn finer, at 1e-3 of its size. */
const CHORD_5MM = 5e-3;

function makeUnitSemicircleXY(): ArcCurve {
    return {
        type: 'arc',
        center: new Vector3(0, 0, 0),
        normal: new Vector3(0, 0, 1),
        radius: 1,
        startAngle: 0,
        sweepAngle: Math.PI,
        refAxis: new Vector3(1, 0, 0),
    };
}

describe('tessellateHalfEdge', () => {
    it('returns the two endpoints unchanged for a straight half-edge', () => {
        const mesh = new HalfEdgeMesh();
        const a = mesh.addVertex(new Vector3(0, 0, 0));
        const b = mesh.addVertex(new Vector3(1, 0, 0));
        const he = mesh.makeFaceEdge(a, b);

        const points = tessellateHalfEdge(he);
        expect(points.length).toBe(2);
        expect(points[0].distanceTo(a.position)).toBeLessThan(1e-9);
        expect(points[1].distanceTo(b.position)).toBeLessThan(1e-9);
    });

    it('tessellates an arc edge in the forward direction (origin → destination)', () => {
        const mesh = new HalfEdgeMesh();
        // Semicircle from (1,0) sweeping CCW to (-1,0) through (0,1)
        const v1 = mesh.addVertex(new Vector3(1, 0, 0));
        const v2 = mesh.addVertex(new Vector3(-1, 0, 0));
        const he = mesh.makeArcEdge(v1, v2, makeUnitSemicircleXY());

        const points = tessellateHalfEdge(he, 0.01);
        // Should have many samples (semicircle at deviation 0.01 needs >> 2 segments)
        expect(points.length).toBeGreaterThan(10);
        // First point at v1
        expect(points[0].distanceTo(v1.position)).toBeLessThan(1e-6);
        // Last point at v2
        expect(points[points.length - 1].distanceTo(v2.position)).toBeLessThan(1e-6);
        // A middle point should be near (0, 1, 0) — the apex of the unit semicircle
        const midSample = points[Math.floor(points.length / 2)];
        expect(midSample.distanceTo(new Vector3(0, 1, 0))).toBeLessThan(0.1);
    });

    it('tessellates the twin half-edge in the reverse direction', () => {
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(1, 0, 0));
        const v2 = mesh.addVertex(new Vector3(-1, 0, 0));
        const he = mesh.makeArcEdge(v1, v2, makeUnitSemicircleXY());
        expect(he.twin).not.toBeNull();

        const forward = tessellateHalfEdge(he);
        const reverse = tessellateHalfEdge(he.twin!);

        // Same number of samples in both directions
        expect(reverse.length).toBe(forward.length);
        // Reverse starts where forward ends and vice versa
        expect(reverse[0].distanceTo(forward[forward.length - 1])).toBeLessThan(1e-9);
        expect(reverse[reverse.length - 1].distanceTo(forward[0])).toBeLessThan(1e-9);
    });

    it('refines tessellation as max deviation decreases', () => {
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(1, 0, 0));
        const v2 = mesh.addVertex(new Vector3(-1, 0, 0));
        const he = mesh.makeArcEdge(v1, v2, makeUnitSemicircleXY());

        const coarse = tessellateHalfEdge(he, 0.1);
        const fine = tessellateHalfEdge(he, 0.001);
        expect(fine.length).toBeGreaterThan(coarse.length);
    });

    it('default deviation produces a usable curve approximation', () => {
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(1, 0, 0));
        const v2 = mesh.addVertex(new Vector3(-1, 0, 0));
        const he = mesh.makeArcEdge(v1, v2, makeUnitSemicircleXY());

        const points = tessellateHalfEdge(he);
        expect(points.length).toBeGreaterThan(8);
        // Every point should lie within the deviation tolerance of the unit circle
        for (const p of points) {
            const distFromCenter = Math.sqrt(p.x * p.x + p.y * p.y);
            // Chord points lie slightly INSIDE the true radius, so distance ≤ 1
            expect(distFromCenter).toBeGreaterThan(1 - CHORD_5MM - 1e-9);
            expect(distFromCenter).toBeLessThan(1 + 1e-6);
        }
    });
});

describe('tessellateFaceBoundary', () => {
    it('returns straight-only triangle as 3 corner points', () => {
        const mesh = new HalfEdgeMesh();
        const a = mesh.addVertex(new Vector3(0, 0, 0));
        const b = mesh.addVertex(new Vector3(1, 0, 0));
        const c = mesh.addVertex(new Vector3(0, 1, 0));
        mesh.makeFaceEdge(a, b);
        mesh.makeFaceEdge(b, c);
        mesh.makeFaceEdge(c, a);

        // Expect a single triangular face to have been detected
        expect(mesh.faces.size).toBe(1);
        const face = mesh.faces.values().next().value!;

        const { points, vertexIds } = tessellateFaceBoundary(mesh, face);
        expect(points.length).toBe(3);
        expect(vertexIds.length).toBe(3);
        // All three points should be tagged with their owning vertex id
        for (const id of vertexIds) {
            expect(id).not.toBeNull();
        }
        const ids = new Set(vertexIds);
        expect(ids.size).toBe(3); // distinct corners
    });

    it('expands an arc-bordered face into a dense polygon with mixed ownership', () => {
        const mesh = new HalfEdgeMesh();
        // Build a triangle so the auto-face-detector finds it, then
        // overlay an ArcCurve on one of its edges. EdgeCurve is just a
        // parametric description living on top of the existing topology,
        // so no remeshing is required for this test.
        const v1 = mesh.addVertex(new Vector3(1, 0, 0));
        const v2 = mesh.addVertex(new Vector3(-1, 0, 0));
        const v3 = mesh.addVertex(new Vector3(0, -2, 0));
        mesh.makeFaceEdge(v1, v2); // will become the curved edge
        mesh.makeFaceEdge(v2, v3);
        mesh.makeFaceEdge(v3, v1);

        expect(mesh.faces.size).toBeGreaterThanOrEqual(1);

        // Locate the half-edge from v1 → v2 and tag both halves with
        // a unit semicircle arc curve (apex at (0, +1, 0)).
        let curvedHE = null as null | NonNullable<ReturnType<typeof mesh.findHalfEdge>>;
        for (const he of mesh.halfEdges.values()) {
            if (he.twin && he.vertex.id === v2.id && he.twin.vertex.id === v1.id) {
                curvedHE = he;
                break;
            }
        }
        expect(curvedHE).not.toBeNull();
        const arc: ArcCurve = makeUnitSemicircleXY();
        curvedHE!.curve = arc;
        if (curvedHE!.twin) curvedHE!.twin.curve = arc;

        const face = mesh.faces.values().next().value!;
        const { points, vertexIds } = tessellateFaceBoundary(mesh, face);

        // Boundary should be denser than the raw 3-corner triangle
        expect(points.length).toBeGreaterThan(5);
        expect(points.length).toBe(vertexIds.length);

        // Exactly three corners should carry vertex ids; the rest are
        // synthetic arc samples.
        const tagged = vertexIds.filter(id => id !== null);
        const untagged = vertexIds.filter(id => id === null);
        expect(tagged.length).toBe(3);
        expect(untagged.length).toBeGreaterThan(0);

        // All three corner vertex ids should appear in the ownership map
        const idSet = new Set(tagged);
        expect(idSet.has(v1.id)).toBe(true);
        expect(idSet.has(v2.id)).toBe(true);
        expect(idSet.has(v3.id)).toBe(true);
    });

    it('does not duplicate the closing point of the loop', () => {
        const mesh = new HalfEdgeMesh();
        const a = mesh.addVertex(new Vector3(0, 0, 0));
        const b = mesh.addVertex(new Vector3(2, 0, 0));
        const c = mesh.addVertex(new Vector3(2, 2, 0));
        const d = mesh.addVertex(new Vector3(0, 2, 0));
        mesh.makeFaceEdge(a, b);
        mesh.makeFaceEdge(b, c);
        mesh.makeFaceEdge(c, d);
        mesh.makeFaceEdge(d, a);

        const face = mesh.faces.values().next().value!;
        const { points } = tessellateFaceBoundary(mesh, face);
        // Square = 4 corners, no duplicate closure point
        expect(points.length).toBe(4);
    });
});

describe('tessellateFaceBoundaryAllLoops (ADR-006 H5)', () => {
    it('returns only the outer loop when face has no inner loops', () => {
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(0, 0, 0));
        const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(10, 0, 0));
        const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(10, 10, 0));
        const { vertex: v4 } = mesh.makeEdgeVertex(v3, new Vector3(0, 10, 0));
        mesh.makeFaceEdge(v4, v1);

        const face = mesh.faces.values().next().value!;
        const result = tessellateFaceBoundaryAllLoops(mesh, face);

        expect(result.outer.points.length).toBe(4);
        expect(result.innerLoops).toEqual([]);
    });

    it('returns outer + every inner loop for a face with holes', () => {
        // Outer quad with two disjoint inner loops routed via detectFace's
        // H2 containment check.
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(0, 0, 0));
        const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(20, 0, 0));
        const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(20, 10, 0));
        const { vertex: v4 } = mesh.makeEdgeVertex(v3, new Vector3(0, 10, 0));
        mesh.makeFaceEdge(v4, v1);
        const outerFace = [...mesh.faces.values()][0];

        const a1 = mesh.addVertex(new Vector3(2, 2, 0));
        const { vertex: a2 } = mesh.makeEdgeVertex(a1, new Vector3(8, 2, 0));
        const { vertex: a3 } = mesh.makeEdgeVertex(a2, new Vector3(8, 8, 0));
        const { vertex: a4 } = mesh.makeEdgeVertex(a3, new Vector3(2, 8, 0));
        mesh.makeFaceEdge(a4, a1);

        const b1 = mesh.addVertex(new Vector3(12, 2, 0));
        const { vertex: b2 } = mesh.makeEdgeVertex(b1, new Vector3(18, 2, 0));
        const { vertex: b3 } = mesh.makeEdgeVertex(b2, new Vector3(18, 8, 0));
        const { vertex: b4 } = mesh.makeEdgeVertex(b3, new Vector3(12, 8, 0));
        mesh.makeFaceEdge(b4, b1);

        expect(outerFace.innerLoops.length).toBe(2);

        const result = tessellateFaceBoundaryAllLoops(mesh, outerFace);
        // ADR-003 tags every quad as ruled; ADR-006 H5b dispatches
        // ruled-with-holes faces to dense rail sampling (8 per rail
        // minimum) where they may twist. This one is flat between
        // straight rails (`straightRailsFlat`): its 4 corners.
        expect(result.outer.points.length).toBe(4);
        expect(result.innerLoops.length).toBe(2);
        // Inner loops are NOT rails of the outer face's surface, so
        // they use the generic tessellator — 4 corners each.
        expect(result.innerLoops[0].points.length).toBe(4);
        expect(result.innerLoops[1].points.length).toBe(4);
    });

    it('ruled face without holes: outer loop uses generic sparse sampling', () => {
        // A ruled face WITHOUT inner loops never reaches this code
        // path via the renderer (strip tessellator handles it), so
        // the dispatch deliberately skips dense rail sampling and
        // uses the generic outer-loop walker. Asserting the sparse
        // 4-corner output pins that gating behavior.
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(0, 0, 0));
        const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(1, 0, 0));
        const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(1, 1, 0));
        const { vertex: v4 } = mesh.makeEdgeVertex(v3, new Vector3(0, 1, 0));
        mesh.makeFaceEdge(v4, v1);
        const face = [...mesh.faces.values()][0];
        expect(face.surface.kind).toBe('ruled'); // ADR-003
        expect(face.innerLoops.length).toBe(0);

        const result = tessellateFaceBoundaryAllLoops(mesh, face);
        expect(result.outer.points.length).toBe(4);
    });

    it('earcut produces a valid triangulation for quad-with-hole geometry', () => {
        // E2E: build a 10x10 outer quad with a 4x4 hole, run the
        // full tessellator output through earcut-with-holes, and
        // assert the triangle count + areas are consistent with
        // the annular region's area.
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(0, 0, 0));
        const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(10, 0, 0));
        const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(10, 10, 0));
        const { vertex: v4 } = mesh.makeEdgeVertex(v3, new Vector3(0, 10, 0));
        mesh.makeFaceEdge(v4, v1);
        const outerFace = [...mesh.faces.values()][0];

        const i1 = mesh.addVertex(new Vector3(3, 3, 0));
        const { vertex: i2 } = mesh.makeEdgeVertex(i1, new Vector3(7, 3, 0));
        const { vertex: i3 } = mesh.makeEdgeVertex(i2, new Vector3(7, 7, 0));
        const { vertex: i4 } = mesh.makeEdgeVertex(i3, new Vector3(3, 7, 0));
        mesh.makeFaceEdge(i4, i1);

        const result = tessellateFaceBoundaryAllLoops(mesh, outerFace);

        // Mirror the host's renderer: flatten XY coords (outer + inner),
        // record hole start indices in vertex units.
        const coords: number[] = [];
        const pts: Vector3[] = [...result.outer.points];
        for (const p of result.outer.points) coords.push(p.x, p.y);
        const holeStartIndices: number[] = [];
        for (const inner of result.innerLoops) {
            holeStartIndices.push(pts.length);
            for (const p of inner.points) {
                pts.push(p);
                coords.push(p.x, p.y);
            }
        }

        const indices = earcut(coords, holeStartIndices);

        // Indices must be multiples of 3 (triangles).
        expect(indices.length % 3).toBe(0);
        expect(indices.length).toBeGreaterThan(0);

        // Sum of triangle areas should equal the annular area
        // (outer 10×10 = 100 minus inner 4×4 = 16 → 84).
        let area = 0;
        for (let t = 0; t < indices.length; t += 3) {
            const a = pts[indices[t]];
            const b = pts[indices[t + 1]];
            const c = pts[indices[t + 2]];
            const ax = b.x - a.x, ay = b.y - a.y;
            const bx = c.x - a.x, by = c.y - a.y;
            area += Math.abs(ax * by - ay * bx) / 2;
        }
        expect(area).toBeCloseTo(84, 5);
    });

    it('inner-loop vertex ids are tracked for transient-update registration', () => {
        // The renderer uses vertex-id ownership per dense sample to
        // propagate drag updates onto arc-interior samples without
        // re-baking the whole memo. Inner-loop corners must expose
        // their ids the same way outer-loop corners do.
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(0, 0, 0));
        const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(10, 0, 0));
        const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(10, 10, 0));
        const { vertex: v4 } = mesh.makeEdgeVertex(v3, new Vector3(0, 10, 0));
        mesh.makeFaceEdge(v4, v1);
        const outerFace = [...mesh.faces.values()][0];

        const i1 = mesh.addVertex(new Vector3(3, 3, 0));
        const { vertex: i2 } = mesh.makeEdgeVertex(i1, new Vector3(7, 3, 0));
        const { vertex: i3 } = mesh.makeEdgeVertex(i2, new Vector3(7, 7, 0));
        const { vertex: i4 } = mesh.makeEdgeVertex(i3, new Vector3(3, 7, 0));
        mesh.makeFaceEdge(i4, i1);

        const result = tessellateFaceBoundaryAllLoops(mesh, outerFace);
        expect(result.innerLoops.length).toBe(1);
        const innerIds = new Set(result.innerLoops[0].vertexIds.filter(Boolean));
        // The inner-loop half-edges belong to the OUTER face (H2
        // routing stores the twin chain of the inner face's edges,
        // so the destination vertices walked here are i4, i1, i2, i3
        // in twin-order — all 4 inner vertices must appear).
        expect(innerIds.has(i1.id)).toBe(true);
        expect(innerIds.has(i2.id)).toBe(true);
        expect(innerIds.has(i3.id)).toBe(true);
        expect(innerIds.has(i4.id)).toBe(true);
    });
});
