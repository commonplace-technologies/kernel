/**
 * An arc drawn on a box's top from one of its corners, into the top, is a
 * valid model.
 *
 * The arc was threaded into the top's loop as a slit (ADR-058 Path Y). The
 * top is a four-sided face, so it carries an ADR-003 ruled descriptor, and
 * validator rule 7b ("rulings must be straight") read the slit as a
 * boundary edge of that quad: every such arc was reported, and the app's
 * postcondition gate refused the gesture.
 *
 * Since ADR-109 phase 4 the arc is a wire, in the vertex rings and in no
 * face loop, lying in the top (its place in the ring at the corner says
 * so); rule 7b never sees it. An arc that starts out over the edge,
 * leaving the closed corner into space, lies in no face: before, the fan
 * sort threaded it into a side face it does not lie in, and it was
 * reported; now it is a wire like any other, and the solid is valid.
 */
import { describe, it, expect } from 'vitest';
import type { Matrix4 } from '../math/linear';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { isDetachedWire } from './VertexRing';
import { faceOfWire } from './FaceRegion.testutil';
import { addPolygonPrismShell } from './CuboidBuilder';
import { FRAMES } from './ConcavePrismFixtures.testutil';
import { inFrame } from './InscribedThroughCut.testutil';
import { arcFromThreePoints } from '../math/ArcMath';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';

/** Arcs from corner (0, 0) to (1.5, 1) on the top, through these points. */
const INTO_THE_TOP: [number, number][] = [[0.6, 0.8], [0.5, 0.6], [1, 0.45], [0.3, 0.5]];
/** These start out over the y = 0 edge (start tangent with y < 0). */
const OUT_OVER_THE_EDGE: [number, number][] = [[1.2, 0.5], [1.1, 0.3]];

describe('an arc drawn on a box top from a corner', () => {
    for (const frame of FRAMES) {
        const at = (x: number, y: number, z: number) => inFrame(frame, x, y, z);
        const up = new Vector3(0, 0, 1).transformDirection(frame.matrix as Matrix4);
        const height = (p: Vector3) => p.clone().sub(at(0, 0, 0)).dot(up) / frame.scale;

        const draw = (through: [number, number]) => {
            const mesh = new HalfEdgeMesh();
            addPolygonPrismShell(mesh, [at(0, 0, 0), at(4, 0, 0), at(4, 3, 0), at(0, 3, 0)], 2 * frame.scale);
            const corner = mesh.findVertexAt(at(0, 0, 2), 1e-6 * frame.scale)!;
            const tip = mesh.addVertex(at(1.5, 1, 2));
            const arc = arcFromThreePoints(at(0, 0, 2), at(through[0], through[1], 2), at(1.5, 1, 2))!;
            mesh.makeArcEdge(corner, tip, arc);
            const wire = mesh.findHalfEdge(corner, tip)!;
            return { mesh, wire };
        };

        describe(frame.name, () => {
            it('into the top: a wire lying in the top, and the solid validates', () => {
                for (const through of INTO_THE_TOP) {
                    const { mesh, wire } = draw(through);
                    const label = `through ${through}`;
                    expect(isDetachedWire(wire), label).toBe(true);
                    const top = faceOfWire(mesh, wire)!;
                    expect(top, label).not.toBeNull();
                    expect(mesh.getFaceVertices(top, 'outer').every((v) => Math.abs(height(v.position) - 2) < 1e-9), label)
                        .toBe(true);
                    expect(top.surface.kind, label).toBe('ruled');
                    expect(validateMesh(mesh, '+1', { expectClosed: true, checkLoopMembership: true }), label).toEqual([]);
                }
            });

            it('out over the edge: a wire lying in no face, and the solid validates', () => {
                for (const through of OUT_OVER_THE_EDGE) {
                    const { mesh, wire } = draw(through);
                    const label = `through ${through}`;
                    expect(isDetachedWire(wire), label).toBe(true);
                    expect(faceOfWire(mesh, wire), label).toBeNull();
                    expect(validateMesh(mesh, '+1', { expectClosed: true, checkLoopMembership: true }), label).toEqual([]);
                }
            });

            it('control: a straight line from the corner into the top validates', () => {
                const mesh = new HalfEdgeMesh();
                addPolygonPrismShell(mesh, [at(0, 0, 0), at(4, 0, 0), at(4, 3, 0), at(0, 3, 0)], 2 * frame.scale);
                sketchDrawSegment(mesh, mesh.findVertexAt(at(0, 0, 2), 1e-6 * frame.scale)!, mesh.addVertex(at(1.5, 1, 2)));
                expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
            });
        });
    }
});
