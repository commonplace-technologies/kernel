/**
 * ADR-112 D10.3 — strips follow the stored grain when asked: a doubly
 * ruled (bilinear) face split along its own rulings, the family its rails
 * set (ADR-003), not the family that needs fewer strips.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { loadHostPatchImpl } from '../half-edge/HostPatchCore';
import { flipFaceGrain } from '../half-edge/FlipFaceGrain';
import { splitToTolerance } from './StripSplit';

beforeAll(async () => { await loadHostPatchImpl(); });

/** A twisted rectangle, long in x: a hyperbolic paraboloid with two ruling families. */
function longHypar(): { mesh: HalfEdgeMesh; face: Face } {
    const mesh = new HalfEdgeMesh();
    const vs = [new Vector3(0, 0, 0), new Vector3(8, 0, 0), new Vector3(8, 2, 1), new Vector3(0, 2, 0)].map((p) => mesh.addVertex(p));
    for (let i = 0; i < 4; i++) mesh.makeFaceEdge(vs[i], vs[(i + 1) % 4]);
    return { mesh, face: [...mesh.faces.values()].at(-1)! };
}

describe('Strip split — follow grain (ADR-112 D10.3)', () => {
    it('split along the face’s own rulings; flipping the grain turns the strips', () => {
        const tol = { mode: 'strain' as const, value: 0.001 };
        const { mesh, face } = longHypar();
        const fewest = splitToTolerance(face, tol)!;
        const along = splitToTolerance(face, { ...tol, followGrain: true })!;
        expect(along.ruling).toBe('u');
        expect(along.withinTolerance).toBe(true);
        flipFaceGrain(mesh, new Set([face.id]));
        const flipped = splitToTolerance(face, { ...tol, followGrain: true })!;
        expect(flipped.ruling).toBe('u');
        // The two grains give the two families; the default took the fewer of them.
        expect(new Set([along.strips, flipped.strips]).size).toBe(2);
        expect(fewest.strips).toBe(Math.min(along.strips, flipped.strips));
    });
});
