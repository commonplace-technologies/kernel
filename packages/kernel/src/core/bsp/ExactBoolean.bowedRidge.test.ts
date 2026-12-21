// A tolerant ridge bowed off its partner (ADR-126): the overlap of the two
// coplanar end faces hands each face the other's ridge; a received curve
// within the two edges' tolerances of the face's own ridge runs along it and
// is not imprinted, so the two ridges pair as one seam.
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { TOLERANCE_CAP_REL } from '../math/tolerances/halfEdge';
import { HalfEdgeMesh, type HalfEdge } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { loadFaceIntersectionSolver } from '../math/FaceIntersection';
import { setEdgeTolerance } from '../half-edge/ToleranceOps';
import { validateMesh } from '../half-edge/MeshValidator';
import { exactBoolean } from './ExactBoolean';

beforeAll(async () => {
    await Promise.all([loadDevelopedArcEvaluator(), loadCurveIntersectionSolver(), loadFaceIntersectionSolver()]);
});

/** A box with plain plane faces (a tolerant edge borders only those, D3). */
const box = (min: [number, number, number], max: [number, number, number]): HalfEdgeMesh => {
    const m = new HalfEdgeMesh();
    addCuboidShell(m, { min: new Vector3(...min), max: new Vector3(...max) });
    for (const f of m.faces.values()) f.surface = { kind: 'planar' };
    return m;
};

/** The edge along y at x = 1, z = 1. */
const ridge = (m: HalfEdgeMesh): HalfEdge => [...m.halfEdges.values()].find((h) => {
    const a = h.vertex.position, b = h.twin!.vertex.position;
    return Math.abs(a.x - 1) < 1e-9 && Math.abs(b.x - 1) < 1e-9 && Math.abs(a.z - 1) < 1e-9 && Math.abs(b.z - 1) < 1e-9;
})!;

/** Bow `h`'s edge down by `d` at its thirds (its middle 0.75 d below the line), keeping its ends. */
const bow = (h: HalfEdge, d: number): void => {
    const p0 = h.twin!.vertex.position, p3 = h.vertex.position;
    const third = (k: number) => p0.clone().lerp(p3, k / 3).add(new Vector3(0, 0, -d));
    h.curve = h.twin!.curve = { type: 'rational-bezier-cubic', controls: [p0.clone(), third(1), third(2), p3.clone()], weights: [1, 1, 1, 1] };
};

/**
 * A unit cube beside a block whose top rises away from it. The cube's ridge
 * at x = 1 is straight (tolerance 1e-6); the block's is bowed by `d` and
 * carries `tol`. Joined, the seam keeps the larger tolerance, grown to cover
 * the curve it drops (ADR-126 D6).
 */
const operands = (d: number, tol: number) => {
    const a = box([0, 0, 0], [1, 1, 1]);
    const b = box([1, 0, 0], [2, 1, 1]);
    for (const v of b.vertices.values()) if (v.position.x > 1.5 && v.position.z > 0.5) v.position.z += 0.5;
    setEdgeTolerance(ridge(a), 1e-6);
    const rb = ridge(b);
    bow(rb, d);
    setEdgeTolerance(rb, tol);
    return { a, b };
};

describe('exact union at a bowed tolerant ridge', () => {
    it.each([[1.2e-4, 1.6e-4], [1.4e-4, 1.4e-4], [5e-5, 1.6e-4]])('bow %s, tolerance %s: one seam, under the cap', (d, tol) => {
        const { a, b } = operands(d, tol);
        const r = exactBoolean(a, b, 'union');
        expect(r.kind).toBe('exact');
        if (r.kind !== 'exact') return;
        const tols = [...r.mesh.halfEdges.values()].flatMap((h) => (h.tol === undefined ? [] : [h.tol]));
        expect(tols).toHaveLength(2);
        // D6: the larger tolerance, grown by the gap past the dropped curve's
        // own: at least the block's, at most the block's plus the bow.
        expect(new Set(tols).size).toBe(1);
        expect(tols[0]).toBeGreaterThanOrEqual(tol);
        expect(tols[0]).toBeLessThanOrEqual(tol + 0.75 * d + 1e-9);
        expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
    });

    it('past the cap: the sew refuses by name, not an unpartnered imprint', () => {
        // 1.6 + 0.75 × 1.6 = 2.8 caps' worth (of the unit cap), over the cap of the 2.69 diagonal;
        // the block's own ridge, 1.6 of it, is under the block's (its diagonal is 2.06).
        const { a, b } = operands(1.6 * TOLERANCE_CAP_REL, 1.6 * TOLERANCE_CAP_REL);
        const r = exactBoolean(a, b, 'union');
        expect(r.kind).toBe('refused');
        if (r.kind === 'refused') expect(r.reason).toBe('tolerance-over-cap');
    });
});
