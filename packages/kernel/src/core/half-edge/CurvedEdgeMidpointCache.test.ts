/**
 * `CurvedEdgeOps.halfEdgeCurveMidpoint` keeps a self-contained curve's
 * midpoint by the curve's value and the way the half-edge walks it: a
 * copy of the mesh (new curve objects, the same numbers) reads the same
 * point to the bit, each half of the edge its own, and a curve with
 * other numbers its own.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type HalfEdge } from './HalfEdgeMesh';
import type { RationalBezierCubic } from './EdgeCurve';
import { halfEdgeCurveMidpoint } from './CurvedEdgeOps';

function wire(lift: number): { mesh: HalfEdgeMesh; he: HalfEdge } {
    const mesh = new HalfEdgeMesh();
    const a = mesh.addVertex(new Vector3(0, 0, 0)), b = mesh.addVertex(new Vector3(4, 0, 0));
    const curve: RationalBezierCubic = {
        type: 'rational-bezier-cubic',
        controls: [new Vector3(0, 0, 0), new Vector3(0.5, 3, lift), new Vector3(3, 1, 0), new Vector3(4, 0, 0)],
        weights: [1, 2.5, 0.6, 1],
    };
    return { mesh, he: mesh.makeRationalBezierEdge(a, b, curve) };
}

/** A point's numbers, compared to the bit. */
const bits = (p: Vector3 | null) => (p ? [p.x, p.y, p.z] : null);

describe('curved-edge midpoint kept by value', () => {
    it('a copy reads the same point; each half its own; other numbers their own', () => {
        const { mesh, he } = wire(0.7);
        const m = halfEdgeCurveMidpoint(he, mesh), mt = halfEdgeCurveMidpoint(he.twin!, mesh);
        expect(m).not.toBeNull();
        expect(mt).not.toBeNull();
        // The same point by arc length from either end, read along each half's own walk.
        expect(m!.distanceTo(mt!)).toBeLessThan(1e-9);

        const copy = new HalfEdgeMesh();
        copy.fromJSON(mesh.toJSON());
        const ch = copy.halfEdges.get(he.id)!;
        expect(ch.curve).not.toBe(he.curve);
        expect(bits(halfEdgeCurveMidpoint(ch, copy))).toEqual(bits(m));
        expect(bits(halfEdgeCurveMidpoint(ch.twin!, copy))).toEqual(bits(mt));

        // A returned point is the caller's: changing it changes no later answer.
        halfEdgeCurveMidpoint(ch, copy)!.set(9, 9, 9);
        expect(bits(halfEdgeCurveMidpoint(he, mesh))).toEqual(bits(m));

        const other = wire(0.8);
        const mo = halfEdgeCurveMidpoint(other.he, other.mesh)!;
        expect(mo.distanceTo(m!)).toBeGreaterThan(1e-3);
    });
});
