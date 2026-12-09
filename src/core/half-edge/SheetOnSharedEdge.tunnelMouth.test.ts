/**
 * Found fuzzing the ADR-108 refusals re-test (2026-10-16):
 * on the tunneled box, a loop closed on the tunnel's vertical edge
 * (1.2, 0.3) after a wire was drawn into the mouth and a line run from
 * the mouth's far corner down to the tunnel's floor threw an untyped
 * "the loop drawn on a shared edge did not close as a sheet" and left the
 * mesh changed. The sheet is now put on its loop directly
 * (`SheetOnSharedEdge.crossedWires.test.ts`); this pins the issue's own
 * steps in the three frames: on the arrangement route (the tools') the
 * third line closes the triangle (1.2, 0.3, 1), (1.8, 0.7, 1),
 * (1.2, 0.3, 0) as a sheet; through the kernel's cutter alone the lines
 * stay wires. Neither throws, and the mesh validates.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { loadRailSweep } from '../scene/railSweepLoader';
import { subRegionOffset } from './SubRegionExtrude';
import { FRAMES } from './ConcavePrismFixtures.testutil';
import { TUNNELED_BOX, buildWindowedBox, counts, inFrame } from './InscribedThroughCut.testutil';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { kernelLine } from './KernelLine.testutil';

beforeAll(async () => {
    await loadRailSweep();
    await loadCurveIntersectionSolver();
}, 30000);

type P = readonly [number, number, number];

describe('a loop closed on a tunnel edge after a wire in the mouth closes as a sheet', () => {
    for (const frame of FRAMES) {
        for (const arrangement of [true, false]) {
            const route = arrangement ? 'arrangement route' : 'legacy path';
            it(`${frame.name} (${route})`, () => {
                const at = (p: P): Vector3 => inFrame(frame, p[0], p[1], p[2]);
                const tol = 1e-6 * frame.scale;
                const mesh = new HalfEdgeMesh();
                const { cap, inner } = buildWindowedBox(mesh, frame);
                expect(subRegionOffset(mesh, cap, inner, -1.5 * frame.scale).path).toBe('through-cut');
                expect(counts(mesh)).toBe(TUNNELED_BOX);
                const weld = (p: P) => mesh.findVertexAt(at(p), tol) ?? mesh.addVertex(at(p));
                const draw = (a: P, b: P) => {
                    const v1 = weld(a);
                    const v2 = weld(b);
                    if (arrangement) sketchDrawSegment(mesh, v1, v2);
                    else kernelLine(mesh, v1, v2);
                };

                draw([1.2, 0.7, 1], [1.58, 0.37, 1]);
                draw([1.8, 0.7, 1], [1.2, 0.3, 0]);
                expect(() => draw([1.2, 0.3, 1], [1.8, 0.7, 1])).not.toThrow();

                expect(validateMesh(mesh, undefined, {
                    checkLoopMembership: true, checkFaceLiveness: true, checkRotationRing: true, checkRadialRing: true,
                })).toEqual([]);
                const corners = ([[1.2, 0.3, 1], [1.8, 0.7, 1], [1.2, 0.3, 0]] as const).map(at);
                const sheet = [...mesh.faces.values()].find((f) => {
                    const vs = mesh.getFaceVertices(f, 'outer');
                    return corners.every((c) => vs.some((v) => v.position.distanceTo(c) < tol));
                });
                // The arrangement route (the tools' route) closes the sheet;
                // the kernel's cutter alone leaves the three lines as wires.
                if (arrangement) expect(sheet, 'the triangle closed as a face').toBeTruthy();
                else expect(sheet, 'the cutter leaves wires').toBeUndefined();
            });
        }
    }
});
