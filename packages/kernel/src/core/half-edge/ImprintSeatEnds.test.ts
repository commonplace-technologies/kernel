/**
 * Bézier ends put on their vertices after the solid imprint's cuts (ABC
 * 0007 00075319: a cubic a few rounding steps from its vertices, past rule
 * 31's band, refused the push as `imprint:invalid`).
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import type { HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { seatBezierEnds } from './ImprintSeatEnds';

/** One twin pair from `a` to `b` on a cubic from `from` to `to` (only what the pass reads). */
function edge(a: Vector3, b: Vector3, from: Vector3, to: Vector3): { mesh: HalfEdgeMesh; h: HalfEdge } {
    const curve = { type: 'bezier-cubic', controls: [from, from.clone().lerp(to, 1 / 3), from.clone().lerp(to, 2 / 3), to] };
    const h = { vertex: { position: b }, curve } as unknown as HalfEdge;
    const t = { vertex: { position: a }, curve, twin: h } as unknown as HalfEdge;
    Object.assign(h, { twin: t });
    return { mesh: { halfEdges: new Map([['h', h], ['t', t]]) } as unknown as HalfEdgeMesh, h };
}

describe('seatBezierEnds', () => {
    const a = new Vector3(1, 2, 3), b = new Vector3(4, 2, 3);

    it('puts ends off by more than the band onto their vertices, on a copy shared by both halves', () => {
        const { mesh, h } = edge(a, b, a.clone().add(new Vector3(0, 3e-8, 0)), b.clone().add(new Vector3(0, 0, -5e-8)));
        const was = h.curve;
        expect(seatBezierEnds(mesh, 1e-6)).toBe(1);
        expect(h.curve).not.toBe(was);
        expect(h.twin!.curve).toBe(h.curve);
        const c = h.curve as { controls: Vector3[] };
        expect(c.controls[0].equals(a)).toBe(true);
        expect(c.controls[3].equals(b)).toBe(true);
        expect((was as { controls: Vector3[] }).controls[0].equals(a)).toBe(false);
    });

    it('reads the curve backward where it runs from the destination', () => {
        const { mesh, h } = edge(a, b, b.clone().add(new Vector3(0, 3e-8, 0)), a);
        expect(seatBezierEnds(mesh, 1e-6)).toBe(1);
        const c = h.curve as { controls: Vector3[] };
        expect(c.controls[0].equals(b)).toBe(true);
        expect(c.controls[3].equals(a)).toBe(true);
    });

    it('leaves ends within the band, and ends farther off than the tolerance', () => {
        expect(seatBezierEnds(edge(a, b, a.clone(), b.clone()).mesh, 1e-6)).toBe(0);
        expect(seatBezierEnds(edge(a, b, a.clone().add(new Vector3(0, 1e-4, 0)), b.clone()).mesh, 1e-6)).toBe(0);
    });
});
