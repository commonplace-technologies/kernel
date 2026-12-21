// Regression for docs/limitations/retired/a-wire-drawn-across-an-open-shell-s-opening-from-a-corner-was-threaded.md
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../../math/linear';
import { HalfEdgeMesh } from '../HalfEdgeMesh';
import { validateMesh } from '../MeshValidator';
import { addCuboidShell } from '../CuboidBuilder';
import { sketchDrawSegment } from '../../arrangement/ArrangementFaceSync';

// ---------------------------------------------------------------------------
// RETIRED 2026-10-02: a wire drawn across an open shell's opening from a
// corner was threaded into a side face
// ---------------------------------------------------------------------------
//
// The limitations list: "A wire drawn across an open shell's
// opening from a corner was threaded into a side face".
//
// A box with its top deleted, then a line from a top corner to a point in
// the middle of a top edge. At both ends the fan is open and its
// face-bound darts span no plane (they leave it at the corner, lie on one
// line at the midpoint), so the flat-fan sort declined and the
// tangent-plane sort put the wire in a side face's sector; the slit pass
// then labeled it and the whole open rim as slits of that face, and
// nothing capped the opening. `sortNonCoplanarOpenFan` reads such a fan's
// order off the face labels and puts the wire in the gap. Matrix:
// `OpenFanCorner.test.ts`.
describe('regression: a wire drawn across an open shell\'s opening from a corner was threaded into a side face — CLOSED 2026-10-02', () => {
    const openBox = (scale: number, origin: Vector3) => {
        const mesh = new HalfEdgeMesh();
        const at = (x: number, y: number, z: number) => origin.clone().add(new Vector3(x, y, z).multiplyScalar(scale));
        addCuboidShell(mesh, { min: at(0, 0, 0), max: at(4, 3, 2) });
        const top = [...mesh.faces.values()].find((f) =>
            mesh.getFaceVertices(f).every((v) => Math.abs(v.position.z - at(0, 0, 2).z) < 1e-9 * scale))!;
        mesh.deleteEntities(new Set([top.id]));
        const mid = mesh.splitEdgesBySegment(at(2, 2.5, 2), at(2, 3.5, 2))[0];
        const corner = mesh.findVertexAt(at(0, 0, 2), 1e-6 * scale)!;
        return { mesh, corner, mid };
    };
    const FRAMES: [string, number, Vector3][] = [
        ['at the origin', 1, new Vector3()],
        ['off-origin, building scale', 40, new Vector3(1375, -625, 450)],
    ];

    it('the line caps the opening with two faces and leaves no edge with one face on both sides', () => {
        for (const [frame, scale, origin] of FRAMES) {
            const { mesh, corner, mid } = openBox(scale, origin);
            sketchDrawSegment(mesh, corner, mid);
            expect([mesh.vertices.size, mesh.halfEdges.size / 2, mesh.faces.size], frame).toEqual([9, 14, 7]);
            expect([...mesh.halfEdges.values()].filter((h) => h.face !== null && h.twin?.face === h.face), frame).toHaveLength(0);
            expect(validateMesh(mesh, '+1', { expectClosed: true, checkLoopMembership: true }), frame).toEqual([]);
        }
    });

    it('control: corner to corner caps the opening with two triangles', () => {
        const { mesh, corner } = openBox(1, new Vector3());
        sketchDrawSegment(mesh, corner, mesh.findVertexAt(new Vector3(4, 3, 2), 1e-6)!);
        expect(mesh.faces.size).toBe(7);
        expect([...mesh.halfEdges.values()].filter((h) => h.face !== null && h.twin?.face === h.face)).toHaveLength(0);
    });
});