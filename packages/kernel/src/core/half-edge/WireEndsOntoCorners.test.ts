/**
 * A cut one solid carries to a corner and the other stops a hair short of is
 * laid on to that corner there too (`WireEndsOntoCorners.ts`).
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { addCuboidShell } from './CuboidBuilder';
import { HalfEdgeMesh, type HalfEdge } from './HalfEdgeMesh';
import { imprint } from './Imprint';
import { validateMesh } from './MeshValidator';
import { wireEndsOntoCorners } from './WireEndsOntoCorners';

// Far wider than the imprint's own weld, which joins an end to a corner it can reach.
const TOL = 1e-3;
const FROM = new Vector3(0.5, 0, 1), CORNER = new Vector3(1, 1, 1), NEXT = new Vector3(0, 1, 1);

/** A unit cube with a cut across its top from `FROM` toward `CORNER`, `short` of it. */
function cut(short: number): { mesh: HalfEdgeMesh; seam: HalfEdge; rim: HalfEdge } {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
    const top = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f).every((v) => v.position.z === 1))!;
    const end = CORNER.clone().addScaledVector(FROM.clone().sub(CORNER).normalize(), short);
    imprint(mesh, [{ curve: { type: 'line' }, start: FROM.clone(), end }], [top]);
    const edge = (p: Vector3, q: Vector3) => [...mesh.halfEdges.values()].find((h) => h.twin && h.twin.vertex.position.distanceTo(p) < TOL / 100 && h.vertex.position.distanceTo(q) < TOL / 100)!;
    return { mesh, seam: edge(FROM, end), rim: edge(CORNER, NEXT) };
}

describe('wireEndsOntoCorners', () => {
    it('lays the cut on to the corner its partner ends at', () => {
        const a = cut(0), b = cut(1.5 * TOL);
        expect([a.mesh.faces.size, b.mesh.faces.size]).toEqual([7, 6]);
        expect(wireEndsOntoCorners(a.mesh, b.mesh, [{ a: a.seam, b: b.seam }, { a: a.rim, b: b.rim }], TOL)).toBe(1);
        expect(b.mesh.faces.size).toBe(7);
        expect([b.mesh.vertices.size, b.mesh.halfEdges.size]).toEqual([a.mesh.vertices.size, a.mesh.halfEdges.size]);
        expect(validateMesh(b.mesh, undefined, { expectClosed: true })).toEqual([]);
    });

    it('leaves a cut that ends farther from the corner', () => {
        const a = cut(0), b = cut(10 * TOL);
        expect(wireEndsOntoCorners(a.mesh, b.mesh, [{ a: a.seam, b: b.seam }, { a: a.rim, b: b.rim }], TOL)).toBe(0);
        expect(b.mesh.faces.size).toBe(6);
    });

    it('leaves a cut no pair of seams says ends at a corner', () => {
        const a = cut(0), b = cut(1.5 * TOL);
        expect(wireEndsOntoCorners(a.mesh, b.mesh, [{ a: a.seam, b: b.seam }], TOL)).toBe(0);
        expect(b.mesh.faces.size).toBe(6);
    });
});
