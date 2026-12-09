// Regression for docs/limitations/retired/erasing-the-arcs-of-a-circle-that-crosses-a-face-edge-broke-a-face-loo.md
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../../math/linear';
import { HalfEdgeMesh } from '../HalfEdgeMesh';
import { validateMesh } from '../MeshValidator';
import { commitCircle } from '../../controller/DrawCommit';
import { eraseEdges } from '../../controller/EraseController';
import { sketchDrawSegment } from '../../arrangement/ArrangementFaceSync';

// ---------------------------------------------------------------------------
// Erasing the arcs of a circle that crosses a face edge broke a face loop
// (found 2026-10-02) — CLOSED 2026-10-02
// ---------------------------------------------------------------------------
describe('regression: erasing the arcs of a circle that crosses a face edge breaks a face loop — CLOSED 2026-10-02', () => {
    // A circle drawn across a rectangle's edge is three arcs, split again
    // where they cross the edge (five arcs; three faces: the rest of the
    // rectangle, the lens, the bulge). `eraseEdges` on those arcs left the
    // rectangle's `outerLoop` on a deleted half-edge, or an inner-loop
    // entry on one: the same-face branch of `eraseOne` spliced a dead-end
    // wire out without moving the host's loop anchors off it, and its
    // bridge route registered a wire cut loose from the boundary as an
    // inner ring of no area. (The arcs were not the cause: the lens has
    // four corners, so erasing one of its arcs is a coplanar merge, and
    // the lens's other arcs are then a wire chain in the merged face.)
    // Delete committed it unseen, because its scene graph snapshot command
    // named no `validationTarget`.
    //
    // Full matrix (all 120 orders, every subset, three frames, the anchor
    // cases one by one): a host test. Delete under the
    // W13 gate: a host test. Make Construction on the
    // same circle: a host test.
    const frames: { name: string; at: (x: number, y: number) => Vector3; n: Vector3 }[] = [
        { name: 'XY plane', at: (x, y) => new Vector3(x, y, 0), n: new Vector3(0, 0, 1) },
        (() => {
            const o = new Vector3(13.75, -6.25, 4.5);
            const u = new Vector3(0.62, 0.71, 0.33).normalize();
            const n = u.clone().cross(new Vector3(-0.4, 0.2, 0.9)).normalize();
            const v = n.clone().cross(u).normalize();
            return {
                name: 'tilted, off-origin plane',
                at: (x: number, y: number) => o.clone().addScaledVector(u, x).addScaledVector(v, y),
                n,
            };
        })(),
    ];

    for (const frame of frames) {
        const build = () => {
            const mesh = new HalfEdgeMesh();
            const vs = [frame.at(0, 0), frame.at(4, 0), frame.at(4, 3), frame.at(0, 3)].map((p) => mesh.addVertex(p));
            for (let i = 0; i < 4; i++) sketchDrawSegment(mesh, vs[i], vs[(i + 1) % 4]);
            const [face] = mesh.faces.values();
            commitCircle(mesh, face, frame.at(3.5, 1.5), 1, frame.n);
            const arcs = [...mesh.halfEdges.values()].filter((he) => he.curve.type === 'arc').map((he) => he.id);
            return { mesh, arcs };
        };

        it(`${frame.name}: the fixture is clean (V 9, E 11, F 3)`, () => {
            const { mesh } = build();
            expect([mesh.vertices.size, mesh.halfEdges.size / 2, mesh.faces.size]).toEqual([9, 11, 3]);
            expect(validateMesh(mesh, undefined, { checkCoplanarFold: true })).toEqual([]);
        });

        // Was `it.fails` until 2026-10-02.
        it(`${frame.name}: the erase leaves a valid mesh with no arc in it, and the rectangle back`, () => {
            const { mesh, arcs } = build();
            eraseEdges(mesh, new Set(arcs));
            expect(validateMesh(mesh)).toEqual([]);
            expect([...mesh.halfEdges.values()].some((he) => he.curve.type === 'arc')).toBe(false);
            expect([mesh.vertices.size, mesh.halfEdges.size / 2, mesh.faces.size]).toEqual([4, 4, 1]);
        });
    }
});