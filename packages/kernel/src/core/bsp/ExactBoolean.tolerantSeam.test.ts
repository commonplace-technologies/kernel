import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { TOLERANCE_CAP_REL } from '../math/tolerances/halfEdge';
import { HalfEdgeMesh, type HalfEdge } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { loadFaceIntersectionSolver } from '../math/FaceIntersection';
import { seamGap, setEdgeTolerance, setVertexTolerance } from '../half-edge/ToleranceOps';
import { validateMesh } from '../half-edge/MeshValidator';
import { exactBoolean } from './ExactBoolean';

beforeAll(async () => {
    await Promise.all([loadDevelopedArcEvaluator(), loadCurveIntersectionSolver(), loadFaceIntersectionSolver()]);
});

/** A unit cube at x0, its faces plain planes (a tolerant edge borders only those). */
/** A box with plain plane faces (a tolerant edge borders only those, D3). */
const box = (min: [number, number, number], max: [number, number, number]) => {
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
/** Bow `h`'s edge down by `d` at its thirds (its middle `0.75 d` below the line), keeping its ends. */
const bow = (h: HalfEdge, d: number) => {
    const p0 = h.twin!.vertex.position, p3 = h.vertex.position;
    const third = (k: number) => p0.clone().lerp(p3, k / 3).add(new Vector3(0, 0, -d));
    h.curve = h.twin!.curve = { type: 'rational-bezier-cubic', controls: [p0.clone(), third(1), third(2), p3.clone()], weights: [1, 1, 1, 1] };
};
/**
 * A unit cube beside a block whose top rises away from it: the cube's top
 * ridge at x = 1 and the block's are one seam of the union, between two
 * faces that stay. The cube's ridge is straight with tolerance 1e-6; the
 * block's is bowed by `d` and carries `tolB`.
 */
const operands = (d: number, tolB: number) => {
    const a = box([0, 0, 0], [1, 1, 1]);
    const b = box([1, 0, 0], [2, 1, 1]);
    for (const v of b.vertices.values()) if (v.position.x > 1.5 && v.position.z > 0.5) v.position.z += 0.5;
    setEdgeTolerance(ridge(a), 1e-6);
    const rb = ridge(b);
    if (d > 0) bow(rb, d);
    setEdgeTolerance(rb, tolB);
    return { a, b };
};

describe('ADR-126 D6: a tolerant seam grows to cover the curve it drops', () => {
    it('seamGap: the largest distance between two halves\' curves', () => {
        const { a, b } = operands(4e-7, 1e-6);
        expect(seamGap(a, ridge(a), b, ridge(b), 1e-8)).toBeCloseTo(3e-7, 9);
        const flat = operands(0, 1e-6);
        expect(seamGap(flat.a, ridge(flat.a), flat.b, ridge(flat.b), 1e-8)).toBe(0);
    });

    it('two straight ridges join with the larger tolerance', () => {
        const { a, b } = operands(0, 2e-6);
        const r = exactBoolean(a, b, 'union');
        expect(r.kind).toBe('exact');
        if (r.kind !== 'exact') return;
        expect(new Set([...r.mesh.halfEdges.values()].flatMap((h) => (h.tol === undefined ? [] : [h.tol])))).toEqual(new Set([2e-6]));
        expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
    });

    it('a seam vertex keeps the larger tolerance of its two', () => {
        // B's corner is dropped for A's at the seam: A's takes B's band.
        const { a, b } = operands(0, 2e-6);
        const at = (m: HalfEdgeMesh) => [...m.vertices.values()].find((v) => v.position.distanceTo(new Vector3(1, 0, 1)) < 1e-9)!;
        setVertexTolerance(at(b), 3e-6);
        const r = exactBoolean(a, b, 'union');
        expect(r.kind).toBe('exact');
        if (r.kind !== 'exact') return;
        expect(at(r.mesh).tol).toBe(3e-6);
        expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
    });

    it('a bowed ridge dropped for the straight one: the seam grows by the gap, past its own tolerance', () => {
        const { a, b } = operands(4e-7, 1e-6);
        const r = exactBoolean(a, b, 'union');
        expect(r.kind).toBe('exact');
        if (r.kind !== 'exact') return;
        const tols = [...r.mesh.halfEdges.values()].flatMap((h) => (h.tol === undefined ? [] : [h.tol]));
        expect(tols).toHaveLength(2);
        for (const t of tols) expect(t).toBeCloseTo(1e-6 + 3e-7, 9);
        expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
    });

    it('past the cap: a named refusal', () => {
        // In units of the cap's share: each ridge under its own body's cap (the
        // block's 2.06); joined, 2 + 0.75 is over the cap of the two together
        // (2.69, their diagonal).
        const { a, b } = operands(TOLERANCE_CAP_REL, 2 * TOLERANCE_CAP_REL);
        const r = exactBoolean(a, b, 'union');
        expect(r).toMatchObject({ kind: 'refused', stage: 'sew', reason: 'tolerance-over-cap' });
    });
});
