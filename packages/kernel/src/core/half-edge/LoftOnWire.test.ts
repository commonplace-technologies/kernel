/**
 * `loftBetweenEdges` and the rails it is given (the tool fuzzer's
 * `offset-overlap-null-label` and `offset-repeated-radial-ring`, ADR-018
 * Phase 3c).
 *
 * - A wire lying in a face (a slit) has both halves face-less, but it is
 *   not a free rail: the face's region runs along both its sides.
 *   `FaceRegion.faceHoldingWire` names that face, and the loft refuses the
 *   rail (it used to thread it into the fin, leaving the host's loop with
 *   a half-edge labeled `null`).
 * - A half-edge kept across a snapshot restore (`fromJSON` builds every
 *   object anew) has a live id but is not the mesh's: the loft refuses it
 *   (it used to join the fin onto the edge through rings naming
 *   half-edges no longer in the mesh).
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type HalfEdge, type Vertex } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { faceHoldingWire } from './FaceRegion';
import { isDetachedWire } from './VertexRing';
import { addOrientedCuboidShell } from './CuboidBuilder';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';
import { resolveDrawVertex } from '../controller/DrawCommit';

const v3 = (x: number, y: number, z: number) => new Vector3(x, y, z);

function draw(mesh: HalfEdgeMesh, a: Vector3, b: Vector3): HalfEdge[] {
    const v1 = resolveDrawVertex(mesh, a);
    const v2 = resolveDrawVertex(mesh, b);
    return sketchDrawSegment(mesh, v1, v2);
}

/** A 4 × 4 square on the ground with a two-segment slit from its corner (0, 0) into it. */
function squareWithSlit(): { mesh: HalfEdgeMesh; slit: HalfEdge[] } {
    const mesh = new HalfEdgeMesh();
    const corners = [v3(0, 0, 0), v3(4, 0, 0), v3(4, 4, 0), v3(0, 4, 0)];
    for (let i = 0; i < 4; i++) draw(mesh, corners[i], corners[(i + 1) % 4]);
    expect(mesh.faces.size).toBe(1);
    const slit = [...draw(mesh, v3(0, 0, 0), v3(1.5, 1, 0)), ...draw(mesh, v3(1.5, 1, 0), v3(2.5, 1.5, 0))];
    expect(slit.length).toBe(2);
    for (const h of slit) expect(isDetachedWire(h)).toBe(true);
    expect(validateMesh(mesh)).toEqual([]);
    return { mesh, slit };
}

/** A free copy of `h` lifted by `dz`, as the Offset fin authors it. */
function liftedCopy(mesh: HalfEdgeMesh, h: HalfEdge, dz: number): HalfEdge {
    const a: Vertex = mesh.addVertex(h.twin!.vertex.position.clone().add(v3(0, 0, dz)));
    const copy = mesh.makeEdgeVertex(a, h.vertex.position.clone().add(v3(0, 0, dz))).edge;
    // Anti-parallel to `h`, so the quad is not a bow-tie.
    return copy.twin!;
}

describe('faceHoldingWire', () => {
    it('names the face a slit lies in, for every segment of the slit', () => {
        const { mesh, slit } = squareWithSlit();
        const [face] = [...mesh.faces.values()];
        for (const h of slit) {
            expect(faceHoldingWire(mesh, h)).toBe(face);
            expect(faceHoldingWire(mesh, h.twin!)).toBe(face);
        }
    });

    it('is null for a free polyline and for a half-edge of a face loop', () => {
        const { mesh } = squareWithSlit();
        const [free] = draw(mesh, v3(10, 0, 0), v3(12, 1, 0));
        expect(faceHoldingWire(mesh, free)).toBeNull();
        const [face] = [...mesh.faces.values()].filter((f) => f.outerLoop);
        expect(faceHoldingWire(mesh, face.outerLoop!)).toBeNull();
    });
});

describe('loftBetweenEdges refuses a rail that is not free', () => {
    it('a slit (a wire lying in a face): null, the mesh untouched', () => {
        const { mesh, slit } = squareWithSlit();
        for (const h of slit) {
            const copy = liftedCopy(mesh, h, 2);
            const before = JSON.stringify(mesh.toJSON());
            expect(mesh.loftBetweenEdges(h, copy)).toBeNull();
            expect(JSON.stringify(mesh.toJSON())).toBe(before);
        }
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('a free wire still lofts', () => {
        const mesh = new HalfEdgeMesh();
        const [free] = draw(mesh, v3(0, 0, 0), v3(2, 0, 0));
        const face = mesh.loftBetweenEdges(free, liftedCopy(mesh, free, 1));
        expect(face).not.toBeNull();
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('a half-edge kept across a snapshot restore: null, the mesh untouched', () => {
        const mesh = new HalfEdgeMesh();
        addOrientedCuboidShell(mesh, [v3(0, 0, 0), v3(2, 0, 0), v3(2, 2, 0), v3(0, 2, 0)], 2);
        const edge = [...mesh.halfEdges.values()].find((h) => h.face && h.twin?.face)!;
        // A refused commit's rollback: every object is built anew.
        mesh.fromJSON(mesh.toJSON());
        expect(mesh.halfEdges.has(edge.id)).toBe(true);
        expect(mesh.halfEdges.get(edge.id) === edge).toBe(false);
        const stale = edge;
        const live = mesh.halfEdges.get(edge.id)!;
        const copy = liftedCopy(mesh, live, 5);
        const before = JSON.stringify(mesh.toJSON());
        expect(mesh.loftBetweenEdges(stale, copy)).toBeNull();
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
        expect(validateMesh(mesh)).toEqual([]);
    });
});
