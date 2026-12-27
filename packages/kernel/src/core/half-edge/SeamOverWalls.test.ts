/**
 * A tolerant seam over walls narrower than it is long: laid across each of
 * them, corner to corner, and split where it crosses the edges between them
 * (`SeamOverWalls.ts`).
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { addPolygonPrismShell } from './CuboidBuilder';
import { HalfEdgeMesh, type HalfEdge } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { laySeamsOverWalls } from './SeamOverWalls';

const HEIGHT = 0.1, BAND = 0.01;

/** A prism with two narrow walls in front, meeting `bulge` out from the line between their far edges. */
function narrowWalls(bulge: number): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    addPolygonPrismShell(mesh, [[0, 0], [1, 0], [1.1, -bulge], [1.2, 0], [3, 1], [0, 1]].map(([x, y]) => new Vector3(x, y, 0)), HEIGHT);
    return mesh;
}

/** A solid with one edge from the foot of the first wall to the head of the second, held to `tolerance`. */
function seamAcross(tolerance: number | undefined): { mesh: HalfEdgeMesh; seam: HalfEdge } {
    const mesh = new HalfEdgeMesh(), from = new Vector3(1, 0, 0), to = new Vector3(1.2, 0, HEIGHT);
    addPolygonPrismShell(mesh, [from, to, new Vector3(1, 0, HEIGHT)], 1);
    const seam = [...mesh.halfEdges.values()].find((h) => h.vertex.position.distanceTo(to) < 1e-12 && h.twin!.vertex.position.distanceTo(from) < 1e-12)!;
    seam.tol = seam.twin!.tol = tolerance;
    return { mesh, seam };
}

describe('laySeamsOverWalls', () => {
    it('lays a tolerant seam across both walls, and splits it at the edge between them', () => {
        const mesh = narrowWalls(BAND / 2), other = seamAcross(BAND);
        const faces = mesh.faces.size, edges = other.mesh.halfEdges.size;
        expect(laySeamsOverWalls(mesh, other.mesh, [other.seam], 1e-6)).toBe(1);
        expect(mesh.faces.size).toBe(faces + 2);
        expect(other.mesh.halfEdges.size).toBe(edges + 2);
        expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);
        const crossing = [...mesh.vertices.values()].find((v) => v.position.z > 0 && v.position.z < HEIGHT)!;
        expect(crossing.position.distanceTo(new Vector3(1.1, -BAND / 2, HEIGHT / 2))).toBeLessThan(1e-3);
    });

    it.each([['an exact seam', undefined, BAND / 2], ['walls the seam passes farther from than its tolerance', BAND, 5 * BAND]])('leaves %s', (_, tolerance, bulge) => {
        const mesh = narrowWalls(bulge), other = seamAcross(tolerance), faces = mesh.faces.size;
        expect(laySeamsOverWalls(mesh, other.mesh, [other.seam], 1e-6)).toBe(0);
        expect(mesh.faces.size).toBe(faces);
    });
});
