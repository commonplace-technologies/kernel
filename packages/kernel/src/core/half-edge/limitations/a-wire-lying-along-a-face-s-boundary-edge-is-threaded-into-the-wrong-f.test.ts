// Regression for docs/limitations/retired/a-wire-lying-along-a-face-s-boundary-edge-is-threaded-into-the-wrong-f.md
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../../math/linear';
import { HalfEdgeMesh, type Vertex } from '../HalfEdgeMesh';
import { validateMesh } from '../MeshValidator';
import { addCuboidShell } from '../CuboidBuilder';
import { isDetachedWire } from '../VertexRing';
import { kernelLine } from '../KernelLine.testutil';

// ---------------------------------------------------------------------------
// A wire lying along a face's boundary edge is threaded into the wrong face
// by the next draw from its corner (found 2026-10-02)
// ---------------------------------------------------------------------------
describe("regression: a wire lying along a face's boundary edge was threaded into the wrong face by the next draw from its corner (found 2026-10-02) — CLOSED 2026-10-04", () => {
    // CLOSED by ADR-109 phase 4: the wire is detached (in the vertex rings,
    // in no face loop), so the next draw from the corner has no threading
    // to put it in, and the corner's two edges in one direction no longer
    // reach a face loop through the fan sort.
    // The kernel takes an edge from a solid's corner to a loose vertex that
    // sits ON one of the corner's own edges: it does not split that edge,
    // it lays a dead-end wire over it, inside the top face (validator-
    // clean). The corner's fan then has two edges in one direction, which
    // the legacy fan sort cannot order (the coincident-direction
    // family). The next edge drawn from that corner threads the wire into
    // the SIDE face's loop while it still names the top face.
    //
    // The tools do not make this state at ordinary distances: they weld a
    // click on an edge to the edge (`resolveDrawVertex` splits it). It is
    // reached inside the weld band's near-coincident margin under exact
    // topology (`ExactTopologyScaleFuzz.test.ts`, seed 8593607), and in
    // the app the W13 gate refuses the corrupting draw.
    //
    // No erase is involved. The seed surfaced on 2026-10-02 because the
    // erase before the draw stopped killing the top face.
    // `addCuboidShell` is axis-aligned; the defect is combinatorial (two
    // fan edges in one direction), so one frame is enough to pin it.
    const at = (x: number, y: number, z: number) => new Vector3(x, y, z);
    {
        for (const length of [4e-5, 0.1]) {
            const build = () => {
                const mesh = new HalfEdgeMesh();
                addCuboidShell(mesh, { min: at(0.1, 0.1, 0), max: at(0.9, 1.2, 1) });
                const corner = mesh.findVertexAt(at(0.9, 1.2, 1), 1e-9)!;
                const onEdge = mesh.addVertex(at(0.9, 1.2 - length, 1));
                const [wire] = kernelLine(mesh, corner, onEdge);
                return { mesh, corner, wire };
            };
            const drawFromCorner = (mesh: HalfEdgeMesh, corner: Vertex) =>
                kernelLine(mesh, corner, mesh.addVertex(at(0.3, 0.8, 1)));

            it(`wire ${length}: the wire over the edge is accepted, clean, and a detached wire`, () => {
                const { mesh, wire } = build();
                expect([mesh.vertices.size, mesh.halfEdges.size / 2, mesh.faces.size]).toEqual([9, 13, 6]);
                expect(isDetachedWire(wire)).toBe(true);
                expect(validateMesh(mesh)).toEqual([]);
            });

            // Was `it.fails` until 2026-10-04 (ADR-109 phase 4).
            it(`wire ${length}: the draw from the corner leaves a valid mesh`, () => {
                const { mesh, corner } = build();
                drawFromCorner(mesh, corner);
                expect(validateMesh(mesh)).toEqual([]);
            });
        }

        it(`control — with no wire on the edge the same draw is clean`, () => {
            const mesh = new HalfEdgeMesh();
            addCuboidShell(mesh, { min: at(0.1, 0.1, 0), max: at(0.9, 1.2, 1) });
            const corner = mesh.findVertexAt(at(0.9, 1.2, 1), 1e-9)!;
            kernelLine(mesh, corner, mesh.addVertex(at(0.3, 0.8, 1)));
            expect(validateMesh(mesh)).toEqual([]);
        });
    }
});