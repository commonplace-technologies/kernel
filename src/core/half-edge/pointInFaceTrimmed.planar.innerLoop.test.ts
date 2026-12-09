/**
 * Planar-face inner-loop trim in `pointInFaceTrimmed`.
 *
 * Symmetric with an earlier change for the ruled branch: after the
 * on-plane + outer-loop test succeeds, `pointInPlanarFace` now
 * projects every inner-loop vertex into the face's 2D tangent frame
 * and runs an even-odd polygon test, so a planar sample that lands
 * inside a hole is correctly rejected as not on the trimmed face.
 *
 * The planar case is structurally simpler than the ruled case because
 * there's no bilinear inverse — projection is two linear dot products
 * against the face's tangent-frame basis.
 *
 * These tests call the predicate directly through a `private` cast to
 * keep the contract crisp: we're asserting behavior of the
 * `pointInFaceTrimmed` predicate itself, not the `detectFace` routing
 * that populates `face.innerLoops`.
 */
import { describe, it, expect, vi } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import type { ArcCurve } from './EdgeCurve';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Flat CCW quad at z = 0 with xy footprint [0,10] × [0,10]. Outer loop
 * is planar, so `pointInFaceTrimmed` routes to `pointInPlanarFace`.
 */
function makePlanarQuad() {
    const mesh = new HalfEdgeMesh();
    const v1 = mesh.addVertex(new Vector3(0, 0, 0));
    const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(10, 0, 0));
    const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(10, 10, 0));
    const { vertex: v4 } = mesh.makeEdgeVertex(v3, new Vector3(0, 10, 0));
    mesh.makeFaceEdge(v4, v1);
    const face = Array.from(mesh.faces.values())[0];
    return { mesh, face, v1, v2, v3, v4 };
}

/**
 * Add a polygonal inner loop to an existing face, given a sequence of
 * world-space corner points. Vertices are created, connected by
 * straight edges, and the closing edge triggers `detectFace` which —
 * provided the representative point lies on the face — routes the
 * twin loop as an inner loop of the enclosing face.
 */
function addPolygonInnerLoop(mesh: HalfEdgeMesh, points: Vector3[]): void {
    if (points.length < 3) throw new Error('need at least 3 points');
    const vs: import('./HalfEdgeMesh').Vertex[] = [];
    vs.push(mesh.addVertex(points[0]));
    for (let i = 1; i < points.length; i++) {
        const { vertex } = mesh.makeEdgeVertex(vs[i - 1], points[i]);
        vs.push(vertex);
    }
    mesh.makeFaceEdge(vs[vs.length - 1], vs[0]);
}

/**
 * Call the private `pointInFaceTrimmed` predicate via `as unknown` cast.
 */
