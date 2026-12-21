/**
 * ADR-009 Phase F.1 — kernel integration tests for Bezier edges.
 *
 * Mirrors `ArcKernel.test.ts`:
 *   - `makeBezierEdge` attaches the same curve reference to both twins.
 *   - toJSON / fromJSON round-trips curve data and twin-sharing.
 *   - `tessellateHalfEdge` on the canonical half returns samples in
 *     P0→P3 order; on the twin returns them in P3→P0 order.
 *   - `HalfEdgeMesh.getBoundingBox` expands to include the Bezier bulge
 *     when controls extend past the endpoint AABB.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import type { BezierCurve } from './EdgeCurve';
import { isBezier } from './EdgeCurve';
import { tessellateHalfEdge, sampleHalfEdgeUniform, sampleHalfEdgeAtParameters } from './EdgeTessellation';

/** Cubic with a clear interior hump in +Y. Endpoints at (0,0,0) and (3,0,0). */
function makeHumpCurve(): BezierCurve {
    return {
        type: 'bezier-cubic',
        controls: [
            new Vector3(0, 0, 0),
            new Vector3(1, 2, 0),
            new Vector3(2, 2, 0),
            new Vector3(3, 0, 0),
        ],
    };
}

describe('makeBezierEdge', () => {
    it('attaches the same BezierCurve reference to both twins', () => {
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(0, 0, 0));
        const v2 = mesh.addVertex(new Vector3(3, 0, 0));
        const curve = makeHumpCurve();
        const he = mesh.makeBezierEdge(v1, v2, curve);

        expect(he.curve).toBe(curve);
        expect(he.twin).not.toBeNull();
        expect(he.twin!.curve).toBe(curve);
        expect(isBezier(he.curve)).toBe(true);
    });

    it('returns the existing edge when one already connects v1 and v2', () => {
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(0, 0, 0));
        const v2 = mesh.addVertex(new Vector3(3, 0, 0));
        const first = mesh.makeBezierEdge(v1, v2, makeHumpCurve());
        const second = mesh.makeBezierEdge(v1, v2, makeHumpCurve());
        expect(second).toBe(first);
    });

    it('throws if v1 and v2 already share a common face', () => {
        // Build a triangle. Any pair of its vertices shares that triangle's face.
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(0, 0, 0));
        const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(5, 0, 0));
        const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(2.5, 5, 0));
        mesh.makeFaceEdge(v3, v1);

        // Diagonal from v1 to a hypothetical interior point: pick a
        // non-adjacent diagonal inside a quad. Simpler: make a quad and
        // try to split across it with Bezier.
        const mesh2 = new HalfEdgeMesh();
        const q1 = mesh2.addVertex(new Vector3(0, 0, 0));
        const { vertex: q2 } = mesh2.makeEdgeVertex(q1, new Vector3(4, 0, 0));
        const { vertex: q3 } = mesh2.makeEdgeVertex(q2, new Vector3(4, 4, 0));
        const { vertex: q4 } = mesh2.makeEdgeVertex(q3, new Vector3(0, 4, 0));
        mesh2.makeFaceEdge(q4, q1);
        // q1 and q3 share the quad face — a Bezier diagonal would split it.
        // ADR-108 K7: a Bezier between two corners of a face now splits
        // it when it lies in the face; one that does not even run between
        // the two corners is still refused, with nothing changed.
        expect(() => mesh2.makeBezierEdge(q1, q3, makeHumpCurve())).toThrow(
            /does not run between the two points/,
        );
        expect(mesh2.faces.size).toBe(1);
    });
});

describe('Bezier serialization round-trip', () => {
    it('preserves control points and twin-sharing through toJSON/fromJSON', () => {
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(0, 0, 0));
        const v2 = mesh.addVertex(new Vector3(3, 0, 0));
        const curve = makeHumpCurve();
        mesh.makeBezierEdge(v1, v2, curve);

        const json = mesh.toJSON();
        const restored = new HalfEdgeMesh();
        restored.fromJSON(json);

        let foundBezier = false;
        for (const he of restored.halfEdges.values()) {
            if (he.curve.type === 'bezier-cubic') {
                foundBezier = true;
                for (let i = 0; i < 4; i++) {
                    expect(he.curve.controls[i].distanceTo(curve.controls[i])).toBeLessThan(1e-12);
                }
                // Twin-sharing: twin's curve is identical by reference after restoration.
                expect(he.twin?.curve).toBe(he.curve);
            }
        }
        expect(foundBezier).toBe(true);
    });
});

