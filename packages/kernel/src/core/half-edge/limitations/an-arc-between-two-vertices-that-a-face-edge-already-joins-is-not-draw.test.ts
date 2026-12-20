// Regression for docs/limitations/retired/an-arc-between-two-vertices-that-a-face-edge-already-joins-is-not-draw.md
import { describe, it, expect } from 'vitest';
import { loadCurveIntersectionSolver } from '../../math/CurveIntersection';
import { Vector3 } from '../../math/linear';
import { HalfEdgeMesh } from '../HalfEdgeMesh';
import { validateMesh } from '../MeshValidator';
import { arcFromThreePoints } from '../../math/ArcMath';
import { sketchDrawCurve, sketchDrawSegment } from '../../arrangement/ArrangementFaceSync';

// ---------------------------------------------------------------------------
// An arc between two vertices a face edge already joins was not drawn
// (found 2026-10-02) — CLOSED 2026-10-15
// ---------------------------------------------------------------------------
describe('regression: an arc between two vertices already joined by a face edge was not drawn — CLOSED 2026-10-15', () => {
    // `makeArcEdge` returned the EXISTING half-edge when one already joined
    // the two vertices. With `allowDigon` it doubled a WIRE chord into a
    // half-disc; a chord that bounds a face was left alone, and the caller
    // got the straight edge back as if it were the arc. So a half-circle
    // struck from two points of one face edge (an arch on a wall's edge)
    // could not be drawn once those two points were vertices of that edge.
    // Closed by `HalfEdgeMesh.arcBesideJoiningEdge`: in a face's plane and
    // inside it, the arc splits the face (a two-edge lens); in its plane
    // outside it with the edge open on that side, a two-edge face there;
    // otherwise a wire beside the edge. Full matrix:
    // `ArcBesideJoiningEdge.test.ts`; the tools and Make Geometry with the
    // W13 gate armed: a host test.
    const frames: { name: string; at: (x: number, y: number) => Vector3 }[] = [
        { name: 'XY plane', at: (x, y) => new Vector3(x, y, 0) },
        (() => {
            const o = new Vector3(13.75, -6.25, 4.5);
            const u = new Vector3(0.62, 0.71, 0.33).normalize();
            const n = u.clone().cross(new Vector3(-0.4, 0.2, 0.9)).normalize();
            const v = n.clone().cross(u).normalize();
            return {
                name: 'tilted, off-origin plane',
                at: (x: number, y: number) => o.clone().addScaledVector(u, x).addScaledVector(v, y),
            };
        })(),
    ];

    for (const frame of frames) {
        const build = () => {
            const mesh = new HalfEdgeMesh();
            const vs = [frame.at(0, 0), frame.at(4, 0), frame.at(4, 3), frame.at(0, 3)].map((p) => mesh.addVertex(p));
            for (let i = 0; i < 4; i++) sketchDrawSegment(mesh, vs[i], vs[(i + 1) % 4]);
            return mesh;
        };
        const splitAt = (mesh: HalfEdgeMesh, p: Vector3) => mesh.splitEdge(mesh.findEdgeAtPoint(p, 1e-6)!, p.clone());
        /** A half-circle from (3, 0) to (1, 0) on the bottom edge, bulging into the face. */
        const drawBulge = (mesh: HalfEdgeMesh) => {
            const v1 = splitAt(mesh, frame.at(3, 0));
            const v2 = splitAt(mesh, frame.at(1, 0));
            const arc = arcFromThreePoints(frame.at(3, 0), frame.at(2, 1), frame.at(1, 0));
            return mesh.makeArcEdgeWithCrossings(v1, v2, arc, true);
        };

        // Was `it.fails` until 2026-10-15.
        it(`${frame.name}: draws the arc and splits the face (V 6, E 7, F 2)`, () => {
            const mesh = build();
            const produced = drawBulge(mesh);
            expect(produced.map((he) => he.curve.type)).toEqual(['arc']);
            expect([mesh.vertices.size, mesh.halfEdges.size / 2, mesh.faces.size]).toEqual([6, 7, 2]);
            expect(validateMesh(mesh, undefined, { checkCoplanarFold: true, checkLoopMembership: true, checkFaceLiveness: true })).toEqual([]);
        });

        it(`${frame.name}: standing out of the face's plane, the arc is a wire beside the edge (V 6, E 7, F 1)`, () => {
            const mesh = build();
            const v1 = splitAt(mesh, frame.at(3, 0));
            const v2 = splitAt(mesh, frame.at(1, 0));
            const n = frame.at(0, 0).sub(frame.at(1, 0)).cross(frame.at(0, 1).sub(frame.at(0, 0))).normalize();
            const arc = arcFromThreePoints(frame.at(3, 0), frame.at(2, 0).addScaledVector(n, 1), frame.at(1, 0));
            const produced = mesh.makeArcEdgeWithCrossings(v1, v2, arc, true);
            expect(produced.map((he) => he.curve.type)).toEqual(['arc']);
            expect(produced[0].face === null && produced[0].twin!.face === null).toBe(true);
            expect([mesh.vertices.size, mesh.halfEdges.size / 2, mesh.faces.size]).toEqual([6, 7, 1]);
            expect(validateMesh(mesh, undefined, { checkCoplanarFold: true, checkLoopMembership: true, checkFaceLiveness: true })).toEqual([]);
        });

        // ADR-108 K6: drawn through `sketchDrawCurve` — the Arc tools, the
        // Circle tool's arcs, Make Geometry — on a plane the ADR-080
        // arrangement adopts, the arc is its own fragment beside the edge
        // and the face splits, as the kernel call above now does too.
        it(`${frame.name}: through the arrangement route the arc IS drawn and the face splits (ADR-108 K6)`, async () => {
            await loadCurveIntersectionSolver();
            const mesh = new HalfEdgeMesh();
            const vs = [frame.at(0, 0), frame.at(4, 0), frame.at(4, 3), frame.at(0, 3)].map((p) => mesh.addVertex(p));
            for (let i = 0; i < 4; i++) sketchDrawSegment(mesh, vs[i], vs[(i + 1) % 4]);
            const v1 = splitAt(mesh, frame.at(3, 0));
            const v2 = splitAt(mesh, frame.at(1, 0));
            const arc = arcFromThreePoints(frame.at(3, 0), frame.at(2, 1), frame.at(1, 0));
            const produced = sketchDrawCurve(mesh, v1, v2, arc, true);
            expect(produced.map((he) => he.curve.type)).toEqual(['arc']);
            expect([mesh.vertices.size, mesh.halfEdges.size / 2, mesh.faces.size]).toEqual([6, 7, 2]);
            expect(validateMesh(mesh, undefined, { checkCoplanarFold: true, checkLoopMembership: true, checkFaceLiveness: true })).toEqual([]);
        });

        it(`${frame.name}: control — with its ends on two different edges the arc is drawn and the face splits`, () => {
            const mesh = build();
            const v1 = splitAt(mesh, frame.at(4, 1));
            const v2 = splitAt(mesh, frame.at(3, 0));
            const s = Math.SQRT1_2;
            const arc = arcFromThreePoints(frame.at(4, 1), frame.at(4 - s, s), frame.at(3, 0));
            const produced = mesh.makeArcEdgeWithCrossings(v1, v2, arc, true);
            expect(produced.map((he) => he.curve.type)).toEqual(['arc']);
            expect([mesh.vertices.size, mesh.halfEdges.size / 2, mesh.faces.size]).toEqual([6, 7, 2]);
            expect(validateMesh(mesh, undefined, { checkCoplanarFold: true })).toEqual([]);
        });
    }
});