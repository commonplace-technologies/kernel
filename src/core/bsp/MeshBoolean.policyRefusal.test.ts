/**
 * a review (2026-11-24) — the BSP engine never overrides the exact
 * engine's verdict on a result (`ExactBooleanPolicy.ts`).
 *
 * A cube beside a block whose ridge is bowed by 1e-4 and carries a
 * 2e-4 tolerance: the union's seam would need a tolerance over ADR-126
 * D2's cap, and the exact engine refuses (`sew:tolerance-over-cap`).
 * The BSP engine, asked next, welded its soup across the gap and
 * returned a valid-looking solid, so the refusal was lost. It now stands
 * as `tolerance-over-cap`, and the BSP engine is not run.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type HalfEdge } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { setEdgeTolerance } from '../half-edge/ToleranceOps';
import { exactFallbackRefusal, exactPolicyRefusal, SLIVER_RESULT_DETAIL } from './ExactBooleanPolicy';
import { loadExactBooleanEngine, meshUnion, TOLERANCE_OVER_CAP_DETAIL } from './MeshBoolean';

beforeAll(async () => {
    await loadExactBooleanEngine();
}, 120_000);

/** A box with plain plane faces (a tolerant edge borders only those, ADR-126 D3). */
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
/** As `ExactBoolean.tolerantSeam.test.ts`: the block's ridge bowed down by `d`, with tolerance `tolB`. */
const operands = (d: number, tolB: number) => {
    const a = box([0, 0, 0], [1, 1, 1]);
    const b = box([1, 0, 0], [2, 1, 1]);
    for (const v of b.vertices.values()) if (v.position.x > 1.5 && v.position.z > 0.5) v.position.z += 0.5;
    setEdgeTolerance(ridge(a), 1e-6);
    const rb = ridge(b);
    const p0 = rb.twin!.vertex.position, p3 = rb.vertex.position;
    const third = (k: number) => p0.clone().lerp(p3, k / 3).add(new Vector3(0, 0, -d));
    rb.curve = rb.twin!.curve = { type: 'rational-bezier-cubic', controls: [p0.clone(), third(1), third(2), p3.clone()], weights: [1, 1, 1, 1] };
    setEdgeTolerance(rb, tolB);
    return { a, b };
};

describe('the BSP engine does not override an exact policy refusal', () => {
    it('a union whose seam needs a tolerance over the cap is refused, not welded by the BSP engine', () => {
        const { a, b } = operands(1e-4, 2e-4);
        const r = meshUnion(a, b, { exactFirst: true });
        expect(r).toEqual({ ok: false, reason: 'tolerance-over-cap', detail: TOLERANCE_OVER_CAP_DETAIL });
    }, 120_000);

    it('under the cap the exact engine answers, as before', () => {
        const { a, b } = operands(4e-7, 1e-6);
        const r = meshUnion(a, b, { exactFirst: true });
        expect(r.ok && r.engine?.used).toBe('exact');
    }, 120_000);

    it('which refusals are verdicts', () => {
        expect(exactPolicyRefusal('validate:pinched')?.reason).toBe('non-manifold-result');
        expect(exactPolicyRefusal('sew:touches-itself')?.reason).toBe('non-manifold-result');
        expect(exactPolicyRefusal('imprint:tolerance-over-cap')?.reason).toBe('tolerance-over-cap');
        expect(exactPolicyRefusal('sew:tolerance-over-cap')?.reason).toBe('tolerance-over-cap');
        // The engine's own failures still hand the Boolean to the BSP engine.
        for (const code of ['sew:more-than-two-uses', 'sew:open-boundary', 'validate:invalid', 'skip:not-loaded', undefined]) {
            expect(exactPolicyRefusal(code)).toBeNull();
        }
        // Crossing seams are no verdict: the BSP engine answers.
        expect(exactPolicyRefusal('sew:seams-cross')).toBeNull();
    });

    it('which BSP failures after an exact refusal are a result touching itself', () => {
        const numerical = { ok: false as const, reason: 'numerical-failure' as const, detail: 'soup' };
        const unsupported = { ok: false as const, reason: 'unsupported-input' as const, detail: 'tessellation' };
        const empty = { ok: false as const, reason: 'empty-result' as const, detail: 'empty' };
        expect(exactFallbackRefusal('sew:seams-cross', numerical).reason).toBe('non-manifold-result');
        // The BSP engine's own answers stand.
        expect(exactFallbackRefusal('sew:seams-cross', unsupported)).toBe(unsupported);
        expect(exactFallbackRefusal('sew:seams-cross', empty)).toBe(empty);
        // A piece the exact engine found no point inside of is a sliver.
        expect(exactFallbackRefusal('classify:no-interior', numerical)).toEqual({ ok: false, reason: 'unsupported-input', detail: SLIVER_RESULT_DETAIL });
        expect(exactFallbackRefusal('classify:no-interior', empty)).toBe(empty);
        // Other exact refusals leave the BSP failure as it is.
        expect(exactFallbackRefusal('sew:seam-sense', numerical)).toBe(numerical);
        expect(exactFallbackRefusal(undefined, numerical)).toBe(numerical);
    });
});
