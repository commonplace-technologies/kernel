/**
 * A line drawn on a face, from a corner of its outline, moves with the
 * face when the face is offset (decision 2026-10-03: it moves with the
 * face, as the face's holes already do).
 *
 * Such a line is threaded into the face's outer loop at the corner it
 * hangs from (ADR-058 Path Y). `extrudeFace` rebuilt the outline into side
 * faces and left the line threaded into nothing, its half-edges naming the
 * deleted face (validator rule 23, face liveness; every other rule passed).
 * The in-place translation moved only the outline, leaving the line
 * slanting off the moved face. Both now carry it (`FaceWires`): the
 * extrusion threads it into the cap at the same corner and moves its other
 * vertices with the cap; the translation moves them with the outline.
 */
import { describe, it, expect } from 'vitest';
import { Vector3, type Matrix4 } from '../math/linear';
import { HalfEdgeMesh, type Face, type Vertex } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { faceOfWire, wiresOfFace } from './FaceRegion.testutil';
import { addPolygonPrismShell } from './CuboidBuilder';
import { offsetSurface, OffsetSurgeryFallback } from './OffsetSurface';
import { FRAMES } from './ConcavePrismFixtures.testutil';
import { inFrame } from './InscribedThroughCut.testutil';
import { arcFromThreePoints } from '../math/ArcMath';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';

const counts = (mesh: HalfEdgeMesh) => [mesh.vertices.size, mesh.halfEdges.size / 2, mesh.faces.size];
/** Half-edges naming a face that is not in the mesh. */
const deadFaceRefs = (mesh: HalfEdgeMesh) =>
    [...mesh.halfEdges.values()].filter((h) => h.face && !mesh.faces.has(h.face.id)).length;
const strict = (mesh: HalfEdgeMesh) => validateMesh(mesh, '+1', {
    expectClosed: true, checkLoopMembership: true, checkRotationClosure: true,
});

