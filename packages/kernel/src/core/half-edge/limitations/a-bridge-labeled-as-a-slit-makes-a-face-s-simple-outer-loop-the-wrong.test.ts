// Regression for docs/limitations/retired/a-bridge-labeled-as-a-slit-makes-a-face-s-simple-outer-loop-the-wrong.md
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../../math/linear';
import { HalfEdgeMesh } from '../HalfEdgeMesh';
import { validateMesh } from '../MeshValidator';
import { addCuboidShell } from '../CuboidBuilder';
import { isDetachedWire } from '../VertexRing';
import { faceOfWire, outerRegionCycle } from '../FaceRegion.testutil';
import { sketchDrawSegment } from '../../arrangement/ArrangementFaceSync';

// ---------------------------------------------------------------------------
// Limitation: a bridge labeled as a slit made a face's simple outer loop
// the wrong polygon (found 2026-10-02) — CLOSED 2026-10-04
// ---------------------------------------------------------------------------
//
// The limitations list: "A bridge labeled as a slit makes a face's simple outer loop
// the wrong polygon".
//
// ADR-058 Path Y labels a wire threaded into a face's loop and filters it
// out of the simple view. For a wire that dangles, what is left is the
// face's boundary. For a BRIDGE (the one edge joining the outline to an
// island: a rectangle drawn in a face, then a line from the face's corner
// to the rectangle's) what is left is the outline and the island's ring
// strung together with two edges that are not in the mesh. The viewport
// fill and the composer's converter both read that view.
//
// CLOSED by ADR-109 phase 4 (Path Y retired): the bridge is a detached
// wire, the island stays an inner loop, and the outer loop is the outline.
// The face is the outline less its holes, which is the area the face's
// traced region cycle encloses (outline, bridge out, island, bridge back).
describe('regression: a bridge labeled as a slit made the simple outer loop the wrong polygon (found 2026-10-02) — CLOSED 2026-10-04', () => {
    const twiceArea = (ps: Vector3[]) => {
        let twice = 0;
        for (let i = 0; i < ps.length; i++) {
            const a = ps[i], b = ps[(i + 1) % ps.length];
            twice += a.x * b.y - b.x * a.y;
        }
        return twice;
    };
    /**
     * [area of the outer loop less the holes, area the traced region cycle
     * encloses] of the face around the island (the largest at height `z`).
     */
    const around = (mesh: HalfEdgeMesh, z: number) => {
        let best: [number, number] = [0, 0];
        for (const face of mesh.faces.values()) {
            const traced = outerRegionCycle(mesh, face).map((h) => h.vertex.position);
            if (!traced.every((p) => Math.abs(p.z - z) < 1e-9)) continue;
            const enclosed = twiceArea(traced) / 2;
            if (enclosed > best[1]) {
                let simple = twiceArea(mesh.getFaceVertices(face, 'outer').map((v) => v.position)) / 2;
                for (let k = 0; k < face.innerLoops.length; k++) {
                    simple -= Math.abs(twiceArea(mesh.getFaceVertices(face, k).map((v) => v.position)) / 2);
                }
                best = [simple, enclosed];
            }
        }
        return best;
    };
    const weld = (mesh: HalfEdgeMesh, x: number, y: number, z: number) => {
        const p = new Vector3(x, y, z);
        return mesh.findVertexAt(p, 1e-6) ?? mesh.addVertex(p);
    };
    /** A rectangle on a 5 × 4 cuboid top, then a line from the top's corner to the rectangle's (arrangement route). */
    const arrangementBridge = () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(0, 1, 0), max: new Vector3(5, 5, 1) });
        const rect = [[1, 2], [3, 2], [3, 3], [1, 3]];
        for (let k = 0; k < 4; k++) {
            const [a, b] = [rect[k], rect[(k + 1) % 4]];
            sketchDrawSegment(mesh, weld(mesh, a[0], a[1], 1), weld(mesh, b[0], b[1], 1));
        }
        sketchDrawSegment(mesh, weld(mesh, 3, 2, 1), weld(mesh, 5, 1, 1));
        return mesh;
    };
    /** A stem from a 4 × 3 sheet's corner, then a rectangle closed on its tip (legacy route, z = 1). */
    const legacyBridge = () => {
        const mesh = new HalfEdgeMesh();
        const draw = (a: number[], b: number[]) =>
            sketchDrawSegment(mesh, weld(mesh, a[0], a[1], 1), weld(mesh, b[0], b[1], 1));
        const ring = [[0, 0], [4, 0], [4, 3], [0, 3]];
        for (let k = 0; k < 4; k++) draw(ring[k], ring[(k + 1) % 4]);
        draw([0, 0], [2, 1]);
        const rect = [[2, 1], [3, 1], [3, 2], [2, 2]];
        for (let k = 0; k < 4; k++) draw(rect[k], rect[(k + 1) % 4]);
        return mesh;
    };

    // Both were `it.fails` until 2026-10-04 (ADR-109 phase 4).
    it('gives the face around the island its outline as the outer loop, the island as a hole (arrangement route)', () => {
        const [simple, enclosed] = around(arrangementBridge(), 1);
        expect(simple).toBeCloseTo(enclosed, 9);
    });

    it('gives the face around the island its outline as the outer loop, the island as a hole (legacy route)', () => {
        const [simple, enclosed] = around(legacyBridge(), 1);
        expect(simple).toBeCloseTo(enclosed, 9);
    });

    it('the meshes are valid, the bridge is a wire in the face, and the regions enclose the right areas', () => {
        const a = arrangementBridge();
        expect(validateMesh(a, undefined, { checkLoopMembership: true })).toEqual([]);
        expect(around(a, 1)[1]).toBeCloseTo(5 * 4 - 2, 9);
        const l = legacyBridge();
        expect(validateMesh(l, undefined, { checkLoopMembership: true })).toEqual([]);
        expect([l.vertices.size, l.halfEdges.size / 2, l.faces.size]).toEqual([8, 9, 2]);
        expect(around(l, 1)[1]).toBeCloseTo(4 * 3 - 1, 9);
        for (const mesh of [a, l]) {
            const wires = [...mesh.halfEdges.values()].filter(isDetachedWire);
            expect(wires).toHaveLength(2);
            const host = faceOfWire(mesh, wires[0]);
            expect(host).not.toBeNull();
            expect(host!.innerLoops).toHaveLength(1);
        }
    });
});