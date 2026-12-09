/**
 * `adoptCoincidentOn`: a piece and its counterpart across its seams read
 * alike (ABC 00074548, the push's cap read `in` against the imported face
 * it was built on, which itself read `on`).
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { adoptCoincidentOn } from './ImprintOnPairs';

/** Two unit cubes face to face at x = 1, and the seams of the shared square paired edge by edge. */
function touching(): { a: HalfEdgeMesh; b: HalfEdgeMesh; fa: Face; fb: Face; partnerOf: (h: HalfEdge) => HalfEdge | null } {
    const a = new HalfEdgeMesh(), b = new HalfEdgeMesh();
    addCuboidShell(a, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
    addCuboidShell(b, { min: new Vector3(1, 0, 0), max: new Vector3(2, 1, 1) });
    const at = (m: HalfEdgeMesh, x: number): Face => [...m.faces.values()].find((f) => m.getFaceVertices(f).every((v) => Math.abs(v.position.x - x) < 1e-12))!;
    const fa = at(a, 1), fb = at(b, 1);
    const key = (h: HalfEdge) => [h.twin!.vertex.position, h.vertex.position].map((p) => p.toArray().join(',')).sort().join('|');
    const byKey = new Map<string, HalfEdge>();
    for (const h of b.getFaceHalfEdges(fb)) byKey.set(key(h), h);
    const across = new Map<HalfEdge, HalfEdge>();
    for (const h of a.getFaceHalfEdges(fa)) {
        const g = byKey.get(key(h))!;
        for (const [x, y] of [[h, g], [h.twin!, g], [g, h], [g.twin!, h]] as const) across.set(x, y);
    }
    return { a, b, fa, fb, partnerOf: (h) => across.get(h) ?? null };
}

describe('adoptCoincidentOn', () => {
    it('gives a piece its counterpart’s `on` reading, sense and all', () => {
        const { a, b, fa, fb, partnerOf } = touching();
        const ca = [...a.faces.values()].map((face) => ({ face, side: face === fa ? 'on' as const : 'out' as const, sense: face === fa ? 'opposed' as const : undefined }));
        const cb = [...b.faces.values()].map((face) => ({ face, side: 'out' as 'in' | 'out' | 'on', sense: undefined as 'same' | 'opposed' | undefined }));
        expect(adoptCoincidentOn(a, b, ca, cb, partnerOf)).toBe(1);
        const got = cb.find((c) => c.face === fb)!;
        expect(got.side).toBe('on');
        expect(got.sense).toBe('opposed');
        // Every other piece as it was.
        expect(cb.filter((c) => c.face !== fb).every((c) => c.side === 'out')).toBe(true);
    });

    it('changes nothing when neither side read `on`', () => {
        const { a, b, partnerOf } = touching();
        const ca = [...a.faces.values()].map((face) => ({ face, side: 'out' as 'in' | 'out' | 'on' }));
        const cb = [...b.faces.values()].map((face) => ({ face, side: 'in' as 'in' | 'out' | 'on' }));
        expect(adoptCoincidentOn(a, b, ca, cb, partnerOf)).toBe(0);
    });

    it('needs every edge of the piece to be a seam', () => {
        const { a, b, fa, fb } = touching();
        // Only one edge paired: the square is not bounded by seams all round.
        const h = a.getFaceHalfEdges(fa)[0];
        const g = b.getFaceHalfEdges(fb).find((x) => x.vertex.position.equals(h.twin!.vertex.position) || x.vertex.position.equals(h.vertex.position))!;
        const across = new Map<HalfEdge, HalfEdge>([[h, g], [h.twin!, g], [g, h], [g.twin!, h]]);
        const ca = [...a.faces.values()].map((face) => ({ face, side: face === fa ? 'on' as const : 'out' as const, sense: 'opposed' as const }));
        const cb = [...b.faces.values()].map((face) => ({ face, side: 'out' as 'in' | 'out' | 'on' }));
        expect(adoptCoincidentOn(a, b, ca, cb, (x) => across.get(x) ?? null)).toBe(0);
    });
});
