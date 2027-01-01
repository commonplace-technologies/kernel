/**
 * A sheet drawn through the point where four faces of a solid meet: a
 * rectangle through a quarter ring, across the ring's widest circle where
 * that circle's two arcs join. The sheet only touches two of the four faces
 * there, and the curve where it met one of them was 5e-9 long, both ends at
 * the corner. The imprint took it for a closed curve inside the sheet and
 * cut out a face of no area, so later pushes of the ring were refused
 * (fuzz hunt 9469d959f3).
 */
import { beforeAll, expect, it } from 'vitest';
import { draw, meshVerbContext, revolve } from '../kernelApi';
import { loadKernel } from '../kernelLoad';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';

beforeAll(() => loadKernel(), 120_000);

it('a sheet through the corner of four curved faces gets no face of no area', async () => {
    const mesh = new HalfEdgeMesh();
    const ctx = meshVerbContext(mesh);
    const disc = await draw.circle(ctx, { center: [1.75, 1, 0.25], radius: 0.25, normal: [0, 1, 0] });
    const ring = await revolve(ctx, {
        profile: { kind: 'face', faceId: disc.created.faces[0] },
        axis: { from: [1, 1, 0], to: [1, 1, 1] },
        degrees: 90,
    });
    expect(ring.ok).toBe(true);
    // Across the widest circle (radius 1 about the axis) at 30 degrees, where two of its arcs join.
    const corner = { x: 1 + Math.sqrt(0.75), y: 1.5, z: 0.25 };
    expect([...mesh.vertices.values()].some((v) => Math.hypot(v.position.x - corner.x, v.position.y - corner.y, v.position.z - corner.z) < 1e-9)).toBe(true);
    const sheet = await draw.rectangle(ctx, { corners: [[1.5, 1.5, 0], [3, 1.5, 0], [3, 1.5, 1.5], [1.5, 1.5, 1.5]] });
    expect(sheet.ok).toBe(true);
    for (const h of mesh.halfEdges.values()) expect(h.vertex.position.distanceTo(h.twin!.vertex.position)).toBeGreaterThan(1e-6);
    expect(validateMesh(mesh)).toEqual([]);
});