describe('tessellateHalfEdge on Bezier edges', () => {
    it('walks forward (P0 → P3) on the canonical half', () => {
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(0, 0, 0));
        const v2 = mesh.addVertex(new Vector3(3, 0, 0));
        const curve = makeHumpCurve();
        const he = mesh.makeBezierEdge(v1, v2, curve);

        const pts = tessellateHalfEdge(he, 0.01);
        expect(pts.length).toBeGreaterThan(2);
        expect(pts[0].distanceTo(v1.position)).toBeLessThan(1e-10);
        expect(pts[pts.length - 1].distanceTo(v2.position)).toBeLessThan(1e-10);
        // Interior sample should have positive y (the hump).
        const mid = pts[Math.floor(pts.length / 2)];
        expect(mid.y).toBeGreaterThan(0.5);
    });

    it('walks reverse (P3 → P0) on the twin', () => {
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(0, 0, 0));
        const v2 = mesh.addVertex(new Vector3(3, 0, 0));
        const he = mesh.makeBezierEdge(v1, v2, makeHumpCurve());

        const twin = he.twin!;
        const pts = tessellateHalfEdge(twin, 0.01);
        expect(pts[0].distanceTo(v2.position)).toBeLessThan(1e-10);
        expect(pts[pts.length - 1].distanceTo(v1.position)).toBeLessThan(1e-10);
    });
});

describe('sampleHalfEdgeUniform on Bezier edges', () => {
    it('returns N points from origin to destination', () => {
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(0, 0, 0));
        const v2 = mesh.addVertex(new Vector3(3, 0, 0));
        const he = mesh.makeBezierEdge(v1, v2, makeHumpCurve());

        const samples = sampleHalfEdgeUniform(he, 5);
        expect(samples.length).toBe(5);
        expect(samples[0].distanceTo(v1.position)).toBeLessThan(1e-10);
        expect(samples[4].distanceTo(v2.position)).toBeLessThan(1e-10);
        // At x = 1.5, y should be at the hump peak (1.5 from BezierMath test).
        expect(samples[2].x).toBeCloseTo(1.5, 6);
        expect(samples[2].y).toBeCloseTo(1.5, 6);
    });

    it('reverses when called on the twin', () => {
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(0, 0, 0));
        const v2 = mesh.addVertex(new Vector3(3, 0, 0));
        const he = mesh.makeBezierEdge(v1, v2, makeHumpCurve());

        const samplesForward = sampleHalfEdgeUniform(he, 5);
        const samplesReverse = sampleHalfEdgeUniform(he.twin!, 5);
        // Reverse samples should mirror the forward samples.
        for (let i = 0; i < 5; i++) {
            expect(samplesReverse[i].distanceTo(samplesForward[4 - i])).toBeLessThan(1e-10);
        }
    });
});

describe('sampleHalfEdgeAtParameters on Bezier edges', () => {
    it('snaps endpoint parameters to the topological vertex positions', () => {
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(0, 0, 0));
        const v2 = mesh.addVertex(new Vector3(3, 0, 0));
        const he = mesh.makeBezierEdge(v1, v2, makeHumpCurve());

        const pts = sampleHalfEdgeAtParameters(he, [0, 0.5, 1]);
        expect(pts[0].distanceTo(v1.position)).toBeLessThan(1e-10);
        expect(pts[2].distanceTo(v2.position)).toBeLessThan(1e-10);
        // Interior: x ≈ 1.5, y ≈ 1.5.
        expect(pts[1].x).toBeCloseTo(1.5, 6);
        expect(pts[1].y).toBeCloseTo(1.5, 6);
    });
});

describe('HalfEdgeMesh.getBoundingBox on Bezier edges', () => {
    it('expands to include the cubic hump', () => {
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(0, 0, 0));
        const v2 = mesh.addVertex(new Vector3(3, 0, 0));
        mesh.makeBezierEdge(v1, v2, makeHumpCurve());

        const bbox = mesh.getBoundingBox();
        expect(bbox).not.toBeNull();
        // Hump peaks at y=1.5; vertex-only bbox would have max.y=0.
        expect(bbox!.max.y).toBeCloseTo(1.5, 6);
        expect(bbox!.min.y).toBeCloseTo(0, 6);
        // x bounds are just the endpoints (no x-extremum past them).
        expect(bbox!.min.x).toBeCloseTo(0, 6);
        expect(bbox!.max.x).toBeCloseTo(3, 6);
    });
});
