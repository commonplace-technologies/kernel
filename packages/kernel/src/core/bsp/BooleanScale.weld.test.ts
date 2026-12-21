/**
 * ADR-126 D7: the BSP fallback welds at the largest operand tolerance
 * where that is wider than its band (`bspWeld`); exact operands keep the
 * band, bit for bit.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { booleanChord, bspWeld, withBooleanScale } from './BooleanScale';
import { meshDifference } from './MeshBoolean';

function box(min: [number, number, number], max: [number, number, number]): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    addCuboidShell(m, { min: new Vector3(...min), max: new Vector3(...max) });
    return m;
}

describe('bspWeld (ADR-126 D7)', () => {
    it('is the band for exact operands', () => {
        const a = box([0, 0, 0], [1, 1, 1]), b = box([0.5, -1, -1], [2, 2, 2]);
        withBooleanScale([a, b], () => expect(bspWeld(a, b)).toBe(booleanChord()));
    });

    it('is the largest edge or vertex tolerance of either operand where wider', () => {
        const a = box([0, 0, 0], [1, 1, 1]), b = box([0.5, -1, -1], [2, 2, 2]);
        const h = [...a.halfEdges.values()][0];
        h.tol = h.twin!.tol = 3e-5;
        [...b.vertices.values()][0].tol = 4e-5;
        withBooleanScale([a, b], () => expect(bspWeld(a, b)).toBe(4e-5));
    });

    it('a difference on an operand with a tolerant edge still closes', () => {
        const a = box([0, 0, 0], [1, 1, 1]), b = box([0.5, -1, -1], [2, 2, 2]);
        for (const h of a.halfEdges.values()) if (h.vertex.position.x === 0 && h.twin!.vertex.position.x === 0) h.tol = 2e-5;
        const r = meshDifference(a, b);
        expect(r.ok).toBe(true);
    });

    it('welds at the band first: one loose edge does not collapse a thin part elsewhere', () => {
        // A plate 1e-5 thick with one edge 2e-5 loose: welded at 2e-5 its
        // two faces would meet (NIST CTC 02 AP203's box subtract: 236
        // edges open at its 1.9e-5, closed at the band).
        const a = box([0, 0, 0], [1, 1, 1e-5]), b = box([0.5, -1, -1], [2, 2, 2]);
        const h = [...a.halfEdges.values()].find((x) => x.vertex.position.x === 0 && x.twin!.vertex.position.x === 0)!;
        h.tol = h.twin!.tol = 2e-5;
        withBooleanScale([a, b], () => expect(bspWeld(a, b)).toBe(2e-5));
        expect(meshDifference(a, b).ok).toBe(true);
    });
});
