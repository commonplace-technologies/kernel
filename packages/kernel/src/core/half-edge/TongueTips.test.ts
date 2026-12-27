/**
 * The tip of a tongue no wider than the band of the corner the other solid
 * has there: cut off, its two sides one edge (`TongueTips.ts`).
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { addCuboidShell, addPolygonPrismShell } from './CuboidBuilder';
import { HalfEdgeMesh, type HalfEdge, type Vertex } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { cutTongueTips } from './TongueTips';

const TOL = 1e-6;

/** A prism whose top is a tongue, `width` wide where its tip of `length` starts; the tip's two sides. */
function tongue(width: number, length: number): { mesh: HalfEdgeMesh; lonely: HalfEdge; paired: HalfEdge } {
    const mesh = new HalfEdgeMesh();
    addPolygonPrismShell(mesh, [[-0.05, 0], [0.05, 0], [width / 2, 0.8], [0, 0.8 + length], [-width / 2, 0.8]].map(([x, y]) => new Vector3(x, y, 0)), 1);
    const top = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f).every((v) => v.position.z === 1))!;
    const point = (v: Vertex) => v.position.y > 0.8 + length / 2;
    const loop = mesh.getFaceHalfEdges(top);
    return { mesh, lonely: loop.find((h) => point(h.vertex))!, paired: loop.find((h) => point(h.twin!.vertex))! };
}

/** A partnered seam of the other solid, ending at the one corner it has where the tip starts. */
function seamToCorner(): HalfEdge {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: new Vector3(0, 0.8, 1), max: new Vector3(1, 1.8, 2) });
    return [...mesh.halfEdges.values()].find((h) => h.vertex.position.distanceTo(new Vector3(0, 0.8, 1)) === 0)!;
}

describe('cutTongueTips', () => {
    it('cuts the tip off and leaves one edge', () => {
        const { mesh, lonely, paired } = tongue(TOL, 3 * TOL), before = [mesh.vertices.size, mesh.halfEdges.size];
        expect(cutTongueTips(mesh, [lonely], [paired], [seamToCorner()], TOL)).toBe(1);
        // The chord's two ends are one, and the tip's two sides.
        expect([mesh.vertices.size, mesh.halfEdges.size]).toEqual([before[0] - 1, before[1] - 2]);
        expect(mesh.faces.size).toBe(7);
        expect(mesh.halfEdges.get(paired.id)).toBe(paired);
        expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);
    });

    it.each([['a tip wider than the band', 10 * TOL, 100 * TOL], ['one no longer than it is wide', TOL, TOL / 2]])('leaves %s', (_, width, length) => {
        const { mesh, lonely, paired } = tongue(width, length);
        expect(cutTongueTips(mesh, [lonely], [paired], [seamToCorner()], TOL)).toBe(0);
        expect(mesh.faces.size).toBe(7);
    });
});
