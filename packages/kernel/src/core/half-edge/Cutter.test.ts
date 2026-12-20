/**
 * Phase 9a — Unified cutter API tests.
 *
 * Verifies the full 4-quadrant intersection matrix for splitEdgesByCutter
 * (line/arc cutter × line/arc edge), plus the edge cases the user called
 * out: tangency (1 hit), full crossings (2 hits), and intersections that
 * land exactly on existing vertices (which should be returned as
 * preExisting rather than silently dropped).
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import type { ArcCurve } from './EdgeCurve';
import { splitEdgesByCutter } from './MeshEdgeSplit';

/** Build a unit-square wire frame in the XY plane and return the corner vertices. */
function makeSquareWire(mesh: HalfEdgeMesh) {
    const v00 = mesh.addVertex(new Vector3(0, 0, 0));
    const v10 = mesh.addVertex(new Vector3(1, 0, 0));
    const v11 = mesh.addVertex(new Vector3(1, 1, 0));
    const v01 = mesh.addVertex(new Vector3(0, 1, 0));
    mesh.makeFaceEdge(v00, v10);
    mesh.makeFaceEdge(v10, v11);
    mesh.makeFaceEdge(v11, v01);
    mesh.makeFaceEdge(v01, v00);
    return { v00, v10, v11, v01 };
}

/** Build a unit-circle monogon and return the single rim vertex. */
function makeUnitCircle(mesh: HalfEdgeMesh) {
    return mesh.makeCircleEdge(
        new Vector3(0, 0, 0),
        1,
        new Vector3(0, 0, 1),
    );
}

describe('splitEdgesByCutter — line cutter × line edges', () => {
    it('cuts a horizontal line through both vertical sides of a square', () => {
        const mesh = new HalfEdgeMesh();
        makeSquareWire(mesh);

        const result = splitEdgesByCutter(mesh, {
            type: 'line',
            start: new Vector3(-0.5, 0.5, 0),
            end: new Vector3(1.5, 0.5, 0),
        });

        expect(result.length).toBe(2);
        // Sorted by tCutter — left edge first, right edge second.
        expect(result[0].tCutter).toBeLessThan(result[1].tCutter);
        expect(result[0].vertex.position.x).toBeCloseTo(0, 6);
        expect(result[0].vertex.position.y).toBeCloseTo(0.5, 6);
        expect(result[1].vertex.position.x).toBeCloseTo(1, 6);
        expect(result[1].vertex.position.y).toBeCloseTo(0.5, 6);
        // Both newly created.
        expect(result[0].preExisting).toBe(false);
        expect(result[1].preExisting).toBe(false);
    });

    it('returns existing vertex (preExisting) when intersection lands at a corner', () => {
        const mesh = new HalfEdgeMesh();
        const { v10 } = makeSquareWire(mesh);

        // Diagonal that passes exactly through (1, 0) — the v10 corner.
        const result = splitEdgesByCutter(mesh, {
            type: 'line',
            start: new Vector3(0.5, -0.5, 0),
            end: new Vector3(1.5, 0.5, 0),
        });

        // The line passes through v10 = (1, 0). It should be returned as
        // a pre-existing intersection, not silently dropped.
        const v10Hit = result.find(r => r.vertex.id === v10.id);
        expect(v10Hit).toBeDefined();
        expect(v10Hit!.preExisting).toBe(true);
    });
});

