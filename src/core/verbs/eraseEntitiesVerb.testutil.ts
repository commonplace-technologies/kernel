/**
 * Fixtures for the kernel `erase` tests: a box, a split rectangle, and
 * the ids the tests erase.
 * @internal
 */
import { expect } from 'vitest';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { draw, meshVerbContext } from '../kernelApi';
// (Loads the arrangement: a loop an edge closes is filled from it, ADR-080 W23.)
import '../arrangement/ArrangementFaceSync';

type P = [number, number, number];
const BOX = { base: { shape: 'rectangle' as const, corners: [[0, 0, 0], [2, 0, 0], [2, 1, 0], [0, 1, 0]] as [P, P, P, P] }, height: 3 };

/**
 * A 2 × 1 × 3 box.
 * @internal
 */
export async function box() {
    const mesh = new HalfEdgeMesh();
    expect((await draw.cuboid(meshVerbContext(mesh), BOX)).ok).toBe(true);
    return { mesh, ctx: meshVerbContext(mesh) };
}

/**
 * A 2 × 1 rectangle at z = 0 split by a chord from (1, 0) to (1, 1): two faces.
 * @internal
 */
export async function splitRectangle() {
    const mesh = new HalfEdgeMesh();
    const ctx = meshVerbContext(mesh);
    expect((await draw.rectangle(ctx, { corners: [[0, 0, 0], [2, 0, 0], [2, 1, 0], [0, 1, 0]] })).ok).toBe(true);
    expect((await draw.line(ctx, { points: [[1, 0, 0], [1, 1, 0]] })).ok).toBe(true);
    expect(mesh.faces.size).toBe(2);
    const chord = [...mesh.halfEdges.values()].find((h) =>
        Math.abs(h.twin!.vertex.position.x - 1) < 1e-9 && Math.abs(h.vertex.position.x - 1) < 1e-9)!;
    return { mesh, ctx: meshVerbContext(mesh), chordId: chord.id };
}

/**
 * The corner of the box at the origin.
 * @internal
 */
export const originCorner = (mesh: HalfEdgeMesh) => [...mesh.vertices.values()].find((v) => v.position.length() < 1e-9)!.id;
/**
 * A vertical edge of the box (two non-coplanar faces).
 * @internal
 */
export const verticalEdge = (mesh: HalfEdgeMesh) => [...mesh.halfEdges.values()].find((h) =>
    h.twin!.vertex.position.length() < 1e-9 && Math.abs(h.vertex.position.z - 3) < 1e-9)!.id;
/**
 * The box's top face.
 * @internal
 */
export const topFace = (mesh: HalfEdgeMesh) => [...mesh.faces.values()].find((f) =>
    mesh.getFaceVertices(f).every((v) => Math.abs(v.position.z - 3) < 1e-9))!.id;
