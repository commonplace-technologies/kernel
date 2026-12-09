/**
 * A provisional lid (`Face.lid`) taken out so a new edge can close a loop
 * through its edges is put back when the loop does not close
 * (`reorientSheetsToClose`). It used to be put back by face detection from
 * one of its half-edges; with its edges wires for the moment, the ring walk
 * from that half need not come back round the lid's loop, and the lid was
 * lost: a face gone from a draw that closed nothing.
 *
 * Found by a sweep of random edge orders of a hand-drawn octahedron
 * (2026-11-25): the eleventh line, 2–3, took out the lid 3-5-1-4 for the
 * loop 2-3-5 and closed nothing.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { kernelLine } from './KernelLine.testutil';
import { FRAMES, OCTAHEDRON, type Edge } from './HandDrawnSolids.testutil';

const ORDER: Edge[] = [[2, 5], [0, 3], [4, 1], [1, 5], [3, 5], [4, 2], [0, 1], [0, 4], [5, 0], [4, 3], [2, 3], [1, 2]];

describe('a lid taken out for a loop that does not close is put back', () => {
    it.each(FRAMES)('octahedron, $name: no draw loses a face it did not replace', (frame) => {
        const mesh = new HalfEdgeMesh();
        const vs = OCTAHEDRON.points.map((p) => mesh.addVertex(new Vector3(p[0], p[1], p[2]).applyMatrix4(frame.m)));
        for (const [a, b] of ORDER) {
            const lids = [...mesh.faces.values()].filter((f) => f.lid).map((f) => ({ f, loop: mesh.getFaceHalfEdges(f) }));
            kernelLine(mesh, vs[a], vs[b]);
            // Each lid is still there, or a face now holds every half-edge of its loop.
            for (const { f, loop } of lids) {
                expect(mesh.faces.has(f.id) || loop.every((h) => h.face !== null), `${a}-${b}: lid ${f.id}`).toBe(true);
            }
            expect(validateMesh(mesh), `${a}-${b}`).toEqual([]);
        }
    });
});