describe('splitEdgesByCutter — line cutter × arc edges', () => {
    it('cuts a horizontal line through both sides of a unit circle (2 hits)', () => {
        const mesh = new HalfEdgeMesh();
        makeUnitCircle(mesh);

        const result = splitEdgesByCutter(mesh, {
            type: 'line',
            start: new Vector3(-2, 0.5, 0),
            end: new Vector3(2, 0.5, 0),
        });

        expect(result.length).toBe(2);
        // Both hits are on the unit circle at y=0.5, so x = ±√(1 - 0.25) = ±√0.75
        const expectedX = Math.sqrt(0.75);
        const xs = result.map(r => r.vertex.position.x).sort((a, b) => a - b);
        expect(xs[0]).toBeCloseTo(-expectedX, 6);
        expect(xs[1]).toBeCloseTo(expectedX, 6);
    });

    it('handles tangent line on a circle as a single intersection', () => {
        const mesh = new HalfEdgeMesh();
        makeUnitCircle(mesh);

        // Horizontal line at y = 1 — tangent at the top of the circle.
        const result = splitEdgesByCutter(mesh, {
            type: 'line',
            start: new Vector3(-2, 1, 0),
            end: new Vector3(2, 1, 0),
        });

        expect(result.length).toBe(1);
        expect(result[0].vertex.position.x).toBeCloseTo(0, 4);
        expect(result[0].vertex.position.y).toBeCloseTo(1, 4);
    });

    it('returns no intersections for a line that misses the circle', () => {
        const mesh = new HalfEdgeMesh();
        makeUnitCircle(mesh);

        const result = splitEdgesByCutter(mesh, {
            type: 'line',
            start: new Vector3(-2, 2, 0),
            end: new Vector3(2, 2, 0),
        });

        expect(result.length).toBe(0);
    });

    it('cutting a monogon along its diameter splits it into a digon', () => {
        const mesh = new HalfEdgeMesh();
        const { vertex: V0, face } = makeUnitCircle(mesh);
        const initialFaces = mesh.faces.size;

        // V0 sits at (1, 0, 0) — the monogon's t=0 rim vertex. The horizontal
        // line from (-2,0,0) to (2,0,0) hits the circle at (-1,0,0) (a brand-
        // new vertex) and at (1,0,0) (the existing V0). So we expect ONE
        // freshly-created vertex, not two.
        const result = splitEdgesByCutter(mesh, {
            type: 'line',
            start: new Vector3(-2, 0, 0),
            end: new Vector3(2, 0, 0),
        });

        expect(result.length).toBe(2);
        const freshHits = result.filter(r => !r.preExisting);
        const preHits = result.filter(r => r.preExisting);
        expect(freshHits.length).toBe(1);
        expect(preHits.length).toBe(1);
        expect(preHits[0].vertex.id).toBe(V0.id);

        // 2 vertices total (V0 + the new (-1,0,0) vertex), face count unchanged.
        expect(mesh.vertices.size).toBe(2);
        expect(mesh.faces.size).toBe(initialFaces);

        // The monogon's self-loop has been split into two arc halves;
        // the inside cycle is now a digon (length-2 face cycle).
        const halfEdges = mesh.getFaceHalfEdges(face);
        expect(halfEdges.length).toBe(2);
    });
});

