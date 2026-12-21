/**
 * Two solids that overlap by a skin a few welds thick are answered as
 * touching once the exact engine refuses (`ThinOverlapTouch.ts`): a
 * difference keeps the first solid as it is, a union keeps both apart, and
 * an intersection keeps nothing. A deeper overlap is not read so. The
 * exact engine is made to refuse the boxes by a stand-in; the skin fixture
 * is a case it refuses by itself.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { findDisjointFaceShells } from '../half-edge/DisjointShells';
import { computeSignedVolume } from '../half-edge/MeshValidator';
import { loadKernel } from '../kernelLoad';
import { loadExactBooleanEngine, meshDifference, meshIntersection, meshUnion } from './MeshBoolean';
import skin from './ThinOverlapTouch.skin.fixture.json';

const refuse = { on: false };
vi.mock('./ExactBoolean', async (importOriginal) => {
    const real = await importOriginal<typeof import('./ExactBoolean')>();
    return {
        ...real,
        exactBoolean: (...args: Parameters<typeof real.exactBoolean>) => refuse.on
            ? { kind: 'refused', stage: 'classify', reason: 'stand-in', message: 'A stand-in refusal.', timings: {} }
            : real.exactBoolean(...args),
    };
});

afterEach(() => { refuse.on = false; });
beforeAll(async () => { await loadKernel(); await loadExactBooleanEngine(); }, 120_000);

function box(min: [number, number, number], max: [number, number, number]): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: new Vector3(...min), max: new Vector3(...max) });
    return mesh;
}

function load(json: unknown): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    mesh.fromJSON(json as Parameters<HalfEdgeMesh['fromJSON']>[0]);
    return mesh;
}

/** A 2-unit box, and one beside it pushed `depth` into it along x. */
function pushedIn(depth: number): [HalfEdgeMesh, HalfEdgeMesh] {
    return [box([0, 0, 0], [2, 2, 2]), box([2 - depth, 0.5, 0.5], [3, 1.5, 1.5])];
}

describe('a box pushed a millionth into another, the exact engine refusing', () => {
    it('subtracted, leaves the first box as it is', () => {
        refuse.on = true;
        const [a, b] = pushedIn(1e-6);
        const r = meshDifference(a, b, { exactFirst: true });
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(r.engine?.used).toBe('exact');
        expect(computeSignedVolume(r.mesh)).toBeCloseTo(8, 12);
        expect(r.mesh.faces.size).toBe(6);
    });

    it('united, keeps the two boxes apart', () => {
        refuse.on = true;
        const [a, b] = pushedIn(1e-6);
        const r = meshUnion(a, b, { exactFirst: true });
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(findDisjointFaceShells(r.mesh)).toHaveLength(2);
        expect(computeSignedVolume(r.mesh)).toBeCloseTo(9, 5);
    });

    it('intersected, keeps nothing', () => {
        refuse.on = true;
        const [a, b] = pushedIn(1e-6);
        const r = meshIntersection(a, b, { exactFirst: true });
        expect(r.ok ? 'answered' : r.reason).toBe('empty-result');
    });

    it('pushed a tenth in, is not read as touching', () => {
        refuse.on = true;
        const [a, b] = pushedIn(0.1);
        const r = meshDifference(a, b, { exactFirst: true });
        // The BSP engine answers boxes facet-free: the cut is made.
        expect(r.ok && computeSignedVolume(r.mesh)).toBeCloseTo(8 - 0.1, 9);
    });

    it('crossed as two bars a millionth into each other, is not read as touching', () => {
        // Neither holds a corner of the other, but they share a block.
        refuse.on = true;
        const a = box([0, 0, 0], [4, 1, 1]), b = box([1.5, -1.5, 1 - 1e-6], [2.5, 2.5, 2]);
        const deep = box([0, 0, 0], [4, 1, 1]), across = box([1.5, -1.5, 0.5], [2.5, 2.5, 2]);
        const r = meshDifference(deep, across, { exactFirst: true });
        expect(r.ok && computeSignedVolume(r.mesh)).toBeCloseTo(4 - 0.5, 9);
        // A millionth in, the shared block is a skin: read as touching.
        const s = meshDifference(a, b, { exactFirst: true });
        expect(s.ok && computeSignedVolume(s.mesh)).toBeCloseTo(4, 12);
    });
});

describe('a skin 3e-6 thick along a revolved wall (revolve-push fuzz)', () => {
    it('is refused by the exact engine, and subtracted, leaves the revolved solid as it is', () => {
        const a = load(skin.a), b = load(skin.b);
        const r = meshDifference(a, b, { exactFirst: true });
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(computeSignedVolume(r.mesh)).toBeCloseTo(Math.PI, 9);
        expect(r.mesh.faces.size).toBe(a.faces.size);
    });
});
