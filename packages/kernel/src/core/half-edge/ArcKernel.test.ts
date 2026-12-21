/**
 * Phase 3 — Kernel Integration tests for true arc support.
 *
 * Covers:
 *  - makeArcEdge attaches curves to both halves of a twin pair
 *  - splitEdge on a curved edge produces two sub-arcs that match endpoints
 *  - splitEdgesBySegment discovers line-arc crossings
 *  - getBoundingBox accounts for the bulge of an arc
 *  - Round-trip serialization preserves curve data
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import type { ArcCurve } from './EdgeCurve';
import { pointOnArc, arcMidpoint } from '../math/ArcMath';

// Build a unit semicircle in the XY plane from (1,0,0) → (-1,0,0)
// center = origin, normal = +Z, sweep = π CCW.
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

describe('HalfEdgeMesh arc integration (Phase 3)', () => {
    describe('makeArcEdge', () => {
        it('attaches the same curve reference to both twins', () => {
            const mesh = new HalfEdgeMesh();
            const v1 = mesh.addVertex(new Vector3(1, 0, 0));
            const v2 = mesh.addVertex(new Vector3(-1, 0, 0));
            const curve = makeUnitSemicircleXY();
            const he = mesh.makeArcEdge(v1, v2, curve);

            expect(he.curve).toBe(curve);
            expect(he.twin).not.toBeNull();
            expect(he.twin!.curve).toBe(curve);
        });

        it('preserves the arc curve across toJSON/fromJSON round-trip', () => {
            const mesh = new HalfEdgeMesh();
            const v1 = mesh.addVertex(new Vector3(1, 0, 0));
            const v2 = mesh.addVertex(new Vector3(-1, 0, 0));
            mesh.makeArcEdge(v1, v2, makeUnitSemicircleXY());

            const json = mesh.toJSON();
            const restored = new HalfEdgeMesh();
            restored.fromJSON(json);

            let foundArc = false;
            for (const he of restored.halfEdges.values()) {
                if (he.curve && he.curve.type === 'arc') {
                    foundArc = true;
                    expect(he.curve.radius).toBeCloseTo(1, 6);
                    expect(he.curve.sweepAngle).toBeCloseTo(Math.PI, 6);
                    // Curve should also be shared with the twin after restore
                    expect(he.twin?.curve).toBe(he.curve);
                }
            }
            expect(foundArc).toBe(true);
        });
    });

    describe('splitEdge on a curved edge', () => {
        it('creates two sub-arcs that join at the midpoint vertex', () => {
            const mesh = new HalfEdgeMesh();
            const v1 = mesh.addVertex(new Vector3(1, 0, 0));
            const v2 = mesh.addVertex(new Vector3(-1, 0, 0));
            const curve = makeUnitSemicircleXY();
            const edge = mesh.makeArcEdge(v1, v2, curve);

            // Split at the arc's midpoint (top of the circle: 0, 1, 0)
            const midPoint = arcMidpoint(curve);
            expect(midPoint.y).toBeCloseTo(1, 6);

            const M = mesh.splitEdge(edge, midPoint);

            expect(M.position.x).toBeCloseTo(0, 6);
            expect(M.position.y).toBeCloseTo(1, 6);

            // Collect all arc curves in the mesh (canonical halves only)
            const arcs: ArcCurve[] = [];
            for (const he of mesh.halfEdges.values()) {
                if (he.twin && he.id > he.twin.id) continue;
                if (he.curve && he.curve.type === 'arc') arcs.push(he.curve);
            }
            expect(arcs.length).toBe(2);

            // Each sub-arc should have half the original sweep and still radius 1
            for (const a of arcs) {
                expect(a.radius).toBeCloseTo(1, 6);
                expect(Math.abs(a.sweepAngle)).toBeCloseTo(Math.PI / 2, 6);
            }
        });

        it('sub-arc endpoints coincide with existing mesh vertices', () => {
            const mesh = new HalfEdgeMesh();
            const v1 = mesh.addVertex(new Vector3(1, 0, 0));
            const v2 = mesh.addVertex(new Vector3(-1, 0, 0));
            const curve = makeUnitSemicircleXY();
            const edge = mesh.makeArcEdge(v1, v2, curve);

            const midPoint = arcMidpoint(curve);
            const M = mesh.splitEdge(edge, midPoint);

            // For each curved half-edge, pointOnArc at t=0 and t=1 should
            // match one of the endpoints of that half-edge.
            for (const he of mesh.halfEdges.values()) {
                if (!he.curve || he.curve.type !== 'arc') continue;
                if (he.twin && he.id > he.twin.id) continue;

                const p0 = pointOnArc(he.curve, 0);
                const p1 = pointOnArc(he.curve, 1);
                const origin = he.twin!.vertex.position;
                const dest = he.vertex.position;

                const endpoints = [origin, dest];
                // p0 should be one endpoint, p1 the other (either order)
                const p0MatchesA = p0.distanceTo(endpoints[0]) < 1e-5;
                const p0MatchesB = p0.distanceTo(endpoints[1]) < 1e-5;
                const p1MatchesA = p1.distanceTo(endpoints[0]) < 1e-5;
                const p1MatchesB = p1.distanceTo(endpoints[1]) < 1e-5;
                expect(p0MatchesA || p0MatchesB).toBe(true);
                expect(p1MatchesA || p1MatchesB).toBe(true);
            }

            // Check that M's position is on both sub-arcs (it's their shared endpoint)
            expect(M.position.distanceTo(new Vector3(0, 1, 0))).toBeLessThan(1e-6);
        });

        it('splitEdge on a straight edge is unaffected (no curve attached)', () => {
            const mesh = new HalfEdgeMesh();
            const a = mesh.addVertex(new Vector3(0, 0, 0));
            const b = mesh.addVertex(new Vector3(10, 0, 0));
            const e = mesh.makeFaceEdge(a, b);

            const mid = mesh.splitEdge(e, new Vector3(5, 0, 0));
            expect(mid.position.x).toBeCloseTo(5, 6);

            for (const he of mesh.halfEdges.values()) {
                expect(he.curve.type).toBe('line');
            }
        });
    });

    describe('splitEdgesBySegment with arcs', () => {
        it('finds line-arc intersections and splits the arc', () => {
            const mesh = new HalfEdgeMesh();
            const v1 = mesh.addVertex(new Vector3(1, 0, 0));
            const v2 = mesh.addVertex(new Vector3(-1, 0, 0));
            mesh.makeArcEdge(v1, v2, makeUnitSemicircleXY());

            // Vertical line segment from (0,-2,0) to (0,2,0) should cross
            // the top of the semicircle at (0,1,0).
            const intersections = mesh.splitEdgesBySegment(
                new Vector3(0, -2, 0),
                new Vector3(0, 2, 0),
            );

            expect(intersections.length).toBe(1);
            expect(intersections[0].position.x).toBeCloseTo(0, 5);
            expect(intersections[0].position.y).toBeCloseTo(1, 5);
        });

        it('does not split when the line misses the arc', () => {
            const mesh = new HalfEdgeMesh();
            const v1 = mesh.addVertex(new Vector3(1, 0, 0));
            const v2 = mesh.addVertex(new Vector3(-1, 0, 0));
            mesh.makeArcEdge(v1, v2, makeUnitSemicircleXY());

            // Line passing far above the arc
            const intersections = mesh.splitEdgesBySegment(
                new Vector3(-3, 5, 0),
                new Vector3(3, 5, 0),
            );
            expect(intersections.length).toBe(0);
        });

        it('handles two line-arc crossings on the same edge', () => {
            const mesh = new HalfEdgeMesh();
            const v1 = mesh.addVertex(new Vector3(1, 0, 0));
            const v2 = mesh.addVertex(new Vector3(-1, 0, 0));
            mesh.makeArcEdge(v1, v2, makeUnitSemicircleXY());

            // Horizontal line at y = 0.5 crosses the unit semicircle at
            // x = ±sqrt(1 - 0.25) = ±0.866
            const intersections = mesh.splitEdgesBySegment(
                new Vector3(-2, 0.5, 0),
                new Vector3(2, 0.5, 0),
            );
            expect(intersections.length).toBe(2);

            const xs = intersections.map(v => v.position.x).sort((a, b) => a - b);
            expect(xs[0]).toBeCloseTo(-Math.sqrt(0.75), 4);
            expect(xs[1]).toBeCloseTo(Math.sqrt(0.75), 4);
            for (const v of intersections) {
                expect(v.position.y).toBeCloseTo(0.5, 4);
            }
        });
    });

    describe('getBoundingBox with arcs', () => {
        it('expands the bounding box to include arc bulge', () => {
            const mesh = new HalfEdgeMesh();
            const v1 = mesh.addVertex(new Vector3(1, 0, 0));
            const v2 = mesh.addVertex(new Vector3(-1, 0, 0));
            mesh.makeArcEdge(v1, v2, makeUnitSemicircleXY());

            const bb = mesh.getBoundingBox();
            expect(bb).not.toBeNull();
            // The semicircle peaks at y = 1 even though no vertex is there
            expect(bb!.max.y).toBeCloseTo(1, 5);
            expect(bb!.min.y).toBeCloseTo(0, 5);
            expect(bb!.min.x).toBeCloseTo(-1, 5);
            expect(bb!.max.x).toBeCloseTo(1, 5);
        });

        it('straight-edge bounding box unaffected (no regression)', () => {
            const mesh = new HalfEdgeMesh();
            const a = mesh.addVertex(new Vector3(0, 0, 0));
            const b = mesh.addVertex(new Vector3(10, 5, 3));
            mesh.makeFaceEdge(a, b);
            const bb = mesh.getBoundingBox();
            expect(bb).not.toBeNull();
            expect(bb!.min.toArray()).toEqual([0, 0, 0]);
            expect(bb!.max.toArray()).toEqual([10, 5, 3]);
        });
    });
});