describe('splitEdgesByCutter — arc cutter × line edges', () => {
    it('cuts a circular arc through two opposite sides of a square', () => {
        const mesh = new HalfEdgeMesh();
        makeSquareWire(mesh);

        // Full circle of radius 0.6 centered at the square's center (0.5, 0.5, 0).
        // It crosses left, right, top, bottom edges of the square (4 hits).
        const arc: ArcCurve = {
            type: 'arc',
            center: new Vector3(0.5, 0.5, 0),
            normal: new Vector3(0, 0, 1),
            radius: 0.6,
            startAngle: 0,
            sweepAngle: Math.PI * 2,
            refAxis: new Vector3(1, 0, 0),
        };
        const result = splitEdgesByCutter(mesh, { type: 'arc', arc });

        // The circle crosses each side of the square exactly twice ⟹ 8 hits.
        expect(result.length).toBe(8);
        // Sorted by tCutter (i.e. angle around the circle).
        for (let i = 1; i < result.length; i++) {
            expect(result[i].tCutter).toBeGreaterThanOrEqual(result[i - 1].tCutter);
        }
        // Every hit is on the unit-half circle of radius 0.6 around (0.5, 0.5).
        for (const r of result) {
            const dx = r.vertex.position.x - 0.5;
            const dy = r.vertex.position.y - 0.5;
            const dist = Math.sqrt(dx * dx + dy * dy);
            expect(dist).toBeCloseTo(0.6, 4);
        }
    });

    it('handles a tangent arc that touches a line edge in exactly one point', () => {
        const mesh = new HalfEdgeMesh();
        // A horizontal edge at y=0 from (-2,0,0) to (2,0,0).
        const va = mesh.addVertex(new Vector3(-2, 0, 0));
        const vb = mesh.addVertex(new Vector3(2, 0, 0));
        mesh.makeFaceEdge(va, vb);

        // Circle of radius 1 centered at (0, 1, 0) — tangent to the line at (0, 0, 0).
        const arc: ArcCurve = {
            type: 'arc',
            center: new Vector3(0, 1, 0),
            normal: new Vector3(0, 0, 1),
            radius: 1,
            startAngle: 0,
            sweepAngle: Math.PI * 2,
            refAxis: new Vector3(1, 0, 0),
        };
        const result = splitEdgesByCutter(mesh, { type: 'arc', arc });

        expect(result.length).toBe(1);
        expect(result[0].vertex.position.x).toBeCloseTo(0, 4);
        expect(result[0].vertex.position.y).toBeCloseTo(0, 4);
    });
});

describe('splitEdgesByCutter — arc cutter × arc edges', () => {
    it('intersects two coplanar circles in two points', () => {
        const mesh = new HalfEdgeMesh();
        // First circle: center (0,0,0), radius 1 → as a monogon on the mesh.
        mesh.makeCircleEdge(new Vector3(0, 0, 0), 1, new Vector3(0, 0, 1));

        // Second circle as cutter: center (1, 0, 0), radius 1.
        const arc: ArcCurve = {
            type: 'arc',
            center: new Vector3(1, 0, 0),
            normal: new Vector3(0, 0, 1),
            radius: 1,
            startAngle: 0,
            sweepAngle: Math.PI * 2,
            refAxis: new Vector3(1, 0, 0),
        };
        const result = splitEdgesByCutter(mesh, { type: 'arc', arc });

        // Two circles of radius 1 with centers 1 unit apart intersect at
        // (0.5, ±√3/2, 0).
        expect(result.length).toBe(2);
        const ys = result.map(r => r.vertex.position.y).sort((a, b) => a - b);
        const expY = Math.sqrt(3) / 2;
        expect(ys[0]).toBeCloseTo(-expY, 4);
        expect(ys[1]).toBeCloseTo(expY, 4);
        for (const r of result) {
            expect(r.vertex.position.x).toBeCloseTo(0.5, 4);
        }
    });

    it('handles tangent coplanar circles as one intersection', () => {
        const mesh = new HalfEdgeMesh();
        mesh.makeCircleEdge(new Vector3(0, 0, 0), 1, new Vector3(0, 0, 1));

        // Tangent: center (2, 0, 0), radius 1 — touches the first circle at (1, 0, 0).
        const arc: ArcCurve = {
            type: 'arc',
            center: new Vector3(2, 0, 0),
            normal: new Vector3(0, 0, 1),
            radius: 1,
            startAngle: 0,
            sweepAngle: Math.PI * 2,
            refAxis: new Vector3(1, 0, 0),
        };
        const result = splitEdgesByCutter(mesh, { type: 'arc', arc });

        expect(result.length).toBe(1);
        expect(result[0].vertex.position.x).toBeCloseTo(1, 4);
        expect(result[0].vertex.position.y).toBeCloseTo(0, 4);
    });

    it('returns no intersections for two disjoint circles', () => {
        const mesh = new HalfEdgeMesh();
        mesh.makeCircleEdge(new Vector3(0, 0, 0), 1, new Vector3(0, 0, 1));

        const arc: ArcCurve = {
            type: 'arc',
            center: new Vector3(5, 0, 0),
            normal: new Vector3(0, 0, 1),
            radius: 1,
            startAngle: 0,
            sweepAngle: Math.PI * 2,
            refAxis: new Vector3(1, 0, 0),
        };
        const result = splitEdgesByCutter(mesh, { type: 'arc', arc });
        expect(result.length).toBe(0);
    });
});