describe('a line drawn on a face moves with the face when it is offset', () => {
    for (const frame of FRAMES) {
        const at = (x: number, y: number, z: number) => inFrame(frame, x, y, z);
        const up = new Vector3(0, 0, 1).transformDirection(frame.matrix as Matrix4);
        const tol = 1e-6 * frame.scale;
        const close = (a: Vector3, b: Vector3, label: string) =>
            expect(a.distanceTo(b) / frame.scale, label).toBeLessThan(1e-9);

        /** A 4 × 3 × 2 box with lines drawn on its top from corner (0, 0). */
        const box = (lines: [number, number][][]) => {
            const mesh = new HalfEdgeMesh();
            addPolygonPrismShell(mesh, [at(0, 0, 0), at(4, 0, 0), at(4, 3, 0), at(0, 3, 0)], 2 * frame.scale);
            const tips: Vertex[] = [];
            for (const chain of lines) {
                let from = mesh.findVertexAt(at(0, 0, 2), tol)!;
                for (const [x, y] of chain) {
                    const to = mesh.findVertexAt(at(x, y, 2), tol) ?? mesh.addVertex(at(x, y, 2));
                    sketchDrawSegment(mesh, from, to);
                    from = to;
                    tips.push(to);
                }
            }
            const height = (p: Vector3) => p.clone().sub(at(0, 0, 0)).dot(up) / frame.scale;
            const top = [...mesh.faces.values()].find((f) =>
                mesh.getFaceVertices(f, 'outer').every((v) => Math.abs(height(v.position) - 2) < 1e-9))!;
            expect(top, 'the top').toBeTruthy();
            if (lines.length > 0) {
                expect(wiresOfFace(mesh, top).length, 'the top carries the lines').toBeGreaterThan(0);
            }
            expect(strict(mesh)).toEqual([]);
            return { mesh, top, tips };
        };
        /** The face the line's segment into `tip` lies in (ADR-109 phase 4: a wire, read off the rings). */
        const hostOf = (mesh: HalfEdgeMesh, tip: Vertex): Face | null => {
            const h = [...mesh.halfEdges.values()].find((e) => e.vertex === tip);
            return h ? faceOfWire(mesh, h) : null;
        };

        describe(frame.name, () => {
            for (const distance of [0.5, -0.5]) {
                it(`extrudeFace by ${distance} carries a line to the cap`, () => {
                    const { mesh, top, tips } = box([[[1.5, 1]]]);
                    const start = tips[0].position.clone();
                    const out: { topFace?: Face; carriedVertices?: Vertex[] } = {};

                    mesh.extrudeFace(top, distance * frame.scale, out);

                    expect(counts(mesh)).toEqual([13, 21, 10]);
                    expect(deadFaceRefs(mesh)).toBe(0);
                    // Pushed in (d < 0), `extrudeFace` alone lays the side walls it sweeps on the walls
                    // beside the face, wound against them: rule 20 reads that as a fold
                    // (on by default since 2026-11-26). The push joins such walls
                    // (`grownFaceLaidOnFace`); this test reads the primitive, so rule 20
                    // is off here.
                    expect(validateMesh(mesh, undefined, { checkLoopMembership: true, checkRotationClosure: true, checkCoplanarFold: distance > 0 })).toEqual([]);
                    expect(out.carriedVertices).toEqual([tips[0]]);
                    close(tips[0].position, start.clone().addScaledVector(up, distance * frame.scale), 'the tip moved with the cap');
                    expect(hostOf(mesh, tips[0])).toBe(out.topFace);
                    // The line still hangs from the cap's corner.
                    const corner = mesh.findVertexAt(at(0, 0, 2 + distance), tol)!;
                    expect(mesh.findHalfEdge(corner, tips[0])).toBeTruthy();
                });
            }

            it('extrudeFace carries a line with a branch, and a second line from the same corner', () => {
                const { mesh, top, tips } = box([[[1, 0.5], [2, 1]], [[0.5, 2]]]);
                sketchDrawSegment(mesh, tips[0], mesh.addVertex(at(1.5, 0.2, 2)));
                const moved = [...mesh.vertices.values()].filter((v) =>
                    v.position.clone().sub(at(0, 0, 0)).dot(up) > 1.5 * frame.scale
                    && ![at(0, 0, 2), at(4, 0, 2), at(4, 3, 2), at(0, 3, 2)].some((c) => c.distanceTo(v.position) < tol));
                const starts = moved.map((v) => v.position.clone());
                const out: { topFace?: Face; carriedVertices?: Vertex[] } = {};

                mesh.extrudeFace(top, 0.5 * frame.scale, out);

                expect(deadFaceRefs(mesh)).toBe(0);
                expect(validateMesh(mesh, undefined, { checkLoopMembership: true, checkRotationClosure: true })).toEqual([]);
                expect(new Set(out.carriedVertices)).toEqual(new Set(moved));
                moved.forEach((v, i) => close(v.position, starts[i].clone().addScaledVector(up, 0.5 * frame.scale), 'moved'));
            });

            it('a tapered extrusion scales the line with the cap', () => {
                const { mesh, top, tips } = box([[[1.5, 1]]]);
                mesh.extrudeFace(top, 0.5 * frame.scale, undefined, 0.5);
                expect(deadFaceRefs(mesh)).toBe(0);
                expect(validateMesh(mesh, undefined, { checkLoopMembership: true })).toEqual([]);
                // Scaled by 0.5 about the top's center (2, 1.5), raised by 0.5.
                close(tips[0].position, at(1.75, 1.25, 2.5), 'the tip scaled with the cap');
            });

            for (const distance of [0.5, -0.5]) {
                it(`offsetSurface by ${distance} (in place) moves the line with the face`, () => {
                    const { mesh, top, tips } = box([[[1.5, 1]]]);
                    const start = tips[0].position.clone();

                    offsetSurface(mesh, top, distance * frame.scale, { expectClosed: true, componentSign: '+1' });

                    expect(counts(mesh)).toEqual([9, 13, 6]);
                    expect(strict(mesh)).toEqual([]);
                    close(tips[0].position, start.clone().addScaledVector(up, distance * frame.scale), 'the tip moved with the face');
                    expect(hostOf(mesh, tips[0])).toBe(top);
                });
            }

            it('offsetSurface refuses a curved line on the face (it does not move curves)', () => {
                // A flat sheet: at a box's corner an arc is threaded into a
                // side face (the closed-corner fan sort).
                const mesh = new HalfEdgeMesh();
                const c = [[0, 0], [4, 0], [4, 3], [0, 3]].map(([x, y]) => mesh.addVertex(at(x, y, 2)));
                for (let k = 0; k < 4; k++) sketchDrawSegment(mesh, c[k], c[(k + 1) % 4]);
                const sheet = [...mesh.faces.values()][0];
                const tip = mesh.addVertex(at(1.5, 1, 2));
                // Drawn straight, then bent: the line lies in the
                // sheet (a wire lying in it), and only its curve changes.
                const [wire] = sketchDrawSegment(mesh, c[0], tip);
                const arc = arcFromThreePoints(at(0, 0, 2), at(0.4, 0.9, 2), at(1.5, 1, 2))!;
                wire.curve = arc;
                wire.twin!.curve = arc;
                expect(faceOfWire(mesh, wire), 'the line is on the sheet').toBe(sheet);
                const before = JSON.stringify(mesh.toJSON());
                let thrown: unknown = null;
                try { offsetSurface(mesh, sheet, 0.5 * frame.scale); } catch (e) { thrown = e; }
                expect(thrown).toBeInstanceOf(OffsetSurgeryFallback);
                expect((thrown as OffsetSurgeryFallback).kind).toBe('face-wires');
                expect(JSON.stringify(mesh.toJSON())).toBe(before);
            });

            it('control: a line on a neighboring face stays where it is', () => {
                const { mesh, top } = box([[[1.5, 1]]]);
                const side = mesh.addVertex(at(1, 0, 1));
                sketchDrawSegment(mesh, mesh.findVertexAt(at(4, 0, 2), tol)!, side);
                const start = side.position.clone();
                mesh.extrudeFace(top, 0.5 * frame.scale);
                close(side.position, start, 'the side line did not move');
                expect(deadFaceRefs(mesh)).toBe(0);
            });
        });
    }
});
