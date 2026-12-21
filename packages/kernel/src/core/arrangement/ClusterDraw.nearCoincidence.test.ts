/**
 * A line drawn along an edge the arrangement does not weld to (found
 * 2026-10-04).
 *
 * The arrangement welds at `WELD_REL × extent` (≈ 4e-9 on a 3 × 3 cap);
 * the kernel's cutter at `activeWeldTolerance()` (1e-4, or 1e-6 under
 * exact topology). A through-cut in an axis-aligned frame composes in the
 * model's frame, so the tunnel's mouth comes back in float32: the corner
 * (1.2, 0.3) is (1.2000000477, 0.3000000119). A line from the corner
 * (1.8, 0.3) along the rim to a fresh point (0.6, 0.3) passes that corner
 * ~6e-9 off. The cluster draw kept it as ONE edge lying over the rim edge
 * (every validator rule passed); the kernel's cutter splits it at the
 * corner, so the line on the cap runs (1.2, 0.3) → (0.6, 0.3), a slit of
 * the cap. Both draw routes now decline such a segment
 * (`Arrangement2D.hasUnweldedNearCoincidence`, census row D3).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { faceOfWire } from '../half-edge/FaceRegion.testutil';
import { loadKernel } from '../kernelLoad';
import { subRegionOffset } from '../half-edge/SubRegionExtrude';
import { FRAMES } from '../half-edge/ConcavePrismFixtures.testutil';
import { TUNNELED_BOX, buildWindowedBox, counts, inFrame } from '../half-edge/InscribedThroughCut.testutil';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { Arrangement2D } from './Arrangement2D';
import { sketchDrawSegment } from './ArrangementFaceSync';
import { loadRailSweep } from '../scene/railSweepLoader';

beforeAll(async () => {
    await loadKernel(); await loadRailSweep();
    await loadCurveIntersectionSolver();
}, 30000);

const strict = (mesh: HalfEdgeMesh, closed: boolean) => validateMesh(mesh, closed ? '+1' : undefined, {
    expectClosed: closed, checkLoopMembership: true, checkFaceLiveness: true,
});

describe('a line drawn along an edge the arrangement does not weld to', () => {
    for (const frame of FRAMES) {
        it(`a line from the mouth's corner along the rim and on along the cap is split at the rim's corner (${frame.name})`, () => {
            const at = (x: number, y: number) => inFrame(frame, x, y, 1);
            const tol = 1e-6 * frame.scale;
            const mesh = new HalfEdgeMesh();
            const { cap, inner } = buildWindowedBox(mesh, frame);
            expect(subRegionOffset(mesh, cap, inner, -1.5 * frame.scale).path).toBe('through-cut');
            expect(counts(mesh)).toBe(TUNNELED_BOX);
            const corner = mesh.findVertexAt(at(1.8, 0.3), tol)!;
            const rimCorner = mesh.findVertexAt(at(1.2, 0.3), tol)!;
            expect(corner && rimCorner).toBeTruthy();
            const end = mesh.addVertex(at(0.6, 0.3));

            const chain = sketchDrawSegment(mesh, corner, end);

            expect(strict(mesh, true)).toEqual([]);
            expect(counts(mesh)).toBe('V17 E25 F10 H2 C1 G1');
            expect(mesh.findHalfEdge(corner, end), 'no edge lying over the rim edge').toBeFalsy();
            const wire = mesh.findHalfEdge(rimCorner, end)!;
            expect(wire, 'the line on the cap').toBeTruthy();
            const rim = mesh.findHalfEdge(corner, rimCorner)!;
            const capNow = [rim.face, rim.twin!.face].find((f) => f && f.innerLoops.length > 0);
            expect(capNow, 'the rim edge still bounds the holed cap').toBeTruthy();
            // ADR-109 phase 4: a wire lying in the cap.
            expect(faceOfWire(mesh, wire), 'lies in the cap').toBe(capNow);
            // The chain runs along the rim edge and then along the new wire.
            expect(chain.map((h) => h.vertex)).toEqual([rimCorner, end]);
        });
    }

    it('a line on the sketch plane past a wire\'s end 2e-8 off it is split there, as the cutter splits it', () => {
        const mesh = new HalfEdgeMesh();
        const o = mesh.addVertex(new Vector3(0, 0, 0));
        const tip = mesh.addVertex(new Vector3(1, 2e-8, 0));
        sketchDrawSegment(mesh, o, tip);
        const far = mesh.addVertex(new Vector3(3, 0, 0));

        sketchDrawSegment(mesh, o, far);

        expect(strict(mesh, false)).toEqual([]);
        expect(mesh.findHalfEdge(o, far), 'no edge lying over the wire').toBeFalsy();
        expect(mesh.findHalfEdge(tip, far), 'split at the wire\'s tip').toBeTruthy();
    });
});

describe('Arrangement2D.hasUnweldedNearCoincidence', () => {
    const square = () => {
        const arr = new Arrangement2D();
        arr.insertSegment({ x: 0, y: 0 }, { x: 3, y: 0 });
        arr.insertSegment({ x: 3, y: 0 }, { x: 3, y: 3 });
        arr.insertSegment({ x: 3, y: 3 }, { x: 0, y: 3 });
        arr.insertSegment({ x: 0, y: 3 }, { x: 0, y: 0 });
        arr.insertSegment({ x: 1, y: 1 + 1e-8 }, { x: 2, y: 2 });
        return arr;
    };

    it('reports a vertex inside the band and outside the weld tolerance', () => {
        expect(square().hasUnweldedNearCoincidence({ x: 0.5, y: 1 }, { x: 2.5, y: 1 }, 1e-4)).toBe(true);
    });

    it('reports an endpoint inside the band of an edge', () => {
        expect(square().hasUnweldedNearCoincidence({ x: 1.5, y: 1e-7 }, { x: 1.5, y: 2.5 }, 1e-4)).toBe(true);
    });

    it('does not report what the arrangement welds, what lies clear, or what lies at an end', () => {
        const arr = square();
        // Exactly through the vertex (1, 1 + 1e-8)'s neighbor (2, 2).
        expect(arr.hasUnweldedNearCoincidence({ x: 2, y: 0.5 }, { x: 2, y: 2.5 }, 1e-4)).toBe(false);
        // Within the weld tolerance (1e-10 off a vertex).
        expect(arr.hasUnweldedNearCoincidence({ x: 1.5, y: 2 + 1e-10 }, { x: 2.5, y: 2 + 1e-10 }, 1e-4)).toBe(false);
        // Clear of every vertex and edge by more than the band.
        expect(arr.hasUnweldedNearCoincidence({ x: 0.5, y: 0.5 }, { x: 0.5, y: 2.5 }, 1e-4)).toBe(false);
        // Near an end: a segment ending 1e-6 short of a vertex.
        expect(arr.hasUnweldedNearCoincidence({ x: 0.5, y: 2 }, { x: 2 - 1e-6, y: 2 }, 1e-4)).toBe(false);
        // A band at or under the weld tolerance never reports.
        expect(arr.hasUnweldedNearCoincidence({ x: 0.5, y: 1 }, { x: 2.5, y: 1 }, 1e-12)).toBe(false);
    });
});