describe('splitEdgesByCutter — vertex collision and excludeEdgeIds', () => {
    it('snaps an intersection to an existing vertex within tolerance', () => {
        const mesh = new HalfEdgeMesh();
        const va = mesh.addVertex(new Vector3(-1, 0, 0));
        const vb = mesh.addVertex(new Vector3(1, 0, 0));
        const vmid = mesh.addVertex(new Vector3(0, 0, 0));
        mesh.makeFaceEdge(va, vmid);
        mesh.makeFaceEdge(vmid, vb);

        // Diagonal line that passes exactly through vmid = (0, 0, 0).
        const result = splitEdgesByCutter(mesh, {
            type: 'line',
            start: new Vector3(-1, -1, 0),
            end: new Vector3(1, 1, 0),
        });

        // We should see vmid returned as preExisting, NOT a freshly-created
        // duplicate vertex.
        const vmidHit = result.find(r => r.vertex.id === vmid.id);
        expect(vmidHit).toBeDefined();
        expect(vmidHit!.preExisting).toBe(true);
    });

    it('respects excludeEdgeIds (skips the cutter\'s own edge)', () => {
        const mesh = new HalfEdgeMesh();
        const va = mesh.addVertex(new Vector3(-1, 0, 0));
        const vb = mesh.addVertex(new Vector3(1, 0, 0));
        const own = mesh.makeFaceEdge(va, vb);

        // Run the cutter coincident with the own edge.
        const result = splitEdgesByCutter(mesh, { type: 'line', start: va.position.clone(), end: vb.position.clone() }, { excludeEdgeIds: new Set([own.id, own.twin!.id]) });

        // Without exclude, the segment-segment routine could try to match.
        // With exclude, the own edge is skipped entirely, so the only hits
        // would be from other edges — there are none.
        expect(result.length).toBe(0);
    });

    it('deduplicates the same vertex hit across multiple edges', () => {
        const mesh = new HalfEdgeMesh();
        // Three edges meeting at the origin like a Y-junction.
        const center = mesh.addVertex(new Vector3(0, 0, 0));
        const va = mesh.addVertex(new Vector3(1, 0, 0));
        const vb = mesh.addVertex(new Vector3(-1, 1, 0));
        const vc = mesh.addVertex(new Vector3(-1, -1, 0));
        mesh.makeFaceEdge(center, va);
        mesh.makeFaceEdge(center, vb);
        mesh.makeFaceEdge(center, vc);

        // Vertical line through the origin.
        const result = splitEdgesByCutter(mesh, {
            type: 'line',
            start: new Vector3(0, -2, 0),
            end: new Vector3(0, 2, 0),
        });

        // The center vertex is on all three Y-junction edges. It should
        // be returned exactly once, as preExisting.
        const centerHits = result.filter(r => r.vertex.id === center.id);
        expect(centerHits.length).toBe(1);
        expect(centerHits[0].preExisting).toBe(true);
    });
});

describe('splitEdgesBySegment legacy wrapper', () => {
    it('still returns plain Vertex[] sorted by parameter', () => {
        const mesh = new HalfEdgeMesh();
        makeSquareWire(mesh);

        const verts = mesh.splitEdgesBySegment(
            new Vector3(-0.5, 0.3, 0),
            new Vector3(1.5, 0.7, 0),
        );

        expect(verts.length).toBe(2);
        // Sorted by parameter along the segment ⟹ leftmost x first.
        expect(verts[0].position.x).toBeLessThan(verts[1].position.x);
    });
});
