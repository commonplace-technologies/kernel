// Regression for docs/limitations/retired/adr-026-phase-2-b-sub-region-offset-dispatch-wall-depth-measurement-bo.md
import { describe, it, expect, beforeAll } from 'vitest';
import { type Face } from '../HalfEdgeMesh';
import { validateMesh } from '../MeshValidator';
import { addCuboidShell } from '../CuboidBuilder';
import { tessellateHalfEdge } from '../EdgeTessellation';
import { measureSubRegionWallDepth } from '../SubRegionExtrude';
import { cylinderWall, surfaceAt } from '../../bsp/TessellationGateway.hostPatch.testutil';
import { loadHostPatchImpl } from '../HostPatchCore';
import { imprintDevelopedCircle } from '../DevelopedCircleImprint';
import { planOffset } from '../OffsetPlan';
import { OWN_SIZE_DEVIATION } from '../RenderDeviation';

/** A 5 mm chord: the bound this test was written against (the old absolute
 * render deviation); every curve here is drawn finer, at 1e-3 of its size. */
const CHORD_5MM = 5e-3;

// ─────────────────────────────────────────────────────────────────────
// ADR-026 4c-7 — the Offset bump of a developed-circle disc. The bump is
// exact (the cap is the ring's descriptor lifted by `offset·N`, the wall's
// rulings the normal segments), and the scope boundaries are REFUSED,
// typed, with the mesh untouched: a BUMP reaching the host's focal
// distance (`offset-past-focal` from the kernel op); an OUTWARD push that
// runs into another face (`reaches-far-wall`); anything that is not a
// single developed disc (`patch-unsupported` / `bump-unsupported`).
// Since 4c-8 an INWARD push to the far side of the wall — or to the focal
// distance with a far side behind it — plans the through-cut instead, and
// since 4c-9 a monogon cylinder's own far side is measured (the Phase 2(b)
// limitation (1) is retired for discs; see the next block).
// ─────────────────────────────────────────────────────────────────────
describe('regression: ADR-026 4c-7 — the disc bump is exact; focal / far-wall / non-disc pushes are refused', () => {
    beforeAll(async () => { await loadHostPatchImpl(); });

    it('the cap is exact on the offset cylinder R + d (positive control)', () => {
        const w = cylinderWall('monogon cylinder', 5, 8);
        const { disc } = imprintDevelopedCircle(w.mesh, w.host, [0.3, 0.5], 1.5);
        const out: { topFace?: Face } = {};
        w.mesh.extrudeFace(disc, 1.5, out);
        expect(validateMesh(w.mesh, '+1', { expectClosed: true })).toEqual([]);
        for (const p of tessellateHalfEdge(out.topFace!.outerLoop!, OWN_SIZE_DEVIATION, w.mesh)) {
            expect(Math.abs(Math.hypot(p.x, p.y) - 6.5)).toBeLessThan(1e-9);
        }
    });

    it('offset-past-focal (the op) and reaches-far-wall (outward); the kernel refusal leaves the mesh untouched', () => {
        const w = cylinderWall('monogon cylinder', 5, 8);
        const { disc } = imprintDevelopedCircle(w.mesh, w.host, [0.25, 0.5], 1.5);
        // No recess exists past the focal distance: the PLAN drills through
        // (4c-8), and the bump op itself still refuses it.
        expect(planOffset(w.mesh, disc, -5)).toMatchObject({ kind: 'disc-through-cut' });
        const before = JSON.stringify(w.mesh.toJSON());
        expect(() => w.mesh.extrudeFace(disc, -5)).toThrow(/curvature/);
        expect(JSON.stringify(w.mesh.toJSON())).toBe(before);
        // A face 2 out from the wall along the disc normal bounds an
        // outward push.
        const c = surfaceAt(w.host, 0.25, 0.5);
        const outward = c.clone().setZ(0).normalize();
        const box = c.clone().addScaledVector(outward, 2.25);
        addCuboidShell(w.mesh, { min: box.clone().subScalar(0.25), max: box.clone().addScalar(0.25) });
        expect(planOffset(w.mesh, disc, 2.5)).toMatchObject({ kind: 'reject', code: 'reaches-far-wall' });
        // A disc carrying a nested decal is a ring and rises with it
        // (CircleRingOffset.test.ts), so it is no longer refused.
        imprintDevelopedCircle(w.mesh, disc, [0.25, 0.5], 0.5);
        expect(planOffset(w.mesh, disc, 1)).not.toMatchObject({ kind: 'reject' });
    });

    it('on a monogon cylinder the disc probe measures the host\'s own far side (4c-9: Phase 2(b) (1) retired for discs)', () => {
        const w = cylinderWall('monogon cylinder', 5, 8);
        const { disc } = imprintDevelopedCircle(w.mesh, w.host, [0.3, 0.5], 1.5);
        const depth = measureSubRegionWallDepth(w.mesh, w.host, disc.outerLoop!.twin!).depth;
        expect(Math.abs(depth - 10)).toBeLessThan(2 * CHORD_5MM);
    });
});