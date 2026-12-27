/**
 * Two corners the seam pairs match with other corners are two points, however
 * near a cut was made to them (`endsMatchedApart`).
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { addCuboidShell } from './CuboidBuilder';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { endsMatchedApart, type SeamPair } from './SeamPairing';

describe('endsMatchedApart', () => {
    const cube = () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        const h = [...mesh.halfEdges.values()].find((e) => e.vertex.position.x === 1 && e.twin!.vertex.position.x === 0)!;
        const free = [...mesh.vertices.values()].find((v) => v !== h.vertex && v !== h.twin!.vertex)!;
        return { h, from: h.twin!.vertex, to: h.vertex, free };
    };

    it.each(['straight', 'crossed'] as const)('reads the ends of a %s pair', (ends: SeamPair['ends']) => {
        const a = cube(), b = cube(), apart = endsMatchedApart([{ a: a.h, b: b.h, ends }]);
        const [near, far] = ends === 'straight' ? [b.from, b.to] : [b.to, b.from];
        expect(apart(a.from, near)).toBe(false);
        expect(apart(a.from, far)).toBe(true);
        // A corner no pair ends at is judged by the cut made there.
        expect(apart(a.free, near)).toBe(false);
        expect(apart(a.from, b.free)).toBe(false);
    });

    it('takes a cut at a corner no pair ends at for another point, past both bands', () => {
        const a = cube(), b = cube(), pairs: SeamPair[] = [{ a: a.h, b: b.h, ends: 'straight' }];
        expect(endsMatchedApart(pairs, 1e-6)(a.from, b.free)).toBe(true);
        expect(endsMatchedApart(pairs, 10)(a.from, b.free)).toBe(false);
        expect(endsMatchedApart(pairs, 1e-6)(a.free, b.free)).toBe(false);
    });
});
