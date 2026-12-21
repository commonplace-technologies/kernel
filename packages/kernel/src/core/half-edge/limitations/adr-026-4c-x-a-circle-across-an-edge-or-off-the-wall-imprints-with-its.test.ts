// Regression for docs/limitations/retired/adr-026-phase-4c-the-developed-circle-trim-is-exact-on-developable-hos.md
import { describe, it, expect } from 'vitest';
import { validateMesh, computeEulerPoincareCounts } from '../MeshValidator';
import { loadDevelopedArcEvaluator } from '../DevelopedArcCore';
import { cylinderWall } from '../../bsp/TessellationGateway.hostPatch.testutil';
import { imprintDevelopedCircle } from '../DevelopedCircleImprint';
import { imprintCircleOnWall } from '../DevelopedCircleCrossing';
import { FRAMES as GEODESIC_FRAMES, hyparSheet } from '../GeodesicCircle.testutil';

// =====================================================================
// ADR-026 4c-S — the seam pillar moves off a straddling decal (S-a); the
// residual is a wall with NO clear ruling, which keeps the S-b encoding.
//
// The limitations list (Phase 4c entry): a decal straddling a monogon wall's seam
// used to keep the seam PILLAR edge running through it (S-b). The imprint
// and the Line tool now relocate the pillar (`relocateSeamIfStraddled`).
// What survives: when the drawings on the wall between them cover every
// ruling (decals staggered in v whose u ranges overlap all the way round),
// no ruling is clear, the relocation is refused (`no-clear-seam`), and the
// pillar still crosses a decal — the S-b fiction, exact and validator
// clean. Documents saved before 4c-S also keep S-b until something new is
// drawn on that wall. The regression PASSES: it locks the relocation on a
// seam decal (pillar clear), and the refusal with the pillar still inside
// a ring on the covered wall.
// =====================================================================
describe('regression: ADR-026 4c-X — a circle across an edge or off the wall imprints with its crossings, on any wall, and one wider than its band is cut where it overlaps itself; a column-wide circle is refused', () => {
    // (Narrows the Phase 4c entry: `crosses-edge` / `exits-host-face` no
    // longer reach a circle drawn on a curved wall, developed or geodesic,
    // and `wraps-band` only a circle that comes all the way round inside
    // the rims. Full coverage: `DevelopedCircleCrossing.test.ts`,
    // `GeodesicCircleCrossing.test.ts`, `CircleWiderThanBand.test.ts`.)
    it('NARROWED: a circle across another circle splits both rings and divides the discs (V+2, E+4, F+2), validator-clean', async () => {
        await loadDevelopedArcEvaluator();
        const w = cylinderWall('monogon cylinder', 5, 8);
        imprintDevelopedCircle(w.mesh, w.host, [0.3, 0.5], 1);
        const before = computeEulerPoincareCounts(w.mesh);
        const res = imprintCircleOnWall(w.mesh, w.host, [0.34, 0.5], 1);
        expect(validateMesh(w.mesh, undefined, { checkLoopMembership: true, checkFaceLiveness: true })).toEqual([]);
        const after = computeEulerPoincareCounts(w.mesh);
        expect([after.V - before.V, after.E - before.E, after.F - before.F, after.H - before.H]).toEqual([2, 4, 2, 0]);
        expect(res.inside.map((f) => f.surface.kind)).toEqual(['host-patch', 'host-patch']);
        expect(w.mesh.faces.get(w.host.id)!.surface.kind).toBe('ruled');
    });

    it('NARROWED: a circle over the rim keeps the part on the wall; the wall is cut (trimmed-rail)', async () => {
        await loadDevelopedArcEvaluator();
        const w = cylinderWall('monogon cylinder', 5, 8);
        const res = imprintCircleOnWall(w.mesh, w.host, [0.3, 0.9], 1.5);
        expect(validateMesh(w.mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(res.inside).toHaveLength(1);
        expect(w.mesh.faces.get(w.host.id)!.surface.kind).toBe('trimmed-rail');
    });

    it('NARROWED: a geodesic circle (a wall that does not unroll) across another splits both rings (V+2, E+4, F+2)', async () => {
        await loadDevelopedArcEvaluator();
        const g = hyparSheet(GEODESIC_FRAMES[1]);
        imprintDevelopedCircle(g.mesh, g.host, [0.45, 0.5], 0.4 * GEODESIC_FRAMES[1].k);
        const before = computeEulerPoincareCounts(g.mesh);
        imprintCircleOnWall(g.mesh, g.host, [0.55, 0.5], 0.4 * GEODESIC_FRAMES[1].k);
        expect(validateMesh(g.mesh, undefined, { checkLoopMembership: true, checkFaceLiveness: true })).toEqual([]);
        const after = computeEulerPoincareCounts(g.mesh);
        expect([after.V - before.V, after.E - before.E, after.F - before.F, after.H - before.H]).toEqual([2, 4, 2, 0]);
    });

    it('NARROWED: a circle wider than the cylinder is round is cut where it overlaps itself (V+6, E+10, F+4), a closed solid', async () => {
        await loadDevelopedArcEvaluator();
        const w = cylinderWall('monogon cylinder', 5, 8);
        const before = computeEulerPoincareCounts(w.mesh);
        imprintCircleOnWall(w.mesh, w.host, [0.3, 0.5], 16);
        expect(validateMesh(w.mesh, '+1', { expectClosed: true, checkLoopMembership: true, checkFaceLiveness: true })).toEqual([]);
        const after = computeEulerPoincareCounts(w.mesh);
        expect([after.V - before.V, after.E - before.E, after.F - before.F, after.H - before.H]).toEqual([6, 10, 4, 0]);
    });

    it('NARROWED: a circle that only touches another is imprinted through the touch (a disc of its own)', async () => {
        await loadDevelopedArcEvaluator();
        const b = cylinderWall('monogon cylinder', 5, 8);
        imprintDevelopedCircle(b.mesh, b.host, [0.3, 0.5], 1);
        const before = computeEulerPoincareCounts(b.mesh);
        imprintCircleOnWall(b.mesh, b.host, [0.3 + 2 / (2 * Math.PI * 5), 0.5], 1);
        expect(validateMesh(b.mesh, '+1', { expectClosed: true, checkLoopMembership: true, checkFaceLiveness: true })).toEqual([]);
        const after = computeEulerPoincareCounts(b.mesh);
        expect(after.F - before.F).toBe(1);
    });

    it('NARROWED: a circle across the foot of a raised circle is imprinted up to the foot; the raised wall is cut along its rulings (V+4, E+7, F+3)', async () => {
        await loadDevelopedArcEvaluator();
        const c = cylinderWall('monogon cylinder', 5, 8);
        const { disc } = imprintDevelopedCircle(c.mesh, c.host, [0.3, 0.5], 1);
        c.mesh.extrudeFace(disc, 0.4);
        const before = computeEulerPoincareCounts(c.mesh);
        imprintCircleOnWall(c.mesh, c.host, [0.34, 0.5], 1);
        expect(validateMesh(c.mesh, '+1', { expectClosed: true, checkLoopMembership: true, checkFaceLiveness: true })).toEqual([]);
        const after = computeEulerPoincareCounts(c.mesh);
        expect([after.V - before.V, after.E - before.E, after.F - before.F, after.H - before.H]).toEqual([4, 7, 3, 0]);
    });

    it('NARROWED: a piece of a split circle (the lens of two crossing circles) is raised with a wall on each edge (V+3, E+6, F+3)', async () => {
        await loadDevelopedArcEvaluator();
        const c = cylinderWall('monogon cylinder', 5, 8);
        imprintDevelopedCircle(c.mesh, c.host, [0.3, 0.5], 1);
        const res = imprintCircleOnWall(c.mesh, c.host, [0.34, 0.5], 1);
        const before = computeEulerPoincareCounts(c.mesh);
        c.mesh.extrudeFace(res.inside[0], 0.3);
        expect(validateMesh(c.mesh, '+1', { expectClosed: true, checkLoopMembership: true, checkFaceLiveness: true })).toEqual([]);
        const after = computeEulerPoincareCounts(c.mesh);
        expect([after.V - before.V, after.E - before.E, after.F - before.F, after.H - before.H]).toEqual([3, 6, 3, 0]);
    });

    it('STILL REFUSED (typed, mesh untouched): wider than a column it stays on all the way round', async () => {
        await loadDevelopedArcEvaluator();
        const reasonOf = (f: () => unknown): string => {
            try { f(); return 'ok'; } catch (e) { return (e as { reason?: string }).reason ?? String(e); }
        };
        const a = cylinderWall('monogon cylinder', 5, 80);
        const json = JSON.stringify(a.mesh.toJSON());
        expect(reasonOf(() => imprintCircleOnWall(a.mesh, a.host, [0.3, 0.5], 16))).toBe('wraps-band');
        expect(JSON.stringify(a.mesh.toJSON())).toBe(json);
    });
});