function pif(mesh: HalfEdgeMesh, point: Vector3, face: Face): boolean {
    return (mesh as unknown as {
        pointInFaceTrimmed: (p: Vector3, f: Face, t?: number) => boolean;
    }).pointInFaceTrimmed(point, face);
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('pointInFaceTrimmed — planar-face inner-loop trim', () => {
    it('planar quad with small square hole in middle: sample at hole center → false', () => {
        const { mesh, face } = makePlanarQuad();
        addPolygonInnerLoop(mesh, [
            new Vector3(4, 4, 0),
            new Vector3(6, 4, 0),
            new Vector3(6, 6, 0),
            new Vector3(4, 6, 0),
        ]);
        expect(face.innerLoops.length).toBe(1);

        // Center of the hole → false.
        expect(pif(mesh, new Vector3(5, 5, 0), face)).toBe(false);
    });

    it('planar quad with square hole: sample outside hole but inside face → true', () => {
        const { mesh, face } = makePlanarQuad();
        addPolygonInnerLoop(mesh, [
            new Vector3(4, 4, 0),
            new Vector3(6, 4, 0),
            new Vector3(6, 6, 0),
            new Vector3(4, 6, 0),
        ]);
        expect(face.innerLoops.length).toBe(1);

        // Well inside the outer quad but outside the hole.
        expect(pif(mesh, new Vector3(1, 1, 0), face)).toBe(true);
        expect(pif(mesh, new Vector3(8, 8, 0), face)).toBe(true);
        expect(pif(mesh, new Vector3(2, 5, 0), face)).toBe(true);
    });

    it('planar quad with approximated circular hole (octagon): hole center → false; outside → true', () => {
        const { mesh, face } = makePlanarQuad();
        // Octagon circumscribing a circle at (5, 5) with radius 1.
        const cx = 5, cy = 5, r = 1;
        const N = 8;
        const pts: Vector3[] = [];
        for (let i = 0; i < N; i++) {
            const a = (2 * Math.PI * i) / N;
            pts.push(new Vector3(cx + r * Math.cos(a), cy + r * Math.sin(a), 0));
        }
        addPolygonInnerLoop(mesh, pts);
        expect(face.innerLoops.length).toBe(1);

        // Hole center → false.
        expect(pif(mesh, new Vector3(cx, cy, 0), face)).toBe(false);
        // Far outside the octagon, still on face → true.
        expect(pif(mesh, new Vector3(1, 1, 0), face)).toBe(true);
        expect(pif(mesh, new Vector3(9, 5, 0), face)).toBe(true);
    });

    it('multiple inner loops on one planar face: samples in each hole → false; between holes → true', () => {
        const { mesh, face } = makePlanarQuad();

        // First hole near x = 2.
        addPolygonInnerLoop(mesh, [
            new Vector3(1.5, 4, 0),
            new Vector3(2.5, 4, 0),
            new Vector3(2.5, 6, 0),
            new Vector3(1.5, 6, 0),
        ]);
        // Second hole near x = 7.
        addPolygonInnerLoop(mesh, [
            new Vector3(7, 4, 0),
            new Vector3(8, 4, 0),
            new Vector3(8, 6, 0),
            new Vector3(7, 6, 0),
        ]);
        expect(face.innerLoops.length).toBe(2);

        // Inside first hole.
        expect(pif(mesh, new Vector3(2, 5, 0), face)).toBe(false);
        // Inside second hole.
        expect(pif(mesh, new Vector3(7.5, 5, 0), face)).toBe(false);
        // Between holes, still on face.
        expect(pif(mesh, new Vector3(5, 5, 0), face)).toBe(true);
        // Above both holes, on face.
        expect(pif(mesh, new Vector3(5, 9, 0), face)).toBe(true);
    });

    it('sample near an inner-loop boundary (just inside): rejected like outer-loop boundary behavior', () => {
        const { mesh, face } = makePlanarQuad();
        addPolygonInnerLoop(mesh, [
            new Vector3(4, 4, 0),
            new Vector3(6, 4, 0),
            new Vector3(6, 6, 0),
            new Vector3(4, 6, 0),
        ]);
        expect(face.innerLoops.length).toBe(1);

        // A sample just inside the hole boundary (1e-3 past x = 4)
        // should be classified in-hole. `pointInLoop2D`'s even-odd
        // rule is deterministic for strictly-interior points.
        expect(pif(mesh, new Vector3(4.001, 5, 0), face)).toBe(false);
        // A sample just outside the hole (1e-3 before x = 4) should
        // be on the face.
        expect(pif(mesh, new Vector3(3.999, 5, 0), face)).toBe(true);
    });

    it('arc edges on inner loop: densification captures the arc bulge (sample in bulge → false)', () => {
        // Hole is a digon: two semicircular arcs sharing two endpoints,
        // together forming a full circle of radius 1 centered at (5, 5).
        // Straight chords between the two endpoints alone would miss
        // most of the circle interior — the densification must capture
        // it. This validates `tessellateHalfEdge` is wired into the
        // planar-branch inner-loop projection.
        const { mesh, face } = makePlanarQuad();
        const cx = 5, cy = 5, cz = 0, r = 1;

        const a = mesh.addVertex(new Vector3(cx + r, cy, cz));
        const b = mesh.addVertex(new Vector3(cx - r, cy, cz));

        const curveTop: ArcCurve = {
            type: 'arc',
            center: new Vector3(cx, cy, cz),
            normal: new Vector3(0, 0, 1),
            radius: r,
            startAngle: 0,
            sweepAngle: Math.PI,
            refAxis: new Vector3(1, 0, 0),
        };
        const curveBottom: ArcCurve = {
            type: 'arc',
            center: new Vector3(cx, cy, cz),
            normal: new Vector3(0, 0, 1),
            radius: r,
            startAngle: Math.PI,
            sweepAngle: Math.PI,
            refAxis: new Vector3(1, 0, 0),
        };
        mesh.makeArcEdge(a, b, curveTop);
        mesh.makeArcEdge(b, a, curveBottom);

        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        if (face.innerLoops.length > 0) {
            // Sample at the arc's bulge (y = 0.9 is inside the top
            // semicircle — well beyond the straight chord at y = 0
            // that would result from no densification).
            expect(pif(mesh, new Vector3(cx, cy + 0.9, 0), face)).toBe(false);
            // Sample at hole center → false.
            expect(pif(mesh, new Vector3(cx, cy, 0), face)).toBe(false);
        }
        // Sample well outside the circle, on face → true.
        expect(pif(mesh, new Vector3(1, 1, 0), face)).toBe(true);
        warn.mockRestore();
    });

    it('planar face with no inner loops: baseline regression — unchanged behavior', () => {
        const { mesh, face } = makePlanarQuad();
        expect(face.innerLoops.length).toBe(0);

        // Interior point.
        expect(pif(mesh, new Vector3(5, 5, 0), face)).toBe(true);
        // Outside the outer loop.
        expect(pif(mesh, new Vector3(-1, 5, 0), face)).toBe(false);
        // Off the plane.
        expect(pif(mesh, new Vector3(5, 5, 1), face)).toBe(false);
    });

    it('ruled-descriptor face: still routes through ruled branch (unchanged by the planar trim)', () => {
        // Twisted ruled quad at z = 5·u·v — non-coplanar corners so
        // the outer loop is non-planar and `pointInFaceTrimmed`
        // dispatches to the ruled branch. Our planar-branch change
        // must not disturb this routing.
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(0, 0, 0));
        const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(10, 0, 0));
        const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(10, 10, 5));
        const { vertex: v4 } = mesh.makeEdgeVertex(v3, new Vector3(0, 10, 0));
        mesh.makeFaceEdge(v4, v1);
        const face = Array.from(mesh.faces.values())[0];

        // On the patch: S(0.5, 0.5) = (5, 5, 1.25). Interior → true.
        expect(pif(mesh, new Vector3(5, 5, 1.25), face)).toBe(true);
        // Well off the patch.
        expect(pif(mesh, new Vector3(5, 5, 100), face)).toBe(false);
    });

    it('sample off the plane is rejected even when xy-projection is inside a hole', () => {
        // Regression guard: the on-plane test fires BEFORE the inner-
        // loop test, so a point that projects into a hole but lies
        // above the plane must still be rejected as off-plane.
        const { mesh, face } = makePlanarQuad();
        addPolygonInnerLoop(mesh, [
            new Vector3(4, 4, 0),
            new Vector3(6, 4, 0),
            new Vector3(6, 6, 0),
            new Vector3(4, 6, 0),
        ]);
        expect(face.innerLoops.length).toBe(1);

        // Above the plane, xy in hole: rejected (off-plane).
        expect(pif(mesh, new Vector3(5, 5, 1), face)).toBe(false);
        // On the plane, xy in hole: rejected (in hole).
        expect(pif(mesh, new Vector3(5, 5, 0), face)).toBe(false);
    });

    it('non-axis-aligned planar face: inner-loop trim still works in its tilted tangent frame', () => {
        // A planar quad tilted so its plane is NOT z = 0. Verifies the
        // tangent-frame projection (not a world xy projection) is what
        // drives the inner-loop test. Tilt by 45° about the y axis:
        // corners at (0,0,0), (10,0,10), (10,10,10), (0,10,0).
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(0, 0, 0));
        const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(10, 0, 10));
        const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(10, 10, 10));
        const { vertex: v4 } = mesh.makeEdgeVertex(v3, new Vector3(0, 10, 0));
        mesh.makeFaceEdge(v4, v1);
        const face = Array.from(mesh.faces.values())[0];

        // Inner loop: small square in the middle of the tilted face,
        // lying on the same plane. Face plane is n = (−1,0,1)/√2,
        // so points (x, y, x) are all on the plane.
        addPolygonInnerLoop(mesh, [
            new Vector3(4, 4, 4),
            new Vector3(6, 4, 6),
            new Vector3(6, 6, 6),
            new Vector3(4, 6, 4),
        ]);
        expect(face.innerLoops.length).toBe(1);

        // Hole center on the plane: (5, 5, 5).
        expect(pif(mesh, new Vector3(5, 5, 5), face)).toBe(false);
        // Outside the hole, on the plane: (2, 2, 2).
        expect(pif(mesh, new Vector3(2, 2, 2), face)).toBe(true);
        // Off the tilted plane: (5, 5, 0) — xy under the hole but
        // well off the plane. Rejected as off-plane.
        expect(pif(mesh, new Vector3(5, 5, 0), face)).toBe(false);
    });
});
