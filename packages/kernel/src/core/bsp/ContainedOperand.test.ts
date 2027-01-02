/**
 * A Boolean of two solids, one within the other up to the BSP engine's
 * own sag of the other's curved walls, answered whole when both engines
 * fail (`ContainedOperand.ts`).
 *
 * The fixture is a ring (revolved about z, radii 1.5 to 2, z 0 to 3) and
 * the faceted piece left by intersecting it with a cylinder tangent to its
 * inner wall and its bottom (the re-fit bailed near the tangency, so 115
 * of the piece's 116 faces are flat facets along the ring's walls, up to
 * 1.3e-4 off them). Intersected with the ring again, the exact engine
 * refused `imprint:unpartnered` and the BSP engine's soup did not close.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell, addPolygonPrismShell } from '../half-edge/CuboidBuilder';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { loadKernel } from '../kernelLoad';
import { loadCommitImprint } from '../half-edge/CommitImprintCore';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { meshIntersection, meshUnion } from './MeshBoolean';
import { containedOperandAnswer } from './ContainedOperand';
import fixture from './ContainedOperand.fixture.json';

beforeAll(async () => {
    await loadKernel();
    await loadCommitImprint();
    await loadDevelopedArcEvaluator();
}, 120_000);

function load(json: unknown): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    m.fromJSON(json as Parameters<HalfEdgeMesh['fromJSON']>[0]);
    return m;
}

function box(min: [number, number, number], max: [number, number, number]): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    addCuboidShell(m, { min: new Vector3(...min), max: new Vector3(...max) });
    return m;
}

describe('a solid within another up to the BSP sag of its walls', () => {
    it('intersected with the ring again, is the faceted piece whole', () => {
        const ring = load(fixture.a), piece = load(fixture.b);
        const r = meshIntersection(ring, piece, { exactFirst: true, refitCurvedFaces: true });
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(computeSignedVolume(r.mesh)).toBeCloseTo(computeSignedVolume(piece), 9);
        expect(r.mesh.faces.size).toBe(piece.faces.size);
    }, 300_000);

    it('united with the ring, is the ring whole', () => {
        const ring = load(fixture.a), piece = load(fixture.b);
        expect(containedOperandAnswer(ring, piece, 'union')).not.toBeNull();
        const r = meshUnion(ring, piece, { exactFirst: true, refitCurvedFaces: true });
        expect(r.ok).toBe(true);
        if (r.ok) expect(computeSignedVolume(r.mesh)).toBeCloseTo(computeSignedVolume(ring), 6);
    }, 300_000);

    it('reads which solid is inside, and what is left of each Boolean', () => {
        const outer = box([0, 0, 0], [4, 4, 4]), inner = box([1, 1, 1], [2, 2, 2]);
        const i = containedOperandAnswer(outer, inner, 'intersection');
        expect(i !== null && i !== 'empty' && computeSignedVolume(i)).toBeCloseTo(1, 9);
        const u = containedOperandAnswer(inner, outer, 'union');
        expect(u !== null && u !== 'empty' && computeSignedVolume(u)).toBeCloseTo(64, 9);
        expect(containedOperandAnswer(inner, outer, 'difference')).toBe('empty');
        // The outer solid less the inner one is a cut the engines make.
        expect(containedOperandAnswer(outer, inner, 'difference')).toBeNull();
    });

    it('answers nothing for a block across a groove and into the part beyond it (push-depths, ABC 00068511)', () => {
        // A beam 4 long (y), section (x, z) 4 by 5 with a groove at z 1 to 2 cut 1.5 into one side. The block fills
        // the groove and goes on 2.5 into the part above: every corner of it, and of the part, lies on the other's
        // boundary, and every face centroid of the block on or in the part. Only the groove's roof, inside the
        // block, says that they overlap.
        const beam = new HalfEdgeMesh();
        const section: [number, number][] = [[0, 0], [4, 0], [4, 5], [0, 5], [0, 2], [1.5, 2], [1.5, 1], [0, 1]];
        addPolygonPrismShell(beam, section.map(([x, z]) => new Vector3(x, 4, z)), 4);
        expect(computeSignedVolume(beam)).toBeCloseTo(4 * (20 - 1.5), 9);
        expect(containedOperandAnswer(beam, box([0, 0, 1], [1.5, 4, 4.5]), 'union')).toBeNull();
        expect(containedOperandAnswer(beam, box([0, 0, 1], [1.5, 4, 4.5]), 'intersection')).toBeNull();
    });

    it('answers nothing for solids that overlap, or only nearly nest', () => {
        expect(containedOperandAnswer(box([0, 0, 0], [2, 2, 2]), box([1, 1, 1], [3, 3, 3]), 'intersection')).toBeNull();
        // A box a hundredth past the other's side: past the band (flat walls have no sag).
        expect(containedOperandAnswer(box([0, 0, 0], [4, 4, 4]), box([1, 1, 1], [2, 2, 4.01]), 'intersection')).toBeNull();
        // The ring and a piece of it moved a hundredth into the hole: past its walls' sag.
        const ring = load(fixture.a), piece = load(fixture.b);
        for (const v of piece.vertices.values()) v.position.add(new Vector3(0, -1e-2, 0));
        expect(containedOperandAnswer(ring, piece, 'intersection')).toBeNull();
    }, 300_000);
});
