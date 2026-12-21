/**
 * ADR-106 Phase 2 — what the rest of the kernel does with a
 * `surface-intersection` edge. An audit of every site that branches on an
 * edge's kind found the places that would have read this edge as the
 * straight chord between its vertices. Each one now either reads the
 * curve or refuses; these tests pin one of each.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { Vector3 } from '../math/linear';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { sampleHalfEdgeUniform, tessellateHalfEdge } from './EdgeTessellation';
import { makeQuadRuledSurface } from './FaceSurface';
import { validateMesh } from './MeshValidator';
import { growBoxByEdge } from './FaceBounds';
import { extrudeFace } from './CurvedSurfaceBuilders';
import { planarCurvedBoundary } from './OffsetPlan';
import { sweepProfileAlongPath } from './Sweep';
import { halfEdgeCurveLength } from './CurvedEdgeGeometry';
import { loftTargetRejection } from './LoftTargets';
import { edgeOverlayCurveSamples } from './ViewportFill';
import { intersectionSheet, tiltedPlace } from './SurfaceIntersectionEdge.testutil';

beforeAll(async () => { await loadDevelopedArcEvaluator(); });

const sheet = () => intersectionSheet(tiltedPlace(1, 0.7, new Vector3(40, -25, 12)));
const bytes = (s: ReturnType<typeof sheet>): string => JSON.stringify(s.mesh.toJSON());

describe('surface-intersection edge — consumers read the curve or refuse', () => {
    it('its length is measured along the curve, not across the chord', () => {
        const { edge } = sheet();
        const chord = edge.vertex.position.distanceTo(edge.twin!.vertex.position);
        const fine = sampleHalfEdgeUniform(edge, 4001);
        let along = 0;
        for (let i = 1; i < fine.length; i++) along += fine[i].distanceTo(fine[i - 1]);
        const read = halfEdgeCurveLength(edge);
        expect(along).toBeGreaterThan(chord * 1.0001);
        expect(Math.abs(read - along)).toBeLessThan(1e-3 * along);
        expect(read).toBeGreaterThan(chord);
    });

    it('the viewport draws it as its curve', () => {
        const { edge } = sheet();
        const drawn = edgeOverlayCurveSamples(edge, null);
        expect(drawn).not.toBeNull();
        expect(drawn!.length).toBe(tessellateHalfEdge(edge).length);
        expect(drawn!.length).toBeGreaterThan(2);
    });

    it('the mesh bounding box holds every point of it, and so does the face-bounds box of its two surfaces', () => {
        const { mesh, edge } = sheet();
        const box = mesh.getBoundingBox()!;
        // Chart nodes are in the box exactly; refined points lie between them.
        const slack = 0.02;
        for (const p of tessellateHalfEdge(edge)) {
            for (const axis of ['x', 'y', 'z'] as const) {
                expect(p[axis]).toBeGreaterThanOrEqual(box.min[axis] - slack);
                expect(p[axis]).toBeLessThanOrEqual(box.max[axis] + slack);
            }
        }
        const grown = new Float64Array([Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]);
        // The meet of the two surfaces' rail hulls: every point, no slack.
        expect(growBoxByEdge(grown, edge)).toBe(true);
        for (const p of tessellateHalfEdge(edge)) {
            (['x', 'y', 'z'] as const).forEach((axis, i) => {
                expect(p[axis]).toBeGreaterThanOrEqual(grown[i]);
                expect(p[axis]).toBeLessThanOrEqual(grown[i + 3]);
            });
        }
    });

    it('splits into two intersection edges (Phase 5; the full matrix is SurfaceIntersectionEdge.split.test.ts)', () => {
        const s = sheet();
        const mid = sampleHalfEdgeUniform(s.edge, 3)[1];
        s.mesh.splitEdge(s.edge, mid);
        const kinds = [...s.mesh.halfEdges.values()].filter((h) => h.curve.type === 'surface-intersection');
        expect(kinds).toHaveLength(4);
        expect(validateMesh(s.mesh)).toEqual([]);
    });

    it('is split as the curve it is (ADR-108 K7): both halves lie on both surfaces, by their own equations', () => {
        const s = sheet();
        // Local coordinates of the fixture's frame (tiltedPlace(1, 0.7, origin)).
        const axis = new Vector3(1, 2, 3).normalize();
        const origin = new Vector3(40, -25, 12);
        const local = (p: Vector3): Vector3 => p.clone().sub(origin).applyAxisAngle(axis, -0.7);
        // The two twisted quads, as implicit equations in local coordinates.
        const offA = (q: Vector3): number => {
            const u = (q.x + 2) / 4, v = (q.y + 2) / 4;
            return Math.abs(q.z - ((1 - v) * 1.2 * u + v * (1 - 1.6 * u)));
        };
        const offB = (q: Vector3): number => {
            const v = (q.z + 2) / 4.5;
            // x = (1 − v)(−1.5 + 3.3u) + v(−1.2 + 2.7u): linear in u.
            const u = (q.x - ((1 - v) * -1.5 + v * -1.2)) / ((1 - v) * 3.3 + v * 2.7);
            return Math.abs(q.y - ((1 - v) * (0.3 - 0.7 * u) + v * (-1 + 2.6 * u)));
        };
        const [V, E] = [s.mesh.vertices.size, s.mesh.halfEdges.size / 2];
        const mid = sampleHalfEdgeUniform(s.edge, 3)[1];
        const m = s.mesh.splitEdge(s.edge, mid);
        expect([s.mesh.vertices.size, s.mesh.halfEdges.size / 2]).toEqual([V + 1, E + 1]);
        expect(m.position.distanceTo(mid)).toBe(0);
        const halves = [...s.mesh.halfEdges.values()].filter((h) => h.curve.type === 'surface-intersection' && h.vertex === m);
        expect(halves).toHaveLength(2);
        for (const h of halves) {
            const pts = sampleHalfEdgeUniform(h, 33, s.mesh);
            // Ends at its two vertices.
            expect(pts[0].distanceTo(h.twin!.vertex.position)).toBeLessThan(1e-9);
            expect(pts.at(-1)!.distanceTo(h.vertex.position)).toBeLessThan(1e-9);
            for (const p of pts) {
                expect(offA(local(p))).toBeLessThan(1e-9);
                expect(offB(local(p))).toBeLessThan(1e-9);
            }
        }
        // The two halves are distinct curves holding their own surfaces.
        expect(halves[0].curve).not.toBe(halves[1].curve);
        expect(validateMesh(s.mesh)).toEqual([]);
    });

    it('a point on its chord is not a point on it', () => {
        const { mesh, edge } = sheet();
        const chordMid = edge.vertex.position.clone().lerp(edge.twin!.vertex.position, 0.5);
        const found = mesh.findEdgeAtPoint(chordMid, 1e-6);
        expect(found === edge || found === edge.twin).toBe(false);
    });

    it('a quad bounded by it is not tagged as a ruled quad', () => {
        const { mesh, faceA } = sheet();
        const loop = mesh.getFaceHalfEdges(faceA, 'outer');
        expect(loop).toHaveLength(4);
        expect(loop.some((h) => h.curve.type === 'surface-intersection')).toBe(true);
        expect(makeQuadRuledSurface(loop).kind).toBe('planar');
    });

    it('extrude, the Offset plan, Loft and Sweep refuse it; the mesh is untouched', () => {
        const s = sheet();
        const before = bytes(s);
        // A `trimmed-rail` face goes to its own offset (Phase 5), which
        // refuses a twisted sheet for itself.
        expect(() => extrudeFace(s.mesh, s.faceA, 1)).toThrow(/cannot be offset|cannot be extruded/);
        expect(planarCurvedBoundary(s.mesh, s.faceA)).toBeNull();
        expect(loftTargetRejection(s.mesh, s.faceA)).toBe('non-line-edge');
        expect(() => sweepProfileAlongPath(s.mesh, s.faceB, [s.edge]))
            .toThrow(/path edge that is the intersection of two surfaces/);
        expect(bytes(s)).toBe(before);
    });
});
